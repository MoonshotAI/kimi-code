import type { OpenAIDecodeFixture } from '../types';

export default {
  name: 'duplicate-reasoning-keys',
  chunks: [
    {
      id: 'chat-dup-1',
      choices: [{ delta: { reasoning_content: 'step 1', reasoning: 'step 1' } }],
    },
    {
      choices: [{ delta: { reasoning_content: ' step 2', reasoning: ' step 2' } }],
    },
    { choices: [{ delta: { content: 'Answer' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ],
  expected: [
    { type: 'messageId', messageId: 'chat-dup-1' },
    { type: 'part', part: { type: 'think', think: 'step 1', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'think', think: ' step 2', reasoningKey: 'reasoning_content' } },
    { type: 'part', part: { type: 'text', text: 'Answer' } },
    { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
  ],
  replay: {
    response: {
      id: 'chat-dup-1',
      choices: [
        {
          message: {
            reasoning_content: 'step 1 step 2',
            reasoning: 'step 1 step 2',
            content: 'Answer',
          },
          finish_reason: 'stop',
        },
      ],
    },
    expected: [
      { type: 'messageId', messageId: 'chat-dup-1' },
      {
        type: 'part',
        part: { type: 'think', think: 'step 1 step 2', reasoningKey: 'reasoning_content' },
      },
      { type: 'part', part: { type: 'text', text: 'Answer' } },
      { type: 'finish', finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
    ],
  },
} satisfies OpenAIDecodeFixture;
