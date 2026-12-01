import { describe, expect, it } from 'bun:test';

import { fetch as undiciFetch } from '#/http/undici-npm';
import { AnthropicChatProvider } from '#/providers/anthropic';
import { KimiChatProvider } from '#/providers/kimi';
import { OpenAILegacyChatProvider } from '#/providers/openai-legacy';
import { OpenAIResponsesChatProvider } from '#/providers/openai-responses';

/**
 * Every SDK client must route through `createSharedFetch()` so the shared
 * undici Agent's keep-alive, connection pool, header/body timeouts and system
 * CA bundle actually apply. The SDKs fall back to the global `fetch` when no
 * `fetch` option is passed, so "not the global fetch" proves the adapter
 * supplied its own; "not undici's raw fetch" proves it is the wrapper that
 * attaches the shared dispatcher rather than a bare undici call.
 */

type FetchBearingClient = { fetch: unknown };

function expectSharedFetch(client: FetchBearingClient): void {
  expect(typeof client.fetch).toBe('function');
  expect(client.fetch).not.toBe(globalThis.fetch);
  expect(client.fetch).not.toBe(undiciFetch);
}

describe('adapters route SDK traffic through the shared undici Agent', () => {
  it('anthropic', () => {
    const provider = new AnthropicChatProvider({ model: 'k25', apiKey: 'test-key' });
    const client = (
      provider as unknown as { _buildClient(apiKey: string): FetchBearingClient }
    )._buildClient('test-key');

    expectSharedFetch(client);
  });

  it('openai-legacy', () => {
    const provider = new OpenAILegacyChatProvider({
      model: 'gpt-4.1',
      apiKey: 'test-key',
      baseUrl: 'https://example.com/v1',
    });
    const client = (provider as unknown as { _client: FetchBearingClient })._client;

    expectSharedFetch(client);
  });

  it('openai-responses', () => {
    const provider = new OpenAIResponsesChatProvider({
      model: 'gpt-4.1',
      apiKey: 'test-key',
      baseUrl: 'https://example.com/v1',
    });
    const client = (provider as unknown as { _client: FetchBearingClient })._client;

    expectSharedFetch(client);
  });

  it('kimi (control: already wired before this change)', () => {
    const provider = new KimiChatProvider({ model: 'kimi-k2-turbo-preview', apiKey: 'test-key' });
    const client = (provider as unknown as { _client: FetchBearingClient })._client;

    expectSharedFetch(client);
  });
});
