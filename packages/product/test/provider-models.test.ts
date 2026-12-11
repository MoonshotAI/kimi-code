import { describe, expect, it } from 'vitest';

import {
  buildModelsRequestHeaders,
  buildModelsUrlCandidates,
  classifyModelsResponse,
  describeModelsNetworkError,
  isModelsTimeoutError,
  NEXT_MODELS_CANDIDATE,
  parseModelsResponseBody,
  redactApiKey,
  sanitizeModelsHeaders,
  sensitiveModelsHeaderValues,
  withoutCredentialHeaders,
} from '../src/provider-models/common';

describe('buildModelsUrlCandidates', () => {
  it('appends /v1/models to a plain root', () => {
    expect(buildModelsUrlCandidates('https://api.siliconflow.cn', 'openai')).toEqual([
      'https://api.siliconflow.cn/v1/models',
    ]);
  });

  it('trims trailing slashes', () => {
    expect(buildModelsUrlCandidates('https://api.example.com/', 'openai')).toEqual([
      'https://api.example.com/v1/models',
    ]);
  });

  it('appends only /models when base already ends with /v1', () => {
    expect(buildModelsUrlCandidates('https://api.openai.com/v1', 'openai')).toEqual([
      'https://api.openai.com/v1/models',
    ]);
  });

  it('keeps non-v1 version segments and falls back to /v1/models', () => {
    expect(buildModelsUrlCandidates('https://open.bigmodel.cn/api/coding/paas/v4', 'openai')).toEqual([
      'https://open.bigmodel.cn/api/coding/paas/v4/models',
      'https://open.bigmodel.cn/api/coding/paas/v4/v1/models',
    ]);
  });

  it('strips the /anthropic compat suffix and tries the API root', () => {
    expect(buildModelsUrlCandidates('https://api.deepseek.com/anthropic', 'anthropic')).toEqual([
      'https://api.deepseek.com/anthropic/v1/models',
      'https://api.deepseek.com/v1/models',
      'https://api.deepseek.com/models',
    ]);
  });

  it('prefers the longest matching suffix', () => {
    expect(buildModelsUrlCandidates('https://api.z.ai/api/anthropic', 'anthropic')).toEqual([
      'https://api.z.ai/api/anthropic/v1/models',
      'https://api.z.ai/v1/models',
      'https://api.z.ai/models',
    ]);
  });

  it('strips other known compat suffixes', () => {
    expect(buildModelsUrlCandidates('https://dashscope.aliyuncs.com/apps/anthropic', 'anthropic')).toEqual([
      'https://dashscope.aliyuncs.com/apps/anthropic/v1/models',
      'https://dashscope.aliyuncs.com/v1/models',
      'https://dashscope.aliyuncs.com/models',
    ]);
    expect(buildModelsUrlCandidates('https://api.stepfun.com/step_plan', 'anthropic')).toEqual([
      'https://api.stepfun.com/step_plan/v1/models',
      'https://api.stepfun.com/v1/models',
      'https://api.stepfun.com/models',
    ]);
  });

  it('does not strip unrelated path segments', () => {
    expect(buildModelsUrlCandidates('https://openrouter.ai/api', 'openai')).toEqual([
      'https://openrouter.ai/api/v1/models',
    ]);
  });

  it('uses /v1beta/models for google-genai', () => {
    expect(buildModelsUrlCandidates('https://generativelanguage.googleapis.com', 'google-genai')).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models',
    ]);
  });

  it('returns no candidates for vertexai and empty base urls', () => {
    expect(buildModelsUrlCandidates('https://example.com', 'vertexai')).toEqual([]);
    expect(buildModelsUrlCandidates('  ', 'openai')).toEqual([]);
  });

  it('deduplicates candidates', () => {
    expect(buildModelsUrlCandidates('https://host.example.com', 'openai')).toHaveLength(1);
  });
});

describe('buildModelsRequestHeaders', () => {
  it('uses a bearer token for openai-family providers', () => {
    expect(buildModelsRequestHeaders('openai', 'sk-test')).toEqual({
      authorization: 'Bearer sk-test',
    });
    expect(buildModelsRequestHeaders('kimi', 'sk-test')).toEqual({
      authorization: 'Bearer sk-test',
    });
  });

  it('uses x-api-key and anthropic headers for anthropic providers', () => {
    expect(buildModelsRequestHeaders('anthropic', 'sk-ant')).toEqual({
      'x-api-key': 'sk-ant',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
  });

  it('uses x-goog-api-key for google-genai providers', () => {
    expect(buildModelsRequestHeaders('google-genai', 'g-key')).toEqual({
      'x-goog-api-key': 'g-key',
    });
  });

  it('omits auth headers when the api key is blank', () => {
    expect(buildModelsRequestHeaders('openai', '  ')).toEqual({});
    expect(buildModelsRequestHeaders('google-genai', '')).toEqual({});
    expect(buildModelsRequestHeaders('anthropic', '')).toEqual({
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
  });
});

describe('sanitizeModelsHeaders', () => {
  it('drops hop-by-hop, browser-controlled, and proxy headers', () => {
    expect(
      sanitizeModelsHeaders({
        Host: 'evil.example.com',
        'Content-Length': '999',
        Connection: 'keep-alive',
        'Keep-Alive': 'timeout=5',
        'Transfer-Encoding': 'chunked',
        Upgrade: 'websocket',
        'Proxy-Authorization': 'Basic abc',
        'Proxy-Connection': 'keep-alive',
        Origin: 'https://evil.example.com',
        Referer: 'https://evil.example.com/',
        Cookie: 'session=1',
        'Sec-Fetch-Mode': 'cors',
        TE: 'trailers',
        'X-Custom-Org': 'acme',
      }),
    ).toEqual({ 'x-custom-org': 'acme' });
  });

  it('rejects invalid header names and CRLF injection in values', () => {
    expect(
      sanitizeModelsHeaders({
        'Bad Header': 'x',
        'X-Inject': 'ok\r\nHost: evil.example.com',
        'X-Null': 'a\0b',
        'X-Valid': '  value  ',
      }),
    ).toEqual({ 'x-valid': 'value' });
  });
});

describe('withoutCredentialHeaders', () => {
  it('keeps only protocol-safe headers and strips credentials and custom headers on cross-origin redirects', () => {
    expect(
      withoutCredentialHeaders({
        accept: 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        Authorization: 'Bearer sk-test',
        'X-Api-Key': 'sk-ant',
        'x-goog-api-key': 'g-key',
        'Api-Key': 'azure-key',
        'CF-Access-Client-Id': 'cf-id',
        'CF-Access-Client-Secret': 'cf-secret',
        'X-Org': 'acme',
        'X-Request-Tag': 'custom-tag',
      }),
    ).toEqual({
      accept: 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
  });
});

describe('sensitiveModelsHeaderValues', () => {
  it('collects custom secret values while skipping generic headers and short values', () => {
    expect(
      sensitiveModelsHeaderValues({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'CF-Access-Client-Secret': '  cf-secret-value  ',
        'X-Api-Key': 'custom-api-key',
        'X-Short': 'abc',
        'X-Empty': '   ',
      }),
    ).toEqual(['cf-secret-value', 'custom-api-key']);
  });

  it('handles missing headers and strips auth scheme prefixes', () => {
    expect(sensitiveModelsHeaderValues(undefined)).toEqual([]);
    expect(
      sensitiveModelsHeaderValues({ Authorization: 'Bearer custom-bearer-token' }),
    ).toEqual(['Bearer custom-bearer-token', 'custom-bearer-token']);
  });
});

describe('parseModelsResponseBody', () => {
  it('parses the OpenAI data format with owned_by', () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [
            { id: 'gpt-4.1', owned_by: 'openai' },
            { id: 'gpt-4.1-mini' },
          ],
        }),
      ),
    ).toEqual([
      { id: 'gpt-4.1', ownedBy: 'openai' },
      { id: 'gpt-4.1-mini' },
    ]);
  });

  it('falls back to the models format with slug', () => {
    expect(
      parseModelsResponseBody(JSON.stringify({ models: [{ slug: 'glm-4.6' }, { id: 'glm-4.5' }] })),
    ).toEqual([{ id: 'glm-4.5' }, { id: 'glm-4.6' }]);
  });

  it('strips the models/ prefix from google model names', () => {
    expect(
      parseModelsResponseBody(JSON.stringify({ models: [{ name: 'models/gemini-2.5-pro' }] })),
    ).toEqual([{ id: 'gemini-2.5-pro' }]);
  });

  it('tolerates a foreign-shaped models field next to data', () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({ data: [{ id: 'gpt-4.1' }], models: 'not-an-array' }),
      ),
    ).toEqual([{ id: 'gpt-4.1' }]);
  });

  it('skips malformed entries and sorts by id', () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({ data: [{ id: 'b-model' }, { nope: 1 }, null, { id: 'a-model' }] }),
      ),
    ).toEqual([{ id: 'a-model' }, { id: 'b-model' }]);
  });

  it('deduplicates repeated model ids keeping the first entry', () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [
            { id: 'm-1', owned_by: 'first' },
            { id: 'm-2' },
            { id: 'm-1', owned_by: 'second' },
            { id: 'm-2' },
          ],
        }),
      ),
    ).toEqual([
      { id: 'm-1', ownedBy: 'first' },
      { id: 'm-2' },
    ]);
  });

  it('trims ids, drops empty names, and dedupes after normalization', () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [
            { id: '  m-1  ' },
            { name: 'models/' },
            { id: '' },
            { id: 'm-1' },
            { name: 'models/  m-2 ' },
          ],
        }),
      ),
    ).toEqual([{ id: 'm-1' }, { id: 'm-2' }]);
  });

  it('returns an empty list for a valid empty response', () => {
    expect(parseModelsResponseBody(JSON.stringify({ data: [] }))).toEqual([]);
  });

  it('returns null for unparseable or unrecognized bodies', () => {
    expect(parseModelsResponseBody('not json')).toBeNull();
    expect(parseModelsResponseBody(JSON.stringify({ object: 'garbage' }))).toBeNull();
    expect(parseModelsResponseBody(JSON.stringify(['array']))).toBeNull();
  });
});

describe('redactApiKey', () => {
  it('redacts raw and URL-encoded occurrences of the key', () => {
    expect(redactApiKey('invalid key sk-a/b+c= or sk-a%2Fb%2Bc%3D', 'sk-a/b+c=')).toBe(
      'invalid key [REDACTED] or [REDACTED]',
    );
    expect(redactApiKey('plain message', '  ')).toBe('plain message');
  });

  it('redacts custom header secrets raw and URL-encoded alongside the api key', () => {
    expect(
      redactApiKey('key sk-test header cf-a/b+c= or cf-a%2Fb%2Bc%3D', 'sk-test', ['cf-a/b+c=']),
    ).toBe('key [REDACTED] header [REDACTED] or [REDACTED]');
    expect(redactApiKey('header cf-secret-only', undefined, ['cf-secret-only'])).toBe(
      'header [REDACTED]',
    );
  });
});

describe('isModelsTimeoutError', () => {
  it('recognizes DOM timeouts, aborts, and undici timeout causes', () => {
    expect(isModelsTimeoutError(new DOMException('timed out', 'TimeoutError'))).toBe(true);
    expect(isModelsTimeoutError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(
      isModelsTimeoutError(
        new TypeError('fetch failed', { cause: Object.assign(new Error('timeout'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) }),
      ),
    ).toBe(true);
    expect(isModelsTimeoutError(new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }))).toBe(false);
  });
});

describe('describeModelsNetworkError', () => {
  it('unwraps undici cause codes for DNS, refused connections, and aggregate errors', () => {
    expect(
      describeModelsNetworkError(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' }),
        }),
      ),
    ).toBe('getaddrinfo ENOTFOUND api.example.com');

    expect(
      describeModelsNetworkError(
        new TypeError('fetch failed', {
          cause: new AggregateError([
            Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' }),
          ]),
        }),
      ),
    ).toBe('connect ECONNREFUSED 127.0.0.1:8080');

    expect(
      describeModelsNetworkError(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
        }),
      ),
    ).toBe('DEPTH_ZERO_SELF_SIGNED_CERT: self-signed certificate');
  });

  it('never includes the api key in network error details', () => {
    expect(
      describeModelsNetworkError(new Error('TLS failure for sk-secret-value'), 'sk-secret-value'),
    ).toBe('TLS failure for [REDACTED]');
  });

  it('redacts api keys straddling the 512-character boundary before truncating network details', () => {
    const key = 'sk-boundary-secret-key-123456';
    const message = `${'a'.repeat(500)}${key}${'b'.repeat(100)}`;
    const detail = describeModelsNetworkError(new Error(message), key);
    expect(detail).toBe(`${'a'.repeat(500)}[REDACTED]${'b'.repeat(100)}`.slice(0, 512));
    expect(detail).not.toContain(key.slice(0, 12));
    expect(detail.length).toBeLessThanOrEqual(512);
  });

  it('redacts custom header secrets before truncating network details', () => {
    const secret = 'cf-network-secret-value-0123456789';
    const headers = {
      'CF-Access-Client-Secret': secret,
      accept: 'application/json',
      'anthropic-version': '2023-06-01',
      'X-Short': 'abc',
    };
    const message = `${'a'.repeat(500)}${secret} application/json 2023-06-01 abc`;
    const detail = describeModelsNetworkError(
      new Error(message),
      undefined,
      sensitiveModelsHeaderValues(headers),
    );
    expect(detail).toBe(`${'a'.repeat(500)}[REDACTED] application/json 2023-06-01 abc`.slice(0, 512));
    expect(detail).not.toContain(secret.slice(0, 12));
    expect(detail.length).toBeLessThanOrEqual(512);
  });
});

describe('classifyModelsResponse', () => {
  it('maps 401/403 to auth errors', () => {
    expect(classifyModelsResponse(401, 'unauthorized', 'sk-test')).toEqual({
      ok: false,
      kind: 'auth',
      status: 401,
      detail: 'Upstream returned HTTP 401 (Unauthorized)',
    });
    expect(classifyModelsResponse(403, '', 'sk-test')).toMatchObject({ ok: false, kind: 'auth', status: 403 });
  });

  it('signals candidate fallback on 404/405', () => {
    expect(classifyModelsResponse(404, 'not found')).toBe(NEXT_MODELS_CANDIDATE);
    expect(classifyModelsResponse(405, '')).toBe(NEXT_MODELS_CANDIDATE);
  });

  it('maps 5xx to http errors and redacts the api key from the body snippet', () => {
    expect(classifyModelsResponse(500, `upstream rejected sk-test ${'x'.repeat(600)}`, 'sk-test')).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: `upstream rejected [REDACTED] ${'x'.repeat(512 - 'upstream rejected [REDACTED] '.length)}`,
    });
  });

  it('redacts api keys straddling the 512-character boundary before truncating error bodies', () => {
    const key = 'sk-boundary-secret-key-123456';
    const body = `${'a'.repeat(500)}${key}${'b'.repeat(100)}`;
    expect(classifyModelsResponse(500, body, key)).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: `${'a'.repeat(500)}[REDACTED]${'b'.repeat(100)}`.slice(0, 512),
    });
  });

  it('redacts custom header secrets before truncating error bodies without mangling generic headers', () => {
    const secret = 'cf-http-secret-value-0123456789';
    const headers = {
      'CF-Access-Client-Secret': secret,
      accept: 'application/json',
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'X-Short': 'abc',
    };
    const body = `${'a'.repeat(500)}${secret} application/json 2023-06-01 abc`;
    expect(
      classifyModelsResponse(500, body, undefined, sensitiveModelsHeaderValues(headers)),
    ).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      detail: `${'a'.repeat(500)}[REDACTED] application/json 2023-06-01 abc`.slice(0, 512),
    });
  });

  it('maps unrecognized 200 bodies to parse errors with detail', () => {
    expect(classifyModelsResponse(200, '<html>login</html>')).toEqual({
      ok: false,
      kind: 'parse',
      detail: 'Expected a JSON object with a data or models array',
    });
  });

  it('returns parsed models on valid 200 bodies', () => {
    expect(classifyModelsResponse(200, JSON.stringify({ data: [{ id: 'm-1' }] }))).toEqual({
      ok: true,
      models: [{ id: 'm-1' }],
    });
  });
});
