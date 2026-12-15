export type HoldOutcome = 'released' | 'abandoned';

export interface HoldHandle<T> {
  readonly isReached: boolean;
  reached(): Promise<T>;
  release(): void;
  settled(): Promise<HoldOutcome>;
}

export class HoldGate<T> {
  private reachedBy: T | undefined;
  private outcome: HoldOutcome | undefined;
  private readonly reachedListeners: Array<(value: T) => void> = [];
  private readonly settleListeners: Array<(outcome: HoldOutcome) => void> = [];

  get value(): T | undefined {
    return this.reachedBy;
  }

  get pending(): boolean {
    return this.reachedBy !== undefined && this.outcome === undefined;
  }

  get wasAbandoned(): boolean {
    return this.outcome === 'abandoned';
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
      settled: () => (this.outcome === undefined ? new Promise<HoldOutcome>((resolve) => this.settleListeners.push(resolve)) : Promise.resolve(this.outcome)),
    };
  }

  reach(value: T): void {
    this.reachedBy = value;
    for (const notify of this.reachedListeners.splice(0)) notify(value);
  }

  waitForRelease(gone?: AbortSignal): Promise<void> {
    if (this.outcome !== undefined) return Promise.resolve();
    if (gone?.aborted === true) {
      this.abandon();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const abandon = (): void => this.abandon();
      gone?.addEventListener('abort', abandon, { once: true });
      this.settleListeners.push(() => {
        gone?.removeEventListener('abort', abandon);
        resolve();
      });
    });
  }

  release(): void {
    this.settle('released');
  }

  abandon(): void {
    this.settle('abandoned');
  }

  private settle(outcome: HoldOutcome): void {
    if (this.outcome !== undefined) return;
    this.outcome = outcome;
    for (const notify of this.settleListeners.splice(0)) notify(outcome);
  }
}
