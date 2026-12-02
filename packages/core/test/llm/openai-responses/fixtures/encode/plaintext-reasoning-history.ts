import { testModule } from '../../../harness';
import type { OpenAIResponsesEncodeFixture } from '../types';

export default {
  name: 'plaintext-reasoning-history',
  module: testModule({
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'think', think: 'first ' },
          { type: 'think', think: 'second' },
          { type: 'think', think: 'third', encrypted: 'resp-1-0' },
          { type: 'text', text: 'Answer' },
        ],
        toolCalls: [],
      },
      { role: 'user', content: [{ type: 'text', text: 'Next' }] },
    ],
  }),
  expected: {
    params: {
      model: 'test-model',
      input: [
        {
          type: 'reasoning',
          content: [
            { type: 'reasoning_text', text: 'first ' },
            { type: 'reasoning_text', text: 'second' },
          ],
          summary: [
            { type: 'summary_text', text: 'first ' },
            { type: 'summary_text', text: 'second' },
          ],
          encrypted_content: undefined,
        },
        {
          type: 'reasoning',
          content: [{ type: 'reasoning_text', text: 'third' }],
          summary: [{ type: 'summary_text', text: 'third' }],
          encrypted_content: 'resp-1-0',
        },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Answer', annotations: [] }],
        },
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Next' }],
        },
      ],
      store: false,
    },
  },
} satisfies OpenAIResponsesEncodeFixture;
