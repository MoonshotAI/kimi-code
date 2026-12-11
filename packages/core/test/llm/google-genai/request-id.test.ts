import { beforeAll, describe, expect, it } from 'vitest';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import type { LlmRequestModel } from '#/llm/request';

import { failedOutcome, runGenerate, TEST_MODEL, testModule, useAimockServer } from '../harness';

function modelNamed(name: string): LlmRequestModel {
  return { spec: { ...TEST_MODEL.spec, name } };
}

describe('Google GenAI request ID capture', () => {
  const server = useAimockServer();

  beforeAll(() => {
    server().llm.mount('/v1beta', {
      handleRequest: async (request, res) => {
        request.resume();
        const path = new URL(request.url ?? '', 'http://localhost').pathname;
        if (path === '/v1beta/models/test-model:generateContent') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'x-request-id': 'req-google-unary',
          });
          res.end(JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
          }));
          return true;
        }
        if (path === '/v1beta/models/test-model:streamGenerateContent') {
          res.removeHeader('X-Request-Id');
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'x-trace-id': 'trace-google-stream',
          });
          res.end(`data: ${JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
          })}\n\n`);
          return true;
        }
        if (path === '/v1beta/models/bad-request-model:generateContent') {
          res.removeHeader('X-Request-Id');
          res.writeHead(400, {
            'content-type': 'application/json',
            'x-trace-id': 'trace-google-400',
          });
          res.end(JSON.stringify({
            error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad request' },
          }));
          return true;
        }
        if (path === '/v1beta/models/body-request-id-model:generateContent') {
          res.removeHeader('X-Request-Id');
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: 'bad request',
              requestId: 'req-body-only',
            },
          }));
          return true;
        }
        if (path === '/v1beta/models/rate-limit-model:streamGenerateContent') {
          res.writeHead(429, {
            'content-type': 'application/json',
            'x-request-id': 'req-google-429',
          });
          res.end(JSON.stringify({
            error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'slow down' },
          }));
          return true;
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    });
  });

  const endpoint = () => ({
    baseUrl: `${server().url}/v1beta`,
    credentials: { resolve: () => ({ apiKey: 'test-key' }) },
  });

  it('emits response headers and request ID for non-streaming responses', async () => {
    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: endpoint(),
      stream: false,
    });

    expect(outcome.type).toBe('done');
    expect(events).toContainEqual({ type: 'llm.delta.request_id', requestId: 'req-google-unary' });
  });

  it('emits response headers and request ID before streaming parts', async () => {
    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: endpoint(),
      stream: true,
    });

    expect(outcome.type).toBe('done');
    const requestIdIndex = events.findIndex(
      (event) => event.type === 'llm.delta.request_id' && event.requestId === 'trace-google-stream',
    );
    const partIndex = events.findIndex((event) => event.type === 'llm.delta.part');
    expect(requestIdIndex).toBeGreaterThanOrEqual(0);
    expect(partIndex).toBeGreaterThan(requestIdIndex);
  });

  it('preserves x-trace-id header on non-streaming HTTP errors', async () => {
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({ model: modelNamed('bad-request-model') }),
      endpoint: endpoint(),
      stream: false,
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      kind: 'status',
      statusCode: 400,
      requestId: 'trace-google-400',
      headers: { 'x-trace-id': 'trace-google-400' },
    });
  });

  it('falls back to the error body requestId when response headers have none', async () => {
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({ model: modelNamed('body-request-id-model') }),
      endpoint: endpoint(),
      stream: false,
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      kind: 'status',
      statusCode: 400,
      requestId: 'req-body-only',
    });
  });

  it('preserves x-request-id header on streaming HTTP errors', async () => {
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({ model: modelNamed('rate-limit-model') }),
      endpoint: endpoint(),
      stream: true,
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      kind: 'rate_limit',
      requestId: 'req-google-429',
      headers: { 'x-request-id': 'req-google-429' },
    });
  });
});
