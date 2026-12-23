import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { IBootstrapService } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function key(id: string): string {
  if (!/^[\w-][\w.-]*$/.test(id)) throw new Error('Invalid turn page key');
  return digest(id);
}

async function directory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) throw new Error('Unsafe turn page directory');
}

const capacity = 1024 ** 2;

async function read(path: string, reuse = false): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) throw new Error('Unsafe turn page file');
  const data = reuse && info.size > capacity / 2 && info.size <= capacity
    ? await readLarge(path, info.size) : await readFile(path);
  const now = new Date();
  await utimes(path, now, now).catch(() => undefined);
  return data;
}

async function publish(path: string, text: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

const limit = 4 * 1024 ** 2;
const blocks = new Map<string, Buffer>();
let bytes = 0;

function forget(path: string) {
  const block = blocks.get(path);
  if (block) {
    bytes -= block.buffer.byteLength;
    blocks.delete(path);
  }
}

async function readLarge(path: string, size: number) {
  let buffer: Buffer | undefined;
  while (bytes + capacity > limit) {
    const [key, block] = blocks.entries().next().value!;
    forget(key);
    if (block.buffer.byteLength === capacity) buffer = Buffer.from(block.buffer);
  }
  const data = (buffer ?? Buffer.allocUnsafeSlow(capacity)).subarray(0, size);
  const file = await open(path);
  try {
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(data, offset, size - offset);
      if (!bytesRead) throw new Error('Incomplete turn page');
      offset += bytesRead;
    }
    return data;
  } finally {
    await file.close();
  }
}

export class TurnPageStore {
  private readonly root: string;
  private pending = Promise.resolve();

  constructor(bootstrap: Pick<IBootstrapService, 'cacheDir'>, private readonly budget = 1024 ** 3) {
    this.root = join(bootstrap.cacheDir, 'turn-pages');
  }

  serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.serialize(async () => {
      await directory(this.root);
      const session = join(this.root, key(sessionId));
      for (const path of blocks.keys()) if (path.startsWith(session)) forget(path);
      await rm(session, { recursive: true, force: true });
    });
  }

  async open(sessionId: string, agentId: string, debug: boolean): Promise<TurnPageFiles | undefined> {
    const session = join(this.root, key(sessionId));
    const agent = join(session, key(agentId));
    try {
      for (const path of [this.root, session, agent]) await directory(path);
      return new TurnPageFiles(agent, debug ? 'debug' : 'normal');
    } catch {
      return undefined;
    }
  }

  async trim(): Promise<void> {
    let total = 0;
    const files = [];
    for (const entry of await readdir(this.root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/^(normal|debug)(?:-[a-f0-9]{64}\.page|\.index)(?:\.[a-f0-9-]+\.tmp)?$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const info = await lstat(path);
      total += info.size;
      files.push({ path, size: info.size, used: info.mtimeMs });
    }
    for (const file of files.toSorted((a, b) => a.used - b.used)) {
      if (total <= this.budget) break;
      forget(file.path);
      await rm(file.path, { force: true });
      total -= file.size;
    }
  }
}

export class TurnPageFiles {
  constructor(private readonly dir: string, private readonly view: string) {}

  async index(version: string): Promise<string | null | undefined> {
    const text = await read(join(this.dir, `${this.view}.index`)).then(data => data.toString()).catch(() => undefined);
    if (text === undefined || text.slice(0, 64) !== digest(text.slice(64))) return undefined;
    return text.slice(64, 128) === digest(version) ? text.slice(128) : null;
  }

  async commit(version: string, body: string): Promise<void> {
    const payload = digest(version) + body;
    await publish(join(this.dir, `${this.view}.index`), digest(payload) + payload);
  }

  async slice(hash: string, start: number, end: number): Promise<string | undefined> {
    const path = join(this.dir, `${this.view}-${hash}.page`);
    const hit = blocks.get(path);
    if (hit) {
      blocks.delete(path);
      blocks.set(path, hit);
      return hit.toString('utf8', start, end);
    }
    const data = await this.readBlock(hash, true);
    if (!data) return;
    const size = data.buffer.byteLength;
    if (size <= limit) {
      forget(path);
      while (bytes + size > limit) forget(blocks.keys().next().value!);
      blocks.set(path, data);
      bytes += size;
    }
    return data.toString('utf8', start, end);
  }

  async hasBlock(hash: string): Promise<boolean> {
    return await this.readBlock(hash) !== undefined;
  }

  async block(hash: string): Promise<string | undefined> {
    return (await this.readBlock(hash))?.toString();
  }

  private async readBlock(hash: string, reuse = false): Promise<Buffer | undefined> {
    if (!/^[a-f0-9]{64}$/.test(hash)) return undefined;
    const data = await read(join(this.dir, `${this.view}-${hash}.page`), reuse).catch(() => undefined);
    return data && digest(data) === hash ? data : undefined;
  }

  async put(text: string): Promise<string> {
    const hash = digest(text);
    if (await this.readBlock(hash) === undefined) await publish(join(this.dir, `${this.view}-${hash}.page`), text);
    return hash;
  }
}
