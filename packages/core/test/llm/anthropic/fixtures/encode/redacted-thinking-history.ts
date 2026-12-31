import { testModule } from '../../../harness';
import type { AnthropicEncodeFixture } from '../types';

export default {
  name: 'redacted-thinking-history',
  module: testModule({
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'think', think: 'reason', encrypted: 'signature-1' },
          { type: 'think', think: '', encrypted: 'redacted-1', redacted: true },
          { type: 'think', think: '', encrypted: 'signature-omitted' },
        ],
        toolCalls: [{ type: 'function', id: 'call_1', name: 'weather', arguments: '{}' }],
      },
      {
        role: 'tool',
        toolCallId: 'call_1',
        content: [{ type: 'text', text: 'sunny' }],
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
            { type: 'thinking', thinking: 'reason', signature: 'signature-1' },
            { type: 'redacted_thinking', data: 'redacted-1' },
            { type: 'thinking', thinking: '', signature: 'signature-omitted' },
            { type: 'tool_use', id: 'call_1', name: 'weather', input: {} },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_1',
              content: [{ type: 'text', text: 'sunny' }],
              cache_control: { type: 'ephemeral' },
            },
          ],
        },
      ],
    },
    betas: ['interleaved-thinking-2025-05-14'],
    useBetaApi: false,
  },
} satisfies AnthropicEncodeFixture;
