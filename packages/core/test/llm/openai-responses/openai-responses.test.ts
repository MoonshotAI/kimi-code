import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';

import {
  runDecodeFixtures,
  runEncodeFixtures,
  runTransportFixtures,
  testModule,
} from '../harness';
import { openAIResponsesDecodeFixtures } from './fixtures/decode';
import { openAIResponsesEncodeFixtures } from './fixtures/encode';
import { openAIResponsesTransportFixtures } from './fixtures/transport';

describe('OpenAI Responses encode fixtures', () => {
  runEncodeFixtures(openAIResponsesProtocol, openAIResponsesEncodeFixtures, (request) => acceptanceProblems('openai-responses', request.params));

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
