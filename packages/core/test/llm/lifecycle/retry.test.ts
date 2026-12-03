// Historical coverage: issue #451 and #4334; PR #92, #201, #3624, #3734 and #4574.
import { describe, expect, it } from 'vitest';

import { createMediaDegradeRecovery, isGenericMediaBadRequest } from '#/llm/builtin/policy/media-degrade';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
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

  it('strips image and video references once when a generic 400 rejects a media request', async () => {
    const replies = [
      rawMockResponse('openai-chat', {
        status: 400,
        json: { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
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
            { type: 'image_url', imageUrl: { url: 'ms://file_ok_001', id: 'file_ok_001' } },
            { type: 'video_url', videoUrl: { url: 'data:video/mp4;base64,BBBB' } },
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
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]?.body)).toContain('ms://file_ok_001');
    const recoveredBody = JSON.stringify(requests[1]?.body);
    expect(recoveredBody).not.toContain('ms://file_ok_001');
    expect(recoveredBody).not.toContain('data:video/mp4;base64,BBBB');
    expect(recoveredBody).toContain('[image omitted for provider compatibility');
    expect(recoveredBody).toContain('[video omitted for provider compatibility');
  });

  it('does not loop when the media-stripped resend still returns a generic 400', async () => {
    server().llm.on(
      { predicate: () => true },
      () => rawMockResponse('openai-chat', {
        status: 400,
        json: { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
      }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'user',
          content: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } }],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 5 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(result.outcome.type).toBe('failed');
    expect(server().llm.getRequests()).toHaveLength(2);
  });

  it('does not strip media on a generic 400 when the request carries no media', async () => {
    server().llm.on(
      { predicate: () => true },
      () => rawMockResponse('openai-chat', {
        status: 400,
        json: { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
      }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(result.outcome.type).toBe('failed');
    expect(server().llm.getRequests()).toHaveLength(1);
  });

  it.each([
    { status: 401, message: 'Unauthorized', type: 'invalid_authentication_error' },
    { status: 403, message: 'Forbidden', type: 'permission_error' },
    { status: 500, message: 'Internal Server Error', type: 'server_error' },
    { status: 400, message: 'max_tokens must be less than or equal to 8192', type: 'invalid_request_error' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', param: 'max_tokens' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', param: 'messages[0].role' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', param: 'messages[0].tool_calls[0].function.arguments' },
    { status: 400, message: "Unsupported parameter: 'temperature'", type: 'invalid_request_error' },
    { status: 400, message: "Unsupported parameter: 'messages[0].role'", type: 'invalid_request_error' },
    { status: 400, message: "Invalid schema for function 'Bash': additionalProperties is required", type: 'invalid_request_error' },
    { status: 400, message: 'tools is required', type: 'invalid_request_error' },
    { status: 400, message: 'missing tools', type: 'invalid_request_error' },
    { status: 400, message: 'invalid tools', type: 'invalid_request_error' },
    { status: 400, message: "Missing required parameter: 'tools'", type: 'invalid_request_error' },
    { status: 400, message: 'invalid functions', type: 'invalid_request_error' },
    { status: 400, message: 'tools is required for image input', type: 'invalid_request_error' },
    { status: 400, message: "Unsupported value: 'reasoning_effort' does not support 'max'", type: 'invalid_request_error' },
    { status: 400, message: "The model 'missing-model' does not exist", type: 'invalid_request_error', code: 'model_not_found' },
    { status: 400, message: 'Invalid model: missing-model', type: 'invalid_request_error', code: 'invalid_model' },
    { status: 400, message: "Unsupported model 'missing-model'", type: 'invalid_request_error' },
    { status: 400, message: 'maximum context length exceeded for this model', type: 'invalid_request_error' },
    { status: 400, message: 'Invalid API key provided', type: 'invalid_request_error' },
    { status: 400, message: 'Incorrect API key provided: sk-****', type: 'invalid_request_error' },
    { status: 400, message: 'authentication failed', type: 'invalid_request_error' },
    { status: 400, message: 'permission denied', type: 'invalid_request_error' },
    { status: 400, message: 'insufficient quota', type: 'invalid_request_error' },
    { status: 400, message: 'You exceeded your current quota, please check your plan and billing details.', type: 'invalid_request_error' },
    { status: 400, message: 'rate limit exceeded', type: 'invalid_request_error' },
    { status: 400, message: 'Too many requests, please slow down', type: 'invalid_request_error' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', code: 'rate_limit_exceeded' },
    { status: 400, message: 'rate limit exceeded for image requests', type: 'invalid_request_error' },
    { status: 400, message: 'Invalid API key for image model', type: 'invalid_request_error' },
    { status: 400, message: 'insufficient quota for video generation', type: 'invalid_request_error' },
    { status: 400, message: 'max_tokens is invalid for video input', type: 'invalid_request_error' },
    { status: 400, message: 'temperature must be between 0 and 1 for image input', type: 'invalid_request_error' },
    { status: 400, message: 'Unsupported sampling parameter for image input', type: 'invalid_request_error' },
    { status: 400, message: 'response_format is invalid for image model', type: 'invalid_request_error' },
    { status: 400, message: "Invalid schema for function 'Bash' used with image input", type: 'invalid_request_error' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', code: 'rate_limit_exceeded', param: 'messages[0].content[0].image_url' },
    { status: 400, message: 'Invalid request Error', type: 'invalid_request_error', code: 'invalid_api_key', param: 'messages[0].content[0].image_url' },
  ])('keeps media untouched on $status $message', async ({ status, message, type, ...rest }) => {
    server().llm.on(
      { predicate: () => true },
      () => rawMockResponse('openai-chat', {
        status,
        json: { error: { message, type, ...rest } },
      }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'user',
          content: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } }],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(result.outcome.type).toBe('failed');
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]?.body)).toContain('data:image/png;base64,AAAA');
  });

  it.each([
    { message: 'Unsupported parameter: messages[0].content[0].image_url', type: 'invalid_request_error' },
    { message: 'Unsupported parameter', type: 'invalid_request_error', param: 'messages[0].content[0].image_url' },
    { message: 'Tool message field image_url is invalid', type: 'invalid_request_error' },
    { message: 'Invalid tool message: missing image_url', type: 'invalid_request_error' },
    { message: 'Tool result contains invalid image data', type: 'invalid_request_error' },
    { message: 'Model unsupported for image requests', type: 'invalid_request_error' },
    { message: 'Invalid model for image input', type: 'invalid_request_error' },
    { message: 'Invalid model for image input', type: 'invalid_request_error', code: 'invalid_model' },
    { message: 'Unsupported parameter', type: 'invalid_request_error', code: 'invalid_model', param: 'messages[0].content[0].image_url' },
    { message: "The model 'stub' is not supported for video input", type: 'invalid_request_error' },
  ])('strips media when a media-qualified 400 names media: $message', async ({ message, type, ...rest }) => {
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => sends++ === 0
        ? rawMockResponse('openai-chat', {
            status: 400,
            json: { error: { message, type, ...rest } },
          })
        : rawMockResponse('openai-chat', {
            headers: { 'x-request-id': 'req-success' },
            sse: { events: [openAIChunk({ content: 'recovered' }, { finishReason: 'stop' })] },
          }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'user',
          content: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } }],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(result.outcome.type).toBe('done');
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]?.body)).toContain('data:image/png;base64,AAAA');
    expect(JSON.stringify(requests[1]?.body)).not.toContain('data:image/png;base64,AAAA');
    expect(JSON.stringify(requests[1]?.body)).toContain('[image omitted for provider compatibility');
  });

  it('classifies tool-message 400 errors that name a media field as media rejections', () => {
    const statusInfo = { requestId: null, retryAfterMs: null, headers: null };
    expect(isGenericMediaBadRequest({
      kind: 'status',
      statusCode: 400,
      message: 'Tool message content contains invalid image_url',
      retryable: false,
      ...statusInfo,
    })).toBe(true);
    expect(isGenericMediaBadRequest({
      kind: 'status',
      statusCode: 400,
      message: 'Tool message role is invalid',
      retryable: false,
      ...statusInfo,
    })).toBe(false);
  });

  it('strips tool-result media and keeps only sanitized provider error details on the recovery event', async () => {
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => sends++ === 0
        ? rawMockResponse('openai-chat', {
            status: 400,
            json: {
              error: {
                message: 'Unsupported parameter',
                type: 'invalid_request_error',
                param: 'messages[0].content[0].image_url',
              },
            },
          })
        : rawMockResponse('openai-chat', {
            sse: { events: [openAIChunk({ content: 'recovered' }, { finishReason: 'stop' })] },
          }),
    );

    const result = await runGenerate(openAIProtocol, {
      module: testModule({
        messages: [{
          role: 'tool',
          toolCallId: 'call_1',
          content: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } }],
        }],
      }),
      endpoint: aimockEndpoint(server().url),
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [createMediaDegradeRecovery()],
      },
    });

    expect(result.outcome.type).toBe('done');
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]?.body)).toContain('data:image/png;base64,AAAA');
    expect(JSON.stringify(requests[1]?.body)).not.toContain('data:image/png;base64,AAAA');
    const recovery = result.events.find(
      (event) => event.type === 'llm.retry' && event.reason === 'recovery',
    );
    if (recovery?.type !== 'llm.retry' || recovery.reason !== 'recovery') {
      throw new Error('expected a recovery retry event');
    }
    expect(recovery).toMatchObject({
      strategy: 'media-degrade',
      action: 'stripped',
      providerError: { param: 'messages[0].content[0].image_url' },
    });
    expect('rawError' in recovery).toBe(false);
    expect(isGenericMediaBadRequest(recovery.error)).toBe(false);
    expect(isGenericMediaBadRequest(recovery.error, { error: recovery.providerError })).toBe(true);
    expect(() => JSON.stringify(result.events)).not.toThrow();
  });

  it.each([
    'request body too large',
    'payload too large',
    'content too large',
  ])('routes HTTP 400 "%s" through size degradation instead of generic media rejection', async (message) => {
    let sends = 0;
    server().llm.on(
      { predicate: () => true },
      () => sends++ === 0
        ? rawMockResponse('openai-chat', {
            status: 400,
            json: { error: { message, type: 'invalid_request_error' } },
          })
        : rawMockResponse('openai-chat', {
            sse: { events: [openAIChunk({ content: 'recovered' }, { finishReason: 'stop' })] },
          }),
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

    expect(result.outcome.type).toBe('done');
    const requests = server().llm.getRequests();
    expect(requests).toHaveLength(2);
    const resent = JSON.stringify(requests[1]?.body);
    expect(resent).not.toContain('data:image/png;base64,OLDER');
    expect(resent).toContain('data:image/png;base64,RECENT1');
    expect(resent).toContain('data:image/png;base64,RECENT2');
    expect(resent).not.toContain('[image omitted for provider compatibility');
    const recovery = result.events.find((event) => event.type === 'llm.retry' && event.reason === 'recovery');
    if (recovery?.type !== 'llm.retry' || recovery.reason !== 'recovery') {
      throw new Error('expected a recovery retry event');
    }
    expect(recovery.action).toBe('degraded');
    expect(isGenericMediaBadRequest(recovery.error, { error: recovery.providerError })).toBe(false);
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
});
