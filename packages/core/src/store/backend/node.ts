import { createReadStream, fstatSync, fsync, statSync, type BigIntStats } from 'node:fs';
import { promisify } from 'node:util';
import { mkdir, open, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'pathe';

import { atomicWrite, atomicWriteStream, syncDir } from '#/utils/fs';

import type {
  Storage,
  StorageAppendOptions,
  StorageIoErrorMapper,
  StorageReadRange,
  StorageRevision,
  StorageWriteOptions,
} from '../storage';
import { toStorageIoError } from '../storage';
import { sameRevision, TrackedAppend, TrackedRewrite } from '../write-receipt';

const syncFd = promisify(fsync);

function revision(file: BigIntStats): StorageRevision {
  return { size: Number(file.size), revision: `${file.dev}:${file.ino}:${file.mtimeNs}:${file.ctimeNs}` };
}

function snapshot(target: number | string): BigIntStats | undefined {
  try {
    return typeof target === 'number' ? fstatSync(target, { bigint: true }) : statSync(target, { bigint: true });
  } catch {
    return undefined;
  }
}

const TORN_READ_RETRIES = 3;
const TORN_READ_RETRY_DELAY_MS = 15;

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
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
    const filePath = this.pathFor(scope, key);
    try {
      await mkdir(dirname(filePath), { recursive: true, mode: this.dirMode });
      const receipt = options instanceof TrackedRewrite ? options : undefined;
      let temp: BigIntStats | undefined;
      const capture = async (fd: number) => {
        const written = snapshot(fd);
        await syncFd(fd);
        if (!written || !receipt) return;
        receipt.after = revision(written);
        const synced = snapshot(fd);
        if (synced && sameRevision(receipt.after, revision(synced))) temp = written;
      };
      await atomicWrite(filePath, data, receipt && capture, this.fileMode, options.signal);
      if (receipt && temp) {
        const file = snapshot(filePath);
        if (file?.dev === temp.dev && file.ino === temp.ino && file.mtimeNs === temp.mtimeNs && file.size === temp.size) {
          receipt.after = revision(file);
        }
      }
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
    const filePath = this.pathFor(scope, key);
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
    const filePath = this.pathFor(scope, key);
    const dir = dirname(filePath);
    try {
      await mkdir(dir, { recursive: true, mode: this.dirMode });

      const fh = await open(filePath, 'a', this.fileMode);
      try {
        if (options instanceof TrackedAppend) {
          const before = snapshot(fh.fd);
          if (before) options.before = revision(before);
        }
        try {
          if (data.byteLength > 0) await fh.writeFile(data);
        } finally {
          if (options instanceof TrackedAppend) {
            const written = snapshot(fh.fd);
            if (written) options.after = revision(written);
          }
        }
        if (options.durable !== false) await fh.sync();
      } finally {
        await fh.close();
      }
      await this.syncDirOnce(dir);
    } catch (error) {
      throw this.mapError(error, { path: filePath, op: 'append' });
    }
  }

  async list(scope: string, prefix?: string): Promise<readonly string[]> {
    let entries: readonly string[];
    try {
      entries = await readdir(this.scopePath(scope));
    } catch (error) {
      if (isEnoent(error)) return [];
      throw this.mapError(error, { path: this.scopePath(scope), op: 'list' });
    }
    return prefix === undefined ? entries : entries.filter((entry) => entry.startsWith(prefix));
  }

  async delete(scope: string, key: string): Promise<void> {
    const filePath = this.pathFor(scope, key);
    try {
      await unlink(filePath);
    } catch (error) {
      if (isEnoent(error)) return;
      throw this.mapError(error, { path: filePath, op: 'delete' });
    }
  }

  async size(scope: string, key: string): Promise<number | undefined> {
    const filePath = this.pathFor(scope, key);
    try {
      return (await stat(filePath)).size;
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  sizeSync(scope: string, key: string): number | undefined {
    const filePath = this.pathFor(scope, key);
    try {
      return statSync(filePath).size;
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  revisionSync(scope: string, key: string): StorageRevision | undefined {
    const filePath = this.pathFor(scope, key);
    try {
      return revision(statSync(filePath, { bigint: true }));
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw this.mapError(error, { path: filePath, op: 'stat' });
    }
  }

  async mtime(scope: string, key: string): Promise<number | undefined> {
    const filePath = this.pathFor(scope, key);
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

  pathFor(scope: string, key: string): string {
    return join(this.baseDir, scope, key);
  }

  private scopePath(scope: string): string {
    return join(this.baseDir, scope);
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
