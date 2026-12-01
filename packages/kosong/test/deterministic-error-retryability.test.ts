import { describe, expect, it } from 'bun:test';

import { ChatProviderError, isRetryableGenerateError } from '#/errors';
import type { Message } from '#/message';
import { AnthropicChatProvider } from '#/providers/anthropic';
import {
  GoogleGenAIChatProvider,
  messagesToGoogleGenAIContents,
} from '#/providers/google-genai';
import { KimiFiles } from '#/providers/kimi-files';
import { OpenAIResponsesStreamedMessage } from '#/providers/openai-responses';
import { requireProviderApiKey } from '#/providers/request-auth';

/**
 * A deterministic local failure never heals on its own: the same history /
 * configuration is re-sent on every attempt, so the engine's retry layer must
 * not burn attempts on it. Each case below asserts `retryable === false`.
 */

function catchThrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the function to throw');
}

async function catchRejected(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Expected the promise to reject');
    },
    (error: unknown) => error,
  );
}

function expectDeterministic(error: unknown): void {
  expect(error).toBeInstanceOf(ChatProviderError);
  expect((error as ChatProviderError).retryable).toBe(false);
  expect(isRetryableGenerateError(error)).toBe(false);
}

describe('deterministic local errors are not retryable', () => {
  it('requireProviderApiKey: a missing apiKey', () => {
    expectDeterministic(catchThrown(() => requireProviderApiKey('Probe', undefined, undefined)));
  });

  it('anthropic: json_object response format is unsupported', async () => {
    const provider = new AnthropicChatProvider({
      model: 'k25',
      apiKey: 'test-key',
      defaultMaxTokens: 1024,
      stream: false,
    });
    const history: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Extract contact' }], toolCalls: [] },
    ];

    expectDeterministic(
      await catchRejected(
        provider.generate('', [], history, { responseFormat: { type: 'json_object' } }),
      ),
    );
  });

  it('anthropic: a tool message without toolCallId', async () => {
    const provider = new AnthropicChatProvider({
      model: 'k25',
      apiKey: 'test-key',
      defaultMaxTokens: 1024,
      stream: false,
    });
    const history: Message[] = [
      { role: 'tool', content: [{ type: 'text', text: 'result' }], toolCalls: [] },
    ];

    expectDeterministic(await catchRejected(provider.generate('', [], history)));
  });

  it('anthropic: tool call arguments that are not a JSON object', async () => {
    const provider = new AnthropicChatProvider({
      model: 'k25',
      apiKey: 'test-key',
      defaultMaxTokens: 1024,
      stream: false,
    });
    const history: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'search', arguments: '[1, 2]' }],
      },
    ];

    expectDeterministic(await catchRejected(provider.generate('', [], history)));
  });

  it('anthropic: tool call arguments that are not valid JSON', async () => {
    const provider = new AnthropicChatProvider({
      model: 'k25',
      apiKey: 'test-key',
      defaultMaxTokens: 1024,
      stream: false,
    });
    const history: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'search', arguments: '{not json' }],
      },
    ];

    expectDeterministic(await catchRejected(provider.generate('', [], history)));
  });

  it('google-genai: tool call arguments that are not a JSON object', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'search', arguments: '[1, 2]' }],
      },
    ];

    expectDeterministic(catchThrown(() => messagesToGoogleGenAIContents(messages)));
  });

  it('google-genai: tool call arguments that are not valid JSON', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'search', arguments: '{not json' }],
      },
    ];

    expectDeterministic(catchThrown(() => messagesToGoogleGenAIContents(messages)));
  });

  it('google-genai: a tool response without toolCallId', () => {
    const messages: Message[] = [
      { role: 'tool', content: [{ type: 'text', text: 'result' }], toolCalls: [] },
    ];

    expectDeterministic(catchThrown(() => messagesToGoogleGenAIContents(messages)));
  });

  it('google-genai: a duplicated tool response', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'search', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'a' }],
        toolCalls: [],
        toolCallId: 'call-1',
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'b' }],
        toolCalls: [],
        toolCallId: 'call-1',
      },
    ];

    expectDeterministic(catchThrown(() => messagesToGoogleGenAIContents(messages)));
  });

  it('google-genai: a missing tool response', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call-1', name: 'search', arguments: '{}' },
          { type: 'function', id: 'call-2', name: 'search', arguments: '{}' },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'a' }],
        toolCalls: [],
        toolCallId: 'call-1',
      },
    ];

    expectDeterministic(catchThrown(() => messagesToGoogleGenAIContents(messages)));
  });

  it('google-genai: thinking effort "off" on a gemini-4 model', () => {
    const provider = new GoogleGenAIChatProvider({ model: 'gemini-4-argon', apiKey: 'test-key' });

    expectDeterministic(catchThrown(() => provider.withThinking('off')));
  });

  it('kimi-files: a missing video path', async () => {
    const files = new KimiFiles({ apiKey: 'test-key', baseUrl: 'https://api.example/v1' });

    expectDeterministic(
      await catchRejected(files.uploadVideo('Z:/definitely-missing/video.mp4')),
    );
  });

  it('kimi-files: a path whose extension is not a video type', async () => {
    const files = new KimiFiles({ apiKey: 'test-key', baseUrl: 'https://api.example/v1' });
    const notVideo = `${process.cwd()}/package.json`;

    expectDeterministic(await catchRejected(files.uploadVideo(notVideo)));
  });

  it('kimi-files: an in-memory input with a non-video mime type', async () => {
    const files = new KimiFiles({ apiKey: 'test-key', baseUrl: 'https://api.example/v1' });

    expectDeterministic(
      await catchRejected(files.uploadVideo({ data: new Uint8Array([1]), mimeType: 'image/png' })),
    );
  });

  it('openai-responses: a stream event whose type is not a string', async () => {
    const stream = new OpenAIResponsesStreamedMessage(
      (async function* () {
        yield { type: 42 };
      })(),
      true,
    );

    expectDeterministic(
      await catchRejected(
        (async () => {
          for await (const _ of stream) {
            void _;
          }
        })(),
      ),
    );
  });

  it('openai-responses: a function_call output item without a name', async () => {
    const stream = new OpenAIResponsesStreamedMessage(
      { output: [{ type: 'function_call', call_id: 'call-1', arguments: '{}' }] },
      false,
    );

    expectDeterministic(
      await catchRejected(
        (async () => {
          for await (const _ of stream) {
            void _;
          }
        })(),
      ),
    );
  });
});
