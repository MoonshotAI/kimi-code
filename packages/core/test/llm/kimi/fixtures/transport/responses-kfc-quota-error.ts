import { testModule } from '../../../harness';
import type { KimiResponsesTransportFixture } from '../types';

export default {
  name: 'as a Kimi Responses user, I want streamed KFC quota failures reported as non-retryable quota exhaustion',
  module: testModule(),
  endpoint: { baseUrl: 'https://example.test/v1', apiKey: 'test-key' },
  response: {
    headers: { 'x-trace-id': 'trace-responses-quota' },
    sse: {
      events: [
        {
          type: 'response.failed',
          response: {
            id: 'resp-kimi-quota',
            status: 'failed',
            error: {
              code: 'rate_limit_error',
              message: "You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.",
            },
          },
        },
      ],
    },
  },
  expected: {
    url: 'https://example.test/v1/responses',
    body: { stream: true },
    outcome: {
      type: 'failed',
      diagnostics: { requestId: 'trace-responses-quota' },
      error: {
        kind: 'quota_exhausted',
        message: "You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.",
        retryable: false,
      },
    },
  },
} satisfies KimiResponsesTransportFixture;
