export interface HoldHandle<T> {
  readonly isReached: boolean;
  reached(): Promise<T>;
  release(): void;
}

export class HoldGate<T> {
  private reachedBy: T | undefined;
  private released = false;
  private abandoned = false;
  private readonly reachedListeners: Array<(value: T) => void> = [];
  private readonly releaseListeners: Array<() => void> = [];

  get value(): T | undefined {
    return this.reachedBy;
  }

  get pending(): boolean {
    return this.reachedBy !== undefined && !this.released && !this.abandoned;
  }

  get wasAbandoned(): boolean {
    return this.abandoned;
  }

  handle(): HoldHandle<T> {
    const reachedBy = (): T | undefined => this.reachedBy;
    return {
      get isReached() {
        return reachedBy() !== undefined;
      },
      reached: () => {
        const value = reachedBy();
        return value === undefined ? new Promise<T>((resolve) => this.reachedListeners.push(resolve)) : Promise.resolve(value);
      },
      release: () => this.release(),
    };
  }

  reach(value: T): void {
    this.reachedBy = value;
    for (const notify of this.reachedListeners.splice(0)) notify(value);
  }

  waitForRelease(gone?: AbortSignal): Promise<void> {
    if (this.released || this.abandoned) return Promise.resolve();
    if (gone?.aborted === true) {
      this.abandon();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const abandon = (): void => this.abandon();
      gone?.addEventListener('abort', abandon, { once: true });
      this.releaseListeners.push(() => {
        gone?.removeEventListener('abort', abandon);
        resolve();
      });
    });
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    for (const notify of this.releaseListeners.splice(0)) notify();
  }

  abandon(): void {
    if (this.released || this.abandoned) return;
    this.abandoned = true;
    for (const notify of this.releaseListeners.splice(0)) notify();
  }
}
