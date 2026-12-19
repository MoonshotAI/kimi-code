import { TEST_MODEL, testModule } from '../../../harness';
import type { KimiAnthropicTransportFixture } from '../types';

function kfcAnthropicError(
  name: string,
  status: number,
  type: string,
  message: string,
  kind: string,
  retryable: boolean,
): KimiAnthropicTransportFixture {
  return {
    name,
    module: testModule({ model: { ...TEST_MODEL, maxOutputTokens: 1024 } }),
    endpoint: { baseUrl: 'https://example.test', apiKey: 'test-key' },
    stream: false,
    response: {
      status,
      headers: { 'x-trace-id': 'trace-kfc' },
      json: { type: 'error', error: { type, message } },
    },
    expected: {
      url: 'https://example.test/v1/messages',
      body: { stream: false },
      outcome: {
        type: 'failed',
        diagnostics: { requestId: 'trace-kfc' },
        error: { kind, message, statusCode: status, retryable },
      },
    },
  };
}

export const anthropicKfcErrorFixtures: KimiAnthropicTransportFixture[] = [
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want 5-hour quota limits reported as non-retryable quota exhaustion',
    429,
    'rate_limit_error',
    "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.",
    'quota_exhausted',
    false,
  ),
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want insufficient credit balance reported as non-retryable quota exhaustion',
    429,
    'rate_limit_error',
    'Your credit balance is insufficient. To continue, purchase extra usage or upgrade your plan.',
    'quota_exhausted',
    false,
  ),
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want organization Extra Usage exhaustion reported as non-retryable quota exhaustion',
    429,
    'rate_limit_error',
    "Your organization's Extra Usage balance has run out. Please contact your organization admin to add more Extra Usage.",
    'quota_exhausted',
    false,
  ),
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want upstream engine overload reported as overloaded',
    429,
    'rate_limit_error',
    'The engine is currently overloaded, please try again later',
    'overloaded',
    true,
  ),
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want transient request rate limits to stay retryable rate limits',
    429,
    'rate_limit_error',
    "We're receiving too many requests at the moment. Please wait a moment and try again.",
    'rate_limit',
    true,
  ),
  kfcAnthropicError(
    'as a Kimi Anthropic user, I want 403 concurrent request limits reported as retryable rate limits',
    403,
    'permission_error',
    "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
    'rate_limit',
    true,
  ),
];
