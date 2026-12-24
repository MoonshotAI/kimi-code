import { close as closeFd, closeSync, constants, createReadStream, fstat as fstatFd, open as openFd, statSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, stat, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'pathe';

import { atomicWrite, atomicWriteStream, syncDir } from '#/utils/fs';
import { log } from '#/utils/log';

import type {
  Storage,
  StorageAppendOptions,
  StorageIoErrorMapper,
  StorageReadRange,
  StorageRevision,
  StorageWriteOptions,
} from '../storage';
import { toStorageIoError } from '../storage';

const TORN_READ_RETRIES = 3;
const TORN_READ_RETRY_DELAY_MS = 15;
const MAX_DURABLE_ENTRY_ANCHORS = 64;

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isEexist(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'EEXIST';
}

interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

interface DurableEntryAnchor extends FileIdentity {
  readonly fd: number;
}

function identityOf(stats: FileIdentity): FileIdentity | undefined {
  return stats.ino === 0n ? undefined : { dev: stats.dev, ino: stats.ino };
}

function sameFile(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function anchorableIdentity(fh: FileHandle): Promise<FileIdentity | undefined> {
  if (process.platform === 'win32') return undefined;
  return identityOf(await fh.stat({ bigint: true }));
}

async function openAppendTarget(filePath: string, mode: number | undefined): Promise<FileHandle> {
  for (;;) {
    try {
      return await open(filePath, 'ax', mode);
    } catch (error) {
      if (!isEexist(error)) throw error;
    }
    try {
      return await open(filePath, constants.O_WRONLY | constants.O_APPEND);
    } catch (error) {
      if (!isEnoent(error) || (await isSymbolicLink(filePath))) throw error;
    }
  }
}

async function isSymbolicLink(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isSymbolicLink();
  } catch (error) {
    if (isEnoent(error)) return false;
    throw error;
  }
}

function openAnchor(filePath: string, expected: FileIdentity): Promise<DurableEntryAnchor | undefined> {
  return new Promise((resolve) => {
    openFd(filePath, constants.O_WRONLY, (openError, fd) => {
      if (openError !== null) {
        if (!isEnoent(openError)) log.warn({ err: openError, path: filePath }, 'storage entry anchor open failed');
        resolve(undefined);
        return;
      }
      fstatFd(fd, { bigint: true }, (statError, stats) => {
        const identity = statError === null ? identityOf(stats) : undefined;
        if (identity === undefined || !sameFile(identity, expected)) {
          void closeAnchor(fd).then(() => resolve(undefined));
          return;
        }
        resolve({ fd, ...identity });
      });
    });
  });
}

function closeAnchor(fd: number): Promise<void> {
  return new Promise((resolve) => {
    closeFd(fd, (error) => {
      if (error !== null) log.warn({ err: error }, 'storage entry anchor close failed');
      resolve();
    });
  });
}

const abandonedAnchors = new FinalizationRegistry<Map<string, DurableEntryAnchor>>((anchors) => {
  for (const anchor of anchors.values()) {
    try {
      closeSync(anchor.fd);
    } catch (error) {
      log.warn({ err: error }, 'storage entry anchor close failed');
    }
  }
  anchors.clear();
});

export class FileStorageService implements Storage {
  private readonly durableEntries = new Map<string, DurableEntryAnchor>();

  constructor(
    private readonly baseDir: string,
    private readonly dirMode?: number,
    private readonly fileMode?: number,
    private readonly mapError: StorageIoErrorMapper = toStorageIoError,
  ) {
    abandonedAnchors.register(this, this.durableEntries);
  }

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
      await atomicWrite(filePath, data, undefined, this.fileMode, options.signal);
      await this.syncReplacedEntry(filePath);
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
      await this.syncReplacedEntry(filePath);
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

      const fh = await openAppendTarget(filePath, this.fileMode);
      try {
        if (data.byteLength > 0) {
          await fh.writeFile(data);
        }
        if (options.durable !== false) {
          await fh.sync();
        }
        await this.syncAppendedEntry(filePath, fh);
      } finally {
        await fh.close();
      }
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
      if (!isEnoent(error)) throw this.mapError(error, { path: filePath, op: 'delete' });
    }
    await this.releaseDurableEntry(filePath);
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
      const file = statSync(filePath, { bigint: true });
      return { size: Number(file.size), revision: `${file.dev}:${file.ino}:${file.mtimeNs}:${file.ctimeNs}` };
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

  async close(): Promise<void> {
    const anchors = [...this.durableEntries.values()];
    this.durableEntries.clear();
    await Promise.all(anchors.map((anchor) => closeAnchor(anchor.fd)));
  }

  dispose(): void {
    void this.close();
  }

  pathFor(scope: string, key: string): string {
    return join(this.baseDir, scope, key);
  }

  private scopePath(scope: string): string {
    return join(this.baseDir, scope);
  }

  private async syncReplacedEntry(filePath: string): Promise<void> {
    await this.releaseDurableEntry(filePath);
    await this.syncParentDir(filePath);
  }

  private async syncAppendedEntry(filePath: string, fh: FileHandle): Promise<void> {
    const identity = await anchorableIdentity(fh);
    const anchor = this.durableEntries.get(filePath);
    if (identity !== undefined && anchor !== undefined && sameFile(anchor, identity)) {
      this.durableEntries.delete(filePath);
      this.durableEntries.set(filePath, anchor);
      return;
    }
    if (!(await this.syncParentDir(filePath)) || identity === undefined) {
      await this.releaseDurableEntry(filePath);
      return;
    }
    await this.anchorDurableEntry(filePath, await openAnchor(filePath, identity));
  }

  private async syncParentDir(filePath: string): Promise<boolean> {
    try {
      await syncDir(dirname(filePath));
      return true;
    } catch (error) {
      if (isEnoent(error)) return false;
      throw error;
    }
  }

  private async anchorDurableEntry(filePath: string, anchor: DurableEntryAnchor | undefined): Promise<void> {
    const released: DurableEntryAnchor[] = [];
    const previous = this.durableEntries.get(filePath);
    if (previous !== undefined) {
      this.durableEntries.delete(filePath);
      released.push(previous);
    }
    if (anchor !== undefined) {
      const oldest = this.durableEntries.entries().next();
      if (this.durableEntries.size >= MAX_DURABLE_ENTRY_ANCHORS && oldest.done !== true) {
        const [oldestPath, oldestAnchor] = oldest.value;
        this.durableEntries.delete(oldestPath);
        released.push(oldestAnchor);
      }
      this.durableEntries.set(filePath, anchor);
    }
    await Promise.all(released.map((entry) => closeAnchor(entry.fd)));
  }

  private releaseDurableEntry(filePath: string): Promise<void> {
    return this.anchorDurableEntry(filePath, undefined);
  }
}
