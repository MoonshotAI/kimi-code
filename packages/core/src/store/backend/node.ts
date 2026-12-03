import { createReadStream, statSync } from 'node:fs';
import { mkdir, open, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'pathe';

import { atomicWrite, atomicWriteStream, syncDir } from '#/utils/fs';

import type {
  Storage,
  StorageAppendOptions,
  StorageIoErrorMapper,
  StorageReadRange,
  StorageWriteOptions,
} from '../storage';
import { toStorageIoError } from '../storage';

const TORN_READ_RETRIES = 3;
const TORN_READ_RETRY_DELAY_MS = 15;

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function withinRoot(root: string, key: string): string | undefined {
  const filePath = resolve(root, key);
  const rel = relative(root, filePath);
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return undefined;
  return filePath;
}

export class FileStorageService implements Storage {
  private readonly syncedDirs = new Set<string>();

  constructor(
    private readonly baseDir: string,
    private readonly dirMode?: number,
    private readonly fileMode?: number,
    private readonly mapError: StorageIoErrorMapper = toStorageIoError,
  ) {}

  async read(scope: string, key: string): Promise<Uint8Array | undefined> {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return undefined;
    for (let attempt = 0; ; attempt += 1) {
      let bytes: Uint8Array;
      try {
        bytes = await readFile(filePath);
      } catch (error) {
        if (isEnoent(error)) return undefined;
        throw this.mapError(error, { path: filePath, op: 'read' });
      }
      if (attempt >= TORN_READ_RETRIES) return bytes;
      let size: number | undefined;
      try {
        size = (await stat(filePath)).size;
      } catch {
        size = undefined;
      }
      if (size === undefined || size === bytes.length) return bytes;
      await new Promise((resolve) => setTimeout(resolve, TORN_READ_RETRY_DELAY_MS));
    }
  }

  async *readStream(
    scope: string,
    key: string,
    range?: StorageReadRange,
  ): AsyncIterable<Uint8Array> {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return;
    const stream = createReadStream(
      filePath,
      range === undefined ? undefined : { start: range.start, end: range.end },
    );
    try {
      for await (const chunk of stream) {
        yield chunk as Uint8Array;
      }
    } catch (error) {
      if (isEnoent(error)) return;
      throw this.mapError(error, { path: filePath, op: 'read' });
    }
  }

  async write(
    scope: string,
    key: string,
    data: Uint8Array,
    options: StorageWriteOptions = {},
  ): Promise<void> {
    const filePath = this.requirePathFor(scope, key);
    try {
      await mkdir(dirname(filePath), { recursive: true, mode: this.dirMode });
      await atomicWrite(filePath, data, undefined, this.fileMode, options.signal);
      await this.syncDirOnce(dirname(filePath));
    } catch (error) {
      options.signal?.throwIfAborted();
      throw this.mapError(error, { path: filePath, op: 'write' });
    }
  }

  async writeStream(
    scope: string,
    key: string,
    source: AsyncIterable<Uint8Array>,
    options: StorageWriteOptions = {},
  ): Promise<void> {
    const filePath = this.requirePathFor(scope, key);
    try {
      await mkdir(dirname(filePath), { recursive: true, mode: this.dirMode });
      await atomicWriteStream(filePath, source, this.fileMode, options.signal);
      await this.syncDirOnce(dirname(filePath));
    } catch (error) {
      options.signal?.throwIfAborted();
      throw this.mapError(error, { path: filePath, op: 'write' });
    }
  }

  async append(
    scope: string,
    key: string,
    data: Uint8Array,
    options: StorageAppendOptions = {},
  ): Promise<void> {
    const filePath = this.requirePathFor(scope, key);
    const dir = dirname(filePath);
    try {
      await mkdir(dir, { recursive: true, mode: this.dirMode });

      const fh = await open(filePath, 'a', this.fileMode);
      try {
        if (data.byteLength > 0) {
          await fh.writeFile(data);
        }
        if (options.durable !== false) {
          await fh.sync();
        }
      } finally {
        await fh.close();
      }
      await this.syncDirOnce(dir);
    } catch (error) {
      throw this.mapError(error, { path: filePath, op: 'append' });
    }
  }

  async list(scope: string, prefix?: string): Promise<readonly string[]> {
    const scopeDir = this.scopePath(scope);
    if (scopeDir === undefined) return [];
    let entries: readonly string[];
    try {
      entries = await readdir(scopeDir);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw this.mapError(error, { path: scopeDir, op: 'list' });
    }
    return prefix === undefined ? entries : entries.filter((entry) => entry.startsWith(prefix));
  }

  async delete(scope: string, key: string): Promise<void> {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return;
    try {
      await unlink(filePath);
    } catch (error) {
      if (isEnoent(error)) return;
      throw this.mapError(error, { path: filePath, op: 'delete' });
    }
  }

  async size(scope: string, key: string): Promise<number | undefined> {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return undefined;
    try {
      return (await stat(filePath)).size;
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  sizeSync(scope: string, key: string): number | undefined {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return undefined;
    try {
      return statSync(filePath).size;
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  async mtime(scope: string, key: string): Promise<number | undefined> {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) return undefined;
    try {
      return (await stat(filePath)).mtimeMs;
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  async flush(): Promise<void> {
  }

  async close(): Promise<void> {}

  pathFor(scope: string, key: string): string | undefined {
    const root = this.scopePath(scope);
    return root === undefined ? undefined : withinRoot(root, key);
  }

  private requirePathFor(scope: string, key: string): string {
    const filePath = this.pathFor(scope, key);
    if (filePath === undefined) throw new Error(`storage key escapes scope: ${scope}/${key}`);
    return filePath;
  }

  private scopePath(scope: string): string | undefined {
    return withinRoot(resolve(this.baseDir), scope);
  }

  private async syncDirOnce(dir: string): Promise<void> {
    if (this.syncedDirs.has(dir)) return;
    try {
      await syncDir(dir);
      this.syncedDirs.add(dir);
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  }
}
