import { testModule } from '../../../harness';
import type { OpenAIResponsesEncodeFixture } from '../types';

const LONG_CALL_ID = `call_${'a'.repeat(70)}`;
const SENT_CALL_ID = `call_${'a'.repeat(59)}`;

export default {
  name: 'long-tool-call-id',
  module: testModule({
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: LONG_CALL_ID, name: 'snap', arguments: '{}' }],
      },
      { role: 'tool', toolCallId: LONG_CALL_ID, content: [{ type: 'text', text: 'shot taken' }] },
    ],
  }),
  expected: {
    params: {
      model: 'test-model',
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
        { type: 'function_call', call_id: SENT_CALL_ID, name: 'snap', arguments: '{}' },
        { type: 'function_call_output', call_id: SENT_CALL_ID, output: [{ type: 'input_text', text: 'shot taken' }] },
      ],
      store: false,
    },
  },
} satisfies OpenAIResponsesEncodeFixture;
