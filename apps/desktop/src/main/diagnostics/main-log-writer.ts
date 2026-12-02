import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { mkdir, open, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MAIN_LOG_PENDING_MAX = 1000;

interface MainLogWriterOptions {
  readonly path: string;
  readonly maxBytes: number;
  readonly rotatedFiles: number;
  readonly append?: (path: string, body: string) => Promise<void>;
  readonly onSettled?: (written: boolean) => void;
}

interface ActiveBatch {
  readonly lines: readonly string[];
  readonly pendingCount: number;
  readonly baseBytes: number;
  readonly bytes: number;
  readonly includesDropped: boolean;
}

async function appendDurably(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, 'a');
  try {
    await handle.appendFile(body, 'utf-8');
    await handle.sync();
  } finally {
    await handle.close();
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
  private readonly append: (path: string, body: string) => Promise<void>;
  private pending: string[] = [];
  private active: ActiveBatch | null = null;
  private dropped = 0;
  private drainPromise: Promise<boolean> | null = null;

  constructor(
    private readonly options: MainLogWriterOptions,
  ) {
    this.append = options.append ?? appendDurably;
  }

  enqueue(line: string): void {
    if (this.pending.length >= MAIN_LOG_PENDING_MAX) {
      this.pending.shift();
      this.dropped += 1;
    }
    this.pending.push(line);
    this.options.onSettled?.(true);
    void this.startDrain();
  }

  flush(): Promise<boolean> {
    return this.startDrain();
  }

  flushSync(): void {
    try {
      const activeCount = this.active?.pendingCount ?? 0;
      const lines = this.active === null
        ? [
            ...(this.dropped > 0 ? [this.droppedLine()] : []),
            ...this.pending,
          ]
        : [
            ...this.active.lines,
            ...this.pending.slice(activeCount),
          ];
      if (lines.length === 0) return;
      mkdirSync(dirname(this.options.path), { recursive: true });
      let currentBytes = this.fileSizeSync();
      for (const line of lines) {
        const bytes = Buffer.byteLength(line, 'utf-8');
        if (currentBytes > 0 && currentBytes + bytes > this.options.maxBytes) {
          this.rotateSync();
          currentBytes = 0;
        }
        appendFileSync(this.options.path, line);
        currentBytes += bytes;
        if (currentBytes >= this.options.maxBytes) {
          this.rotateSync();
          currentBytes = 0;
        }
      }
      this.pending = [];
      this.active = null;
      this.dropped = 0;
    } catch {}
  }

  private startDrain(): Promise<boolean> {
    if (this.drainPromise !== null) return this.drainPromise;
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
        await this.append(this.options.path, batch.lines.join(''));
        this.pending.splice(0, batch.pendingCount);
        if (batch.includesDropped) this.dropped = 0;
        this.active = null;
        currentBytes = batch.baseBytes + batch.bytes;
        if (currentBytes >= this.options.maxBytes) await this.rotate();
      }
      this.options.onSettled?.(true);
      return true;
    } catch {
      this.active = null;
      this.options.onSettled?.(false);
      return false;
    }
  }

  private async nextBatch(currentBytes: number): Promise<ActiveBatch> {
    const lines: string[] = [];
    let bytes = 0;
    let pendingCount = 0;
    let includesDropped = false;
    if (this.dropped > 0) {
      const line = this.droppedLine();
      lines.push(line);
      bytes += Buffer.byteLength(line, 'utf-8');
      includesDropped = true;
    }
    while (pendingCount < this.pending.length) {
      const line = this.pending[pendingCount]!;
      const lineBytes = Buffer.byteLength(line, 'utf-8');
      if (lines.length > 0 && currentBytes + bytes + lineBytes > this.options.maxBytes) break;
      if (lines.length === 0 && currentBytes > 0 && currentBytes + lineBytes > this.options.maxBytes) {
        await this.rotate();
        currentBytes = 0;
      }
      lines.push(line);
      bytes += lineBytes;
      pendingCount += 1;
      if (currentBytes + bytes >= this.options.maxBytes) break;
    }
    return { lines, pendingCount, baseBytes: currentBytes, bytes, includesDropped };
  }

  private droppedLine(): string {
    return `... dropped ${this.dropped} entries ...\n`;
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
