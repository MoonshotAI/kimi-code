import { TIMEOUTS, until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';

export class ObservedMismatch extends Error {
  override readonly name = 'ObservedMismatch';
}

export function mismatch(message: string, verified: boolean, cause?: unknown): Error {
  return verified ? new ObservedMismatch(message, { cause }) : new Error(message, { cause });
}

export function sameRows(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((row, i) => row === expected[i]);
}

interface Observation<T> {
  read(): Promise<T | undefined>;
  matches(value: T): boolean;
  alternative?: ((value: T) => boolean) | undefined;
  difference(value: T): string | Promise<string>;
  timeoutMs?: number;
  waitForRefresh?: boolean;
}

export async function observe<T>(label: string, check: Observation<T>): Promise<void> {
  let last: { value: T; verified: boolean } | undefined;
  try {
    await until(label, async () => {
      last = undefined;
      const value = await check.read();
      if (value === undefined) return undefined;
      if (check.matches(value)) return true;
      const verified = check.alternative?.(value) === true;
      last = { value, verified };
      return verified && !check.waitForRefresh ? true : undefined;
    }, { timeoutMs: check.timeoutMs ?? TIMEOUTS.wait });
  } catch (cause) {
    if (!(cause instanceof WaitTimeoutError) || !last) throw cause;
    throw mismatch(await check.difference(last.value), last.verified, cause);
  }
  if (last) throw mismatch(await check.difference(last.value), last.verified);
}
