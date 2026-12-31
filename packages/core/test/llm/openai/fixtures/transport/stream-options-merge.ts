import { testModule } from '../../../harness';
import type { OpenAITransportFixture } from '../types';

export default {
  name: 'as an OpenAI user, I want streaming requests to preserve custom stream_options alongside include_usage',
  module: testModule({
    options: {
      extras: {
        stream_options: {
          include_obfuscation: false,
        },
      },
    },
  }),
  endpoint: {
    baseUrl: 'https://example.test/v1',
    apiKey: 'test-key',
  },
  response: {
    headers: { 'x-request-id': 'req-stream-opts-1' },
    sse: {
      events: [
        {
          id: 'chatcmpl-opts-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'test-model',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        },
      ],
    },
  },
  expected: {
    url: 'https://example.test/v1/chat/completions',
    body: {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      stream_options: {
        include_obfuscation: false,
        include_usage: true,
      },
    },
    outcome: {
      type: 'done',
      requestId: 'req-stream-opts-1',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
        toolCalls: [],
      },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      messageId: 'chatcmpl-opts-1',
    },
  },
} satisfies OpenAITransportFixture;
