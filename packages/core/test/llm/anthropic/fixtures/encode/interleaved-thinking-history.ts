import { testModule } from '../../../harness';
import type { AnthropicEncodeFixture } from '../types';

export default {
  name: 'interleaved-thinking-history',
  module: testModule({
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
          { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
        ],
        toolCalls: [
          { type: 'function', id: 'call_1', name: 'one', arguments: '{}', blockIndex: 1 },
          { type: 'function', id: 'call_2', name: 'two', arguments: '{}', blockIndex: 3 },
        ],
      },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'one' }] },
      { role: 'tool', toolCallId: 'call_2', content: [{ type: 'text', text: 'two' }] },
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
            { type: 'thinking', thinking: 'first', signature: 'signature-1' },
            { type: 'tool_use', id: 'call_1', name: 'one', input: {} },
            { type: 'thinking', thinking: 'second', signature: 'signature-2' },
            { type: 'tool_use', id: 'call_2', name: 'two', input: {} },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_1',
              content: [{ type: 'text', text: 'one' }],
            },
            {
              type: 'tool_result',
              tool_use_id: 'call_2',
              content: [{ type: 'text', text: 'two' }],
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
