import { describe, expect, it } from 'bun:test';

import { kimiAnthropicTrait } from '#/llm-kimi/trait';
import { UNKNOWN_CAPABILITY } from '#/llm/capability';
import { providerImagePolicy } from '#/llm/media/image-formats';
import {
  createMessageAccumulator,
  createUserMessage,
  type Message,
} from '#/llm/message';
import type { LlmModel } from '#/llm/model';
import { lowerMessage } from '#/llm/requester/bases/anthropic/lower';
import { createAnthropicRequester } from '#/llm/requester/bases/anthropic/requester';
import type { LlmClientContext } from '#/llm/requester/requester';

const routedModel: LlmModel = {
  provider: 'anthropic',
  model: 'test-model',
  capability: UNKNOWN_CAPABILITY,
  baseUrl: 'https://example.test/v1',
};

const HEIC_URL = 'data:image/heic;base64,AAAA';

const message: Message = {
  role: 'user',
  content: [{ type: 'image_url', imageUrl: { url: HEIC_URL } }],
};

const HEIC_BLOCK = {
  type: 'image',
  source: { type: 'base64', data: 'AAAA', media_type: 'image/heic' },
};

function stubAnthropicClient(events: readonly Record<string, unknown>[] = [
  { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]): {
  clientFactory: (request: LlmClientContext) => never;
  body: () => Record<string, unknown>;
} {
  const captured: Record<string, unknown>[] = [];
  return {
    clientFactory: () =>
      ({
        messages: {
          create: (params: Record<string, unknown>) => {
            captured.push(params);
            return {
              withResponse: async () => ({
                data: {
                  async *[Symbol.asyncIterator]() {
                    for (const event of events) yield event;
                  },
                },
                response: new Response(null),
              }),
            };
          },
        },
      }) as never,
    body: () => {
      const last = captured.at(-1);
      if (last === undefined) throw new Error('expected client to be called');
      return last;
    },
  };
}

describe('anthropic lowering of inline images', () => {
  it('forwards a base64 image the Kimi policy accepts even though the route id is anthropic', () => {
    const wire = lowerMessage(message, providerImagePolicy('kimi').acceptedMimes);
    expect(wire[0]?.content[0]).toEqual(HEIC_BLOCK);
  });

  it('refuses a base64 image outside the baseline set when no trait widens it', () => {
    expect(() => lowerMessage(message, providerImagePolicy().acceptedMimes)).toThrow(
      /Unsupported media type for base64 image: image\/heic/,
    );
  });

  it('sends the HEIC block on the wire when Kimi is reached over the Anthropic protocol', async () => {
    const client = stubAnthropicClient();
    const requester = createAnthropicRequester({
      trait: kimiAnthropicTrait,
      clientFactory: client.clientFactory,
    });
    await requester.generate(
      { model: routedModel },
      { messages: [message] },
      { signal: new AbortController().signal },
    );
    const messages = client.body()['messages'] as { content: unknown[] }[];
    expect(messages[0]?.content[0]).toMatchObject(HEIC_BLOCK);
  });
});

describe('anthropic lowering of blank text', () => {
  it('omits blank text kept only for another provider signature', () => {
    const wire = lowerMessage(
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'answer', meta: { thought_signature_b64: 'sig-text' } },
          { type: 'text', text: '', meta: { thought_signature_b64: 'sig-end' } },
        ],
        toolCalls: [{ type: 'function', id: 'call_1', name: 'get_weather', arguments: '{}' }],
      },
      providerImagePolicy().acceptedMimes,
    );
    expect(wire[0]?.content).toEqual([
      { type: 'text', text: 'answer' },
      { type: 'tool_use', id: 'call_1', name: 'get_weather', input: {} },
    ]);
  });
});

describe('anthropic stream accumulation of interleaved thinking', () => {
  it('keeps thinking and tool calls in wire order', async () => {
    const client = stubAnthropicClient([
      { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'first' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'signature-1' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'call_1', name: 'one' },
      },
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{}' },
      },
      { type: 'content_block_stop', index: 1 },
      {
        type: 'content_block_start',
        index: 2,
        content_block: { type: 'thinking', thinking: 'second' },
      },
      {
        type: 'content_block_delta',
        index: 2,
        delta: { type: 'signature_delta', signature: 'signature-2' },
      },
      { type: 'content_block_stop', index: 2 },
      {
        type: 'content_block_start',
        index: 3,
        content_block: { type: 'tool_use', id: 'call_2', name: 'two' },
      },
      {
        type: 'content_block_delta',
        index: 3,
        delta: { type: 'input_json_delta', partial_json: '{}' },
      },
      { type: 'content_block_stop', index: 3 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]);
    const requester = createAnthropicRequester({ clientFactory: client.clientFactory });
    const accumulator = createMessageAccumulator();
    await requester.generate(
      { model: routedModel },
      { messages: [createUserMessage('hi')] },
      {
        signal: new AbortController().signal,
        onEvent: (event) => {
          if (event.type === 'llm.streaming.part') accumulator.push(event.part);
        },
      },
    );

    const message = accumulator.finish();
    expect(message.content).toEqual([
      { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
      { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
    ]);
    expect(message.toolCalls).toEqual([
      { type: 'function', id: 'call_1', name: 'one', arguments: '{}', blockIndex: 1 },
      { type: 'function', id: 'call_2', name: 'two', arguments: '{}', blockIndex: 3 },
    ]);
  });

  it('accumulates redacted thinking with its marker', async () => {
    const client = stubAnthropicClient([
      { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'redacted_thinking', data: 'opaque' },
      },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]);
    const requester = createAnthropicRequester({ clientFactory: client.clientFactory });
    const accumulator = createMessageAccumulator();
    await requester.generate(
      { model: routedModel },
      { messages: [createUserMessage('hi')] },
      {
        signal: new AbortController().signal,
        onEvent: (event) => {
          if (event.type === 'llm.streaming.part') accumulator.push(event.part);
        },
      },
    );

    expect(accumulator.finish().content).toEqual([
      { type: 'think', think: '', encrypted: 'opaque', redacted: true, blockIndex: 0 },
    ]);
  });
});

describe('anthropic lowering of interleaved thinking', () => {
  it('keeps thinking blocks alongside the tool calls they accompany', () => {
    const wire = lowerMessage(
      {
        role: 'assistant',
        content: [
          { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
          { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
        ],
        toolCalls: [
          { type: 'function', id: 'call_1', name: 'one', arguments: '{}', blockIndex: 1 },
          { type: 'function', id: 'call_2', name: 'two', arguments: '{}', blockIndex: 3 },
        ],
      },
      providerImagePolicy().acceptedMimes,
    );
    expect(wire[0]?.content).toEqual([
      { type: 'thinking', thinking: 'first', signature: 'signature-1' },
      { type: 'tool_use', id: 'call_1', name: 'one', input: {} },
      { type: 'thinking', thinking: 'second', signature: 'signature-2' },
      { type: 'tool_use', id: 'call_2', name: 'two', input: {} },
    ]);
  });

  it('passes redacted thinking blocks back unchanged', () => {
    const wire = lowerMessage(
      {
        role: 'assistant',
        content: [
          { type: 'think', think: '', encrypted: 'opaque', redacted: true, blockIndex: 0 },
        ],
        toolCalls: [],
      },
      providerImagePolicy().acceptedMimes,
    );
    expect(wire[0]?.content).toEqual([{ type: 'redacted_thinking', data: 'opaque' }]);
  });
});
