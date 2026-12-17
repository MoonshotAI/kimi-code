import { expect, onTestFinished } from 'vitest';
import { nextTick } from 'vue';
import type { warningsStore } from '../stores/warnings';

interface Failure {
  readonly operation: string;
  readonly error: unknown;
}

export function checkOperationFailures(store: ReturnType<typeof warningsStore>) {
  const actual: Failure[] = [];
  const expected: Failure[] = [];
  const stop = store.$onAction(({ name, args }) => {
    if (name === 'pushOperationFailure') actual.push({ operation: args[0], error: args[1] });
  }, true);
  onTestFinished(async () => {
    try {
      await nextTick();
      expect(actual, 'The client should only report the operation failures the test caused').toEqual(expected);
      expected.forEach(({ error }, i) => expect(actual[i]?.error).toBe(error));
    } finally {
      stop();
    }
  });
  return (operation: string, error: unknown) => {
    expected.push({ operation, error });
  };
}
