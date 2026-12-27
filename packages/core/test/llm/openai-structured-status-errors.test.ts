import { APIError as RawOpenAISDKAPIError } from 'openai';
import { describe, expect, it } from 'vitest';

import { decodeError as decodeOpenAIError } from '#/llm/builtin/protocol/openai/decode';
import { isRetryableError } from '#/llm/policy/retry';

const RATE_CODES = [
  'rate_limit_exceeded',
  'rate_limit_reached_error',
  'rate_limit_error',
] as const;

describe('OpenAI structured rate-limit codes with HTTP statuses', () => {
  it.each(
    [403, 401].flatMap((status) =>
      RATE_CODES.map((code) => ({ status, code })),
    ),
  )('classifies $code on HTTP $status as retryable rate_limit', ({ status, code }) => {
    const raw = new RawOpenAISDKAPIError(
      status,
      { message: 'Too many requests, slow down', code, type: code },
      'SDK fallback',
      new Headers({ 'retry-after': '1' }),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'rate_limit', statusCode: status, retryable: true });
    expect(isRetryableError(decoded)).toBe(true);
  });

  it('classifies stream rate-limit codes without adding an HTTP statusCode property', () => {
    const raw = new RawOpenAISDKAPIError(
      403,
      { message: 'slow down', code: 'rate_limit_exceeded' },
      'SDK fallback',
      new Headers(),
    );
    const decoded = decodeOpenAIError(raw, 'stream');
    expect(decoded).toMatchObject({ kind: 'rate_limit', retryable: true });
    expect(decoded).not.toHaveProperty('statusCode');
  });

  it.each([
    {
      status: 403,
      body: { message: 'invalid api key', code: 'invalid_request_error', type: 'invalid_request_error' },
    },
    { status: 401, body: { message: 'invalid api key' } },
  ])('keeps non-rate-limit HTTP $status JSON bodies as auth errors', ({ status, body }) => {
    const raw = new RawOpenAISDKAPIError(status, body, 'SDK fallback', new Headers());
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'auth', statusCode: status, retryable: false });
    expect(isRetryableError(decoded)).toBe(false);
  });

  it('keeps non-JSON 403 bodies as auth errors', () => {
    const raw = RawOpenAISDKAPIError.generate(
      403,
      undefined,
      'rate limit: plain text body',
      new Headers({ 'content-type': 'text/plain' }),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'auth', statusCode: 403, retryable: false });
  });

  it('keeps HTTP 429 structured rate-limit responses as rate_limit', () => {
    const raw = new RawOpenAISDKAPIError(
      429,
      { message: 'slow down', code: 'rate_limit_exceeded', type: 'rate_limit_error' },
      'SDK fallback',
      new Headers({ 'retry-after': '2' }),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'rate_limit', statusCode: 429, retryable: true });
    expect(isRetryableError(decoded)).toBe(true);
  });

  it.each([429, 403])('preserves upstream code on non-stream HTTP %i rate-limit responses', (status) => {
    const raw = new RawOpenAISDKAPIError(
      status,
      { message: 'slow down', code: 'rate_limit_exceeded', type: 'rate_limit_error' },
      'SDK fallback',
      new Headers(),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'rate_limit', statusCode: status, code: 'rate_limit_exceeded', retryable: true });
  });

  it('omits code when a rate-limit response matched by type has no code', () => {
    const raw = new RawOpenAISDKAPIError(
      403,
      { message: 'slow down', type: 'rate_limit_error' },
      'SDK fallback',
      new Headers(),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'rate_limit', statusCode: 403, retryable: true });
    expect(decoded).not.toHaveProperty('code');
  });

  it.each([
    { code: 429, type: 'rate_limit_error' },
    { code: '', type: 'rate_limit_error' },
  ])('ignores non-string or empty upstream code ($code) when classifying rate limits', (extra) => {
    const raw = new RawOpenAISDKAPIError(
      403,
      { message: 'slow down', ...extra },
      'SDK fallback',
      new Headers(),
    );
    const decoded = decodeOpenAIError(raw);
    expect(decoded).toMatchObject({ kind: 'rate_limit', statusCode: 403, retryable: true });
    expect(decoded).not.toHaveProperty('code');
  });

  it('does not retry insufficient_quota code on HTTP 403 as a rate limit', () => {
    const raw = new RawOpenAISDKAPIError(
      403,
      { message: 'out of quota', code: 'insufficient_quota', type: 'rate_limit_error' },
      'SDK fallback',
      new Headers(),
    );
    const decoded = decodeOpenAIError(raw);
    expect(isRetryableError(decoded)).toBe(false);
  });
});
