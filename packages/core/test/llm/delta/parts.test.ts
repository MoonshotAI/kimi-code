// Historical coverage: issue #96, #2226 and #2506; PR #3601.
import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';

import type { StreamedMessagePart } from '#/llm/message';

import {
  accumulatedMessage,
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runGenerate,
  testModule,
  useAimockServer,
} from '../harness';

describe('LLM streamed message parts', () => {
  const server = useAimockServer();

  it('as a user, I want reasoning and text parts to keep their order and adjacent text to accumulate', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        events: [
          openAIChunk({ reasoning_content: 'reasoning' }),
          openAIChunk({ content: 'answer' }),
          openAIChunk({ content: ' complete' }),
          openAIChunk({}, { finishReason: 'stop' }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([
      { type: 'think', think: 'reasoning', reasoningKey: 'reasoning_content' },
      { type: 'text', text: 'answer complete' },
    ]);
    expect(result.events.filter((event) => event.type === 'llm.delta.part').map((event) => event.part.type)).toEqual([
      'think',
      'text',
      'text',
    ]);
  });

  it.each([
    {
      difference: 'a signature on the later part',
      parts: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b', meta: { thought_signature_b64: 'sig' } }],
    },
    {
      difference: 'a signature on the earlier part',
      parts: [{ type: 'text', text: 'a', meta: { thought_signature_b64: 'sig' } }, { type: 'text', text: 'b' }],
    },
    {
      difference: 'another content type',
      parts: [{ type: 'text', text: 'a', contentType: 'text/plain' }, { type: 'text', text: 'b', contentType: 'text/markdown' }],
    },
    {
      difference: 'another kind of metadata',
      parts: [{ type: 'text', text: 'a', meta: { kind: 'one' } }, { type: 'text', text: 'b', meta: { kind: 'two' } }],
    },
    {
      difference: 'more metadata',
      parts: [{ type: 'text', text: 'a', meta: { kind: 'one' } }, { type: 'text', text: 'b', meta: { kind: 'one', id: 1 } }],
    },
    {
      difference: 'another metadata value',
      parts: [{ type: 'text', text: 'a', meta: { kind: 'one', id: 1 } }, { type: 'text', text: 'b', meta: { kind: 'one', id: 2 } }],
    },
  ] as { difference: string; parts: StreamedMessagePart[] }[])('keeps streamed text with $difference as a part of its own', ({ parts }) => {
    expect(accumulatedMessage(parts).content).toEqual(parts);
  });

  it('joins streamed text with equal metadata', () => {
    expect(accumulatedMessage([
      { type: 'text', text: 'a', contentType: 'text/plain', meta: { kind: 'one', id: 1 } },
      { type: 'text', text: 'b', contentType: 'text/plain', meta: { kind: 'one', id: 1 } },
      { type: 'text', text: 'c' },
    ]).content).toEqual([{ type: 'text', text: 'abc', contentType: 'text/plain', meta: { kind: 'one', id: 1 } }]);
  });
});
