import { testModule } from '../../../harness';
import type { OpenAIEncodeFixture } from '../types';

const key = 'https://relay.example.com/v1#gemini-3-pro';
const otherKey = 'https://relay.example.com/v1#other-model';

export default {
  name: 'passthrough-other-model',
  module: testModule({
    passthroughKey: otherKey,
    messages: [{
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '',
          passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-blank' } } } },
        },
        {
          type: 'text',
          text: 'checking',
          passthrough: { [key]: { extra_content: { google: { thought_signature: 'sig-part' } } } },
        },
      ],
      toolCalls: [{
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{"city":"Paris"}',
        extras: { thought_signature_b64: 'legacy-extras' },
        passthrough: {
          [key]: { extra_content: { google: { thought_signature: 'sig-tool' } } },
        },
      }],
    }],
  }),
  expected: {
    params: {
      model: 'test-model',
      messages: [{
        role: 'assistant',
        content: 'checking',
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'weather', arguments: '{"city":"Paris"}' },
        }],
      }],
    },
  },
} satisfies OpenAIEncodeFixture;
