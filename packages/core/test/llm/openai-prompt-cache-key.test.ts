import { afterEach, describe, expect, it } from 'vitest';

import { isOfficialOpenAIBaseUrl } from '#/llm/builtin/protocol/openai-base-url';
import {
  openAIResponsesProtocol,
  type OpenAIResponsesOptions,
} from '#/llm/builtin/protocol/openai-responses/index';
import { openAIProtocol, type OpenAIOptions } from '#/llm/builtin/protocol/openai/index';
import {
  kimiOpenAIProtocol,
  kimiResponsesProtocol,
} from '#/llm/builtin/provider/kimi/protocol';
import { createUserMessage } from '#/llm/message';

import { TEST_MODEL, testModule } from './harness';

const ENV_KEY = 'KIMI_CODE_OPENAI_PROMPT_CACHE_KEY';

afterEach(() => {
  delete process.env[ENV_KEY];
});

function buildModule<TOptions>(options?: TOptions) {
  return testModule<TOptions>({
    model: { ...TEST_MODEL, cacheKey: 'session-1' },
    messages: [createUserMessage('hello')],
    options,
  });
}

describe('isOfficialOpenAIBaseUrl', () => {
  it('treats undefined and api.openai.com hosts as official', () => {
    expect(isOfficialOpenAIBaseUrl(undefined)).toBe(true);
    expect(isOfficialOpenAIBaseUrl('https://api.openai.com/v1')).toBe(true);
    expect(isOfficialOpenAIBaseUrl('https://us.api.openai.com/v1')).toBe(true);
  });

  it('treats third-party and malformed URLs as non-official unless opted in', () => {
    expect(isOfficialOpenAIBaseUrl('https://proxy.example.test/v1')).toBe(false);
    expect(isOfficialOpenAIBaseUrl('not-a-url')).toBe(false);

    process.env[ENV_KEY] = 'TRUE';
    expect(isOfficialOpenAIBaseUrl('https://proxy.example.test/v1')).toBe(true);
  });
});

describe('OpenAI prompt_cache_key gating', () => {
  it('omits prompt_cache_key for third-party OpenAI chat endpoints by default', () => {
    const request = openAIProtocol.encode(
      buildModule<OpenAIOptions>({ baseUrl: 'https://proxy.example.test/v1' }),
    );
    expect(request.params.prompt_cache_key).toBeUndefined();
  });

  it('sends prompt_cache_key for official OpenAI chat endpoints', () => {
    const request = openAIProtocol.encode(
      buildModule<OpenAIOptions>({ baseUrl: 'https://api.openai.com/v1' }),
    );
    expect(request.params.prompt_cache_key).toBe('session-1');
  });

  it('sends prompt_cache_key to third-party OpenAI chat endpoints when opted in via env var', () => {
    process.env[ENV_KEY] = '1';
    const request = openAIProtocol.encode(
      buildModule<OpenAIOptions>({ baseUrl: 'https://proxy.example.test/v1' }),
    );
    expect(request.params.prompt_cache_key).toBe('session-1');
  });

  it('omits prompt_cache_key for third-party OpenAI Responses endpoints by default', () => {
    const request = openAIResponsesProtocol.encode(
      buildModule<OpenAIResponsesOptions>({ baseUrl: 'https://proxy.example.test/v1' }),
    );
    expect(request.params.prompt_cache_key).toBeUndefined();
  });

  it('sends prompt_cache_key for official OpenAI Responses endpoints', () => {
    const request = openAIResponsesProtocol.encode(
      buildModule<OpenAIResponsesOptions>({ baseUrl: 'https://api.openai.com/v1' }),
    );
    expect(request.params.prompt_cache_key).toBe('session-1');
  });

  it('preserves prompt_cache_key for Kimi protocols regardless of baseUrl', () => {
    const chatRequest = kimiOpenAIProtocol.encode(
      buildModule<OpenAIOptions>({ baseUrl: 'https://api.moonshot.ai/v1' }),
    );
    expect(chatRequest.params.prompt_cache_key).toBe('session-1');

    const responsesRequest = kimiResponsesProtocol.encode(
      buildModule<OpenAIResponsesOptions>({ baseUrl: 'https://api.moonshot.ai/v1' }),
    );
    expect(responsesRequest.params.prompt_cache_key).toBe('session-1');
  });
});
