import { expect, it } from 'vitest';

import { toKimiErrorPayload } from '#/errors';
import { classifyCronFailure } from '#/features/cron/cronExecutionObserver';

it('retains quota after provider serialization overrides the error name', () => {
  const error = { kind: 'quota_exhausted', message: 'private details', error: { name: 'APIStatusError' }, retryable: false };
  expect(classifyCronFailure(toKimiErrorPayload(error))).toBe('quota');
});

it.each([
  [{ code: 'provider.auth_error' }, 'permission'],
  [{ kind: 'rate_limit' }, 'rate_limit'],
  [{ code: 'provider.api_error', details: { providerErrorCode: 'exceeded_current_quota_error' } }, 'quota'],
  [{ message: 'rate limit and quota' }, 'other'],
  [undefined, 'other'],
])('classifies typed failures without reading messages', (error, kind) => {
  expect(classifyCronFailure(error)).toBe(kind);
});
