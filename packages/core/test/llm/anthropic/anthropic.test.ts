import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';

import {
  runDecodeFixtures,
  runEncodeFixtures,
  runTransportFixtures,
  TEST_MODEL,
  testModule,
} from '../harness';
import { anthropicDecodeFixtures } from './fixtures/decode';
import { anthropicEncodeFixtures } from './fixtures/encode';
import { anthropicTransportFixtures } from './fixtures/transport';

describe('Anthropic encode fixtures', () => {
  runEncodeFixtures(anthropicProtocol, anthropicEncodeFixtures, (request) => acceptanceProblems('anthropic', request.params));
});

describe('Anthropic decode fixtures', () => {
  runDecodeFixtures(anthropicProtocol, anthropicDecodeFixtures);
});

describe('Anthropic transport fixtures', () => {
  runTransportFixtures(anthropicProtocol, anthropicTransportFixtures, 'anthropic');
});
describe('Anthropic output token ceilings', () => {
  it.each([
    { model: 'claude-opus-5-5' },
    { model: 'claude-haiku-5-5' },
  ])('clamps compaction-sized budgets for $model', ({ model }) => {
    const request = anthropicProtocol.encode(testModule({
      model: {
        ...TEST_MODEL,
        spec: {
          ...TEST_MODEL.spec,
          provider: 'anthropic',
          name: model,
          maxContextSize: 1_000_000,
        },
        maxOutputTokens: 131_072,
      },
      usedTokens: 869_827,
    }));

    expect(request.params.max_tokens).toBe(128_000);
  });

  it('preserves smaller explicit budgets and unknown-model behavior', () => {
    const maxTokens = (model: string, maxOutputTokens?: number) => anthropicProtocol.encode(
      testModule({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, provider: 'anthropic', name: model },
          maxOutputTokens,
        },
      }),
    ).params.max_tokens;

    expect(maxTokens('claude-opus-5-5', 64_000)).toBe(64_000);
    expect(maxTokens('claude-unknown-5-5', 130_173)).toBe(130_173);
    expect(maxTokens('claude-unknown-5-5')).toBe(64_000);
  });
});

describe('Anthropic unsigned historic thinking legalization', () => {
  const historyWithUnsignedHistoricThinking = [
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'Compacted summary' }] },
    {
      role: 'assistant' as const,
      content: [
        { type: 'think' as const, think: 'old plan' },
        { type: 'text' as const, text: 'Preserved reply' },
      ],
      toolCalls: [],
    },
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'Next prompt' }] },
    {
      role: 'assistant' as const,
      content: [
        { type: 'think' as const, think: 'fresh plan', encrypted: 'sig-fresh' },
        { type: 'text' as const, text: 'Fresh reply' },
      ],
      toolCalls: [],
    },
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'Follow up' }] },
  ];

  it.each([
    'claude-sonnet-4-5',
    'claude-opus-5-5',
    'claude-opus-5-6',
    'claude-mythos-preview',
    'claude-unknown-future',
  ])('strips unsigned historic thinking blocks on %s while preserving fresh signed thinking', (model) => {
    const request = anthropicProtocol.encode(
      testModule({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, provider: 'anthropic', name: model },
          thinking: { effort: 'medium' },
        },
        messages: historyWithUnsignedHistoricThinking,
      }),
    );

    expect(acceptanceProblems('anthropic', request.params)).toEqual([]);
    expect(request.params.messages[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'Preserved reply' }],
    });
    expect(request.params.messages[3]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'fresh plan', signature: 'sig-fresh' },
        { type: 'text', text: 'Fresh reply' },
      ],
    });
  });

  it('drops an assistant turn that had only unsigned thinking and no text or tool calls', () => {
    const request = anthropicProtocol.encode(
      testModule({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, provider: 'anthropic', name: 'claude-opus-5-6' },
          thinking: { effort: 'medium' },
        },
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Prompt' }] },
          { role: 'assistant', content: [{ type: 'think', think: 'only thought' }], toolCalls: [] },
          { role: 'user', content: [{ type: 'text', text: 'Continue' }] },
        ],
      }),
    );

    expect(acceptanceProblems('anthropic', request.params)).toEqual([]);
    expect(request.params.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Prompt' },
          { type: 'text', text: 'Continue', cache_control: { type: 'ephemeral' } },
        ],
      },
    ]);
  });
});
