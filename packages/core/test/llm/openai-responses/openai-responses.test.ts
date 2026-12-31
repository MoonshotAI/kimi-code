import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';

import {
  doneOutcome,
  runDecodeFixtures,
  runEncodeFixtures,
  runGenerate,
  runTransportFixtures,
  sseResponse,
  TEST_MODEL,
  testModule,
} from '../harness';
import { openAIResponsesDecodeFixtures } from './fixtures/decode';
import { openAIResponsesEncodeFixtures } from './fixtures/encode';
import { openAIResponsesTransportFixtures } from './fixtures/transport';

describe('OpenAI Responses encode fixtures', () => {
  runEncodeFixtures(openAIResponsesProtocol, openAIResponsesEncodeFixtures, (request) => acceptanceProblems('openai-responses', request.params));

  const spec = { ...TEST_MODEL.spec, maxContextSize: 1024 };

  it.each([-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])(
    'rejects a Responses request with %i tokens left before transport',
    (room) => {
      const module = testModule<never>({ model: { spec, maxOutputTokens: 128 }, usedTokens: 1024 - room });
      expect(() => openAIResponsesProtocol.encode(module)).toThrow(/at least 16/);
    },
  );

  it('rejects an explicitly invalid limit even when the window has room', () => {
    const module = testModule<never>({ model: { spec, maxOutputTokens: 15 }, usedTokens: 100 });
    expect(() => openAIResponsesProtocol.encode(module)).toThrow(/output token limit must be at least 16/);
  });

  it('allows exactly 16 remaining tokens and preserves an omitted output limit', () => {
    const exact = testModule<never>({ model: { spec, maxOutputTokens: 128 }, usedTokens: 1008 });
    expect(openAIResponsesProtocol.encode(exact).params.max_output_tokens).toBe(16);
    const omitted = testModule<never>({ model: { spec, maxOutputTokens: 'none' }, usedTokens: 1024 });
    expect(openAIResponsesProtocol.encode(omitted).params.max_output_tokens).toBeUndefined();
  });

  it('omits unsigned historic thinking blocks while preserving encrypted reasoning items', () => {
    const assistantTurn = (think: { think: string; encrypted?: string }, text: string) => ({
      role: 'assistant' as const,
      content: [{ type: 'think' as const, ...think }, { type: 'text' as const, text }],
      toolCalls: [],
    });
    const userTurn = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
    const request = openAIResponsesProtocol.encode(
      testModule({
        messages: [
          userTurn('Summary'),
          assistantTurn({ think: 'stripped signature plan' }, 'Preserved reply'),
          userTurn('Follow up'),
          assistantTurn({ think: 'fresh plan', encrypted: 'enc-fresh' }, 'Fresh reply'),
          userTurn('Continue'),
        ],
      }),
    );

    expect(acceptanceProblems('openai-responses', request.params)).toEqual([]);
    const input = request.params.input;
    if (!Array.isArray(input)) throw new Error('expected array input');
    expect(input[1]).toEqual({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Preserved reply', annotations: [] }],
    });
    expect(input.filter((item) => item.type === 'reasoning')).toEqual([
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'fresh plan' }], encrypted_content: 'enc-fresh' },
    ]);
  });
});

describe('OpenAI Responses decode fixtures', () => {
  runDecodeFixtures(openAIResponsesProtocol, openAIResponsesDecodeFixtures);
});

describe('OpenAI Responses transport fixtures', () => {
  runTransportFixtures(openAIResponsesProtocol, openAIResponsesTransportFixtures, 'openai-responses');
});

describe('OpenAI Responses plaintext reasoning roundtrip', () => {
  it('as a Responses user, I want streamed plaintext reasoning merged into one part and sent back only as content', async () => {
    const events = [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: 'rs-1', summary: [], content: [] },
      },
      {
        type: 'response.content_part.added',
        output_index: 0,
        item_id: 'rs-1',
        content_index: 0,
        part: { type: 'reasoning_text', text: '' },
      },
      {
        type: 'response.reasoning_text.delta',
        output_index: 0,
        item_id: 'rs-1',
        content_index: 0,
        delta: 'plain ',
      },
      {
        type: 'response.reasoning_text.delta',
        output_index: 0,
        item_id: 'rs-1',
        content_index: 0,
        delta: 'reasoning',
      },
      {
        type: 'response.reasoning_text.done',
        output_index: 0,
        item_id: 'rs-1',
        content_index: 0,
        text: 'plain reasoning',
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          type: 'reasoning',
          id: 'rs-1',
          summary: [],
          content: [{ type: 'reasoning_text', text: 'plain reasoning' }],
        },
      },
      {
        type: 'response.output_text.delta',
        output_index: 1,
        item_id: 'msg-1',
        content_index: 0,
        delta: 'Hello',
      },
      {
        type: 'response.completed',
        response: { id: 'resp-1', status: 'completed', usage: { input_tokens: 5, output_tokens: 4 } },
      },
    ];
    const first = await runGenerate(openAIResponsesProtocol, {
      module: testModule(),
      endpoint: { baseUrl: 'https://example.test/v1', fetch: async () => sseResponse(events) },
      stream: true,
    });
    const settled = doneOutcome(first.outcome).message;
    expect(settled.content).toHaveLength(2);
    expect(settled.content).toMatchObject([
      { type: 'think', think: 'plain reasoning', reasoningKey: 'reasoning_text' },
      { type: 'text', text: 'Hello' },
    ]);

    const next = openAIResponsesProtocol.encode(testModule({
      messages: [
        ...testModule().content.messages,
        { role: 'assistant', content: settled.content, toolCalls: [] },
        { role: 'user', content: [{ type: 'text', text: 'Next' }] },
      ],
    }));
    expect(next.params.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      {
        type: 'reasoning',
        content: [{ type: 'reasoning_text', text: 'plain reasoning' }],
        summary: [],
        encrypted_content: undefined,
      },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Hello', annotations: [] }],
      },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Next' }] },
    ]);
  });
});
