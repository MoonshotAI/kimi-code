import { describe, expect, it } from 'vitest';

import { openAIProtocol, type OpenAIRawChunk } from '#/llm/builtin/protocol/openai/index';
import type { StreamedMessagePart } from '#/llm/message';
import type { DecodeSink } from '#/llm/protocol/protocol';
import { passthroughKey } from '#/llm/request';

import {
  accumulatedMessage,
  runDecodeFixtures,
  runEncodeFixtures,
  runTransportFixtures,
  TEST_MODEL,
  testModule,
} from '../harness';
import { openAIDecodeFixtures } from './fixtures/decode';
import { openAIEncodeFixtures } from './fixtures/encode';
import { openAITransportFixtures } from './fixtures/transport';

describe('OpenAI encode fixtures', () => {
  runEncodeFixtures(openAIProtocol, openAIEncodeFixtures);
});

describe('OpenAI decode fixtures', () => {
  runDecodeFixtures(openAIProtocol, openAIDecodeFixtures);
});

describe('OpenAI transport fixtures', () => {
  runTransportFixtures(openAIProtocol, openAITransportFixtures, 'openai-chat');
});

describe('OpenAI Gemini tool-call context', () => {
  const key = passthroughKey(TEST_MODEL.spec, undefined);

  function decodeParts(chunks: Iterable<OpenAIRawChunk>): StreamedMessagePart[] {
    const parts: StreamedMessagePart[] = [];
    const sink: DecodeSink = {
      onDelta: (part) => parts.push(part),
      onFinish: () => {},
      onMessageId: () => {},
      onUsage: () => {},
      onError: () => {},
      onToolCallEnd: () => {},
    };
    const decoder = openAIProtocol.decoder(testModule(), sink);
    for (const chunk of chunks) decoder.push(chunk);
    decoder.end();
    return parts;
  }

  function expectThoughtSignatureRoundTrip(chunks: Iterable<OpenAIRawChunk>): void {
    const assistant = accumulatedMessage(decodeParts(chunks));
    expect(assistant.toolCalls[0]?.extras).toEqual({ existing: 'preserved' });
    expect(assistant.toolCalls[0]?.passthrough).toEqual({
      [key]: { extra_content: { google: { thought_signature: 'sig-tool' } } },
    });

    const nextRequest = openAIProtocol.encode(testModule({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'weather?' }] },
        assistant,
        {
          role: 'tool',
          toolCallId: 'call_1',
          content: [{ type: 'text', text: 'sunny' }],
        },
      ],
    }));
    expect(nextRequest.params.messages[1]).toMatchObject({
      role: 'assistant',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'weather', arguments: '{"city":"sf"}' },
        extra_content: { google: { thought_signature: 'sig-tool' } },
      }],
    });
    const assistantParam = nextRequest.params.messages[1];
    if (assistantParam?.role !== 'assistant' || !Array.isArray(assistantParam.tool_calls)) {
      throw new Error('expected assistant tool_calls');
    }
    expect(Object.keys(assistantParam.tool_calls[0]!).toSorted()).toEqual(['extra_content', 'function', 'id', 'type']);
  }

  it.each(['stream', 'non-stream'] as const)(
    'keeps thought_signature on the request after a %s tool call',
    (mode) => {
      const toolCall = {
        id: 'call_1',
        type: 'function' as const,
        function: { name: 'weather', arguments: '{"city":"sf"}' },
        extras: { existing: 'preserved' },
        extra_content: { google: { thought_signature: 'sig-tool' } },
      };
      const chunks: Iterable<OpenAIRawChunk> = mode === 'stream'
        ? [
            { choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          ]
        : openAIProtocol.replay({
            choices: [{ message: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }],
          });
      expectThoughtSignatureRoundTrip(chunks);
    },
  );

  it.each([
    {
      name: 'extras before extra_content',
      first: { extras: { existing: 'preserved' } },
      second: { extra_content: { google: { thought_signature: 'sig-tool' } } },
    },
    {
      name: 'extra_content before extras',
      first: { extra_content: { google: { thought_signature: 'sig-tool' } } },
      second: { extras: { existing: 'preserved' } },
    },
  ])('merges $name across stream deltas', ({ first, second }) => {
    expectThoughtSignatureRoundTrip([
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              function: { arguments: '{"city":' },
              ...first,
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              function: { name: 'weather', arguments: '"sf"}' },
              ...second,
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  });

  it.each([
    {
      name: 'extras before extra_content',
      first: { extras: { existing: 'preserved' } },
      second: { extra_content: { google: { thought_signature: 'sig-tool' } } },
    },
    {
      name: 'extra_content before extras',
      first: { extra_content: { google: { thought_signature: 'sig-tool' } } },
      second: { extras: { existing: 'preserved' } },
    },
  ])('propagates $name after the function name', ({ first, second }) => {
    expectThoughtSignatureRoundTrip([
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              function: { name: 'weather', arguments: '{"city":' },
              ...first,
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              function: { arguments: '"sf"}' },
              ...second,
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  });

  it('preserves metadata for indexless continuation deltas', () => {
    expectThoughtSignatureRoundTrip([
      {
        choices: [{
          delta: {
            tool_calls: [{
              id: 'call_1',
              function: { name: 'weather', arguments: '{"city":' },
              extras: { existing: 'preserved' },
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              function: { arguments: '"sf"}' },
              extra_content: { google: { thought_signature: 'sig-tool' } },
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  });

  it('buffers indexless metadata that arrives before the function name', () => {
    expectThoughtSignatureRoundTrip([
      {
        choices: [{
          delta: {
            tool_calls: [{
              extra_content: { google: { thought_signature: 'sig-tool' } },
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              id: 'call_1',
              function: { name: 'weather', arguments: '{"city":' },
              extras: { existing: 'preserved' },
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              function: { arguments: '"sf"}' },
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  });

  it.each([
    {
      name: 'extras before extra_content',
      first: { extras: { existing: 'preserved' } },
      second: { extra_content: { google: { thought_signature: 'sig-tool' } } },
    },
    {
      name: 'extra_content before extras',
      first: { extra_content: { google: { thought_signature: 'sig-tool' } } },
      second: { extras: { existing: 'preserved' } },
    },
  ])('merges indexless $name before the function name', ({ first, second }) => {
    expectThoughtSignatureRoundTrip([
      {
        choices: [{
          delta: {
            tool_calls: [{
              id: 'call_1',
              function: { arguments: '{"city":' },
              ...first,
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{ ...second }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              function: { name: 'weather', arguments: '"sf"}' },
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]);
  });

  it('pairs indexless early metadata with parallel tool calls in order', () => {
    const assistant = accumulatedMessage(decodeParts([
      {
        choices: [{
          delta: {
            tool_calls: [
              { extra_content: { google: { thought_signature: 'sig-first' } } },
              { extra_content: { google: { thought_signature: 'sig-second' } } },
            ],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [
              { id: 'call_1', function: { name: 'first', arguments: '{}' } },
              { id: 'call_2', function: { name: 'second', arguments: '{}' } },
            ],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]));
    expect(assistant.toolCalls).toEqual([
      {
        type: 'function',
        id: 'call_1',
        name: 'first',
        arguments: '{}',
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-first' } } } },
      },
      {
        type: 'function',
        id: 'call_2',
        name: 'second',
        arguments: '{}',
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-second' } } } },
      },
    ]);
  });

  it.each([
    {
      name: 'the later name collapses to the first array slot',
      finalDelta: [{ id: 'call_2', function: { name: 'second', arguments: '{}' } }],
      expectedFirstSignature: 'sig-first',
    },
    {
      name: 'the first call continues while the second name arrives in its own slot',
      finalDelta: [
        { extra_content: { google: { thought_signature: 'sig-first-late' } } },
        { id: 'call_2', function: { name: 'second', arguments: '{}' } },
      ],
      expectedFirstSignature: 'sig-first-late',
    },
  ])('keeps indexless metadata on its own slot when $name', ({ finalDelta, expectedFirstSignature }) => {
    const assistant = accumulatedMessage(decodeParts([
      {
        choices: [{
          delta: {
            tool_calls: [
              { extra_content: { google: { thought_signature: 'sig-first' } } },
              { id: 'call_2' },
            ],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [
              { id: 'call_1', function: { name: 'first', arguments: '{}' } },
              { extra_content: { google: { thought_signature: 'sig-second' } } },
            ],
          },
        }],
      },
      { choices: [{ delta: { tool_calls: finalDelta } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]));
    expect(assistant.toolCalls).toEqual([
      {
        type: 'function',
        id: 'call_1',
        name: 'first',
        arguments: '{}',
        passthrough: { [key]: { extra_content: { google: { thought_signature: expectedFirstSignature } } } },
      },
      {
        type: 'function',
        id: 'call_2',
        name: 'second',
        arguments: '{}',
        passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-second' } } } },
      },
    ]);
  });

  it('replays multi-chunk extra_content only for the originating passthrough key', () => {
    const assistant = accumulatedMessage(decodeParts([
      {
        choices: [{
          delta: {
            tool_calls: [{
              extra_content: { google: { thought_signature: 'sig-tool' } },
            }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{
              id: 'call_1',
              function: { name: 'weather', arguments: '{}' },
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]));
    expect(assistant.toolCalls[0]?.extras).toBeUndefined();
    const messages = [
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'weather?' }] },
      assistant,
      {
        role: 'tool' as const,
        toolCallId: 'call_1',
        content: [{ type: 'text' as const, text: 'sunny' }],
      },
    ];
    const sameEndpoint = openAIProtocol.encode(testModule({
      model: { spec: { provider: 'gemini-openai', name: 'gemini-test' } },
      passthroughKey: key,
      messages,
    }));
    expect(sameEndpoint.params.messages[1]).toMatchObject({
      tool_calls: [{ extra_content: { google: { thought_signature: 'sig-tool' } } }],
    });

    const otherModel = openAIProtocol.encode(testModule({
      model: { spec: { provider: 'openai', name: 'gpt-test' } },
      messages,
    }));
    expect(otherModel.params.messages[1]).not.toHaveProperty('tool_calls[0].extra_content');

    const otherBaseUrl = openAIProtocol.encode(testModule({
      passthroughKey: 'https://other.example.com/v1#test-model',
      messages,
    }));
    expect(otherBaseUrl.params.messages[1]).not.toHaveProperty('tool_calls[0].extra_content');
  });

  it('does not create empty extras from null provider metadata', () => {
    const assistant = accumulatedMessage(decodeParts([
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              function: { name: 'weather', arguments: '{}' },
              extras: null,
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]));
    expect(assistant.toolCalls[0]).not.toHaveProperty('extras');
  });
});
