import { testModule } from '../../../harness';
import type { OpenAIEncodeFixture } from '../types';

export default {
  name: 'wire-extensions-other-protocol',
  module: testModule({
    messages: [{
      role: 'assistant',
      content: [{
        type: 'text',
        text: 'plain',
        wireExtensions: { anthropic: { signature: 'other-protocol' } },
      }],
      toolCalls: [],
    }],
  }),
  expected: {
    params: {
      model: 'test-model',
      messages: [{ role: 'assistant', content: 'plain' }],
    },
  },
} satisfies OpenAIEncodeFixture;
