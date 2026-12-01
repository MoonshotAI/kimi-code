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
  runEncodeFixtures(anthropicProtocol, anthropicEncodeFixtures);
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

describe('Anthropic thinking prefix mismatch encoding', () => {
  const adaptiveModel = {
    spec: { provider: 'anthropic', name: 'claude-fable-5-2', capability: { thinking: true, tool_use: true } },
    thinking: { effort: 'max' },
  };

  it('encodes drop_block binding controls only when adaptive thinking opts in', () => {
    const baseline = anthropicProtocol.encode(testModule({ model: adaptiveModel }));
    expect(baseline.params.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(baseline.betas).toEqual([]);

    const recovered = anthropicProtocol.encode(testModule({
      model: adaptiveModel,
      options: { thinkingPrefixMismatch: 'drop_block' },
    }));
    expect(recovered.params.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    });
    expect(recovered.betas).toEqual(['thinking-binding-controls-2026-08-01']);
    expect(recovered.useBetaApi).toBe(false);

    const betaApi = anthropicProtocol.encode(testModule({
      model: { ...adaptiveModel, thinking: { effort: 'max', keep: 'all' } },
      options: { thinkingPrefixMismatch: 'drop_block' },
    }));
    expect(betaApi.useBetaApi).toBe(true);
    expect(betaApi.betas).toEqual([
      'thinking-binding-controls-2026-08-01',
      'context-management-2025-06-27',
    ]);
    expect(betaApi.params).toMatchObject({
      betas: ['thinking-binding-controls-2026-08-01', 'context-management-2025-06-27'],
    });
  });

  it('never sends block_binding when thinking is disabled or uses budget mode', () => {
    const disabled = anthropicProtocol.encode(testModule({
      model: {
        ...adaptiveModel,
        spec: { ...adaptiveModel.spec, name: 'claude-opus-4-6' },
        thinking: { effort: 'off' },
      },
      options: { thinkingPrefixMismatch: 'drop_block' },
    }));
    expect(disabled.params.thinking).toEqual({ type: 'disabled' });
    expect(disabled.betas).toEqual([]);

    const budget = anthropicProtocol.encode(testModule({
      model: {
        spec: { provider: 'anthropic', name: 'claude-sonnet-4-5', capability: { thinking: true } },
        thinking: { effort: 'high' },
      },
      options: { thinkingPrefixMismatch: 'drop_block' },
    }));
    expect(budget.params.thinking).toEqual({ type: 'enabled', budget_tokens: 32_000 });
    expect(budget.betas).toEqual(['interleaved-thinking-2025-05-14']);
  });
});
