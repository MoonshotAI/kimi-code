import { TEST_MODEL, testModule } from '../../../harness';
import type { GoogleGenAIEncodeFixture } from '../types';

export default {
  name: 'media-links-and-system-text',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-2.5-flash' },
    },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Compare these.' },
          { type: 'image_url', imageUrl: { url: 'https://example.com/a.PNG?size=1' } },
          { type: 'image_url', imageUrl: { url: 'https://example.com/photo' } },
          { type: 'audio_url', audioUrl: { url: 'https://example.com/a.wav' } },
          { type: 'audio_url', audioUrl: { url: 'data:audio/ogg;base64,AAAA' } },
          { type: 'video_url', videoUrl: { url: 'https://example.com/clip' } },
          { type: 'video_url', videoUrl: { url: 'data:video/webm;base64,BBBB' } },
        ],
      },
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: 'call', name: 'record', arguments: null }],
      },
      {
        role: 'tool',
        toolCallId: 'call',
        content: [
          { type: 'think', think: 'not for the model' },
          { type: 'text', text: 'recorded' },
          { type: 'video_url', videoUrl: { url: 'data:video/mp4;base64,CCCC' } },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Same scene.' }], toolCalls: [] },
      { role: 'system', content: [{ type: 'text', text: 'Tool loaded.' }, { type: 'text', text: 'Use it.' }] },
      { role: 'system', content: [] },
    ],
  }),
  expected: {
    params: {
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            { text: 'Compare these.', thoughtSignature: undefined },
            { fileData: { fileUri: 'https://example.com/a.PNG?size=1', mimeType: 'image/png' } },
            { fileData: { fileUri: 'https://example.com/photo', mimeType: 'image/jpeg' } },
            { fileData: { fileUri: 'https://example.com/a.wav', mimeType: 'audio/wav' } },
            { inlineData: { mimeType: 'audio/ogg', data: 'AAAA' } },
            { fileData: { fileUri: 'https://example.com/clip', mimeType: 'video/mp4' } },
            { inlineData: { mimeType: 'video/webm', data: 'BBBB' } },
          ],
        },
        { role: 'model', parts: [{ functionCall: { id: undefined, name: 'record', args: {} } }] },
        {
          role: 'user',
          parts: [
            { functionResponse: { id: undefined, name: 'record', response: { output: 'recorded' }, parts: undefined } },
            { inlineData: { mimeType: 'video/mp4', data: 'CCCC' } },
          ],
        },
        { role: 'model', parts: [{ text: 'Same scene.', thoughtSignature: undefined }] },
        { role: 'user', parts: [{ text: '<system>Tool loaded.\nUse it.</system>' }] },
      ],
      config: {},
    },
  },
} satisfies GoogleGenAIEncodeFixture;
