import type { IHostTimerHandle, IHostTimers } from '#/os/interface/hostTimers';

export const systemHostTimers: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle: IHostTimerHandle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

const SHORT_TIMEOUT_MS = 1_000;
const SHORT_TIMEOUT_FIRE_MS = 20;

export function shortTimeoutHostTimers(): IHostTimers {
  const fire = (timeoutMs: number): number =>
    timeoutMs <= SHORT_TIMEOUT_MS ? SHORT_TIMEOUT_FIRE_MS : timeoutMs;
  return {
    _serviceBrand: undefined,
    setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, fire(timeoutMs)),
    setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, fire(timeoutMs)),
    clearTimeout: (handle: IHostTimerHandle) => {
      globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
    },
  };
}
