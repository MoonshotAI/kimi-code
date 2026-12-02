import { testModule } from '../../../harness';
import type { OpenAITransportFixture } from '../types';

export default {
  name: 'as an OpenAI user, I want rate-limit errors to preserve retry metadata',
  module: testModule(),
  endpoint: { baseUrl: 'https://example.test/v1', apiKey: 'test-key' },
  stream: false,
  response: {
    status: 429,
    headers: { 'x-request-id': 'req-rate-limit', 'retry-after': '1' },
    json: {
      error: {
        message: 'slow down',
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      },
    },
  },
  expected: {
    url: 'https://example.test/v1/chat/completions',
    body: { stream: false },
    outcome: {
      type: 'failed',
      error: {
        kind: 'rate_limit',
        route: '/chat/completions',
        message: 'slow down',
        statusCode: 429,
        requestId: 'req-rate-limit',
        retryAfterMs: 1000,
        retryable: true,
      },
    },
  },
} satisfies OpenAITransportFixture;
