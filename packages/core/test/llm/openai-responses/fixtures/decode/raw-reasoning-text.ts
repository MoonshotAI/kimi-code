import type { OpenAIResponsesDecodeFixture } from '../types';

const usage = {
  input_tokens: 10,
  output_tokens: 3,
  input_tokens_details: { cached_tokens: 2 },
};

export default {
  name: 'raw-reasoning-text',
  chunks: [
    { type: 'response.reasoning_text.delta', delta: 'thought' },
    { type: 'response.reasoning_text.delta', delta: ' step' },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: { type: 'reasoning', summary: [], encrypted_content: 'encrypted-1' },
    },
    { type: 'response.output_text.delta', delta: 'Answer' },
    {
      type: 'response.completed',
      response: { id: 'resp-1', status: 'completed', usage },
    },
  ],
  expected: [
    { type: 'part', part: { type: 'think', think: 'thought' } },
    { type: 'part', part: { type: 'think', think: ' step' } },
    { type: 'part', part: { type: 'think', think: '', encrypted: 'encrypted-1' } },
    { type: 'part', part: { type: 'text', text: 'Answer' } },
    { type: 'messageId', messageId: 'resp-1' },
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
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'completed' } },
  ],
  replay: {
    response: {
      id: 'resp-1',
      status: 'completed',
      output: [
        {
          type: 'reasoning',
          content: [{ type: 'reasoning_text', text: 'thought step' }],
          encrypted_content: 'encrypted-1',
        },
        { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] },
      ],
      usage,
    },
    expected: [
      { type: 'part', part: { type: 'think', think: 'thought step' } },
      { type: 'part', part: { type: 'think', think: '', encrypted: 'encrypted-1' } },
      { type: 'part', part: { type: 'text', text: 'Answer' } },
      { type: 'messageId', messageId: 'resp-1' },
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
      { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'completed' } },
    ],
  },
} satisfies OpenAIResponsesDecodeFixture;
