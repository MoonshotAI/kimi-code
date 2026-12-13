import { describe, expect, it } from 'vitest';

import {
  anthropicEndpoint,
  geminiEndpoint,
  kimiEndpoint,
  vertexEndpoint,
} from '#/llm/builtin/provider/endpoints';
import {
  isOpenCodeEndpoint,
  mergeHeaders,
  OPENCODE_SESSION_HEADER,
  resolveEndpoint,
  resolveEndpointDeclaration,
  withOpencodeSessionHeader,
} from '#/llm/endpoint';

describe('LLM endpoint resolution', () => {
  it('as an API consumer, I want default and explicit endpoints resolved at request time', () => {
    expect(resolveEndpointDeclaration(kimiEndpoint, {})).toMatchObject({
      baseUrl: 'https://api.moonshot.ai/v1',
      baseUrlIsDefault: true,
    });
    expect(
      resolveEndpointDeclaration(kimiEndpoint, {
        KIMI_API_KEY: 'key-1',
        KIMI_BASE_URL: 'https://example.test/v1',
      }),
    ).toMatchObject({
      apiKey: 'key-1',
      apiKeyEnvName: 'KIMI_API_KEY',
      baseUrl: 'https://example.test/v1',
      baseUrlEnvName: 'KIMI_BASE_URL',
    });
    expect(
      resolveEndpointDeclaration([anthropicEndpoint, geminiEndpoint], {
        GOOGLE_API_KEY: 'google-key',
        ANTHROPIC_BASE_URL: 'https://example.test/anthropic',
      }),
    ).toMatchObject({
      apiKey: 'google-key',
      apiKeyEnvName: 'GOOGLE_API_KEY',
      baseUrl: 'https://example.test/anthropic',
      baseUrlEnvName: 'ANTHROPIC_BASE_URL',
    });
    expect(
      resolveEndpointDeclaration(vertexEndpoint, {
        VERTEXAI_API_KEY: 'vertex-key',
        GOOGLE_VERTEX_BASE_URL: 'https://example.test/vertex',
      }),
    ).toMatchObject({
      apiKey: 'vertex-key',
      baseUrl: 'https://example.test/vertex',
    });
  });

  it('as an API consumer, I want credential headers merged with credential precedence', async () => {
    const endpoint = await resolveEndpoint({
      baseUrl: 'https://example.test/v1',
      headers: { 'x-shared': 'endpoint', 'x-endpoint': 'yes' },
      credentials: {
        resolve: () => ({
          apiKey: 'key-1',
          headers: { 'x-shared': 'credential', 'x-credential': 'yes' },
        }),
      },
    });
    expect(endpoint).toEqual({
      baseUrl: 'https://example.test/v1',
      apiKey: 'key-1',
      headers: {
        'x-shared': 'credential',
        'x-endpoint': 'yes',
        'x-credential': 'yes',
      },
      fetch: undefined,
    });
    expect(mergeHeaders(undefined, {}, { 'x-test': '1' })).toEqual({
      'x-test': '1',
    });
    expect(mergeHeaders(undefined, {})).toBeUndefined();
  });

  it('matches opencode.ai hosts and attaches x-opencode-session when cacheKey is set', () => {
    expect(isOpenCodeEndpoint('https://opencode.ai/inference/go/openai/v1')).toBe(true);
    expect(isOpenCodeEndpoint('https://api.opencode.ai/v1')).toBe(true);
    expect(isOpenCodeEndpoint('https://notopencode.ai/v1')).toBe(false);
    expect(isOpenCodeEndpoint('https://api.openai.com/v1')).toBe(false);
    expect(isOpenCodeEndpoint(undefined)).toBe(false);
    expect(isOpenCodeEndpoint('not-a-url')).toBe(false);

    expect(
      withOpencodeSessionHeader(
        'https://opencode.ai/inference/go/openai/v1',
        { 'x-custom': '1' },
        'session-123',
      ),
    ).toEqual({
      'x-custom': '1',
      [OPENCODE_SESSION_HEADER]: 'session-123',
    });

    const explicit = { 'X-OpenCode-Session': 'custom-session' };
    expect(withOpencodeSessionHeader('https://opencode.ai/v1', explicit, 'session-123')).toBe(
      explicit,
    );

    const base = { authorization: 'Bearer k' };
    expect(withOpencodeSessionHeader('https://api.openai.com/v1', base, 'session-123')).toBe(base);
    expect(withOpencodeSessionHeader('https://opencode.ai/v1', base, undefined)).toBe(base);
    expect(withOpencodeSessionHeader('https://opencode.ai/v1', base, '')).toBe(base);
  });
});
