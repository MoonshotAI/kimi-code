import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import type { ContentPart } from '#/llm/message';
import type { ModelThinkingMetadata } from '#/llm/request';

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
describe('Anthropic stop reasons', () => {
  it.each([
    { sent: 'end_turn', finishReason: 'completed' },
    { sent: 'stop_sequence', finishReason: 'completed' },
    { sent: 'max_tokens', finishReason: 'truncated' },
    { sent: 'tool_use', finishReason: 'tool_calls' },
    { sent: 'pause_turn', finishReason: 'paused' },
    { sent: 'refusal', finishReason: 'filtered' },
    { sent: 'a_reason_of_the_future', finishReason: 'other' },
  ])('reports an answer that stopped with $sent as $finishReason', ({ sent, finishReason }) => {
    const finishes: unknown[] = [];
    const decoder = anthropicProtocol.decoder(testModule(), {
      onDelta: () => {},
      onFinish: (finish) => finishes.push(finish),
      onMessageId: () => {},
      onUsage: () => {},
      onError: () => {},
      onToolCallEnd: () => {},
    });
    decoder.push({ type: 'message_delta', delta: { stop_reason: sent, stop_sequence: null }, usage: { output_tokens: 1 } } as never);
    decoder.end();

    expect(finishes).toEqual([{ finishReason, rawFinishReason: sent }]);
  });
});

describe('Anthropic thinking per model version', () => {
  const thinkingOf = (name: string, effort: string, thinking?: ModelThinkingMetadata) => {
    const { params } = anthropicProtocol.encode(testModule({
      model: { spec: { ...TEST_MODEL.spec, provider: 'anthropic', name, thinking }, thinking: { effort } },
    }));
    return { thinking: params.thinking, output_config: params.output_config };
  };
  const budget = { thinking: { type: 'enabled', budget_tokens: 32_000 }, output_config: undefined };
  const budgetWithEffort = { ...budget, output_config: { effort: 'high' } };
  const adaptive = { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' } };

  it.each([
    ['claude-3-7-sonnet-20250219', budget],
    ['claude-3-5-haiku-latest', budget],
    ['claude-3-opus', budget],
    ['claude-opus-4-1-20250805', budget],
    ['claude-sonnet-4-20250514', budget],
    ['claude-sonnet-4-5', budget],
    ['claude-haiku-4-5', budget],
    ['claude-opus-4-5', budgetWithEffort],
    ['claude-opus-4-6', adaptive],
    ['claude-sonnet-4-6', adaptive],
    ['claude-opus-4-8', adaptive],
    ['claude-sonnet-5', adaptive],
    ['claude-haiku-5-5', adaptive],
    ['claude-fable-5', adaptive],
    ['claude-mythos-5', adaptive],
  ])('asks %s to think in the form that this version accepts', (name, expected) => {
    expect(thinkingOf(name, 'high')).toEqual(expected);
  });

  it.each(['claude-3-7-sonnet', 'claude-haiku-4-5', 'claude-opus-4-8'])('can turn thinking off for %s', (name) => {
    expect(thinkingOf(name, 'off')).toEqual({ thinking: { type: 'disabled' }, output_config: undefined });
  });

  it.each(['claude-fable-5', 'claude-mythos-5', 'claude-mythos-preview'])('says that %s cannot stop thinking instead of sending a request it rejects', (name) => {
    expect(() => thinkingOf(name, 'off')).toThrow(`Model '${name}' always reasons and thinking cannot be turned off.`);
  });

  it('follows the thinking form that the user configured for a model over the one its name suggests', () => {
    expect(thinkingOf('claude-sonnet-4-5', 'high', { adaptiveThinking: true })).toEqual(adaptive);
    expect(thinkingOf('claude-opus-4-8', 'high', { adaptiveThinking: false })).toEqual(budget);
    expect(thinkingOf('claude-sonnet-4-5', 'max', { supportEfforts: ['low', 'max'] })).toEqual({ ...adaptive, output_config: { effort: 'max' } });
  });
});

describe('Anthropic media', () => {
  const lowered = (...content: ContentPart[]) => anthropicProtocol.encode(testModule({
    messages: [{ role: 'user', content }],
  })).params.messages[0]!.content;

  it('sends linked and embedded images and videos in the form the API expects', () => {
    expect(lowered(
      { type: 'image_url', imageUrl: { url: 'https://example.com/a.png' } },
      { type: 'video_url', videoUrl: { url: 'https://example.com/a.mp4' } },
      { type: 'video_url', videoUrl: { url: 'data:video/webm;base64,AAAA' } },
    )).toMatchObject([
      { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
      { type: 'video', source: { type: 'url', url: 'https://example.com/a.mp4' } },
      { type: 'video', source: { type: 'base64', media_type: 'video/webm', data: 'AAAA' } },
    ]);
  });

  it.each([
    [{ type: 'image_url', imageUrl: { url: 'data:image/png,AAAA' } }, 'Invalid data URL for image'],
    [{ type: 'video_url', videoUrl: { url: 'data:video/mp4,AAAA' } }, 'Invalid data URL for video'],
    [{ type: 'video_url', videoUrl: { url: 'data:video/x-unknown;base64,AAAA' } }, 'Unsupported media type for base64 video: video/x-unknown'],
  ] as [ContentPart, string][])('names the media it cannot send: %j', (part, message) => {
    expect(() => lowered(part)).toThrow(message);
  });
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
