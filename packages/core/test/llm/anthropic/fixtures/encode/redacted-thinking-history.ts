import { testModule } from '../../../harness';
import type { AnthropicEncodeFixture } from '../types';

export default {
  name: 'redacted-thinking-history',
  module: testModule({
    messages: [
      {
        role: 'assistant',
        content: [
          {
            type: 'think',
            think: '',
            encrypted: 'opaque-redacted',
            redacted: true,
            blockIndex: 0,
          },
          { type: 'text', text: 'Visible answer', blockIndex: 1 },
        ],
        toolCalls: [],
      },
    ],
  }),
  expected: {
    params: {
      model: 'test-model',
      max_tokens: 64_000,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'redacted_thinking', data: 'opaque-redacted' },
            { type: 'text', text: 'Visible answer', cache_control: { type: 'ephemeral' } },
          ],
        },
      ],
    },
    betas: ['interleaved-thinking-2025-05-14'],
    useBetaApi: false,
  },
} satisfies AnthropicEncodeFixture;
