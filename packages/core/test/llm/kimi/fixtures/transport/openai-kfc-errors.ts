import { testModule } from '../../../harness';
import type { KimiOpenAITransportFixture } from '../types';

export const openAIKfcErrorFixtures: KimiOpenAITransportFixture[] = [
  {
    name: 'as a Kimi OpenAI user, I want 403 concurrent request limits reported as retryable rate limits',
    module: testModule(),
    endpoint: { baseUrl: 'https://example.test/v1', apiKey: 'test-key' },
    stream: false,
    response: {
      status: 403,
      headers: { 'x-trace-id': 'trace-kfc-concurrency' },
      json: {
        error: {
          message:
            "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
          type: 'access_terminated_error',
        },
      },
    },
    expected: {
      url: 'https://example.test/v1/chat/completions',
      body: { stream: false },
      outcome: {
        type: 'failed',
        diagnostics: { requestId: 'trace-kfc-concurrency' },
        error: {
          kind: 'rate_limit',
          message:
            "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
          statusCode: 403,
          retryable: true,
        },
      },
    },
  },
];
