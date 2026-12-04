import { describe, expect, it } from 'vitest';

import {
  APIConnectionError,
  APIContextOverflowError,
  APIEmptyResponseError,
  APIProviderOverloadedError,
  APIProviderQuotaExhaustedError,
  APIStatusError,
  APITimeoutError,
  ChatProviderError,
} from '#/provider-catalog/errors';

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

  it('maps 401 / 403 to provider.auth_error', () => {
    expect(new APIStatusError(401, 'Unauthorized', false).code).toBe('provider.auth_error');
    expect(new APIStatusError(403, 'Forbidden', false).code).toBe('provider.auth_error');
  });

  it('maps other status codes to provider.api_error', () => {
    expect(new APIStatusError(500, 'oops', true).code).toBe('provider.api_error');
  });

  it('maps context-overflow status errors to context.overflow', () => {
    const error = new APIContextOverflowError(400, 'context length exceeded');
    expect(error.code).toBe('context.overflow');
  });

  it('maps provider-overload errors to provider.overloaded at birth, keeping HTTP details', () => {
    const error = new APIProviderOverloadedError(529, 'Overloaded', 'req-overload');
    expect(error.code).toBe('provider.overloaded');
    expect(error.details).toMatchObject({ statusCode: 529, requestId: 'req-overload' });
  });

  it('maps a bare 529 status error to provider.overloaded', () => {
    const error = new APIStatusError(529, 'Overloaded', true);
    expect(error.code).toBe('provider.overloaded');
  });

  it('keeps a bare 503 status error on provider.api_error', () => {
    const error = new APIStatusError(503, 'Service Unavailable', true);
    expect(error.code).toBe('provider.api_error');
  });

  it('maps connection and timeout errors to provider.connection_error', () => {
    expect(new APIConnectionError('reset').code).toBe('provider.connection_error');
    expect(new APITimeoutError('deadline').code).toBe('provider.connection_error');
  });

  it('maps an empty filtered response to provider.filtered with finish reasons in details', () => {
    const error = new APIEmptyResponseError('blocked', {
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    });
    expect(error.code).toBe('provider.filtered');
    expect(error.details).toMatchObject({
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    });
  });

  it('maps other empty responses to provider.api_error', () => {
    expect(new APIEmptyResponseError('empty').code).toBe('provider.api_error');
  });

  it('maps a plain ChatProviderError to provider.api_error', () => {
    expect(new ChatProviderError('bad').code).toBe('provider.api_error');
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

    it('does not affect 429 / 401 code mapping, only the message', () => {
      const html = '<html><head><title>429 Too Many Requests</title></head></html>';
      expect(new APIStatusError(429, html, true).code).toBe('provider.rate_limit');
      expect(new APIStatusError(401, 'Unauthorized', false).code).toBe('provider.auth_error');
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
