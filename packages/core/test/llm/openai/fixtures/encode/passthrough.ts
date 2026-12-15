import { testModule } from '../../../harness';
import type { OpenAIEncodeFixture } from '../types';

const key = 'https://relay.example.com/v1#gemini-3-pro';

export default {
  name: 'passthrough',
  module: testModule({
    passthroughKey: key,
    messages: [{
      role: 'assistant',
      content: [{
        type: 'text',
        text: 'checking',
        passthrough: {
          [key]: { type: 'overridden', extra_content: { google: { thought_signature: 'sig-part' } } },
        },
      }],
      toolCalls: [{
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{"city":"Paris"}',
        extras: { thought_signature_b64: 'legacy-extras' },
        passthrough: {
          [key]: {
            id: 'raw_id_should_not_win',
            function: { name: 'raw_name', arguments: '{}' },
            extra_content: { google: { thought_signature: 'sig-tool' } },
          },
        },
      }],
    }],
  }),
  expected: {
    params: {
      model: 'test-model',
      messages: [{
        role: 'assistant',
        content: [{
          type: 'text',
          text: 'checking',
          extra_content: { google: { thought_signature: 'sig-part' } },
        }],
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'weather', arguments: '{"city":"Paris"}' },
          extra_content: { google: { thought_signature: 'sig-tool' } },
        }],
      }],
    },
  },
} satisfies OpenAIEncodeFixture;
