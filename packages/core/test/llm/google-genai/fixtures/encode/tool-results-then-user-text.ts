import { TEST_MODEL, testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'tool-results-then-user-text',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-2.5-flash' },
    },
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Check Paris and Tokyo.' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_paris', name: 'weather', arguments: '{"city":"Paris"}' },
          { type: 'function', id: 'call_tokyo', name: 'weather', arguments: '{"city":"Tokyo"}' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_paris',
        content: [
          { type: 'text', text: 'sunny' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_tokyo',
        content: [{ type: 'text', text: 'cloudy' }],
      },
      { role: 'user', content: [{ type: 'text', text: 'Summarize the conversation so far.' }] },
    ],
  }),
  expected: {
    params: {
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Check Paris and Tokyo.', thoughtSignature: undefined }],
        },
        {
          role: 'model',
          parts: [
            { functionCall: { id: undefined, name: 'weather', args: { city: 'Paris' } } },
            { functionCall: { id: undefined, name: 'weather', args: { city: 'Tokyo' } } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: undefined,
                name: 'weather',
                response: { output: 'sunny' },
                parts: undefined,
              },
            },
            { inlineData: { mimeType: 'image/png', data: 'AAAA' } },
            {
              functionResponse: {
                id: undefined,
                name: 'weather',
                response: { output: 'cloudy' },
                parts: undefined,
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [{ text: 'Summarize the conversation so far.', thoughtSignature: undefined }],
        },
      ],
      config: {},
    },
  },
} satisfies GoogleGenAIEncodeFixture;
