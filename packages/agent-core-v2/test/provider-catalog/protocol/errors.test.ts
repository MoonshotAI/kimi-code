import { describe, expect, it } from 'vitest';

import { errorInfo, isErrorCode } from '#/_base/errors/codes';
import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
} from '#/provider-catalog/errors';
import { ProtocolErrors, sanitizeStatusErrorMessage } from '#/provider-catalog/protocol/errors';

describe('ProtocolErrors domain', () => {
  it('registers its codes at import time', () => {
    for (const code of Object.values(ProtocolErrors.codes)) {
      expect(isErrorCode(code)).toBe(true);
    }
    expect(errorInfo('provider.rate_limit').retryable).toBe(true);
    expect(errorInfo('provider.filtered').title).toBe('Provider filtered response');
  });
});

describe('provider error classification', () => {
  it('maps status errors to their codes at birth and preserves wire details', () => {
    const cases: ReadonlyArray<[APIStatusError, string]> = [
      [new APIStatusError(429, 'too many requests', true), 'provider.rate_limit'],
      [new APIStatusError(529, 'overloaded', true), 'provider.overloaded'],
      [new APIProviderOverloadedError(503, 'overloaded'), 'provider.overloaded'],
      [new APIContextOverflowError(400, 'context length exceeded'), 'context.overflow'],
      [new APIStatusError(401, 'bad key', false), 'provider.auth_error'],
      [new APIStatusError(403, 'forbidden', false), 'provider.auth_error'],
      [new APIStatusError(500, 'boom', true), 'provider.api_error'],
    ];
    for (const [error, code] of cases) {
      expect(error.code).toBe(code);
      expect(error.details?.['statusCode']).toBe(error.statusCode);
    }
  });

  it('keeps requestId and diagnostics in the details', () => {
    const error = new APIStatusError(429, 'too many requests', true, 'req-1', null, {
      requestId: 'trace-1',
    });
    expect(error.details).toMatchObject({
      statusCode: 429,
      requestId: 'req-1',
      diagnostics: { requestId: 'trace-1' },
    });
  });

  it('maps connection and timeout errors to the connection code', () => {
    expect(new APIConnectionError('down').code).toBe('provider.connection_error');
    expect(new APITimeoutError('slow').code).toBe('provider.connection_error');
  });

  it('maps an empty filtered response to the filtered code', () => {
    const filtered = new APIEmptyResponseError('empty', {
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    });
    expect(filtered.code).toBe('provider.filtered');
    expect(filtered.details).toMatchObject({
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    });

    const other = new APIEmptyResponseError('empty', { finishReason: 'completed' });
    expect(other.code).toBe('provider.api_error');
  });

  it('maps a plain provider error to the generic api code', () => {
    expect(new ChatProviderError('weird').code).toBe('provider.api_error');
  });
});

describe('sanitizeStatusErrorMessage', () => {
  it('extracts the title text from an HTML error page', () => {
    const html = '<html>\r\n<head><title>429 Too Many Requests</title></head>\r\n<body>...</body></html>';
    expect(sanitizeStatusErrorMessage(html)).toBe('429 Too Many Requests');
  });

  it('strips carriage returns from plain messages', () => {
    expect(sanitizeStatusErrorMessage('line one\r\nline two\r')).toBe('line one\nline two');
  });

  it('keeps the original message when the title is empty or absent', () => {
    expect(sanitizeStatusErrorMessage('<title>   </title>fallback')).toBe(
      '<title>   </title>fallback',
    );
    expect(sanitizeStatusErrorMessage('plain')).toBe('plain');
  });
});
