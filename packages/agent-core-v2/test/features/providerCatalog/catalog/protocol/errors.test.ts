import { describe, expect, it } from 'vitest';

import { errorInfo, isErrorCode } from '#/_base/errors/codes';
import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIProviderQuotaExhaustedError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
} from '#/features/providerCatalog/catalog/errors';
import { ProtocolErrors, sanitizeStatusErrorMessage } from '#/features/providerCatalog/catalog/protocol/errors';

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

const NGINX_413_HTML =
  '413 <html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n' +
  '<body>\r\n<center><h1>413 Request Entity Too Large</h1></center>\r\n' +
  '<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

describe('provider error codes', () => {
  it('maps 429 to provider.rate_limit at birth, with status in details', () => {
    const error = new APIStatusError(429, 'Too Many Requests', true, 'req-1');
    expect(error.code).toBe('provider.rate_limit');
    expect(error.name).toBe('APIStatusError');
    expect(error.details).toMatchObject({ statusCode: 429, requestId: 'req-1' });
  });

  it('maps provider-overload errors to provider.overloaded at birth, keeping HTTP details', () => {
    const error = new APIProviderOverloadedError(529, 'Overloaded', 'req-overload');
    expect(error.code).toBe('provider.overloaded');
    expect(error.details).toMatchObject({ statusCode: 529, requestId: 'req-overload' });
  });

  it('keeps a bare 503 status error on provider.api_error', () => {
    const error = new APIStatusError(503, 'Service Unavailable', true);
    expect(error.code).toBe('provider.api_error');
  });

  it('maps other empty responses to provider.api_error', () => {
    expect(new APIEmptyResponseError('empty').code).toBe('provider.api_error');
  });

  describe('backend message preservation', () => {
    it('preserves an nginx 413 HTML body without cleanup', () => {
      const error = new APIStatusError(413, NGINX_413_HTML, false);
      expect(error.code).toBe('provider.api_error');
      expect(error.message).toBe(NGINX_413_HTML);
      expect(error.details).toMatchObject({ statusCode: 413 });
    });

    it('preserves other nginx HTML error pages without cleanup', () => {
      const html =
        '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n' +
        '<body><center><h1>502 Bad Gateway</h1></center></body></html>';
      expect(new APIStatusError(502, html, true).message).toBe(html);
    });

    it('leaves a plain-text message unchanged', () => {
      expect(new APIStatusError(500, 'Internal Server Error', true).message).toBe(
        'Internal Server Error',
      );
    });

    it('preserves carriage returns from the backend message', () => {
      expect(new APIStatusError(500, 'line1\r\nline2\r', true).message).toBe('line1\r\nline2\r');
    });

    it('preserves a message with an empty HTML title', () => {
      const html = '<html><head><title>   </title></head><body>x</body></html>';
      expect(new APIStatusError(500, html, true).message).toBe(html);
    });

    it('does not change the status code mapping, only the message', () => {
      const html = '<html><head><title>429 Too Many Requests</title></head></html>';
      expect(new APIStatusError(429, html, true).code).toBe('provider.rate_limit');
    });
  });

  describe('quota-exhausted 429', () => {
    it('maps to provider.api_error, not provider.rate_limit', () => {
      const error = new APIProviderQuotaExhaustedError(
        'Your account is suspended due to insufficient balance, please recharge your account',
        'req-quota',
      );
      expect(error.code).toBe('provider.api_error');
      expect(error.message).toContain('recharge');
      expect(error.details).toMatchObject({ statusCode: 429, requestId: 'req-quota' });
    });
  });
});
