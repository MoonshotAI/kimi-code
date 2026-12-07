import { onTestFinished } from 'vitest';

import { deferred } from '#/fixtures/wait';

type TimerCallback = (...args: unknown[]) => void;
type ScheduleTimeout = (callback: TimerCallback, ms?: number, ...args: unknown[]) => ReturnType<typeof setTimeout>;

let waiting: ScheduleTimeout | undefined;

function interceptTimeout(
  delayMs: number,
  intercept: (schedule: ScheduleTimeout, callback: TimerCallback, args: unknown[]) => ReturnType<typeof setTimeout>,
): void {
  if (waiting !== undefined) {
    throw new Error('another nextTimeout or holdTimeout is still waiting for its timer; wait for it before starting the next one');
  }
  const schedule = globalThis.setTimeout as unknown as ScheduleTimeout;
  const intercepting: ScheduleTimeout = (callback, ms, ...args) => {
    if (ms !== delayMs || typeof callback !== 'function') return schedule(callback, ms, ...args);
    restore();
    return intercept(schedule, callback, args);
  };
  function restore(): void {
    if (waiting === intercepting) waiting = undefined;
    if ((globalThis.setTimeout as unknown) === intercepting) {
      globalThis.setTimeout = schedule as unknown as typeof setTimeout;
    }
  }
  waiting = intercepting;
  globalThis.setTimeout = intercepting as unknown as typeof setTimeout;
  onTestFinished(restore);
}

export function nextTimeout(delayMs: number): Promise<void> {
  const scheduled = deferred();
  interceptTimeout(delayMs, (schedule, callback, args) => {
    const timer = schedule(callback, delayMs, ...args);
    scheduled.resolve();
    return timer;
  });
  return scheduled.promise;
}

export interface HeldTimeout {
  readonly scheduled: Promise<void>;
  fire(): void;
}

export function holdTimeout(delayMs: number): HeldTimeout {
  const scheduled = deferred();
  let held: { readonly run: () => void; readonly placeholder: ReturnType<typeof setTimeout> } | undefined;
  interceptTimeout(delayMs, (schedule, callback, args) => {
    const placeholder = schedule(() => undefined, delayMs);
    placeholder.unref();
    held = { run: () => callback(...args), placeholder };
    scheduled.resolve();
    return placeholder;
  });
  return {
    scheduled: scheduled.promise,
    fire() {
      if (held === undefined) throw new Error(`no setTimeout of ${String(delayMs)}ms has been scheduled`);
      const { run, placeholder } = held;
      held = undefined;
      clearTimeout(placeholder);
      run();
    },
  };
}
