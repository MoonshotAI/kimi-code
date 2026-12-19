import type { IDisposable } from '#/_base/di/lifecycle';

export const MAX_TIMER_DELAY_MS = 0x7fffffff;

export function setClampedTimeout(
  callback: () => void,
  timeoutMs: number,
): ReturnType<typeof setTimeout> {
  return setTimeout(callback, Math.min(timeoutMs, MAX_TIMER_DELAY_MS));
}

function unrefHandle(handle: unknown): void {
  if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
    (handle as { unref: () => void }).unref();
  }
}

export interface IntervalTimerOptions {
  readonly unref?: boolean;
}

export class IntervalTimer implements IDisposable {
  private handle: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: IntervalTimerOptions = {}) {}

  cancel(): void {
    if (this.handle !== undefined) {
      clearInterval(this.handle);
      this.handle = undefined;
    }
  }

  cancelAndSet(runner: () => void, intervalMs: number): void {
    this.cancel();
    const handle = setInterval(runner, intervalMs);
    if (this.options.unref === true) unrefHandle(handle);
    this.handle = handle;
  }

  isSet(): boolean {
    return this.handle !== undefined;
  }

  dispose(): void {
    this.cancel();
  }
}

export class TimeoutTimer implements IDisposable {
  private handle: ReturnType<typeof setTimeout> | undefined;

  cancel(): void {
    if (this.handle !== undefined) {
      clearTimeout(this.handle);
      this.handle = undefined;
    }
  }

  cancelAndSet(runner: () => void, timeoutMs: number): void {
    this.cancel();
    const handle = setTimeout(() => {
      this.handle = undefined;
      runner();
    }, timeoutMs);
    unrefHandle(handle);
    this.handle = handle;
  }

  isSet(): boolean {
    return this.handle !== undefined;
  }

  dispose(): void {
    this.cancel();
  }
}
