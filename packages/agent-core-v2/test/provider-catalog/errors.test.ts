import { describe, expect, it } from 'vitest';

import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIProviderQuotaExhaustedError,
  APIProviderRateLimitError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
  classifyApiError,
  createAbortError,
  errorFromLlmMessage,
  isAbortError,
  isImageFormatError,
  isRecoverableRequestStructureError,
  isRetryableGenerateError,
  llmMessageFromError,
  normalizeAPIStatusError,
  throwIfAbortError,
} from '#/provider-catalog/errors';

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

describe('throwIfAbortError', () => {
  it('throws the standard abort DOMException for every abort shape', () => {
    for (const abort of [
      createAbortError(),
      Object.assign(new Error('Aborted'), { name: 'AbortError' }),
      new APIUserAbortError(),
    ]) {
      let caught: unknown;
      try {
        throwIfAbortError(abort);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DOMException);
      expect((caught as DOMException).name).toBe('AbortError');
    }
  });

  it('does nothing for non-abort errors', () => {
    expect(() => throwIfAbortError(new APIConnectionError('Connection error.'))).not.toThrow();
    expect(() => throwIfAbortError(new Error('boom'))).not.toThrow();
  });

  it('wins at the front of a classification chain, even over network-looking messages', () => {
    const convert = (error: unknown): ChatProviderError => {
      throwIfAbortError(error);
      return new APIConnectionError((error as Error).message);
    };

    const abort = new APIUserAbortError('connection aborted by user');
    let caught: unknown;
    try {
      convert(abort);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DOMException);
    expect((caught as DOMException).name).toBe('AbortError');
    expect(isRetryableGenerateError(caught)).toBe(false);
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
    expect(classifyApiError(normalizeAPIStatusError(413, 'context length exceeded')).kind).toBe(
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

  it('uses a distinct files error code without losing HTTP details', () => {
    const error = errorFromLlmMessage({
      kind: 'status',
      message: 'upload denied',
      statusCode: 403,
      requestId: 'req-upload',
      retryAfterMs: null,
      headers: null,
      retryable: false,
      requestType: 'files',
    });

    expect(error).toMatchObject({
      code: 'provider.files_error',
      requestType: 'files',
      statusCode: 403,
      requestId: 'req-upload',
      retryable: false,
    });
  });

  it('does not apply message recovery patterns without a real HTTP status', () => {
    const structural = new APIStatusError(undefined, 'tool_use followed by tool_result', false);
    const image = new APIStatusError(undefined, 'unsupported image format', false);

    expect(isRecoverableRequestStructureError(structural)).toBe(false);
    expect(isImageFormatError(image)).toBe(false);
  });
});
