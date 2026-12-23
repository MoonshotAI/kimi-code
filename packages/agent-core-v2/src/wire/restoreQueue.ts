import { abortError } from '#/_base/utils/abort';

interface WaitingRead {
  large: boolean;
  priorityAt: number;
  start(): void;
}

export class RestoreQueue {
  private readonly waiting = new Set<WaitingRead>();
  private active = 0;
  private readingLarge = false;

  constructor(private readonly now = Date.now) {}

  async run<T>(size: number, interactive: boolean, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const large = size > 128 * 1024 ** 2;
    await new Promise<void>((resolve, reject) => {
      const entry: WaitingRead = {
        large,
        priorityAt: this.now() + (interactive ? 0 : 5_000),
        start: () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        },
      };
      const cancel = () => {
        this.waiting.delete(entry);
        reject(abortError());
      };
      signal?.addEventListener('abort', cancel, { once: true });
      this.waiting.add(entry);
      this.drain();
    });
    try {
      signal?.throwIfAborted();
      return await read();
    } finally {
      this.active--;
      if (large) this.readingLarge = false;
      this.drain();
    }
  }

  private drain(): void {
    while (this.active < 2) {
      let next: WaitingRead | undefined;
      for (const entry of this.waiting) {
        if (entry.large && this.readingLarge) continue;
        if (!next || entry.priorityAt < next.priorityAt) next = entry;
      }
      if (!next) return;
      this.waiting.delete(next);
      this.active++;
      if (next.large) this.readingLarge = true;
      next.start();
    }
  }
}

export const restoreQueue = new RestoreQueue();
