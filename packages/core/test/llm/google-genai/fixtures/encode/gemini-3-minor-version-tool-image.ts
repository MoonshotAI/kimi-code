import { TEST_MODEL, testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'gemini-3-minor-version-tool-image',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-3.6-flash' },
    },
    messages: [
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'local-call', rawId: 'native-call', name: 'ReadMediaFile', arguments: '{}' }],
      },
      {
        role: 'tool',
        toolCallId: 'local-call',
        content: [
          { type: 'text', text: 'Image loaded.' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
    ],
  }),
  expected: {
    params: {
      model: 'gemini-3.6-flash',
      contents: [
        {
          role: 'model',
          parts: [{ functionCall: { id: 'native-call', name: 'ReadMediaFile', args: {} } }],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'native-call',
                name: 'ReadMediaFile',
                response: { output: 'Image loaded.' },
                parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }],
              },
            },
          ],
        },
      ],
      config: {},
    },
  },
} satisfies GoogleGenAIEncodeFixture;
