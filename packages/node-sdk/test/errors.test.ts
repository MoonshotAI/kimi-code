import {
  APIConnectionError,
  APIEmptyResponseError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/errors';
import { describe, expect, test } from 'vitest';

import { fromKimiErrorPayload, KimiError, toKimiErrorPayload } from '#/index';

describe('the payload a program gets for a failed request', () => {
  test.for([
    [new APIStatusError(401, 'bad key', false, 'req-1'), { code: 'provider.auth_error', details: { statusCode: 401, requestId: 'req-1' }, retryable: false }],
    [new APIStatusError(429, 'slow down', true, 'req-2'), { code: 'provider.rate_limit', details: { statusCode: 429, requestId: 'req-2' }, retryable: true }],
    [new APIConnectionError('socket hang up'), { code: 'provider.connection_error', retryable: true }],
    [new APITimeoutError('timed out'), { code: 'provider.connection_error', retryable: true }],
    [new APIEmptyResponseError('withheld', { finishReason: 'filtered', rawFinishReason: 'content_filter' }), { code: 'provider.filtered', details: { finishReason: 'filtered', rawFinishReason: 'content_filter' }, retryable: false }],
    [new APIEmptyResponseError('nothing', { finishReason: 'completed', rawFinishReason: 'stop' }), { code: 'provider.api_error', details: { finishReason: 'completed', rawFinishReason: 'stop' }, retryable: true }],
    [new ChatProviderError('unexpected'), { code: 'provider.api_error', retryable: true }],
    [new TypeError('a bug'), { code: 'internal', retryable: false }],
  ] as const)('is %s with its code, message and whether a retry can help', ([error, expected]) => {
    expect(toKimiErrorPayload(error)).toEqual({ name: error.name, message: error.message, ...expected });
  });

  test('is an internal error for a thrown value that is not an error', () => {
    expect(toKimiErrorPayload('gave up')).toEqual({ code: 'internal', message: 'gave up', retryable: false });
  });

  test('turns back into the same KimiError on the other side', () => {
    const original = new KimiError('session.not_found', 'gone', { details: { sessionId: 'a' } });
    const revived = fromKimiErrorPayload(toKimiErrorPayload(original));
    expect(revived).toBeInstanceOf(KimiError);
    expect(toKimiErrorPayload(revived)).toEqual(toKimiErrorPayload(original));
    expect(revived).toMatchObject({ code: 'session.not_found', message: 'gone', details: { sessionId: 'a' } });
  });
});
