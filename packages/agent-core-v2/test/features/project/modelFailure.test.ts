import { expect, it } from 'vitest';

import { Error2 } from '#/_base/errors/errors';
import { readModelFailure } from '#/features/project/modelFailure';
import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIProviderQuotaExhaustedError,
  APIProviderRateLimitError,
  APIStatusError,
  APITimeoutError,
} from '#/features/providerCatalog/catalog/errors';

const status = (code: number) => new APIStatusError(code, 'x', false);
const message = (kind: string, statusCode?: number) => ({ kind, message: 'x', retryable: false, ...(statusCode === undefined ? {} : { statusCode }) });

it.each([
  ['a used-up quota', new APIProviderQuotaExhaustedError('x'), 'quota'],
  ['too many requests', new APIProviderRateLimitError('x'), 'quota'],
  ['a payment that is due', status(402), 'quota'],
  ['a sign-in that is needed', status(401), 'unavailable'],
  ['a model the provider does not know', status(404), 'unavailable'],
  ['a model that is not configured', new Error2('config.invalid', 'x'), 'unavailable'],
  ['a missing token', new Error2('auth.login_required', 'x'), 'unavailable'],
  ['no connection', new APIConnectionError('x'), 'failed'],
  ['no answer in time', new APITimeoutError('x'), 'failed'],
  ['an overloaded provider', new APIProviderOverloadedError(529, 'x'), 'failed'],
  ['a server error', status(500), 'failed'],
  ['an empty answer', new APIEmptyResponseError('x'), 'failed'],
  ['a server error inside a compaction', new Error2('compaction.failed', 'x', { cause: status(503) }), 'failed'],
  ['an auth message', message('auth', 401), 'unavailable'],
  ['a timeout message', message('timeout'), 'failed'],
  ['an invalid request', status(400), undefined],
  ['an invalid request message', message('request_structure', 400), undefined],
  ['a refused answer', new APIEmptyResponseError('x', { finishReason: 'filtered' }), undefined],
  ['a conversation that is too long', new APIContextOverflowError(400, 'x'), undefined],
  ['a request that is too large', status(413), undefined],
  ['an error of the app', new TypeError('x'), undefined],
  ['nothing', undefined, undefined],
] as const)('%s: %s', (_name, error, expected) => {
  expect(readModelFailure(error)).toBe(expected);
});
