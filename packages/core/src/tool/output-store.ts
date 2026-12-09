import { closeSync, constants, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import { appendFile, chmod, mkdir, open as openFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import type { ToolOutput, ToolOutputSnapshot, ToolOutputStore } from './types';

const RETAIN_BYTES = 1024 * 1024;
const DEFAULT_PREVIEW_BYTES = 32 * 1024;
const FILE_TAIL_POLL_MS = 100;
const FILE_TAIL_CHUNK_BYTES = 64 * 1024;

interface OutputStoreBody {
  readonly path?: string;
  open(): ToolOutput;
  releaseWriter(): void;
  prepareFile(): Promise<string | undefined>;
  onAppend(listener: (chunk: string, offset: number) => void): () => void;
  append(text: string): number | undefined;
  preview(maxPreviewBytes?: number): ToolOutputSnapshot;
  read(offset: number, maxBytes: number): Promise<string>;
  error(): string | undefined;
  flush(final?: boolean): Promise<void>;
}

export function memoryOutputStore(): ToolOutputStore {
  const logs = new Map<string, MemoryOutputBody>();
  return {
    open(taskId) {
      const body = logs.get(taskId) ?? new MemoryOutputBody();
      logs.set(taskId, body);
      return body.open();
    },
  };
}

class MemoryOutputBody implements OutputStoreBody {
  private totalBytes = 0;
  private retainedBytes = 0;
  private chunks: string[] = [];
  private failure: string | undefined;
  private writerHeld = false;
  private readonly appendListeners = new Set<(chunk: string, offset: number) => void>();

  open(): ToolOutput {
    const writer = !this.writerHeld;
    if (writer) this.writerHeld = true;
    return new OutputHandle(this, writer);
  }

  releaseWriter(): void {
    this.writerHeld = false;
  }

  prepareFile(): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }

  onAppend(listener: (chunk: string, offset: number) => void): () => void {
    this.appendListeners.add(listener);
    return () => {
      this.appendListeners.delete(listener);
    };
  }

  append(text: string): number | undefined {
    if (this.failure !== undefined) return undefined;
    const offset = this.totalBytes;
    if (text.length === 0) return offset;
    this.retain(text);
    for (const listener of this.appendListeners) listener(text, offset);
    return offset;
  }

  preview(maxPreviewBytes = DEFAULT_PREVIEW_BYTES): ToolOutputSnapshot {
    const limit = byteCount(maxPreviewBytes, DEFAULT_PREVIEW_BYTES);
    const available = Buffer.from(this.chunks.join(''));
    const take = Math.min(limit, available.length);
    const preview = available.subarray(available.length - take).toString('utf8');
    return {
      totalBytes: this.totalBytes,
      preview,
      truncated: this.totalBytes > Buffer.byteLength(preview),
      error: this.failure,
    };
  }

  async read(offset: number, maxBytes: number): Promise<string> {
    await this.flush();
    const start = byteCount(offset, 0);
    const length = byteCount(maxBytes, 0);
    if (length === 0 || start >= this.totalBytes) return '';
    const retainedStart = this.totalBytes - this.retainedBytes;
    const from = Math.max(start, retainedStart);
    const end = Math.min(start + length, this.totalBytes);
    if (from >= end) return '';
    const body = Buffer.from(this.chunks.join(''));
    return body.subarray(from - retainedStart, end - retainedStart).toString('utf8');
  }

  error(): string | undefined {
    return this.failure;
  }

  flush(): Promise<void> {
    if (this.failure !== undefined) return Promise.reject(new Error(this.failure));
    return Promise.resolve();
  }

  private retain(text: string): void {
    const bytes = Buffer.byteLength(text);
    this.totalBytes += bytes;
    if (bytes >= RETAIN_BYTES) {
      const retained = Buffer.from(text).subarray(bytes - RETAIN_BYTES).toString('utf8');
      this.chunks = [retained];
      this.retainedBytes = Buffer.byteLength(retained);
      return;
    }
    this.chunks.push(text);
    this.retainedBytes += bytes;
    while (this.retainedBytes > RETAIN_BYTES && this.chunks.length > 0) {
      const removed = this.chunks.shift();
      if (removed === undefined) break;
      this.retainedBytes -= Buffer.byteLength(removed);
    }
  }
}

export class FileBody implements OutputStoreBody {
  readonly path: string;
  private failure: string | undefined;
  private writerHeld = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly pending: Buffer[] = [];
  private pendingBytes = 0;
  private diskOffsetBeforePending: number | undefined;
  private readOffset = 0;
  private emittedOffset = 0;
  private readonly decoder = new StringDecoder('utf8');
  private readonly appendListeners = new Set<(chunk: string, offset: number) => void>();
  private watcher: FSWatcher | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private filePrepared = false;
  private drainChain: Promise<void> = Promise.resolve();

  constructor(path: string, private readonly directoryMode?: number) {
    this.path = path;
    try {
      const size = statSync(path).size;
      this.readOffset = size;
      this.emittedOffset = size;
    } catch (error) {
      if (!isMissingFile(error)) this.failure = errorMessage(error);
    }
  }

  open(): ToolOutput {
    const writer = !this.writerHeld;
    if (writer) this.writerHeld = true;
    this.syncWatching();
    return new OutputHandle(this, writer);
  }

  releaseWriter(): void {
    this.writerHeld = false;
    this.stopWatching();
  }

  async prepareFile(): Promise<string> {
    if (this.failure !== undefined) throw new Error(this.failure);
    await this.ensureDirectory();
    const handle = await openFile(
      this.path,
      constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND,
      0o600,
    );
    await handle.close();
    this.filePrepared = true;
    this.syncWatching();
    return this.path;
  }

  onAppend(listener: (chunk: string, offset: number) => void): () => void {
    this.appendListeners.add(listener);
    this.syncWatching();
    return () => {
      this.appendListeners.delete(listener);
      this.syncWatching();
    };
  }

  append(text: string): number | undefined {
    if (this.failure !== undefined) return undefined;
    if (text.length === 0) return Math.max(this.emittedOffset, this.currentSize());
    if (this.pending.length === 0) {
      this.diskOffsetBeforePending = this.safeDiskSize();
    }
    const diskOffset = (this.diskOffsetBeforePending ?? 0) + this.pendingBytes;
    const offset = Math.max(this.emittedOffset, diskOffset);
    const bytes = Buffer.from(text, 'utf8');
    this.pending.push(bytes);
    this.pendingBytes += bytes.length;
    this.readOffset = Math.max(this.readOffset, diskOffset + bytes.length);
    this.emittedOffset = offset + bytes.length;
    this.queue = this.queue.then(async () => {
      if (this.failure !== undefined) return;
      await this.persist(text);
      const finished = this.pending.shift();
      if (finished !== undefined) {
        this.pendingBytes -= finished.length;
        this.diskOffsetBeforePending = (this.diskOffsetBeforePending ?? 0) + finished.length;
      }
      if (this.pending.length === 0) {
        this.diskOffsetBeforePending = undefined;
      }
    }).catch((error: unknown) => {
      this.failure ??= errorMessage(error);
    });
    for (const listener of this.appendListeners) listener(text, offset);
    return offset;
  }

  tailOffsetFor(rawOffset: number, data: Uint8Array): number {
    if (this.emittedOffset === this.readOffset) return rawOffset;
    if (rawOffset === 0) return 0;
    if (data.byteLength === 0) {
      return rawOffset === this.readOffset ? this.emittedOffset : rawOffset;
    }
    if (rawOffset + data.byteLength !== this.readOffset) return rawOffset;
    let start = 0;
    while (start < data.byteLength && (data[start]! & 0xc0) === 0x80) start += 1;
    const decoded = new StringDecoder('utf8').write(
      Buffer.from(data.buffer, data.byteOffset + start, data.byteLength - start),
    );
    return Math.max(0, this.emittedOffset - Buffer.byteLength(decoded, 'utf8') - start);
  }

  preview(maxPreviewBytes = DEFAULT_PREVIEW_BYTES): ToolOutputSnapshot {
    const limit = Math.min(byteCount(maxPreviewBytes, DEFAULT_PREVIEW_BYTES), RETAIN_BYTES);
    const diskSize = this.pending.length > 0
      ? (this.diskOffsetBeforePending ?? 0)
      : this.safeDiskSize();
    const totalBytes = diskSize + this.pendingBytes;
    const take = Math.min(limit, totalBytes);
    let preview = '';
    if (take > 0) {
      const pendingTail = tailOfBuffers(this.pending, take);
      const needFromDisk = take - pendingTail.length;
      const diskTail = needFromDisk > 0
        ? readRangeSync(this.path, Math.max(0, diskSize - needFromDisk), needFromDisk)
        : Buffer.alloc(0);
      preview = (diskTail.length === 0
        ? pendingTail
        : pendingTail.length === 0
          ? diskTail
          : Buffer.concat([diskTail, pendingTail])
      ).toString('utf8');
    }
    return {
      totalBytes,
      preview,
      truncated: totalBytes > take || totalBytes > Buffer.byteLength(preview),
      path: this.path,
      error: this.failure,
    };
  }

  async read(offset: number, maxBytes: number): Promise<string> {
    await this.flush();
    const start = byteCount(offset, 0);
    const length = byteCount(maxBytes, 0);
    if (length === 0) return '';
    let file: Awaited<ReturnType<typeof openFile>> | undefined;
    try {
      file = await openFile(this.path, 'r');
      const { size } = await file.stat();
      if (start >= size) return '';
      const toRead = Math.min(length, size - start);
      const buffer = Buffer.alloc(toRead);
      const { bytesRead } = await file.read(buffer, 0, toRead, start);
      return buffer.subarray(0, bytesRead).toString('utf8');
    } catch (error) {
      if (isMissingFile(error)) return '';
      throw error;
    } finally {
      await file?.close();
    }
  }

  error(): string | undefined {
    return this.failure;
  }

  async flush(final = false): Promise<void> {
    await this.queue;
    if (this.failure !== undefined) throw new Error(this.failure);
    if (this.pending.length === 0 && this.appendListeners.size > 0) {
      await this.drainFile(final);
    }
  }

  private currentSize(): number {
    const diskSize = this.pending.length > 0
      ? (this.diskOffsetBeforePending ?? 0)
      : this.safeDiskSize();
    return diskSize + this.pendingBytes;
  }

  private safeDiskSize(): number {
    try {
      return statSync(this.path).size;
    } catch {
      return 0;
    }
  }

  private async ensureDirectory(): Promise<void> {
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: this.directoryMode });
    if (this.directoryMode !== undefined) {
      await chmod(directory, this.directoryMode);
      await chmod(dirname(directory), this.directoryMode);
    }
  }

  private async persist(text: string): Promise<void> {
    await this.ensureDirectory();
    await appendFile(this.path, text);
  }

  private syncWatching(): void {
    if (this.writerHeld && this.appendListeners.size > 0) {
      this.startWatching();
    } else {
      this.stopWatching();
    }
  }

  private startWatching(): void {
    if (this.watcher === undefined) this.tryAttachWatcher();
    if (!this.filePrepared || this.pollTimer !== undefined) return;
    this.pollTimer = setInterval(() => {
      if (this.watcher === undefined) this.tryAttachWatcher();
      void this.drainFile(false);
    }, FILE_TAIL_POLL_MS);
    this.pollTimer.unref?.();
  }

  private tryAttachWatcher(): void {
    if (this.watcher !== undefined) return;
    try {
      const watcher = watch(this.path, () => {
        void this.drainFile(false);
      });
      watcher.on('error', () => {
        this.closeWatcher();
      });
      watcher.unref?.();
      this.watcher = watcher;
    } catch {
    }
  }

  private closeWatcher(): void {
    const watcher = this.watcher;
    this.watcher = undefined;
    try {
      watcher?.close();
    } catch {
    }
  }

  private stopWatching(): void {
    this.closeWatcher();
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private drainFile(final: boolean): Promise<void> {
    const next = this.drainChain
      .then(() => this.drainFileOnce(final))
      .catch(() => {});
    this.drainChain = next;
    return next;
  }

  private async drainFileOnce(final: boolean): Promise<void> {
    if (this.pending.length > 0 || this.appendListeners.size === 0) return;
    let file: Awaited<ReturnType<typeof openFile>> | undefined;
    try {
      file = await openFile(this.path, 'r');
      const { size } = await file.stat();
      while (
        this.readOffset < size &&
        this.pending.length === 0 &&
        this.appendListeners.size > 0
      ) {
        const remaining = size - this.readOffset;
        const toRead = Math.min(remaining, FILE_TAIL_CHUNK_BYTES);
        const buffer = Buffer.alloc(toRead);
        const { bytesRead } = await file.read(buffer, 0, toRead, this.readOffset);
        if (bytesRead <= 0) break;
        this.readOffset += bytesRead;
        const text = this.decoder.write(buffer.subarray(0, bytesRead));
        if (text.length === 0) continue;
        const chunkOffset = this.emittedOffset;
        this.emittedOffset += Buffer.byteLength(text, 'utf8');
        for (const listener of this.appendListeners) {
          listener(text, chunkOffset);
        }
      }
      if (final && this.pending.length === 0 && this.appendListeners.size > 0) {
        const trailing = this.decoder.end();
        if (trailing.length > 0) {
          const chunkOffset = this.emittedOffset;
          this.emittedOffset += Buffer.byteLength(trailing, 'utf8');
          for (const listener of this.appendListeners) {
            listener(trailing, chunkOffset);
          }
        }
      }
    } catch (error) {
      if (!isMissingFile(error)) return;
    } finally {
      await file?.close();
    }
  }
}

class OutputHandle implements ToolOutput {
  private writer: boolean;
  private localError: string | undefined;
  private closing: Promise<void> | undefined;
  private readonly body: OutputStoreBody;

  constructor(body: OutputStoreBody, writer: boolean) {
    this.body = body;
    this.writer = writer;
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  get path(): string | undefined {
    return this.body.path;
  }

  prepareFile(): Promise<string | undefined> {
    if (this.closing !== undefined || !this.writer) return Promise.resolve(undefined);
    return this.body.prepareFile();
  }

  append(chunk: string): number | undefined {
    if (this.closing !== undefined) {
      this.localError ??= 'Tool output is closed';
      return undefined;
    }
    if (!this.writer) {
      this.localError ??= 'Tool output is already open for writing';
      return undefined;
    }
    return this.body.append(chunk);
  }

  onAppend(listener: (chunk: string, offset: number) => void): () => void {
    return this.body.onAppend(listener);
  }

  preview(maxBytes?: number): ToolOutputSnapshot {
    const snapshot = this.body.preview(maxBytes);
    return this.localError === undefined ? snapshot : { ...snapshot, error: this.localError };
  }

  read(offset: number, maxBytes: number): Promise<string> {
    return this.body.read(offset, maxBytes);
  }

  error(): string | undefined {
    return this.localError ?? this.body.error();
  }

  async flush(): Promise<void> {
    try {
      await this.body.flush();
    } catch (error) {
      this.localError ??= errorMessage(error);
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    const writer = this.writer;
    this.writer = false;
    this.closing = (async () => {
      try {
        await this.body.flush(true);
      } catch (error) {
        this.localError ??= errorMessage(error);
        throw error;
      } finally {
        if (writer) this.body.releaseWriter();
      }
    })();
    return this.closing;
  }
}

function tailOfBuffers(buffers: readonly Buffer[], maxBytes: number): Buffer {
  if (maxBytes <= 0 || buffers.length === 0) return Buffer.alloc(0);
  const selected: Buffer[] = [];
  let remaining = maxBytes;
  for (let index = buffers.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const chunk = buffers[index]!;
    if (chunk.length <= remaining) {
      selected.push(chunk);
      remaining -= chunk.length;
    } else {
      selected.push(chunk.subarray(chunk.length - remaining));
      remaining = 0;
    }
  }
  selected.reverse();
  return selected.length === 1 ? selected[0]! : Buffer.concat(selected);
}

function readRangeSync(path: string, start: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  let file: number | undefined;
  try {
    file = openSync(path, 'r');
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(file, buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

function byteCount(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
