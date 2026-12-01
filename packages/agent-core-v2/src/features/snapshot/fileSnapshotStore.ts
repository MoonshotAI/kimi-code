import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';

import { dirname, join } from 'pathe';

import {
  SNAPSHOT_RECORD_VERSION,
  isSnapshotAgentMark,
  isSnapshotRecord,
  type ISnapshotStore,
  type SnapshotAgentMark,
  type SnapshotAgentMarkInput,
  type SnapshotPruneOptions,
  type SnapshotPruneResult,
  type SnapshotRecord,
  type SnapshotRecordInput,
} from './snapshot';

const LOCK_RETRY_MS = 2;
const LOCK_TIMEOUT_MS = 30_000;
const LOCK_STALE_MS = 30_000;
const LOCK_HEARTBEAT_MS = 10_000;
const UNLINK_BATCH = 64;

interface RootLockQueue {
  tail: Promise<void>;
  holders: number;
  open: Promise<() => Promise<void>> | undefined;
}

const localStoreLocks = new Map<string, RootLockQueue>();

function sha256Hex(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

async function readLockToken(path: string): Promise<string | undefined> {
  try {
    return await Bun.file(path).text();
  } catch {
    return;
  }
}

function normalizedPath(path: string): string {
  const slashed = path.replaceAll('\\', '/');
  return /^[a-zA-Z]:\//.test(slashed) ? slashed.toLowerCase() : slashed;
}

export function snapshotPathKey(path: string): string {
  return sha256Hex(normalizedPath(path));
}

export function snapshotContentHash(bytes: Uint8Array | string): string {
  return sha256Hex(bytes);
}

export class FileSnapshotStore implements ISnapshotStore {
  declare readonly _serviceBrand: undefined;

  private readonly objectsDir: string;
  private readonly pathsDir: string;
  private readonly agentsDir: string;
  private readonly ensuredDirs = new Set<string>();
  private readonly newestIds = new Map<string, string | undefined>();
  private rootReady: Promise<void> | undefined;

  constructor(private readonly root: string) {
    this.objectsDir = join(root, 'objects');
    this.pathsDir = join(root, 'paths');
    this.agentsDir = join(root, 'agents');
  }

  async record(input: SnapshotRecordInput): Promise<SnapshotRecord> {
    const queue = this.lockQueue();
    const previous = queue.tail;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    queue.tail = previous.then(() => current);
    queue.holders += 1;
    await previous;
    let record: SnapshotRecord;
    let dir: string;
    let hash: string;
    let id: string;
    let joined = false;
    try {
      try {
        await this.joinFileLock(queue);
        joined = true;
        dir = this.pathDir(input.path);
        await this.ensureDir(dir);
        const previousId = this.newestIds.has(dir)
          ? this.newestIds.get(dir)
          : await this.newestId(dir);
        hash = input.bytes === undefined ? '' : sha256Hex(input.bytes);
        id = `${String(input.at.getTime()).padStart(13, '0')}-${randomUUID().slice(0, 8)}`;
        record = {
          version: SNAPSHOT_RECORD_VERSION,
          id,
          path: input.path,
          hash,
          size: input.size,
          at: input.at.toISOString(),
          tool: input.tool,
          mode: input.mode,
          ...(input.mtimeMs === undefined ? {} : { mtimeMs: input.mtimeMs }),
          ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
          ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
          ...(previousId === undefined ? {} : { previousId }),
          ...(input.skipped === undefined ? {} : { skipped: input.skipped }),
        };
        this.newestIds.set(dir, id);
      } finally {
        release();
      }
      await Promise.all([
        input.bytes !== undefined && hash !== '' ? this.writeObject(hash, input.bytes) : undefined,
        this.writeNew(join(dir, `${id}.json`), `${JSON.stringify(record)}\n`),
      ]);
      return record;
    } finally {
      if (joined) await this.leaveFileLock(queue);
      else this.dropHolder(queue);
    }
  }

  remove(path: string, id: string): Promise<boolean> {
    this.newestIds.delete(this.pathDir(path));
    return this.unlinkSafe(join(this.pathDir(path), `${id}.json`));
  }

  async complete(
    path: string,
    id: string,
    after: { readonly hash: string; readonly size: number },
  ): Promise<boolean> {
    const file = join(this.pathDir(path), `${id}.json`);
    const parsed = await this.readJson(file);
    if (!isSnapshotRecord(parsed)) return false;
    const next: SnapshotRecord = {
      ...parsed,
      afterHash: after.hash,
      afterSize: after.size,
    };
    await this.writeAtomic(file, `${JSON.stringify(next)}\n`);
    return true;
  }

  async list(path: string): Promise<readonly SnapshotRecord[]> {
    const dir = this.pathDir(path);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
    const jsonNames = names.filter((name) => name.endsWith('.json'));
    const parsed = await Promise.all(jsonNames.map((name) => this.readJson(join(dir, name))));
    const records: SnapshotRecord[] = [];
    for (const value of parsed) {
      if (isSnapshotRecord(value)) records.push(value);
    }
    return records.toSorted((left, right) => right.id.localeCompare(left.id));
  }

  async content(hash: string): Promise<Uint8Array | undefined> {
    if (hash === '') return undefined;
    const file = Bun.file(this.objectPath(hash));
    if (!(await file.exists())) return undefined;
    const bytes = new Uint8Array(await file.arrayBuffer());
    return sha256Hex(bytes) === hash ? bytes : undefined;
  }

  async markAgent(input: SnapshotAgentMarkInput): Promise<void> {
    await this.withLock(async () => {
      const dir = join(this.agentsDir, encodeSegment(input.sessionId));
      await this.ensureDir(dir);
      const mark: SnapshotAgentMark = {
        version: SNAPSHOT_RECORD_VERSION,
        agentId: input.agentId,
        sessionId: input.sessionId,
        at: input.at.toISOString(),
        cwd: input.cwd,
        ...(input.parentAgentId === undefined ? {} : { parentAgentId: input.parentAgentId }),
        ...(input.profileName === undefined ? {} : { profileName: input.profileName }),
        ...(input.swarmIndex === undefined ? {} : { swarmIndex: input.swarmIndex }),
      };
      await this.writeAtomic(
        join(dir, `${encodeSegment(input.agentId)}.json`),
        `${JSON.stringify(mark)}\n`,
      );
    });
  }

  async agents(sessionId: string): Promise<readonly SnapshotAgentMark[]> {
    const dir = join(this.agentsDir, encodeSegment(sessionId));
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
    const marks: SnapshotAgentMark[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const parsed = await this.readJson(join(dir, name));
      if (isSnapshotAgentMark(parsed)) marks.push(parsed);
    }
    return marks.toSorted((left, right) => left.at.localeCompare(right.at));
  }

  async prune(options: SnapshotPruneOptions): Promise<SnapshotPruneResult> {
    const result = await this.withLock(async () => {
      const startedAt = options.now.getTime();
      const sweepStartedAt = Date.now();
      const oldestKept = startedAt - options.maxAgeMs;
      const referenced = new Set<string>();
      let recordsRemoved = 0;
      const head = Math.max(1, options.maxPerPath);
      for (const dir of await this.pathDirs()) {
        const names = (await this.readdirSafe(dir))
          .filter((name) => name.endsWith('.json'))
          .toSorted()
          .toReversed();
        const parsedHead = await Promise.all(
          names.slice(0, head).map((name) => this.readJson(join(dir, name))),
        );
        const doomed: string[] = [];
        let keptBytes = 0;
        for (const [index, name] of names.entries()) {
          if (index >= head) {
            doomed.push(name);
            continue;
          }
          const parsed = parsedHead[index];
          if (!isSnapshotRecord(parsed)) {
            if (index > 0) doomed.push(name);
            continue;
          }
          const expired = Date.parse(parsed.at) < oldestKept;
          const overBudget = index > 0 && keptBytes + parsed.size > options.maxBytesPerPath;
          if (index >= options.maxPerPath || (expired && index > 0) || overBudget) {
            doomed.push(name);
            continue;
          }
          keptBytes += parsed.size;
          if (parsed.hash !== '') referenced.add(parsed.hash);
        }
        recordsRemoved += await this.unlinkBatch(doomed.map((name) => join(dir, name)));
      }
      let objectsRemoved = 0;
      for (const dir of await this.objectDirs()) {
        const names = await this.readdirSafe(dir);
        const ages = await Promise.all(
          names.map((name) =>
            stat(join(dir, name)).then(
              (info) => info.mtimeMs,
              (error: unknown) => {
                if (errorCode(error) !== 'ENOENT') throw error;
                return void 0;
              },
            ),
          ),
        );
        const doomed: string[] = [];
        for (const [index, name] of names.entries()) {
          if (referenced.has(name)) continue;
          const mtimeMs = ages[index];
          if (mtimeMs === undefined) continue;
          if (sweepStartedAt - mtimeMs < options.minObjectAgeMs) continue;
          doomed.push(name);
        }
        objectsRemoved += await this.unlinkBatch(doomed.map((name) => join(dir, name)));
      }
      let agentMarksRemoved = 0;
      for (const bucket of await this.readdirSafe(this.agentsDir)) {
        const dir = join(this.agentsDir, bucket);
        const names = (await this.readdirSafe(dir)).filter((name) => name.endsWith('.json'));
        const parsedAll = await Promise.all(names.map((name) => this.readJson(join(dir, name))));
        const doomed: string[] = [];
        for (const [index, name] of names.entries()) {
          const parsed = parsedAll[index];
          if (isSnapshotAgentMark(parsed) && Date.parse(parsed.at) >= oldestKept) continue;
          doomed.push(name);
        }
        agentMarksRemoved += await this.unlinkBatch(doomed.map((name) => join(dir, name)));
      }
      return { recordsRemoved, objectsRemoved, agentMarksRemoved };
    });
    this.newestIds.clear();
    return result;
  }

  private async pathDirs(): Promise<string[]> {
    const dirs: string[] = [];
    for (const bucket of await this.readdirSafe(this.pathsDir)) {
      for (const key of await this.readdirSafe(join(this.pathsDir, bucket))) {
        dirs.push(join(this.pathsDir, bucket, key));
      }
    }
    return dirs;
  }

  private async objectDirs(): Promise<string[]> {
    return (await this.readdirSafe(this.objectsDir)).map((bucket) => join(this.objectsDir, bucket));
  }

  private async readdirSafe(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
  }

  private async unlinkBatch(paths: readonly string[]): Promise<number> {
    let removed = 0;
    for (let index = 0; index < paths.length; index += UNLINK_BATCH) {
      const chunk = paths.slice(index, index + UNLINK_BATCH);
      const results = await Promise.all(chunk.map((path) => this.unlinkSafe(path)));
      for (const ok of results) {
        if (ok) removed += 1;
      }
    }
    return removed;
  }

  private async unlinkSafe(path: string): Promise<boolean> {
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return false;
      throw error;
    }
  }

  private pathDir(path: string): string {
    const key = snapshotPathKey(path);
    return join(this.pathsDir, key.slice(0, 2), key);
  }

  private objectPath(hash: string): string {
    return join(this.objectsDir, hash.slice(0, 2), hash);
  }

  private async ensureDir(dir: string): Promise<void> {
    if (this.ensuredDirs.has(dir)) return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    this.ensuredDirs.add(dir);
  }

  private async writeObject(hash: string, bytes: Uint8Array): Promise<void> {
    const target = this.objectPath(hash);
    await this.ensureDir(dirname(target));
    try {
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') {
        const dir = dirname(target);
        this.ensuredDirs.delete(dir);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        this.ensuredDirs.add(dir);
        await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
        return;
      }
      if (code !== 'EEXIST' && code !== 'EPERM') throw error;
    }
    if ((await this.content(hash)) !== undefined) return;
    await this.unlinkSafe(target);
    const temp = `${target}.${randomUUID()}.tmp`;
    let renamed = false;
    try {
      await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await rename(temp, target);
        renamed = true;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
    } finally {
      if (!renamed) await rm(temp, { force: true }).catch(() => null);
    }
  }

  private async newestId(dir: string): Promise<string | undefined> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
    let newest: string | undefined;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      if (newest === undefined || id > newest) newest = id;
    }
    return newest;
  }

  private async readJson(path: string): Promise<unknown> {
    try {
      return JSON.parse(await Bun.file(path).text()) as unknown;
    } catch {
      return undefined;
    }
  }

  private async withLock<T>(run: () => Promise<T>): Promise<T> {
    const queue = this.lockQueue();
    const previous = queue.tail;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    queue.tail = previous.then(() => current);
    queue.holders += 1;
    await previous;
    try {
      await this.joinFileLock(queue);
      return await run();
    } finally {
      release();
      await this.leaveFileLock(queue);
    }
  }

  private lockQueue(): RootLockQueue {
    let queue = localStoreLocks.get(this.root);
    if (queue === undefined) {
      queue = { tail: Promise.resolve(), holders: 0, open: undefined };
      localStoreLocks.set(this.root, queue);
    }
    return queue;
  }

  private async joinFileLock(queue: RootLockQueue): Promise<void> {
    if (queue.open === undefined) {
      const opening = this.openFileLock();
      queue.open = opening;
      this.newestIds.clear();
      opening.catch(() => {
        if (queue.open === opening) queue.open = undefined;
      });
    }
    await queue.open;
  }

  private dropHolder(queue: RootLockQueue): void {
    queue.holders -= 1;
    if (queue.holders === 0 && localStoreLocks.get(this.root) === queue) {
      localStoreLocks.delete(this.root);
    }
  }

  private async leaveFileLock(queue: RootLockQueue): Promise<void> {
    if (queue.holders > 1) {
      this.dropHolder(queue);
      return;
    }
    const close = await queue.open;
    queue.open = undefined;
    this.dropHolder(queue);
    await close?.();
  }

  private async openFileLock(): Promise<() => Promise<void>> {
    this.rootReady ??= mkdir(this.root, { recursive: true, mode: 0o700 }).then(() => void 0);
    await this.rootReady;
    const path = join(this.root, '.lock');
    const token = randomUUID();
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        await writeFile(path, token, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        break;
      } catch (error) {
        const code = errorCode(error);
        if (code !== 'EEXIST' && code !== 'EPERM') throw error;
        if (code === 'EPERM' && !(await Bun.file(path).exists())) throw error;
        const observed = await readLockToken(path);
        const age = await stat(path)
          .then((info) => Date.now() - info.mtimeMs)
          .catch(() => 0);
        if (age > LOCK_STALE_MS) {
          const current = await readLockToken(path);
          if (observed !== undefined && current === observed) {
            await rm(path, { force: true });
            continue;
          }
        }
        if (Date.now() > deadline)
          throw new Error(`Timed out waiting for the snapshot lock: ${path}`);
        await Bun.sleep(LOCK_RETRY_MS);
      }
    }
    const heartbeat = setInterval(() => {
      const at = new Date();
      void utimes(path, at, at).catch(() => undefined);
    }, LOCK_HEARTBEAT_MS);
    heartbeat.unref();
    return async () => {
      clearInterval(heartbeat);
      const owner = await Bun.file(path)
        .text()
        .catch(() => undefined);
      if (owner === token) await rm(path, { force: true });
    };
  }

  private async writeNew(path: string, data: string): Promise<void> {
    try {
      await writeFile(path, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      return;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') {
        const dir = dirname(path);
        this.ensuredDirs.delete(dir);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        this.ensuredDirs.add(dir);
        await writeFile(path, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return;
      }
      if (code !== 'EEXIST') throw error;
    }
    await this.writeAtomic(path, data);
  }

  private async writeAtomic(path: string, data: string): Promise<void> {
    const temp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await writeFile(temp, data, { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      const dir = dirname(path);
      this.ensuredDirs.delete(dir);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      this.ensuredDirs.add(dir);
      await writeFile(temp, data, { encoding: 'utf8', mode: 0o600 });
    }
    await rename(temp, path);
  }
}

export function encodeSegment(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9._-]/g, '_');
}
