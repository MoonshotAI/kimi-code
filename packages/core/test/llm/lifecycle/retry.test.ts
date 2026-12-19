// Historical coverage: issue #451 and #4334; PR #92, #201, #3624, #3734 and #4574.
import { describe, expect, it } from 'vitest';

import { createMediaDegradeRecovery } from '#/llm/builtin/policy/media-degrade';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { mergeLlmPolicies } from '#/llm/policy/policy';
import type { LlmRecovery } from '#/llm/policy/recovery';

import {
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runGenerate,
  testModule,
  useAimockServer,
} from '../harness';

describe('LLM retry boundaries', () => {
  const server = useAimockServer();

  it('as a user, I want a backoff retry to start a fresh requested delta segment', async () => {
    const replies = [
      rawMockResponse('openai-chat', {
        status: 429,
        headers: { 'x-request-id': 'req-failed', 'retry-after': '0.001' },
        json: { error: { message: 'retry', type: 'rate_limit_error' } },
      }),
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-success' },
        sse: {
          events: [openAIChunk(
            { content: 'ok' },
            { finishReason: 'stop', usage: { prompt_tokens: 1, completion_tokens: 1 } },
          )],
        },
      }),
    ];
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => replies[Math.min(sends++, replies.length - 1)]!,
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });
    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(result.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.retry',
      'llm.requested',
      'llm.delta.response_header',
      'llm.delta.request_id',
      'llm.delta.usage',
      'llm.delta.part',
      'llm.delta.finish',
      'llm.delta.timing',
      'llm.ended',
    ]);
    expect(result.events.filter((event) => event.type === 'llm.requested')).toMatchObject([
      { attempt: '1' },
      { attempt: '2' },
    ]);
    const retry = result.events.findIndex((event) => event.type === 'llm.retry');
    expect(result.events[retry]).toMatchObject({
      reason: 'backoff',
      failedAttempt: 1,
      nextAttempt: 2,
      delayMs: expect.any(Number),
    });
    expect(result.events.slice(0, retry).some((event) => event.type.startsWith('llm.delta.'))).toBe(false);
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a Gemini OpenAI-compatible user, I want 429 RetryInfo body delays to drive backoff', async () => {
    let sends = 0;
    server().llm.on({ predicate: () => true }, () => {
      sends += 1;
      if (sends === 1) {
        return rawMockResponse('openai-chat', {
          status: 429,
          json: {
            error: {
              code: 429,
              status: 'RESOURCE_EXHAUSTED',
              message: 'Quota exceeded. Please retry in 0.049s.',
              details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.05s' }],
            },
          },
        });
      }
      return rawMockResponse('openai-chat', {
        sse: {
          events: [openAIChunk(
            { content: 'ok' },
            { finishReason: 'stop', usage: { prompt_tokens: 1, completion_tokens: 1 } },
          )],
        },
      });
    });

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(result.events.find((event) => event.type === 'llm.retry')).toMatchObject({
      reason: 'backoff',
      delayMs: 50,
    });
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a user, I want exhausted 429 retries to report retry count and suggested wait', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      status: 429,
      json: {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'Quota exceeded.',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.001s' }],
        },
      },
    }));

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });

    expect(result.outcome.type).toBe('failed');
    if (result.outcome.type !== 'failed') throw new Error('expected failure');
    expect(result.outcome.error).toMatchObject({
      kind: 'rate_limit',
      statusCode: 429,
      retryAfterMs: 1,
    });
    expect(result.outcome.error.message).toContain('Quota exceeded.');
    expect(result.outcome.error.message).toContain('2 attempts (1 retry)');
    expect(result.outcome.error.message).toContain('1s');
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a user, I want non-retried quota errors left without a retry-exhaustion hint', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      status: 429,
      json: {
        error: {
          message: 'billing quota exhausted',
          code: 'insufficient_quota',
          type: 'insufficient_quota',
        },
      },
    }));

    const quota = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });

    expect(quota.outcome.type).toBe('failed');
    if (quota.outcome.type !== 'failed') throw new Error('expected quota failure');
    expect(quota.outcome.error.message).toBe('billing quota exhausted');
    expect(server().llm.getRequests()).toHaveLength(1);
  });

  it('as a user, I want recovery to rewrite the next real request and start a fresh delta segment', async () => {
    const recovery: LlmRecovery = {
      propose: ({ appliedRecoveries }) => appliedRecoveries.length > 0
        ? undefined
        : {
            strategy: 'test-recovery',
            action: 'rewrite',
            rewrite: (request) => ({
              ...request,
              model: { ...request.model, cacheKey: 'recovered' },
            }),
          },
    };
    const replies = [
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-failed' },
        sse: { events: [openAIChunk({ content: 'partial' })] },
      }),
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-success' },
        sse: { events: [openAIChunk({ content: 'ok' }, { finishReason: 'stop' })] },
      }),
    ];
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => replies[Math.min(sends++, replies.length - 1)]!,
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [recovery] },
    });
    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(result.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.delta.response_header',
      'llm.delta.request_id',
      'llm.delta.part',
      'llm.delta.timing',
      'llm.retry',
      'llm.requested',
      'llm.delta.response_header',
      'llm.delta.request_id',
      'llm.delta.part',
      'llm.delta.finish',
      'llm.delta.timing',
      'llm.ended',
    ]);
    expect(result.events.filter((event) => event.type === 'llm.requested')).toHaveLength(2);
    const retry = result.events.findIndex((event) => event.type === 'llm.retry');
    expect(result.events[retry]).toMatchObject({
      reason: 'recovery',
      strategy: 'test-recovery',
      action: 'rewrite',
      message: { content: [{ type: 'text', text: 'partial' }] },
    });
    expect(result.events.slice(0, retry).some((event) => event.type === 'llm.delta.finish')).toBe(false);
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toMatchObject({ prompt_cache_key: 'recovered' });
  });

  it('as a user, I want an interrupted tool-call stream to retry without leaking prior toolCallId or arguments into the next attempt', async () => {
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => {
        sends += 1;
        if (sends === 1) {
          return rawMockResponse('openai-chat', {
            headers: { 'x-request-id': 'req-cut' },
            sse: {
              events: [
                openAIChunk({
                  tool_calls: [{
                    index: 0,
                    id: 'call_old',
                    type: 'function',
                    function: { name: 'weather', arguments: '{"city":"Par' },
                  }],
                }),
                openAIChunk({
                  tool_calls: [{ index: 0, function: { arguments: 'is' } }],
                }),
              ],
            },
          });
        }
        return rawMockResponse('openai-chat', {
          headers: { 'x-request-id': 'req-retried' },
          sse: {
            events: [
              openAIChunk({
                tool_calls: [{
                  index: 0,
                  id: 'call_new',
                  type: 'function',
                  function: { name: 'weather', arguments: '{"city":"' },
                }],
              }),
              openAIChunk({
                tool_calls: [{ index: 0, function: { arguments: 'Tokyo"}' } }],
              }),
              openAIChunk({}, { finishReason: 'tool_calls', usage: { prompt_tokens: 2, completion_tokens: 3 } }),
            ],
          },
        });
      },
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });

    const retryIndex = result.events.findIndex((event) => event.type === 'llm.retry');
    expect(result.events[retryIndex]).toMatchObject({ type: 'llm.retry', reason: 'backoff' });
    const fragmentsBeforeRetry = result.events.slice(0, retryIndex).flatMap((event) =>
      event.type === 'llm.delta.part' && event.part.type === 'tool_call_part' ? [event.part] : []);
    const fragmentsAfterRetry = result.events.slice(retryIndex + 1).flatMap((event) =>
      event.type === 'llm.delta.part' && event.part.type === 'tool_call_part' ? [event.part] : []);
    expect(fragmentsBeforeRetry).toEqual([
      { type: 'tool_call_part', argumentsPart: 'is', index: 0, toolCallId: 'call_old' },
    ]);
    expect(fragmentsAfterRetry).toEqual([
      { type: 'tool_call_part', argumentsPart: 'Tokyo"}', index: 0, toolCallId: 'call_new' },
    ]);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_new', name: 'weather', arguments: '{"city":"Tokyo"}' },
    ]);
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a user, I want recovery after an unfinished tool-call stream to reset stream index bindings', async () => {
    const recovery: LlmRecovery = {
      propose: ({ appliedRecoveries }) => appliedRecoveries.length > 0
        ? undefined
        : {
            strategy: 'test-recovery',
            action: 'rewrite',
            rewrite: (request) => ({
              ...request,
              model: { ...request.model, cacheKey: 'recovered' },
            }),
          },
    };
    const replies = [
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              tool_calls: [{
                index: 0,
                id: 'call_old',
                type: 'function',
                function: { name: 'weather', arguments: '{"city":' },
              }],
            }),
            openAIChunk({
              tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }],
            }),
          ],
        },
      }),
      rawMockResponse('openai-chat', {
        sse: {
          events: [
            openAIChunk({
              tool_calls: [{
                index: 0,
                id: 'call_new',
                type: 'function',
                function: { name: 'search', arguments: '' },
              }],
            }),
            openAIChunk({
              tool_calls: [{ index: 0, function: { arguments: '{"query":"moon"}' } }],
            }),
            openAIChunk({}, { finishReason: 'tool_calls' }),
          ],
        },
      }),
    ];
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => replies[Math.min(sends++, replies.length - 1)]!,
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [recovery] },
    });

    const retryIndex = result.events.findIndex((event) => event.type === 'llm.retry');
    expect(result.events[retryIndex]).toMatchObject({ type: 'llm.retry', reason: 'recovery' });
    const fragments = result.events.slice(retryIndex + 1).flatMap((event) =>
      event.type === 'llm.delta.part' && event.part.type === 'tool_call_part' ? [event.part] : []);
    expect(fragments).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"query":"moon"}', index: 0, toolCallId: 'call_new' },
    ]);
    expect(doneOutcome(result.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_new', name: 'search', arguments: '{"query":"moon"}' },
    ]);
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a user, I want aborting backoff to prevent another provider request', async () => {
    const controller = new AbortController();
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      status: 429,
      headers: { 'retry-after': '60' },
      json: { error: { message: 'retry later', type: 'rate_limit_error' } },
    }));

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      signal: controller.signal,
      policy: { retry: { maxAttemptsPerStep: 2 } },
      onEvent: (event) => {
        if (event.type === 'llm.retry') controller.abort('stop backoff');
      },
    });

    expect(result.outcome).toMatchObject({ type: 'aborted', reason: 'stop backoff' });
    expect(result.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.retry',
      'llm.ended',
    ]);
    expect(result.events.filter((event) => event.type === 'llm.requested')).toHaveLength(1);
    expect(server().llm.getRequests()).toHaveLength(1);
  });

  it('as a user, I want a disconnected stream to retry without repeating partial content', async () => {
    let sends = 0;
    server().llm.on(
      { predicate: () => sends === 0 },
      () => {
        sends += 1;
        return rawMockResponse('openai-chat', {
          headers: { 'x-request-id': 'req-disconnected' },
          sse: {
            events: [
              openAIChunk({ content: 'partial' }),
              openAIChunk({}, { finishReason: 'stop' }),
            ],
          },
        });
      },
      { truncateAfterChunks: 2, streamingProfile: { ttft: 0, tps: 10 } },
    );
    server().llm.on(
      { predicate: () => sends === 1 },
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-success' },
        sse: { events: [openAIChunk({ content: 'ok' }, { finishReason: 'stop' })] },
      }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(result.events.filter((event) => event.type === 'llm.requested')).toHaveLength(2);
    const retryIndex = result.events.findIndex((event) => event.type === 'llm.retry');
    expect(result.events[retryIndex]).toMatchObject({ reason: 'backoff' });
    expect(result.events.slice(0, retryIndex).some((event) => event.type === 'llm.delta.finish')).toBe(false);
    expect(result.events.some((event) => event.type === 'llm.delta.part' && event.part.type === 'text' && event.part.text === 'partial')).toBe(true);
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('as a user, I want oversized media requests to recover with a compatible rewritten request', async () => {
    const replies = [
      rawMockResponse('openai-chat', {
        status: 413,
        json: { error: { message: 'request too large', type: 'invalid_request_error' } },
      }),
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-success' },
        sse: { events: [openAIChunk({ content: 'recovered' }, { finishReason: 'stop' })] },
      }),
    ];
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => replies[Math.min(sends++, replies.length - 1)]!,
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Look at this image' },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
          ],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'recovered' }]);
    expect(result.events.find((event) => event.type === 'llm.retry')).toMatchObject({
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'stripped',
    });
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]?.body)).toContain('data:image/png;base64,AAAA');
    const recoveredBody = JSON.stringify(requests[1]?.body);
    expect(recoveredBody).not.toContain('data:image/png;base64,AAAA');
    expect(recoveredBody).toContain('[image omitted for provider compatibility');
  });

  it('as a user, I want oversized requests to drop only older media and send the degraded placeholder text', async () => {
    const replies = [
      rawMockResponse('openai-chat', {
        status: 413,
        json: { error: { message: 'request too large', type: 'invalid_request_error' } },
      }),
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-success' },
        sse: { events: [openAIChunk({ content: 'recovered' }, { finishReason: 'stop' })] },
      }),
    ];
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => replies[Math.min(sends++, replies.length - 1)]!,
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,OLDER' } },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,RECENT1' } },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,RECENT2' } },
          ],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'recovered' }]);
    expect(result.events.find((event) => event.type === 'llm.retry')).toMatchObject({
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'degraded',
    });
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    const recoveredBody = JSON.stringify(requests[1]?.body);
    expect(recoveredBody).not.toContain('data:image/png;base64,OLDER');
    expect(recoveredBody).toContain('data:image/png;base64,RECENT1');
    expect(recoveredBody).toContain('data:image/png;base64,RECENT2');
    expect(recoveredBody).toContain(
      '[image omitted: dropped to fit the provider request size limit; re-read the file to view it]',
    );
    expect(recoveredBody).not.toContain('omitted":');
  });

  it('routes a validator rejection through recoveries within one generate', async () => {
    const replies = [
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-draft' },
        sse: { events: [openAIChunk({ content: 'draft summary' }, { finishReason: 'stop' })] },
      }),
      rawMockResponse('openai-chat', {
        headers: { 'x-request-id': 'req-final' },
        sse: { events: [openAIChunk({ content: 'final summary' }, { finishReason: 'stop' })] },
      }),
    ];
    let sends = 0;
    server().llm.on({ predicate: () => true }, () => replies[Math.min(sends++, replies.length - 1)]!);

    const seen: string[] = [];
    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        validate: ({ message, finish }) => {
          const text = message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
          seen.push(`${text}|${String(finish?.finishReason)}`);
          if (!text.includes('draft')) return undefined;
          return { kind: 'empty_response', message: 'draft rejected', finishReason: null, rawFinishReason: null, retryable: true };
        },
        recoveries: [{
          propose: ({ error }) => (error.message === 'draft rejected' ? { strategy: 'test-validate', action: 'retry' } : undefined),
        }],
      },
    });

    expect(doneOutcome(result.outcome).message.content).toEqual([{ type: 'text', text: 'final summary' }]);
    expect(sends).toBe(2);
    expect(seen).toEqual(['draft summary|completed', 'final summary|completed']);
    expect(result.events.some((event) => event.type === 'llm.retry' && event.reason === 'recovery' && event.strategy === 'test-validate')).toBe(true);
  });

  it('never backs off on a validator rejection that no recovery takes, even when retries remain', async () => {
    let sends = 0;
    server().llm.on({ predicate: () => true }, () => {
      sends += 1;
      return rawMockResponse('openai-chat', {
        headers: { 'x-request-id': `req-${String(sends)}` },
        sse: { events: [openAIChunk({ content: 'bad' }, { finishReason: 'stop' })] },
      });
    });

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 5, infiniteRetry: true },
        validate: () => ({ kind: 'provider', message: 'terminal summary error', retryable: true }),
      },
    });

    expect(sends).toBe(1);
    expect(result.outcome).toMatchObject({ type: 'failed', error: { kind: 'provider', message: 'terminal summary error' } });
    expect(result.events.some((event) => event.type === 'llm.retry')).toBe(false);
  });

  it('waits the delay a recovery asks for before the next attempt and stops when cancelled during it', async () => {
    let sends = 0;
    server().llm.on({ predicate: () => true }, () => {
      sends += 1;
      return rawMockResponse('openai-chat', {
        status: 500,
        headers: { 'x-request-id': `req-${String(sends)}` },
        json: { error: { message: 'boom', type: 'server_error' } },
      });
    });
    const controller = new AbortController();
    const delayed: LlmRecovery = {
      propose: () => {
        queueMicrotask(() => controller.abort('stop while waiting'));
        return { strategy: 'test-delay', action: 'retry', delayMs: 60_000 };
      },
    };

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      signal: controller.signal,
      policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [delayed] },
    });

    expect(sends).toBe(1);
    expect(result.outcome.type).toBe('aborted');
    expect(result.events.filter((event) => event.type === 'llm.retry')).toHaveLength(1);
  });

  it('merges validators across policies so the base validator answers first', () => {
    const merged = mergeLlmPolicies(
      { validate: () => undefined },
      { validate: ({ message }) => ({ kind: 'unknown', message: message.content.length === 0 ? 'empty' : 'later', retryable: false }) },
    );
    expect(merged?.validate?.({
      message: { role: 'assistant', content: [], toolCalls: [] } as never,
      finish: undefined,
      request: {} as never,
    })).toMatchObject({ message: 'empty' });
  });
});
