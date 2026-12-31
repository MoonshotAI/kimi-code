import { checkReportedFailures } from '@moonshot-ai/testkit/vitest/failures';
import { onTestFinished } from 'vitest';
import { nextTick } from 'vue';
import type { warningsStore } from '../stores/warnings';

export function checkOperationFailures(store: ReturnType<typeof warningsStore>) {
  const { report, expectFailure } = checkReportedFailures();
  const stop = store.$onAction(({ name, args }) => {
    if (name === 'pushOperationFailure') report(args[0], args[1]);
  }, true);
  onTestFinished(async () => {
    try {
      await nextTick();
    } finally {
      stop();
    }
  });
  return expectFailure;
}
