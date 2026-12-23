import { testModule } from '../../../harness';
import type { GoogleGenAITransportFixture } from '../types';

export default {
  name: 'as a Gemini user, I want streamed text and custom headers to use the real HTTP transport',
  module: testModule(),
  endpoint: {
    baseUrl: 'https://example.test/v1beta',
    apiKey: 'test-key',
    headers: { 'x-custom': 'custom' },
  },
  response: {
    headers: { 'x-request-id': 'req-gemini-stream-header' },
    sse: {
      done: false,
      events: [{
        responseId: 'resp-gemini-stream',
        candidates: [{
          content: { role: 'model', parts: [{ text: 'Gemini 你好' }] },
          finishReason: 'STOP',
        }],
      }],
    },
  },
  expected: {
    url: 'https://example.test/v1beta/models/test-model:streamGenerateContent?alt=sse',
    headers: { 'x-goog-api-key': 'test-key', 'x-custom': 'custom' },
    body: {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    },
    outcome: {
      type: 'done',
      requestId: 'req-gemini-stream-header',
      headers: { 'x-request-id': 'req-gemini-stream-header' },
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Gemini 你好' }],
        toolCalls: [],
        attributes: {
          headers: { 'x-request-id': 'req-gemini-stream-header' },
        },
      },
      finish: { finishReason: 'completed', rawFinishReason: 'STOP' },
      messageId: 'resp-gemini-stream',
    },
  },
} satisfies GoogleGenAITransportFixture;
