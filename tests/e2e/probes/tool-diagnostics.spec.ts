import { WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { withToolDiagnostics } from '../surfaces/renderer';

const click = 'elementHandle.click: Timeout 10000ms exceeded.\nCall log:\n  - element is not stable';

test('a tool timeout reports the failed interaction before the page snapshot and keeps the cause', async () => {
  const timeout = new WaitTimeoutError('Timed out waiting for the running Bash output');
  const failure = new Error(timeout.message + '\nPage:\nready', { cause: timeout });
  const error = await withToolDiagnostics([click, click, click], Promise.reject(failure)).catch((cause: unknown) => cause);
  if (!(error instanceof Error)) throw new Error('The failed observation lost its error.');
  expect(error.message.split('\n')[0]).toContain('element is not stable');
  expect(error.message.match(/elementHandle\.click/g)).toHaveLength(1);
  expect(error.message.indexOf('element is not stable')).toBeLessThan(error.message.indexOf('Page:'));
  expect(error.message).toContain(failure.message);
  expect(error.cause).toBe(failure);
});

test('a recovered click does not fail the check or replace an unrelated failure', async () => {
  const failure = new Error('Page closed');
  await expect(withToolDiagnostics([click], Promise.resolve('found'))).resolves.toBe('found');
  await expect(withToolDiagnostics([click], Promise.reject(failure))).rejects.toBe(failure);
  await expect(withToolDiagnostics([], Promise.reject(failure))).rejects.toBe(failure);
});
