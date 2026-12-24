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
    const request = openAIResponsesProtocol.encode(
      testModule({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Summary' }] },
          {
            role: 'assistant',
            content: [
              { type: 'think', think: 'stripped signature plan' },
              { type: 'text', text: 'Preserved reply' },
            ],
            toolCalls: [],
          },
          { role: 'user', content: [{ type: 'text', text: 'Follow up' }] },
          {
            role: 'assistant',
            content: [
              { type: 'think', think: 'fresh plan', encrypted: 'enc-fresh' },
              { type: 'text', text: 'Fresh reply' },
            ],
            toolCalls: [],
          },
          { role: 'user', content: [{ type: 'text', text: 'Continue' }] },
        ],
      }),
    );

    expect(acceptanceProblems('openai-responses', request.params)).toEqual([]);
    expect(request.params.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Summary' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Preserved reply', annotations: [] }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Follow up' }] },
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'fresh plan' }], encrypted_content: 'enc-fresh' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fresh reply', annotations: [] }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue' }] },
    ]);
  });

  it('drops an assistant turn that had only unsigned thinking and no text or tool calls', () => {
    const request = openAIResponsesProtocol.encode(
      testModule({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Summary' }] },
          { role: 'assistant', content: [{ type: 'think', think: 'only thought' }], toolCalls: [] },
          { role: 'user', content: [{ type: 'text', text: 'Continue' }] },
        ],
      }),
    );

    expect(acceptanceProblems('openai-responses', request.params)).toEqual([]);
    expect(request.params.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Summary' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue' }] },
    ]);
  });
});

describe('OpenAI Responses decode fixtures', () => {
  runDecodeFixtures(openAIResponsesProtocol, openAIResponsesDecodeFixtures);
});

describe('OpenAI Responses transport fixtures', () => {
  runTransportFixtures(openAIResponsesProtocol, openAIResponsesTransportFixtures, 'openai-responses');
});
