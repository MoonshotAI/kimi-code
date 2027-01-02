import { testModule } from '../../../harness';
import type { OpenAIDecodeFixture } from '../types';

const usage = {
  prompt_tokens: 10,
  completion_tokens: 3,
  prompt_tokens_details: { cached_tokens: 2 },
};

export default {
  name: 'text-and-reasoning',
  chunks: [
    { id: 'chat-1', choices: [{ delta: { reasoning_content: 'reason' } }] },
    { choices: [{ delta: { reasoning_content: ' again', reasoning: ' again' } }] },
    { choices: [{ delta: { content: 'Hello' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage },
  ],
  expected: [
    { type: 'messageId', messageId: 'chat-1' },
    { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'think', think: ' again', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'text', text: 'Hello' } },
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
    {
      type: 'usage',
      usage: {
        inputOther: 8,
        output: 3,
        inputCacheRead: 2,
        inputCacheCreation: 0,
        raw: usage,
      },
    },
  ],
  replay: {
    response: {
      id: 'chat-1',
      choices: [{
        message: { reasoning_content: 'reason', reasoning: 'reason', content: 'Hello' },
        finish_reason: 'stop',
      }],
      usage,
    },
    expected: [
      { type: 'messageId', messageId: 'chat-1' },
      {
        type: 'usage',
        usage: {
          inputOther: 8,
          output: 3,
          inputCacheRead: 2,
          inputCacheCreation: 0,
          raw: usage,
        },
      },
      { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning_content' } },
      { type: 'part', part: { type: 'text', text: 'Hello' } },
      { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
    ],
  },
} satisfies OpenAIDecodeFixture;

export const configuredReasoningAlias = {
  name: 'configured-reasoning-alias',
  module: testModule({ options: { reasoningKey: 'reasoning' } }),
  chunks: [
    { choices: [{ delta: { reasoning_content: 'content', reasoning: 'reason' } }] },
  ],
  expected: [
    { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning' } },
  ],
} satisfies OpenAIDecodeFixture;

export const emptyReasoningAlias = {
  name: 'empty-reasoning-alias',
  chunks: [
    { choices: [{ delta: { reasoning_content: 'reason', reasoning: 'reason' } }] },
    { choices: [{ delta: { reasoning_content: '', reasoning: ' again' } }] },
  ],
  expected: [
    { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'think', think: ' again', reasoningKey: 'reasoning' } },
  ],
  replay: {
    response: {
      choices: [{ message: { reasoning_content: '', reasoning: 'reason' } }],
    },
    expected: [
      { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning' } },
    ],
  },
} satisfies OpenAIDecodeFixture;

export const reasoningContentOnly = {
  name: 'reasoning-content-only',
  chunks: [{ choices: [{ delta: { reasoning_content: 'reason', content: 'Hello' } }] }],
  expected: [
    { type: 'part', part: { type: 'think', think: 'reason', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'text', text: 'Hello' } },
  ],
  replay: {
    response: { choices: [{ message: { reasoning_content: 'reason', content: 'Hello' } }] },
  },
} satisfies OpenAIDecodeFixture;
