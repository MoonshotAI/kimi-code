import { TEST_MODEL, testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'openai-passthrough-blank-part',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-3-pro-preview' },
    },
    messages: [{
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '',
          passthrough: {
            'https://relay.example.com/v1#gemini-3-pro-preview': {
              extra_content: { google: { thought_signature: 'sig-openai-blank' } },
            },
          },
        },
        { type: 'text', text: '', meta: { thought_signature_b64: 'sig-native-empty' } },
      ],
      toolCalls: [{
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{"city":"sf"}',
        passthrough: {
          'https://relay.example.com/v1#gemini-3-pro-preview': {
            extra_content: { google: { thought_signature: 'sig-openai-tool' } },
          },
        },
      }],
    }],
  }),
  expected: {
    params: {
      model: 'gemini-3-pro-preview',
      contents: [{
        role: 'model',
        parts: [
          { text: '', thoughtSignature: 'sig-native-empty' },
          { functionCall: { name: 'weather', args: { city: 'sf' } } },
        ],
      }],
      config: {},
    },
  },
} satisfies GoogleGenAIEncodeFixture;
