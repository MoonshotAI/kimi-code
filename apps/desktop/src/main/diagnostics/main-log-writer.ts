import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, statSync } from 'node:fs';
import { mkdir, open, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MAIN_LOG_PENDING_MAX = 1000;
const RETRY_INITIAL_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 30_000;

interface MainLogWriterOptions {
  readonly path: string;
  readonly maxBytes: number;
  readonly rotatedFiles: number;
  readonly append?: (path: string, body: string, onAppended: () => void) => Promise<void>;
  readonly onSettled?: (written: boolean) => void;
  readonly retryInitialDelayMs?: number;
}

interface ActiveBatch {
  readonly lines: readonly string[];
  readonly records: readonly string[];
  readonly baseBytes: number;
  readonly bytes: number;
  readonly droppedCount: number;
  appended: boolean;
}

async function appendDurably(path: string, body: string, onAppended: () => void): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, 'a');
  try {
    await handle.appendFile(body, 'utf-8');
    onAppended();
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function syncFile(path: string): void {
  const handle = openSync(path, 'r');
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

async function renameIfPresent(source: string, target: string): Promise<void> {
  try {
    await rename(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export class MainLogWriter {
  private readonly append: (path: string, body: string, onAppended: () => void) => Promise<void>;
  private pending: string[] = [];
  private active: ActiveBatch | null = null;
  private dropped = 0;
  private writeFailed = false;
  private retryDelayMs: number;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private drainPromise: Promise<boolean> | null = null;

  constructor(
    private readonly options: MainLogWriterOptions,
  ) {
    this.append = options.append ?? appendDurably;
    this.retryDelayMs = options.retryInitialDelayMs ?? RETRY_INITIAL_DELAY_MS;
  }

  enqueue(line: string): void {
    const activeCount = this.active?.records.length ?? 0;
    let accepted = true;
    if (activeCount + this.pending.length >= MAIN_LOG_PENDING_MAX) {
      this.dropped += 1;
      if (this.pending.length > 0) this.pending.shift();
      else accepted = false;
    }
    if (accepted) this.pending.push(line);
    if (!this.writeFailed) this.options.onSettled?.(true);
    void this.startDrain();
  }

  flush(): Promise<boolean> {
    this.clearRetry();
    return this.startDrain();
  }

  flushSync(): void {
    this.clearRetry();
    try {
      let lines: string[];
      if (this.active === null) {
        lines = [
          ...(this.dropped > 0 ? [this.droppedLine(this.dropped)] : []),
          ...this.pending,
        ];
      } else {
        const newDrops = Math.max(0, this.dropped - this.active.droppedCount);
        let activeAlreadyWritten = false;
        if (this.active.appended) {
          try {
            syncFile(this.options.path);
            activeAlreadyWritten = true;
          } catch {}
        }
        lines = [
          ...(activeAlreadyWritten ? [] : this.active.lines),
          ...(newDrops > 0 ? [this.droppedLine(newDrops)] : []),
          ...this.pending,
        ];
      }
      if (lines.length === 0) return;
      mkdirSync(dirname(this.options.path), { recursive: true });
      let currentBytes = this.fileSizeSync();
      for (const line of lines) {
        const bytes = Buffer.byteLength(line, 'utf-8');
        if (
          currentBytes > 0 &&
          currentBytes + bytes > this.options.maxBytes &&
          this.tryRotateSync()
        ) {
          currentBytes = 0;
        }
        appendFileSync(this.options.path, line);
        currentBytes += bytes;
        if (currentBytes >= this.options.maxBytes && this.tryRotateSync()) currentBytes = 0;
      }
      this.pending = [];
      this.active = null;
      this.dropped = 0;
    } catch {}
  }

  private startDrain(): Promise<boolean> {
    if (this.drainPromise !== null) return this.drainPromise;
    if (this.retryTimer !== null) return Promise.resolve(false);
    if (this.pending.length === 0 && this.dropped === 0) return Promise.resolve(true);
    const tracked = this.drain().finally(() => {
      this.drainPromise = null;
    });
    this.drainPromise = tracked;
    return tracked;
  }

  private async drain(): Promise<boolean> {
    try {
      while (this.pending.length > 0 || this.dropped > 0) {
        let currentBytes = await fileSize(this.options.path);
        if (currentBytes >= this.options.maxBytes) {
          await this.rotate();
          currentBytes = 0;
        }
        const batch = await this.nextBatch(currentBytes);
        this.active = batch;
        await this.append(this.options.path, batch.lines.join(''), () => {
          if (this.active === batch) batch.appended = true;
        });
        this.dropped = Math.max(0, this.dropped - batch.droppedCount);
        this.active = null;
        currentBytes = batch.baseBytes + batch.bytes;
        if (currentBytes >= this.options.maxBytes) await this.rotate();
      }
      this.writeFailed = false;
      this.retryDelayMs = this.options.retryInitialDelayMs ?? RETRY_INITIAL_DELAY_MS;
      this.options.onSettled?.(true);
      return true;
    } catch {
      const failed = this.active;
      this.active = null;
      if (failed !== null) {
        if (failed.appended) this.dropped = Math.max(0, this.dropped - failed.droppedCount);
        else this.pending = [...failed.records, ...this.pending];
      }
      this.writeFailed = true;
      this.options.onSettled?.(false);
      this.scheduleRetry();
      return false;
    }
  }

  private clearRetry(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null || (this.pending.length === 0 && this.dropped === 0)) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, RETRY_MAX_DELAY_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.startDrain();
    }, delay);
    this.retryTimer.unref?.();
  }

  private async nextBatch(currentBytes: number): Promise<ActiveBatch> {
    const droppedCount = this.dropped;
    const marker = droppedCount > 0 ? this.droppedLine(droppedCount) : null;
    let bytes = marker === null ? 0 : Buffer.byteLength(marker, 'utf-8');
    let pendingCount = 0;
    while (pendingCount < this.pending.length) {
      const line = this.pending[pendingCount]!;
      const lineBytes = Buffer.byteLength(line, 'utf-8');
      if ((marker !== null || pendingCount > 0) && currentBytes + bytes + lineBytes > this.options.maxBytes) break;
      if (marker === null && pendingCount === 0 && currentBytes > 0 && currentBytes + lineBytes > this.options.maxBytes) {
        await this.rotate();
        currentBytes = 0;
      }
      bytes += lineBytes;
      pendingCount += 1;
      if (currentBytes + bytes >= this.options.maxBytes) break;
    }
    const records = this.pending.splice(0, pendingCount);
    return {
      lines: marker === null ? records : [marker, ...records],
      records,
      baseBytes: currentBytes,
      bytes,
      droppedCount,
      appended: false,
    };
  }

  private droppedLine(count: number): string {
    return `... dropped ${count} entries ...\n`;
  }

  private async rotate(): Promise<void> {
    for (let index = this.options.rotatedFiles - 1; index >= 1; index -= 1) {
      await renameIfPresent(`${this.options.path}.${index}`, `${this.options.path}.${index + 1}`);
    }
    await renameIfPresent(this.options.path, `${this.options.path}.1`);
  }

  private fileSizeSync(): number {
    try {
      return statSync(this.options.path).size;
    } catch {
      return 0;
    }
  }

  private tryRotateSync(): boolean {
    try {
      this.rotateSync();
      return true;
    } catch {
      return false;
    }
  }

  private rotateSync(): void {
    for (let index = this.options.rotatedFiles - 1; index >= 1; index -= 1) {
      const source = `${this.options.path}.${index}`;
      try {
        renameSync(source, `${this.options.path}.${index + 1}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    try {
      renameSync(this.options.path, `${this.options.path}.1`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
