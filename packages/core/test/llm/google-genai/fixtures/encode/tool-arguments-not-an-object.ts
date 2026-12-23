import { testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'tool-arguments-not-an-object',
  module: testModule({
    messages: [{
      role: 'assistant',
      content: [],
      toolCalls: [{ type: 'function', id: 'call_1', name: 'weather', arguments: '[1]' }],
    }],
  }),
  expectedError: /must be a JSON object/,
} satisfies GoogleGenAIEncodeFixture;
