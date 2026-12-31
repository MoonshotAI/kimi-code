import { testModule } from '../../../harness';
import type { KimiOpenAITransportFixture } from '../types';

export default {
  name: 'as a Kimi OpenAI user, I want extra_body stream_options preserved on streaming requests',
  module: testModule({
    options: {
      extras: {
        extra_body: {
          user: 'probe',
          stream_options: {
            include_obfuscation: false,
          },
        },
      },
    },
  }),
  endpoint: { baseUrl: 'https://example.test/v1', apiKey: 'test-key' },
  response: {
    headers: { 'x-trace-id': 'trace-stream-opts' },
    sse: {
      events: [{
        id: 'chat-kimi-opts',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'test-model',
        choices: [{ index: 0, delta: { content: 'kimi' }, finish_reason: 'stop' }],
      }],
    },
  },
  expected: {
    url: 'https://example.test/v1/chat/completions',
    body: {
      stream: true,
      user: 'probe',
      stream_options: {
        include_obfuscation: false,
        include_usage: true,
      },
    },
    outcome: {
      type: 'done',
      requestId: 'trace-stream-opts',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'kimi' }],
        toolCalls: [],
      },
    },
  },
} satisfies KimiOpenAITransportFixture;
