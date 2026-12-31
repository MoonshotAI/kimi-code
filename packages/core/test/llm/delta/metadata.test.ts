// Historical coverage: PR #2, #101, #1349, #1448 and #5017.
import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';
import { llmErrorName, llmErrorRequestId, llmOutcomeRequestId, type LlmOutcome } from '#/llm/response';

import {
  aimockEndpoint,
  doneOutcome,
  failedOutcome,
  mountMockResponse,
  openAIChunk,
  rawMockResponse,
  runGenerate,
  testModule,
  useAimockServer,
} from '../harness';

describe('LLM response metadata', () => {
  const server = useAimockServer();

  it('as an API consumer, I want response headers, provider ids, usage and timing preserved in the final outcome', async () => {
    const finish = { finishReason: 'completed', rawFinishReason: 'stop' } as const;
    const usage = {
      prompt_tokens: 8,
      completion_tokens: 2,
      total_tokens: 10,
      prompt_tokens_details: { cached_tokens: 0 },
    };
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      headers: { 'x-request-id': 'req-success' },
      sse: {
        events: [
          openAIChunk({ content: 'hello' }, { id: 'msg-1' }),
          openAIChunk({}, { finishReason: 'stop', usage }),
        ],
      },
    }));
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });
    const done = doneOutcome(result.outcome);

    expect(result.events[2]).toMatchObject({
      type: 'llm.delta.response_header',
      headers: { 'x-request-id': 'req-success' },
    });
    expect(result.events[3]).toMatchObject({ type: 'llm.delta.request_id', requestId: 'req-success' });
    expect(result.events[4]).toMatchObject({ type: 'llm.delta.message_id', messageId: 'msg-1' });
    expect(result.events[6]).toMatchObject({
      type: 'llm.delta.usage',
      usage: {
        inputOther: 8,
        output: 2,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        raw: usage,
      },
    });
    expect(result.events[7]).toMatchObject({ type: 'llm.delta.finish', finish });
    expect(result.events[8]).toMatchObject({
      type: 'llm.delta.timing',
      firstTokenLatencyMs: expect.any(Number),
      streamDurationMs: expect.any(Number),
    });
    expect(done).toMatchObject({
      requestId: 'req-success',
      usage: { inputOther: 8, output: 2 },
      message: { attributes: { messageId: 'msg-1', finish } },
    });
  });

  it.each<{
    label: string;
    probe: string;
    status: number;
    headers: Record<string, string>;
    expectedRequestId: string | undefined;
  }>([
    {
      label: 'x-request-id header on HTTP 429',
      probe: 'req-429',
      status: 429,
      headers: { 'x-request-id': 'req-http-429', 'x-trace-id': 'trace-http-429' },
      expectedRequestId: 'req-http-429',
    },
    {
      label: 'x-trace-id fallback on HTTP 503',
      probe: 'trace-503',
      status: 503,
      headers: { 'x-trace-id': 'trace-http-503' },
      expectedRequestId: 'trace-http-503',
    },
    {
      label: 'blank trace id on HTTP 503',
      probe: 'blank-503',
      status: 503,
      headers: { 'x-trace-id': '   ' },
      expectedRequestId: undefined,
    },
  ])('as an API consumer, I want failed outcomes to carry the error request id without synthetic stream deltas: $label', async ({ probe, status, headers, expectedRequestId }) => {
    const basePath = `/error-probe/${probe}`;
    mountMockResponse(server, `${basePath}/chat/completions`, {
      status,
      headers,
      json: { error: { message: 'request failed', type: 'server_error' } },
    });
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, basePath),
    });
    const failed = failedOutcome(result.outcome);

    expect(failed.requestId).toBe(expectedRequestId);
    expect(result.events.some((event) => event.type === 'llm.delta.request_id')).toBe(false);
    expect(result.events.some((event) => event.type === 'llm.delta.response_header')).toBe(false);
    expect(result.events.at(-1)).toMatchObject({
      type: 'llm.ended',
      outcome: { type: 'failed', requestId: expectedRequestId },
    });
  });

  it('as an API consumer, I want a mid-stream failure to keep the streamed top-level request id over error ids', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-responses', {
      headers: { 'x-request-id': 'req-stream-top', 'x-trace-id': 'trace-stream-fallback' },
      sse: {
        events: [
          { type: 'response.output_text.delta', delta: 'partial' },
          { type: 'error', code: 'server_error', message: 'stream failed' },
        ],
      },
    }));
    const result = await runGenerate(openAIResponsesProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
    });
    const failed = failedOutcome(result.outcome);

    expect(result.events.some((event) => event.type === 'llm.delta.request_id' && event.requestId === 'req-stream-top')).toBe(true);
    expect(failed.requestId).toBe('req-stream-top');
  });

  it('as an SDK consumer, I want stable error names for display and telemetry', () => {
    const status = {
      message: 'failure',
      statusCode: 500,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: true,
    };
    expect(llmErrorName({ kind: 'abort', message: 'failure', retryable: false })).toBe('AbortError');
    expect(llmErrorName({ kind: 'connection', message: 'failure', retryable: true })).toBe('APIConnectionError');
    expect(llmErrorName({ kind: 'timeout', message: 'failure', retryable: true })).toBe('APITimeoutError');
    expect(llmErrorName({
      kind: 'empty_response',
      message: 'failure',
      finishReason: null,
      rawFinishReason: null,
      retryable: true,
    })).toBe('APIEmptyResponseError');
    expect(llmErrorName({ kind: 'context_overflow', ...status })).toBe('APIContextOverflowError');
    expect(llmErrorName({ kind: 'rate_limit', ...status })).toBe('APIProviderRateLimitError');
    expect(llmErrorName({ kind: 'quota_exhausted', ...status })).toBe('APIProviderQuotaExhaustedError');
    expect(llmErrorName({ kind: 'overloaded', ...status })).toBe('APIProviderOverloadedError');
    expect(llmErrorName({ kind: 'status', ...status })).toBe('APIStatusError');
    expect(llmErrorName({ kind: 'auth', ...status })).toBe('APIStatusError');
    expect(llmErrorName({ kind: 'provider', message: 'failure', retryable: false })).toBe('ChatProviderError');
    expect(llmErrorName({ kind: 'provider', message: 'failure', retryable: false, name: 'CustomError' })).toBe('CustomError');
  });

  it('as a support user, I want error request ids to fall back to trace ids when necessary', () => {
    const status = {
      message: 'failure',
      statusCode: 500,
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: true,
    };
    expect(llmErrorRequestId({ kind: 'provider', message: 'failure', retryable: false })).toBeUndefined();
    expect(llmErrorRequestId({
      kind: 'status',
      ...status,
      requestId: 'req-1',
      headers: { 'x-trace-id': 'trace-1' },
    })).toBe('req-1');
    expect(llmErrorRequestId({
      kind: 'status',
      ...status,
      headers: { 'X-Trace-Id': 'trace-1' },
    })).toBe('trace-1');
    expect(llmErrorRequestId({
      kind: 'status',
      ...status,
      headers: { 'x-trace-id': '' },
    })).toBeUndefined();
    expect(llmErrorRequestId({ kind: 'status', ...status })).toBeUndefined();
  });

  it('normalizes failed outcome request ids with top-level priority and blank filtering', () => {
    const status = {
      kind: 'status' as const,
      message: 'failure',
      statusCode: 503,
      requestId: 'req-err',
      retryAfterMs: null,
      headers: { 'x-trace-id': 'trace-err' },
      retryable: true,
    };
    expect(llmOutcomeRequestId({ type: 'failed', requestId: 'req-top', error: status })).toBe('req-top');
    expect(llmOutcomeRequestId({ type: 'failed', error: status })).toBe('req-err');
    expect(llmOutcomeRequestId({ type: 'failed', error: { ...status, requestId: null } })).toBe('trace-err');
    expect(llmOutcomeRequestId({ type: 'failed', error: { ...status, requestId: '   ' } })).toBeUndefined();
    expect(llmOutcomeRequestId({
      type: 'failed',
      error: { ...status, requestId: null, headers: { 'x-trace-id': '  ' } },
    })).toBeUndefined();
    const aborted: LlmOutcome = { type: 'aborted', message: null };
    expect(llmOutcomeRequestId(aborted)).toBeUndefined();
  });
});
