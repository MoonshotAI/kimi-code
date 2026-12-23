import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';

import {
  aimockEndpoint,
  failedOutcome,
  rawMockResponse,
  runDecodeFixtures,
  runEncodeFixtures,
  runGenerate,
  runTransportFixtures,
  testModule,
  useAimockServer,
} from '../harness';
import { googleGenAIDecodeFixtures } from './fixtures/decode';
import { googleGenAIEncodeFixtures } from './fixtures/encode';
import { googleGenAITransportFixtures } from './fixtures/transport';

describe('Google GenAI encode fixtures', () => {
  runEncodeFixtures(googleGenAIProtocol, googleGenAIEncodeFixtures, (request) => acceptanceProblems('google', {
    contents: request.params.contents,
    tools: request.params.config?.tools,
    systemInstruction: request.params.config?.systemInstruction,
  }));
});

describe('Google GenAI decode fixtures', () => {
  runDecodeFixtures(googleGenAIProtocol, googleGenAIDecodeFixtures);
});

describe('Google GenAI transport fixtures', () => {
  runTransportFixtures(googleGenAIProtocol, googleGenAITransportFixtures, 'gemini');
});

const fetchWithoutRequestId: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const headers = new Headers(response.headers);
  headers.delete('x-request-id');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

describe('Google GenAI response headers and request ids', () => {
  const server = useAimockServer();

  it.each([true, false])('keeps responseId only as messageId when the response has no x-request-id header (stream=%s)', async (stream) => {
    const responseId = stream ? 'resp-stream-official' : 'resp-unary-official';
    const body = {
      responseId,
      candidates: [{
        content: { role: 'model', parts: [{ text: 'hello' }] },
        finishReason: 'STOP',
      }],
    };
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      headers: { 'x-gemini-service-tier': 'standard' },
      ...(stream ? { sse: { done: false, events: [body, body] } } : { json: body }),
    }));

    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: { ...aimockEndpoint(server().url, '/v1beta'), fetch: fetchWithoutRequestId },
      stream,
    });

    expect(outcome).toMatchObject({
      type: 'done',
      messageId: responseId,
      headers: { 'x-gemini-service-tier': 'standard' },
    });
    expect(outcome.requestId).toBeUndefined();
    expect(outcome.headers?.['x-request-id']).toBeUndefined();
    expect(events.filter((event) => event.type === 'llm.delta.request_id')).toEqual([]);
    expect(events).toContainEqual({
      type: 'llm.delta.response_header',
      headers: expect.objectContaining({ 'x-gemini-service-tier': 'standard' }),
    });
  });

  it('reads requestId from the x-request-id header and keeps responseId as messageId', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      headers: { 'x-request-id': 'req-stream-header' },
      sse: {
        done: false,
        events: [{
          responseId: 'resp-stream-body',
          candidates: [{
            content: { role: 'model', parts: [{ text: 'hello' }] },
            finishReason: 'STOP',
          }],
        }],
      },
    }));

    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1beta'),
    });

    expect(outcome).toMatchObject({
      type: 'done',
      requestId: 'req-stream-header',
      messageId: 'resp-stream-body',
      headers: { 'x-request-id': 'req-stream-header' },
    });
    expect(events.filter((event) => event.type === 'llm.delta.request_id')).toEqual([
      { type: 'llm.delta.request_id', requestId: 'req-stream-header' },
    ]);
  });

  it('reads requestId and retry-after from HTTP error headers when the body has no RetryInfo', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      status: 429,
      headers: { 'x-request-id': 'req-rate-limit-header', 'retry-after': '2' },
      json: {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'quota exceeded',
        },
      },
    }));

    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1beta'),
      stream: false,
    });

    const failed = failedOutcome(outcome);
    expect(failed.error).toMatchObject({
      kind: 'rate_limit',
      statusCode: 429,
      message: 'quota exceeded',
      requestId: 'req-rate-limit-header',
      retryAfterMs: 2000,
      headers: { 'x-request-id': 'req-rate-limit-header', 'retry-after': '2' },
    });
  });
});
