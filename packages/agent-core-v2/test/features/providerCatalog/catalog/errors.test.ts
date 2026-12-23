import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIProviderQuotaExhaustedError,
  APIProviderRateLimitError,
  APIRequestTooLargeError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
  classifyApiError,
  createAbortError,
  errorFromLlmMessage,
  isAbortError,
  isProviderRateLimitError,
  isRetryableGenerateError,
  llmMessageFromError,
  parseRetryAfterMs,
} from '#/features/providerCatalog/catalog/errors';

class APIUserAbortError extends Error {
  constructor(message = 'Request was aborted.') {
    super(message);
  }
}

describe('createAbortError', () => {
  it('returns the standard abort DOMException', () => {
    const error = createAbortError();
    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe('AbortError');
    expect(error.message).toBe('The operation was aborted.');
  });
});

describe('isAbortError', () => {
  it('recognizes the standard abort DOMException', () => {
    expect(isAbortError(createAbortError())).toBe(true);
  });

  it('recognizes a bare Error named AbortError', () => {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    expect(isAbortError(error)).toBe(true);
  });

  it('recognizes an SDK APIUserAbortError by constructor name', () => {
    expect(isAbortError(new APIUserAbortError())).toBe(true);
  });

  it('rejects provider errors and plain values', () => {
    expect(isAbortError(new APIConnectionError('Connection error.'))).toBe(false);
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
  });
});

describe('isRetryableGenerateError', () => {
  it('never retries aborts', () => {
    expect(isRetryableGenerateError(createAbortError())).toBe(false);
    expect(isRetryableGenerateError(new APIUserAbortError())).toBe(false);
  });

  it('retries transient failures', () => {
    expect(isRetryableGenerateError(new APIConnectionError('Connection error.'))).toBe(true);
    expect(isRetryableGenerateError(new APITimeoutError('Request timed out.'))).toBe(true);
    expect(isRetryableGenerateError(new APIProviderRateLimitError('Too many requests'))).toBe(
      true,
    );
    expect(isRetryableGenerateError(new APIProviderOverloadedError(529, 'Overloaded'))).toBe(
      true,
    );
    expect(isRetryableGenerateError(new APIStatusError(503, 'Service unavailable', true))).toBe(true);
  });

  it('does not retry deterministic client failures', () => {
    expect(isRetryableGenerateError(new APIStatusError(400, 'Bad request', false))).toBe(false);
    expect(isRetryableGenerateError(new APIStatusError(401, 'Unauthorized', false))).toBe(false);
  });

  it('does not retry provider-filtered empty responses', () => {
    expect(
      isRetryableGenerateError(new APIEmptyResponseError('filtered', { finishReason: 'filtered' })),
    ).toBe(false);
    expect(
      isRetryableGenerateError(new APIEmptyResponseError('empty', { finishReason: 'completed' })),
    ).toBe(true);
    expect(isRetryableGenerateError(new APIEmptyResponseError('empty'))).toBe(true);
  });

  it.each([408, 409, 429, 500, 502, 503, 504, 529])(
    'treats HTTP %i as retryable',
    (statusCode) => {
      expect(isRetryableGenerateError(new APIStatusError(statusCode, 'retryable', true))).toBe(true);
    },
  );

  it('treats provider overload as retryable', () => {
    expect(
      isRetryableGenerateError(new APIProviderOverloadedError(503, 'server is currently overloaded')),
    ).toBe(true);
  });

  it.each([400, 401, 403, 404, 422])('treats HTTP %i as non-retryable', (statusCode) => {
    expect(isRetryableGenerateError(new APIStatusError(statusCode, 'non-retryable', false))).toBe(false);
  });

  it('does not retry context overflow or unknown errors', () => {
    expect(
      isRetryableGenerateError(new APIContextOverflowError(400, 'Context length exceeded')),
    ).toBe(false);
    expect(isRetryableGenerateError(new Error('boom'))).toBe(false);
    expect(isRetryableGenerateError('boom')).toBe(false);
  });

  it('retries an unclassified provider error as a transient fallback', () => {
    expect(isRetryableGenerateError(new ChatProviderError('upstream failure'))).toBe(true);
  });

  it.each([
    ['Invalid data URL for image: data:image/png;base64'],
    [
      'Unsupported media type for base64 image: image/avif, url: data:image/avif;base64,AAAA',
    ],
  ])('does not retry deterministic provider validation error: %s', (message) => {
    expect(
      isRetryableGenerateError(
        new ChatProviderError(message, 'provider.api_error', undefined, undefined, false),
      ),
    ).toBe(false);
  });

  it('honors normalized retryability before dedicated image recovery', () => {
    expect(isRetryableGenerateError(new ChatProviderError('transient blip'))).toBe(true);
    expect(
      isRetryableGenerateError(
        new ChatProviderError(
          'Unsupported media type for base64 image: image/avif',
          'provider.api_error',
          undefined,
          undefined,
          false,
        ),
      ),
    ).toBe(false);
    expect(
      isRetryableGenerateError(new APIStatusError(400, 'unsupported image format', false)),
    ).toBe(false);
  });
});

describe('classifyApiError', () => {
  it('classifies typed errors and carries the status code', () => {
    expect(classifyApiError(new APIContextOverflowError(400, 'context length exceeded'))).toEqual({
      kind: 'context_overflow',
      statusCode: 400,
    });
    expect(classifyApiError(new APIProviderRateLimitError('Too many requests'))).toEqual({
      kind: 'rate_limit',
      statusCode: 429,
    });
    expect(classifyApiError(new APIProviderQuotaExhaustedError('quota exhausted'))).toEqual({
      kind: 'quota_exhausted',
      statusCode: 429,
    });
    expect(classifyApiError(new APIProviderOverloadedError(529, 'Overloaded'))).toEqual({
      kind: 'overloaded',
      statusCode: 529,
    });
    expect(classifyApiError(new APIConnectionError('Connection error.'))).toEqual({
      kind: 'network',
      statusCode: undefined,
    });
    expect(classifyApiError(new APITimeoutError('Request timed out.'))).toEqual({
      kind: 'timeout',
      statusCode: undefined,
    });
    expect(classifyApiError(new APIEmptyResponseError('empty'))).toEqual({
      kind: 'empty_response',
      statusCode: undefined,
    });
  });

  it('classifies status errors by status code', () => {
    expect(classifyApiError(new APIStatusError(401, 'Unauthorized', false)).kind).toBe('auth');
    expect(classifyApiError(new APIStatusError(403, 'Forbidden', false)).kind).toBe('auth');
    expect(classifyApiError(new APIStatusError(500, 'Internal', true)).kind).toBe('5xx_server');
    expect(classifyApiError(new APIStatusError(422, 'Nope', false)).kind).toBe('4xx_client');
    expect(classifyApiError(new APIStatusError(413, 'Request exceeds the maximum size', false)).kind).toBe(
      '4xx_client',
    );
    expect(classifyApiError(new APIStatusError(413, 'context length exceeded', false)).kind).toBe(
      'context_overflow',
    );
  });

  it('falls back to other for unknown values', () => {
    expect(classifyApiError(new Error('boom')).kind).toBe('other');
    expect(classifyApiError('boom').kind).toBe('other');
  });
});

describe('model error HTTP status source', () => {
  it('uses normalized retryability instead of HTTP status when deciding whether to retry', () => {
    const retryableClientError = new APIStatusError(400, 'retry this', true);
    const deterministicServerError = new APIStatusError(503, 'do not retry this', false);

    expect(isRetryableGenerateError(retryableClientError)).toBe(true);
    expect(isRetryableGenerateError(deterministicServerError)).toBe(false);
  });

  it('keeps rate-limit semantics without synthesizing HTTP 429', () => {
    const error = errorFromLlmMessage(
      {
        kind: 'rate_limit',
        message: 'backend stream rate limit',
        requestId: 'req-stream',
        retryAfterMs: null,
        headers: { 'x-trace-id': 'trace-stream' },
        retryable: true,
      },
      { requestId: 'req-stream' },
    );

    expect(error).toBeInstanceOf(APIProviderRateLimitError);
    expect(error).toMatchObject({
      code: 'provider.rate_limit',
      message: 'backend stream rate limit',
      statusCode: undefined,
      requestId: 'req-stream',
      traceId: 'trace-stream',
      diagnostics: { requestId: 'req-stream' },
      retryable: true,
    });
    expect(isRetryableGenerateError(error)).toBe(true);
    expect(llmMessageFromError(error)).toMatchObject({
      kind: 'rate_limit',
      message: 'backend stream rate limit',
      statusCode: undefined,
      headers: { 'x-trace-id': 'trace-stream' },
      retryable: true,
    });
  });

  it('keeps quota exhaustion non-retryable without synthesizing HTTP 429', () => {
    const error = errorFromLlmMessage({
      kind: 'quota_exhausted',
      message: 'backend quota failure',
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    });

    expect(error).toBeInstanceOf(APIProviderQuotaExhaustedError);
    expect(error).toMatchObject({ statusCode: undefined, retryable: false });
    expect(isRetryableGenerateError(error)).toBe(false);
  });

  it('preserves explicit retryability for a status-less stream failure', () => {
    const transient = errorFromLlmMessage({
      kind: 'status',
      message: 'backend stream 503',
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: true,
    });
    const deterministic = errorFromLlmMessage({
      kind: 'status',
      message: 'backend stream 400',
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    });

    expect(transient).toBeInstanceOf(APIStatusError);
    expect(isRetryableGenerateError(transient)).toBe(true);
    expect(isRetryableGenerateError(deterministic)).toBe(false);
    expect(llmMessageFromError(transient)).toMatchObject({
      kind: 'status',
      statusCode: undefined,
      retryable: true,
    });
  });

  it('preserves a real model HTTP status', () => {
    const error = errorFromLlmMessage({
      kind: 'status',
      message: 'backend HTTP 503',
      statusCode: 503,
      requestId: 'req-http',
      retryAfterMs: null,
      headers: { 'x-trace-id': 'trace-http' },
      retryable: true,
    });

    expect(error).toMatchObject({
      message: 'backend HTTP 503',
      statusCode: 503,
      traceId: 'trace-http',
      retryable: true,
    });
    expect(isRetryableGenerateError(error)).toBe(true);
    expect(llmMessageFromError(error)).toMatchObject({
      headers: { 'x-trace-id': 'trace-http' },
      retryable: true,
    });
  });

  it('preserves a provider error code in the seventh constructor argument', () => {
    const error = new APIStatusError(
      403,
      'Forbidden',
      false,
      null,
      null,
      { requestId: 'req-diagnostics' },
      'provider.auth_error',
    );

    expect(error).toMatchObject({
      code: 'provider.auth_error',
      statusCode: 403,
      traceId: null,
      diagnostics: { requestId: 'req-diagnostics' },
    });
    expect(isRetryableGenerateError(error)).toBe(false);
  });
});

describe('ChatProviderError', () => {
  it('is an instance of Error', () => {
    const err = new ChatProviderError('base error');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err.message).toBe('base error');
    expect(err.name).toBe('ChatProviderError');
  });
});

describe('APIConnectionError', () => {
  it('extends ChatProviderError', () => {
    const err = new APIConnectionError('connection refused');
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('APIConnectionError');
    expect(err.message).toBe('connection refused');
  });
});

describe('APITimeoutError', () => {
  it('extends ChatProviderError', () => {
    const err = new APITimeoutError('request timed out after 30s');
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('APITimeoutError');
    expect(err.message).toBe('request timed out after 30s');
  });
});

describe('APIStatusError', () => {
  it('extends ChatProviderError and stores status code', () => {
    const err = new APIStatusError(429, 'rate limited', true, 'req-abc');
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('APIStatusError');
    expect(err.message).toBe('rate limited');
    expect(err.statusCode).toBe(429);
    expect(err.requestId).toBe('req-abc');
  });

  it('accepts null requestId', () => {
    const err = new APIStatusError(500, 'server error', true, null);
    expect(err.statusCode).toBe(500);
    expect(err.requestId).toBeNull();
  });

  it('defaults requestId to null when omitted', () => {
    const err = new APIStatusError(502, 'bad gateway', true);
    expect(err.statusCode).toBe(502);
    expect(err.requestId).toBeNull();
  });

  it('preserves a provider-requested retry delay', () => {
    const err = new APIStatusError(429, 'rate limited', true, 'req-abc', 12_500);
    expect(err.retryAfterMs).toBe(12_500);
  });

  it('defaults the provider-requested retry delay to null', () => {
    expect(new APIStatusError(429, 'rate limited', true).retryAfterMs).toBeNull();
  });
});

describe('APIEmptyResponseError', () => {
  it('extends ChatProviderError', () => {
    const err = new APIEmptyResponseError('empty response');
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('APIEmptyResponseError');
    expect(err.message).toBe('empty response');
    expect(err.finishReason).toBeNull();
    expect(err.rawFinishReason).toBeNull();
  });

  it('preserves provider finish reason details', () => {
    const err = new APIEmptyResponseError('empty response', {
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    });

    expect(err.finishReason).toBe('filtered');
    expect(err.rawFinishReason).toBe('content_filter');
  });
});

describe('APIContextOverflowError', () => {
  it('extends APIStatusError and preserves HTTP details', () => {
    const err = new APIContextOverflowError(400, 'Context length exceeded', 'req-context');
    expect(err).toBeInstanceOf(APIStatusError);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err.name).toBe('APIContextOverflowError');
    expect(err.statusCode).toBe(400);
    expect(err.requestId).toBe('req-context');
  });
});

describe('APIProviderRateLimitError', () => {
  it('extends APIStatusError and preserves HTTP details', () => {
    const err = new APIProviderRateLimitError('Rate limited', 'req-rate');
    expect(err).toBeInstanceOf(APIStatusError);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err.name).toBe('APIProviderRateLimitError');
    expect(err.statusCode).toBe(429);
    expect(err.requestId).toBe('req-rate');
  });
});

describe('APIProviderOverloadedError', () => {
  it('extends APIStatusError and preserves HTTP details', () => {
    const err = new APIProviderOverloadedError(529, 'Overloaded', 'req-overload');
    expect(err).toBeInstanceOf(APIStatusError);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err.name).toBe('APIProviderOverloadedError');
    expect(err.statusCode).toBe(529);
    expect(err.requestId).toBe('req-overload');
  });
});

describe('APIRequestTooLargeError', () => {
  it('extends APIStatusError and preserves HTTP details', () => {
    const err = new APIRequestTooLargeError(413, 'Request exceeds the maximum size.', 'req-large');
    expect(err).toBeInstanceOf(APIStatusError);
    expect(err).toBeInstanceOf(ChatProviderError);
    expect(err.name).toBe('APIRequestTooLargeError');
    expect(err.statusCode).toBe(413);
    expect(err.requestId).toBe('req-large');
  });

  it('is not retryable', () => {
    expect(
      isRetryableGenerateError(new APIRequestTooLargeError(413, 'Request exceeds the maximum size.')),
    ).toBe(false);
  });
});

describe('error hierarchy instanceof checks', () => {
  it('all error types are instanceof ChatProviderError', () => {
    const errors = [
      new APIConnectionError('conn'),
      new APITimeoutError('timeout'),
      new APIStatusError(400, 'status', false, null),
      new APIContextOverflowError(400, 'context length exceeded'),
      new APIEmptyResponseError('empty'),
    ];

    for (const err of errors) {
      expect(err).toBeInstanceOf(ChatProviderError);
    }
  });

  it('specific types are distinguishable', () => {
    const connErr = new APIConnectionError('conn');
    const statusErr = new APIStatusError(400, 'status', false, null);

    expect(connErr).not.toBeInstanceOf(APIStatusError);
    expect(statusErr).not.toBeInstanceOf(APIConnectionError);
  });

  it('can catch with ChatProviderError and inspect subtype', () => {
    const err: ChatProviderError = new APIStatusError(404, 'not found', false, 'req-123');

    expect(err).toBeInstanceOf(APIStatusError);
    expect(err).toMatchObject({ statusCode: 404, requestId: 'req-123' });
  });
});

describe('parseRetryAfterMs', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('converts integer and fractional retry-after seconds to milliseconds', () => {
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '12' }))).toBe(12_000);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '1.9' }))).toBe(1_900);
  });

  it('parses a future HTTP-date retry-after value and clamps elapsed dates to zero', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T07:27:55.000Z'));
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' })),
    ).toBe(5_000);

    vi.setSystemTime(new Date('2026-10-21T07:28:05.000Z'));
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' })),
    ).toBe(0);
  });

  it('ignores missing or malformed header containers', () => {
    expect(parseRetryAfterMs(new Headers())).toBeNull();
    expect(parseRetryAfterMs({})).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();
  });
});

describe('isProviderRateLimitError', () => {
  it('matches explicit HTTP 429 status errors', () => {
    expect(isProviderRateLimitError(new APIProviderRateLimitError('rate limited'))).toBe(true);
    expect(isProviderRateLimitError(new APIStatusError(429, 'rate limited', true))).toBe(true);
    expect(isProviderRateLimitError({ response: { status: 429 } })).toBe(true);
    expect(isProviderRateLimitError({ statusCode: 503, message: 'rate limit' })).toBe(false);
  });

  it('matches wrapped provider rate-limit messages without status metadata', () => {
    expect(
      isProviderRateLimitError(
        new Error(
          'APIStatusError: 429 request id: req-429, request reached user+model max RPM: 50',
        ),
      ),
    ).toBe(true);
    expect(
      isProviderRateLimitError(
        "[provider.api_error] We're receiving too many requests at the moment. Please wait.",
      ),
    ).toBe(true);
    expect(isProviderRateLimitError(new Error('[provider.rate_limit] slow down'))).toBe(true);
  });

  it('does not match non-rate-limit provider errors', () => {
    expect(isProviderRateLimitError(new APIStatusError(401, 'unauthorized', false))).toBe(false);
    expect(isProviderRateLimitError('APIStatusError: 401 unauthorized')).toBe(false);
    expect(isProviderRateLimitError(new Error('context length exceeded'))).toBe(false);
  });
});

describe('quota-exhausted error contract', () => {
  it('is neither retryable nor a provider rate limit', () => {
    const quota = new APIProviderQuotaExhaustedError('quota exhausted', 'req-quota', 1);
    expect(isRetryableGenerateError(quota)).toBe(false);
    expect(isProviderRateLimitError(quota)).toBe(false);
    expect(isRetryableGenerateError(new APIProviderRateLimitError('rate limited'))).toBe(true);
  });
});
