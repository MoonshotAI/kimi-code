import { testModule } from '../../../harness';
import type { OpenAIEncodeFixture } from '../types';

export default {
  name: 'reasoning-only-assistant',
  module: testModule({
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Plan first' }] },
      { role: 'assistant', content: [{ type: 'think', think: 'Planning' }], toolCalls: [] },
      { role: 'user', content: [{ type: 'text', text: 'Go on' }] },
    ],
  }),
  expected: {
    params: {
      model: 'test-model',
      reasoning_effort: 'medium',
      messages: [
        { role: 'user', content: 'Plan first' },
        { role: 'assistant', content: '', tool_calls: undefined, reasoning_content: 'Planning' },
        { role: 'user', content: 'Go on' },
      ],
    },
  },
} satisfies OpenAIEncodeFixture;
