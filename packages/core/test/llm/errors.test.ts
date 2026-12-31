import { APIError as RawAnthropicSDKAPIError } from '@anthropic-ai/sdk';
import { ApiError as RawGoogleGenAISDKApiError } from '@google/genai';
import {
  APIConnectionError as RawOpenAISDKConnectionError,
  APIConnectionTimeoutError as RawOpenAISDKConnectionTimeoutError,
  APIError as RawOpenAISDKAPIError,
  OpenAIError as RawOpenAISDKError,
} from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyKimiQuotaError } from '#/llm/builtin/provider/kimi/errors';
import {
  kimiAnthropicProtocol,
  kimiOpenAIProtocol,
} from '#/llm/builtin/provider/kimi/protocol';
import { decodeError as convertAnthropicError } from '#/llm/builtin/protocol/anthropic/decode';
import {
  attachResponseHeaders,
  decodeError as convertGoogleGenAIError,
} from '#/llm/builtin/protocol/google-genai/decode';
import { decodeError as decodeOpenAIError } from '#/llm/builtin/protocol/openai/decode';
import { createDecoder as createOpenAIResponsesDecoder } from '#/llm/builtin/protocol/openai-responses/decode';
import { parseRetryAfterMs } from '#/llm/protocol/kit/http';
import { isRetryableError } from '#/llm/policy/retry';
import type { LlmRemoteErrorMessage } from '#/llm/response';

describe('OpenAI error decoding', () => {
  it('as an API consumer, I want connection errors mapped to their kinds', () => {
    expect(
      decodeOpenAIError(new RawOpenAISDKConnectionTimeoutError({ message: 'request timed out' })),
    ).toEqual({ kind: 'timeout', message: 'request timed out', retryable: true });
    expect(
      decodeOpenAIError(new RawOpenAISDKConnectionError({ message: 'connection refused' })),
    ).toEqual({ kind: 'connection', message: 'connection refused', retryable: true });
  });

  it('as an API consumer, I want 429 mapped to rate_limit with retry-after and the backend message', () => {
    const raw = new RawOpenAISDKAPIError(
      429,
      { message: 'too many requests' },
      'SDK-composed fallback',
      new Headers({ 'retry-after': '3' }),
    );
    expect(decodeOpenAIError(raw)).toMatchObject({
      kind: 'rate_limit',
      message: 'too many requests',
      statusCode: 429,
      retryAfterMs: 3000,
      retryable: true,
    });
  });

  it('as an API consumer, I want insufficient_quota mapped to quota_exhausted with the backend message', () => {
    const raw = new RawOpenAISDKAPIError(
      429,
      { message: 'backend quota message', code: 'insufficient_quota' },
      'SDK-composed fallback',
      new Headers(),
    );
    expect(decodeOpenAIError(raw)).toMatchObject({
      kind: 'quota_exhausted',
      message: 'backend quota message',
      statusCode: 429,
      retryable: false,
    });
  });

  it('as an API consumer, I want structured context codes classified before the HTTP fallback', () => {
    const raw = new RawOpenAISDKAPIError(
      400,
      { code: 'context_length_exceeded' },
      'SDK-composed fallback',
      new Headers(),
    );
    expect(decodeOpenAIError(raw)).toMatchObject({
      kind: 'context_overflow',
      message: '',
      statusCode: 400,
      retryable: false,
    });
  });

  it('as an API consumer, I want context overflow messages mapped to context_overflow', () => {
    const raw = new RawOpenAISDKAPIError(
      400,
      { message: 'maximum context length exceeded' },
      undefined,
      new Headers(),
    );
    expect(decodeOpenAIError(raw)).toMatchObject({
      kind: 'context_overflow',
      statusCode: 400,
      retryable: false,
    });
  });

  it('as an API consumer, I want remaining status errors mapped without inventing messages', () => {
    const cases = [
      {
        raw: new RawOpenAISDKAPIError(
          413,
          { message: 'request entity too large' },
          undefined,
          new Headers(),
        ),
        expected: {
          kind: 'request_too_large',
          message: 'request entity too large',
          statusCode: 413,
          retryable: false,
        },
      },
      {
        raw: new RawOpenAISDKAPIError(
          529,
          { message: 'overloaded' },
          'SDK-composed fallback',
          new Headers(),
        ),
        expected: {
          kind: 'overloaded',
          message: 'overloaded',
          statusCode: 529,
          retryable: true,
        },
      },
      {
        raw: new RawOpenAISDKAPIError(500, {}, 'SDK-composed fallback', new Headers()),
        expected: { kind: 'status', message: '', statusCode: 500, retryable: true },
      },
    ];
    for (const { raw, expected } of cases) {
      expect(decodeOpenAIError(raw)).toMatchObject(expected);
    }
  });

  it('as an API consumer, I want backend messages preserved without cleanup or appended hints', () => {
    const message = '<title>reasoning_effort is unsupported</title>';
    const raw = new RawOpenAISDKAPIError(400, { message }, 'SDK-composed fallback', new Headers());
    expect(decodeOpenAIError(raw)).toMatchObject({
      kind: 'status',
      message,
      statusCode: 400,
      retryable: false,
    });
  });

  it('as an API consumer, I want numeric stream business codes used only for classification', () => {
    const invalid = decodeOpenAIError(
      new RawOpenAISDKAPIError(
        400,
        { message: 'unsupported image format', code: 'invalid_request_error' },
        'SDK-composed fallback',
        new Headers(),
      ),
      'stream',
    );
    expect(invalid).toMatchObject({
      kind: 'image_format',
      message: 'unsupported image format',
      retryable: false,
    });
    expect(invalid).not.toHaveProperty('statusCode');
    expect(isRetryableError(invalid)).toBe(false);

    const tooLarge = decodeOpenAIError(
      new RawOpenAISDKAPIError(
        413,
        { message: 'request too large', code: 'request_too_large' },
        'SDK-composed fallback',
        new Headers(),
      ),
      'stream',
    );
    expect(tooLarge).toMatchObject({
      kind: 'request_too_large',
      message: 'request too large',
      retryable: false,
    });
    expect(tooLarge).not.toHaveProperty('statusCode');
    expect(isRetryableError(tooLarge)).toBe(false);
  });

  it('as an API consumer, I want request-structure rejections mapped to request_structure', () => {
    const structural = [
      'messages.142: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_01MWFhDRqdbB4nzCJNuWYiun',
      'messages: `tool_use` ids must be unique',
      'text content blocks must be non-empty',
      'Invalid request: text content is empty',
      'first message must use the `user` role',
      'roles must alternate',
      "tool_call_id 'call_abc123' is not found",
      "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'",
      "the message at position 3 with role 'assistant' must not be empty",
    ];
    for (const message of structural) {
      const raw = new RawOpenAISDKAPIError(400, { message }, undefined, new Headers());
      expect(decodeOpenAIError(raw)).toMatchObject({
        kind: 'request_structure',
        statusCode: 400,
        retryable: false,
      });
    }
    const unprocessable = new RawOpenAISDKAPIError(
      422,
      { message: 'roles must alternate' },
      undefined,
      new Headers(),
    );
    expect(decodeOpenAIError(unprocessable)).toMatchObject({
      kind: 'request_structure',
      statusCode: 422,
      retryable: false,
    });
    const unrelated = new RawOpenAISDKAPIError(
      400,
      { message: 'max_tokens must be positive' },
      undefined,
      new Headers(),
    );
    expect(decodeOpenAIError(unrelated)).toMatchObject({
      kind: 'status',
      statusCode: 400,
      retryable: false,
    });
  });

  it('as an API consumer, I want 400 image-format rejections mapped to image_format', () => {
    const imageFormat = [
      'unsupported image format',
      'Could not process image',
      'The image data you provided does not represent a valid image',
      "messages.0.content.1.image.source.base64.media_type: Input should be 'image/jpeg'",
    ];
    for (const message of imageFormat) {
      const raw = new RawOpenAISDKAPIError(400, { message }, undefined, new Headers());
      expect(decodeOpenAIError(raw)).toMatchObject({
        kind: 'image_format',
        statusCode: 400,
        retryable: false,
      });
    }
    const notFormat = [
      'too many images in request',
      'image input is disabled for this model',
      "messages.0.content.1.video.source.base64.media_type: Input should be 'video/mp4'",
    ];
    for (const message of notFormat) {
      const raw = new RawOpenAISDKAPIError(400, { message }, undefined, new Headers());
      expect(decodeOpenAIError(raw)).toMatchObject({
        kind: 'status',
        statusCode: 400,
        retryable: false,
      });
    }
    const wrongStatus = new RawOpenAISDKAPIError(
      422,
      { message: 'unsupported image format' },
      undefined,
      new Headers(),
    );
    expect(decodeOpenAIError(wrongStatus)).toMatchObject({
      kind: 'status',
      statusCode: 422,
      retryable: false,
    });
  });

  it('as an API consumer, I want bare APIError instances classified by message', () => {
    const raw = new RawOpenAISDKAPIError(
      undefined,
      undefined,
      'network connection failed',
      undefined,
    );
    expect(decodeOpenAIError(raw)).toEqual({
      kind: 'connection',
      message: 'network connection failed',
      retryable: true,
    });
  });

  it('as an API consumer, I want OpenAIError wrapped as provider', () => {
    expect(decodeOpenAIError(new RawOpenAISDKError('boom'))).toEqual({
      kind: 'provider',
      message: 'Error: boom',
      retryable: true,
    });
  });

  it('as an API consumer, I want generic Error instances classified by message', () => {
    expect(decodeOpenAIError(new Error('deadline exceeded timeout'))).toEqual({
      kind: 'timeout',
      message: 'deadline exceeded timeout',
      retryable: true,
    });
    expect(decodeOpenAIError(new Error('plain'))).toEqual({
      kind: 'provider',
      message: 'Error: plain',
      retryable: true,
    });
  });

  it('as an API consumer, I want non-error values wrapped as unknown', () => {
    expect(decodeOpenAIError('nope')).toEqual({
      kind: 'unknown',
      message: 'nope',
      retryable: false,
    });
  });
});

describe('retry policy', () => {
  it.each([
    [400, true],
    [503, false],
  ])('uses retryable instead of HTTP status %i', (statusCode, retryable) => {
    const error: LlmRemoteErrorMessage = {
      kind: 'status',
      message: 'backend failure',
      statusCode,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable,
    };
    expect(isRetryableError(error)).toBe(retryable);
  });
});

describe('classifyKimiQuotaError', () => {
  it('as an API consumer, I want structured error codes classified with the backend message preserved', () => {
    const classified = classifyKimiQuotaError({
      status: 429,
      message: 'SDK-composed fallback',
      code: 'exceeded_current_quota_error',
      error: { message: 'backend quota message' },
      requestID: 'req-1',
      headers: new Headers({ 'retry-after': '5', 'x-trace-id': 'trace-1' }),
    });
    expect(classified).toMatchObject({
      kind: 'quota_exhausted',
      message: 'backend quota message',
      statusCode: 429,
      requestId: 'req-1',
      retryAfterMs: 5000,
    });
    expect(classified).toMatchObject({
      headers: { 'x-trace-id': 'trace-1' },
    });
  });

  it('as an Anthropic user, I want quota errors read from the nested response body', () => {
    const classified = classifyKimiQuotaError({
      status: 429,
      message: 'SDK-composed fallback',
      error: {
        type: 'exceeded_current_quota_error',
        error: { message: 'backend anthropic quota message' },
      },
      headers: new Headers(),
    });
    expect(classified).toMatchObject({
      kind: 'quota_exhausted',
      message: 'backend anthropic quota message',
      statusCode: 429,
    });
  });

  it('as an API consumer, I want classification to avoid relying on message wording', () => {
    expect(classifyKimiQuotaError({
      status: 429,
      message: 'insufficient balance',
      error: { message: 'insufficient balance' },
      headers: new Headers(),
    })).toBeUndefined();
  });

  it.each([
    "You've reached your 5-hour usage limit.",
    "You've reached your weekly usage limit. Your quota will be refreshed in the next cycle.",
    "You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle.",
    'You have reached your monthly usage limit for this billing cycle.',
    "You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.",
    "You've reached kimi monthly usage limit for this billing cycle. Your quota will be refreshed in the next cycle.",
    "You've reached the Extra Usage limit set for your account by your organization.",
  ])('as a Kimi subscriber, I want a 403 for a used-up plan reported as quota, not as a login failure: %s', (message) => {
    const headers = new Headers({ 'x-trace-id': 'trace-403' });
    const expected = { kind: 'quota_exhausted', message, statusCode: 403, retryable: false, headers: { 'x-trace-id': 'trace-403' } };
    const error = { type: 'access_terminated_error', message };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(403, { error }, undefined, headers))).toMatchObject(expected);
    expect(kimiAnthropicProtocol.decodeError(RawAnthropicSDKAPIError.generate(403, { type: 'error', error }, undefined, headers))).toMatchObject(expected);
  });

  it.each([
    'Kimi For Coding is currently only available for Coding Agents such as Kimi CLI, Claude Code, Roo Code, Kilo Code, etc.',
    'Your account cannot use this model. See the usage limit page for the plans that can.',
    'Invalid Authentication',
    '',
  ])('as a Kimi user, I want every other 403 to stay an access failure: %s', (message) => {
    const headers = new Headers();
    const error = { type: 'access_terminated_error', message };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(403, { error }, undefined, headers))).toMatchObject({ kind: 'auth', message });
    expect(kimiAnthropicProtocol.decodeError(RawAnthropicSDKAPIError.generate(403, { type: 'error', error }, undefined, headers))).toMatchObject({ kind: 'auth', message });
  });

  it('as a Kimi subscriber, I want a 403 with the quota code reported as quota whatever its wording', () => {
    const error = { type: 'exceeded_current_quota_error', message: 'No quota left.' };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(403, { error }, undefined, new Headers()))).toMatchObject({ kind: 'quota_exhausted', statusCode: 403 });
    expect(kimiAnthropicProtocol.decodeError(RawAnthropicSDKAPIError.generate(403, { type: 'error', error }, undefined, new Headers()))).toMatchObject({ kind: 'quota_exhausted', statusCode: 403 });
  });

  it('as a Kimi user, I want a 401 for a conversation too long for the model reported as context overflow, not as a login failure', () => {
    const message = 'k3-256k supports only 256K context.';
    const expected = { kind: 'context_overflow', message, statusCode: 401 };
    const error = { type: 'invalid_request_error', message };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(401, { error }, undefined, new Headers()))).toMatchObject(expected);
    expect(kimiAnthropicProtocol.decodeError(RawAnthropicSDKAPIError.generate(401, { type: 'error', error }, undefined, new Headers()))).toMatchObject(expected);
  });

  it.each([
    'Invalid Authentication',
    'The API Key appears to be invalid or may have expired.',
    'Your current plan supports only 256K context. Upgrade to use 1M context.',
    'This key supports only organization context.',
    'k3-256k supports only 256K context. Upgrade your plan to use 1M context.',
    '',
  ])('as a Kimi user, I want every other 401 to stay a login failure: %s', (message) => {
    const error = { type: 'invalid_authentication_error', message };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(401, { error }, undefined, new Headers()))).toMatchObject({ kind: 'auth' });
    expect(kimiAnthropicProtocol.decodeError(RawAnthropicSDKAPIError.generate(401, { type: 'error', error }, undefined, new Headers()))).toMatchObject({ kind: 'auth' });
  });

  it('as a Kimi user, I want a rejected key to stay a login failure even when it mentions the usage limit', () => {
    const error = { type: 'invalid_authentication_error', message: "You've reached your 5-hour usage limit." };
    expect(kimiOpenAIProtocol.decodeError(RawOpenAISDKAPIError.generate(401, { error }, undefined, new Headers()))).toMatchObject({ kind: 'auth' });
  });

  it('as an API consumer, I want other statuses ignored even when they carry a quota code', () => {
    expect(classifyKimiQuotaError({
      status: 400,
      code: 'exceeded_current_quota_error',
      error: { message: 'backend quota message' },
    })).toBeUndefined();
  });
});

describe('streaming provider error conversion', () => {
  it('as an OpenAI user, I want diagnostics preserved for unknown stream business codes', () => {
    const converted = decodeOpenAIError(
      new RawOpenAISDKAPIError(
        429,
        { message: 'backend unknown stream failure', code: 'unlisted_business_error' },
        'SDK-composed fallback',
        new Headers({ 'retry-after': '7', 'x-request-id': 'req-openai-unknown' }),
      ),
      'stream',
    );
    expect(converted).toMatchObject({
      kind: 'rate_limit',
      message: 'backend unknown stream failure',
      requestId: 'req-openai-unknown',
      retryAfterMs: 7000,
    });
    expect(converted).not.toHaveProperty('statusCode');
  });

  it('as a Kimi user, I want stream classification to avoid restoring HTTP statuses', () => {
    const openAI = kimiOpenAIProtocol.decodeError(
      new RawOpenAISDKAPIError(
        429,
        { message: 'backend stream quota', code: 'exceeded_current_quota_error' },
        'SDK-composed fallback',
        new Headers({ 'retry-after': '5' }),
      ),
      'stream',
    );
    expect(openAI).toMatchObject({
      kind: 'quota_exhausted',
      message: 'backend stream quota',
      retryAfterMs: 5000,
    });
    expect(openAI).not.toHaveProperty('statusCode', expect.any(Number));

    const anthropic = kimiAnthropicProtocol.decodeError(
      new RawAnthropicSDKAPIError(
        429,
        {
          type: 'error',
          error: {
            type: 'exceeded_current_quota_error',
            message: 'backend anthropic stream quota',
          },
        },
        'SDK-composed fallback',
        new Headers(),
      ),
      'stream',
    );
    expect(anthropic).toMatchObject({
      kind: 'quota_exhausted',
      message: 'backend anthropic stream quota',
    });
    expect(anthropic).not.toHaveProperty('statusCode', expect.any(Number));
  });
});

describe('Anthropic error decoding', () => {
  it('as an API consumer, I want nested backend messages used while preserving real HTTP statuses', () => {
    const raw = new RawAnthropicSDKAPIError(
      503,
      { error: { type: 'overloaded_error', message: 'backend anthropic failure' } },
      'SDK-composed fallback',
      new Headers({ 'retry-after': '4' }),
    );
    expect(convertAnthropicError(raw)).toMatchObject({
      kind: 'overloaded',
      message: 'backend anthropic failure',
      statusCode: 503,
      retryAfterMs: 4000,
    });
  });

  it('as an API consumer, I want structured context codes classified without exposing a stream status', () => {
    const raw = new RawAnthropicSDKAPIError(
      400,
      { error: { type: 'context_length_exceeded' } },
      'SDK-composed fallback',
      new Headers(),
    );
    const converted = convertAnthropicError(raw, 'stream');
    expect(converted).toMatchObject({ kind: 'context_overflow', message: '' });
    expect(converted).toMatchObject({ statusCode: undefined });
    expect(isRetryableError(converted)).toBe(false);
  });

  it('as an API consumer, I want diagnostics preserved for unknown stream business codes', () => {
    const raw = new RawAnthropicSDKAPIError(
      429,
      { error: { type: 'unlisted_business_error', message: 'backend unknown failure' } },
      'SDK-composed fallback',
      new Headers({ 'retry-after': '2' }),
    );
    const converted = convertAnthropicError(raw, 'stream');
    expect(converted).toMatchObject({
      kind: 'rate_limit',
      message: 'backend unknown failure',
      retryAfterMs: 2000,
    });
    expect(converted).not.toHaveProperty('statusCode');
  });

  it('as an API consumer, I want missing backend messages left empty instead of falling back to SDK messages', () => {
    const raw = new RawAnthropicSDKAPIError(
      500,
      { error: { type: 'api_error' } },
      'SDK-composed fallback',
      new Headers(),
    );
    expect(convertAnthropicError(raw)).toMatchObject({ kind: 'status', message: '' });
  });
});

describe('OpenAI-compatible errors sent as plain text', () => {
  it.each([
    { status: 502, text: 'cannot reach the cloud service', kind: 'status', retryable: true },
    { status: 403, text: 'cloud is disabled', kind: 'auth', retryable: false },
    { status: 429, text: 'too many requests', kind: 'rate_limit', retryable: true },
    { status: 400, text: 'maximum context length exceeded', kind: 'context_overflow', retryable: false },
  ])('shows the text of a $status answer and classifies it: $text', ({ status, text, kind, retryable }) => {
    const raw = RawOpenAISDKAPIError.generate(status, { error: text }, undefined, new Headers());
    expect(decodeOpenAIError(raw)).toMatchObject({ kind, message: text, statusCode: status, retryable });
  });

  it('shows the text of an error sent inside a stream', () => {
    const raw = new RawOpenAISDKAPIError(undefined, 'the model failed to generate a response' as unknown as object, undefined, new Headers());
    expect(decodeOpenAIError(raw, 'stream')).toMatchObject({ kind: 'status', message: 'the model failed to generate a response' });
  });
});

const HTML_HEADERS = { 'content-type': 'text/html' };

function htmlPage(title: string): string {
  return `<html>\r\n<head><title>${title}</title></head>\r\n<body><center><h1>${title}</h1></center></body>\r\n</html>\r\n`;
}

const UNPARSED_BODIES = [
  { status: 502, body: htmlPage('502 Bad Gateway'), message: '502 Bad Gateway', kind: 'status', retryable: true },
  { status: 502, body: '<html>bad gateway</html>', message: '', kind: 'status', retryable: true },
  { status: 502, body: '', message: '', kind: 'status', retryable: true },
  { status: 502, body: 'upstream connect error\r\nreset reason: overflow\n', message: 'upstream connect error reset reason: overflow', kind: 'status', retryable: true },
  { status: 500, body: 'x'.repeat(5000), message: `${'x'.repeat(299)}…`, kind: 'status', retryable: true },
  { status: 429, body: htmlPage('429 Too Many Requests'), message: '429 Too Many Requests', kind: 'rate_limit', retryable: true },
  { status: 403, body: 'rate limit: this key cannot use the model', message: 'rate limit: this key cannot use the model', kind: 'auth', retryable: false },
  { status: 404, body: htmlPage('Page not found'), message: 'Page not found', kind: 'status', retryable: false },
  { status: 503, body: 'overloaded', message: 'overloaded', kind: 'status', retryable: true },
] as const;

describe('error bodies that are not JSON', () => {
  it.each(UNPARSED_BODIES)('keeps the readable part of a $status body as the message without reclassifying it: $message', ({ status, body, message, kind, retryable }) => {
    const headers = new Headers(HTML_HEADERS);
    const expected = { kind, message, statusCode: status, retryable };
    expect(decodeOpenAIError(RawOpenAISDKAPIError.generate(status, undefined, body, headers))).toMatchObject(expected);
    expect(convertAnthropicError(RawAnthropicSDKAPIError.generate(status, undefined, body, headers))).toMatchObject(expected);
  });

  it.each([
    { body: htmlPage('413 Request Entity Too Large'), message: '413 Request Entity Too Large', kind: 'request_too_large' },
    { body: '<html><body>Payload Too Large</body></html>', message: '', kind: 'request_too_large' },
    { body: 'http: request body too large', message: 'http: request body too large', kind: 'request_too_large' },
    { body: 'maximum context length exceeded', message: 'maximum context length exceeded', kind: 'context_overflow' },
    { body: 'Request failed', message: 'Request failed', kind: 'status' },
    { body: '', message: '', kind: 'status' },
  ])('classifies a 413 body by its text, as it does for JSON: $body', ({ body, message, kind }) => {
    const headers = new Headers(HTML_HEADERS);
    const expected = { kind, message, statusCode: 413, retryable: false };
    expect(decodeOpenAIError(RawOpenAISDKAPIError.generate(413, undefined, body, headers))).toMatchObject(expected);
    expect(convertAnthropicError(RawAnthropicSDKAPIError.generate(413, undefined, body, headers))).toMatchObject(expected);
  });

  function googleError(status: number, body: string, headers: Record<string, string>) {
    const error = new RawGoogleGenAISDKApiError({
      status,
      message: JSON.stringify({ error: { message: body, code: status, status: 'Bad Gateway' } }),
    });
    attachResponseHeaders(error, headers);
    return error;
  }

  it.each([
    { status: 502, body: htmlPage('502 Bad Gateway'), message: '502 Bad Gateway', kind: 'status' },
    { status: 502, body: '<html>bad gateway</html>', message: '', kind: 'status' },
    { status: 429, body: htmlPage('429 Too Many Requests'), message: '429 Too Many Requests', kind: 'rate_limit' },
    { status: 413, body: htmlPage('413 Request Entity Too Large'), message: '413 Request Entity Too Large', kind: 'request_too_large' },
    { status: 400, body: 'maximum context length exceeded', message: 'maximum context length exceeded', kind: 'context_overflow' },
  ])('shows a Google $status page by its title and still classifies it by its text: $message', ({ status, body, message, kind }) => {
    expect(convertGoogleGenAIError(googleError(status, body, HTML_HEADERS))).toMatchObject({ kind, message, statusCode: status });
  });

  it('keeps a Google message that the backend sent as JSON unchanged', () => {
    const message = '<title>thinkingBudget is unsupported</title>';
    expect(convertGoogleGenAIError(googleError(400, message, { 'content-type': 'application/json' }))).toMatchObject({ message });
  });
});

describe('Google error decoding', () => {
  it('as an API consumer, I want stream business 503 errors to remain retryable without an HTTP status', () => {
    const raw = new RawGoogleGenAISDKApiError({
      status: 503,
      message: `got status: UNAVAILABLE. ${JSON.stringify({
        error: { code: 503, message: 'backend google business 503', status: 'UNAVAILABLE' },
      })}`,
    });
    const converted = convertGoogleGenAIError(raw, 'stream');
    expect(converted).toMatchObject({
      kind: 'status',
      message: 'backend google business 503',
      retryable: true,
    });
    expect(converted).not.toHaveProperty('statusCode');
    expect(isRetryableError(converted)).toBe(true);
    expect(convertGoogleGenAIError(raw)).toMatchObject({
      kind: 'status',
      message: 'backend google business 503',
      statusCode: 503,
    });
  });
});

describe('Google errors without a usable HTTP answer', () => {
  const answered = (code: number, status: string, message: string) => new RawGoogleGenAISDKApiError({
    status: code,
    message: `got status: ${status}. ${JSON.stringify({ error: { code, message, status } })}`,
  });

  it.each([
    { raw: answered(503, 'OVERLOADED', 'The model is overloaded.'), kind: 'overloaded', message: 'The model is overloaded.', retryable: true, statusCode: 503 },
    { raw: answered(529, 'UNAVAILABLE', 'Busy.'), kind: 'overloaded', message: 'Busy.', retryable: true, statusCode: 529 },
    { raw: new Error('The read operation timed out'), kind: 'timeout', message: 'The read operation timed out', retryable: true },
    { raw: new Error('Deadline exceeded'), kind: 'timeout', message: 'Deadline exceeded', retryable: true },
    { raw: new TypeError('fetch failed'), kind: 'connection', message: 'fetch failed', retryable: true },
    { raw: Object.assign(new Error('Permission denied'), { code: 403 }), kind: 'auth', message: 'Permission denied', retryable: false, statusCode: 403 },
    { raw: Object.assign(new Error('Try later'), { code: 503 }), kind: 'status', message: 'Try later', retryable: true, statusCode: 503 },
    { raw: new Error('Unexpected end of JSON input'), kind: 'provider', message: 'GoogleGenAI error: Unexpected end of JSON input', retryable: true },
    { raw: 'aborted', kind: 'unknown', message: 'GoogleGenAI error: aborted', retryable: false },
  ])('tells a user of Gemini what failed and whether trying again can help: $message ($kind)', ({ raw, ...expected }) => {
    expect(convertGoogleGenAIError(raw)).toMatchObject(expected);
  });

  it.each([
    { code: 401, message: 'API key not valid.', kind: 'auth', retryable: false },
    { code: 403, message: 'Permission denied.', kind: 'auth', retryable: false },
    { code: 400, message: 'maximum context length exceeded', kind: 'context_overflow', retryable: false },
    { code: 400, message: 'text content is empty', kind: 'request_structure', retryable: false },
    { code: 500, message: 'the engine is currently overloaded', kind: 'overloaded', retryable: true },
  ])('recovers from an error in the middle of a Gemini answer as from the same error before it: $message', ({ code, message, kind, retryable }) => {
    const converted = convertGoogleGenAIError(answered(code, 'ERROR', message), 'stream');
    expect(converted).toMatchObject({ kind, message, retryable });
    expect(converted).not.toHaveProperty('statusCode');
    expect(convertGoogleGenAIError(Object.assign(new Error(message), { code }), 'stream')).toMatchObject({ kind, message, retryable });
  });
});

describe('OpenAI Responses stream errors', () => {
  function streamError(event: Record<string, unknown>): LlmRemoteErrorMessage {
    let failure: LlmRemoteErrorMessage | undefined;
    const decoder = createOpenAIResponsesDecoder({
      onDelta: () => {},
      onFinish: () => {},
      onMessageId: () => {},
      onUsage: () => {},
      onToolCallEnd: () => {},
      onError: (error) => {
        failure = error;
      },
    });
    decoder.push(event);
    if (failure === undefined) throw new Error('Expected a stream failure');
    return failure;
  }

  it.each([
    ['rate_limit_exceeded', 'rate_limit'],
    ['rate_limit_reached_error', 'rate_limit'],
    ['engine_overloaded_error', 'overloaded'],
    ['insufficient_quota', 'quota_exhausted'],
    ['exceeded_current_quota_error', 'quota_exhausted'],
    ['context_length_exceeded', 'context_overflow'],
  ] as const)('maps structured %s without an HTTP status', (code, kind) => {
    const failure = streamError({ type: 'error', code, message: 'backend responses failure' });
    expect(failure).toMatchObject({ kind, message: 'backend responses failure' });
    expect(failure).not.toHaveProperty('statusCode');
  });

  it('as an API consumer, I want business kinds and HTTP statuses left unmodified when only message text is available', () => {
    const failure = streamError({
      type: 'error',
      code: null,
      message: 'upstream status_code: 429',
    });
    expect(failure).toMatchObject({
      kind: 'status',
      message: 'upstream status_code: 429',
      retryable: true,
    });
    expect(failure).not.toHaveProperty('statusCode');
  });

  it('as an API consumer, I want only known gateway payloads unwrapped without dropping ordinary prose', () => {
    const nested = { code: 'context_length_exceeded', message: 'field invalid' };
    for (const payload of [
      `received error while streaming: ${JSON.stringify(nested)}`,
      JSON.stringify(nested),
    ]) {
      expect(streamError({ message: payload })).toMatchObject({
        kind: 'context_overflow',
        message: 'field invalid',
      });
    }
    const prose = `schema rejected: ${JSON.stringify(nested)}`;
    expect(streamError({ message: prose })).toMatchObject({
      kind: 'status',
      message: prose,
      retryable: true,
    });
  });

  it('as a Responses API user, I want only the response.failed backend error message used', () => {
    const failure = streamError({
      type: 'response.failed',
      response: {
        status: 'failed',
        error: { code: 'engine_overloaded_error', message: 'backend response failure' },
      },
    });
    expect(failure).toMatchObject({ kind: 'overloaded', message: 'backend response failure' });
    expect(failure).not.toHaveProperty('statusCode');
  });

  it('as a Responses API user, I want missing response.failed messages kept empty', () => {
    expect(streamError({ type: 'response.failed', response: { status: 'failed' } })).toEqual({
      kind: 'provider',
      message: '',
      retryable: true,
    });
  });
});

describe('parseRetryAfterMs', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['integer delay seconds', '12', 12_000],
    ['zero delay seconds', '0', 0],
    ['fractional delay seconds above 1s', '1.9', 1_900],
    ['fractional delay seconds below 1s', '0.9', 900],
    ['trimmed delay seconds', ' 2.5 ', 2_500],
    ['IMF-fixdate', 'Tue, 22 Dec 2026 11:02:19 GMT', 3_276],
    ['RFC 850 date', 'Tuesday, 22-Dec-26 11:02:19 GMT', 3_276],
    ['asctime date', 'Tue Dec 22 11:02:19 2026', 3_276],
    ['asctime single-digit day', 'Tue Dec  2 11:02:19 2026', 0],
    ['elapsed HTTP-date clamped to zero', 'Tue, 22 Dec 2026 11:02:10 GMT', 0],
    ['invalid calendar date', 'Tue, 31 Feb 2026 00:00:00 GMT', null],
    ['negative delay seconds', '-1', null],
    ['trailing garbage after digits', '12abc', null],
    ['empty header value', '   ', null],
    ['non-date string', 'later', null],
  ])('parses %s (%s) -> %s', (_label, value, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.parse('Tue, 22 Dec 2026 11:02:19 GMT') - 3_276));
    expect(parseRetryAfterMs(new Headers({ 'retry-after': value }))).toBe(expected);
  });
});
