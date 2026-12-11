import { beforeAll, describe, expect, it } from 'vitest';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import type { LlmRequestModel } from '#/llm/request';

import { failedOutcome, runGenerate, TEST_MODEL, testModule, useAimockServer } from '../harness';

function modelNamed(name: string): LlmRequestModel {
  return { spec: { ...TEST_MODEL.spec, name } };
}

describe('Google GenAI REST transport', () => {
  const server = useAimockServer();
  const seenBodies: Record<string, unknown>[] = [];

  beforeAll(() => {
    server().llm.mount('/v1beta', {
      handleRequest: async (request, res) => {
        let text = '';
        for await (const chunk of request) text += String(chunk);
        seenBodies.push(JSON.parse(text) as Record<string, unknown>);
        const path = new URL(request.url ?? '', 'http://localhost').pathname;
        if (path === '/v1beta/models/bad-gateway-model:generateContent') {
          res.writeHead(502, { 'content-type': 'text/plain', 'x-request-id': 'req-proxy-502' });
          res.end('upstream connect error');
          return true;
        }
        if (path === '/v1beta/models/mid-stream-error-model:streamGenerateContent') {
          res.removeHeader('X-Request-Id');
          res.writeHead(200, { 'content-type': 'text/event-stream', 'x-trace-id': 'trace-mid-stream' });
          res.write(`data: ${JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'partial' }] } }],
          })}\r\n\r\n`);
          res.end(`data: ${JSON.stringify({
            error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota hit' },
          })}\r\n\r\n`);
          return true;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        }));
        return true;
      },
    });
  });

  const endpoint = () => ({
    baseUrl: `${server().url}/v1beta`,
    credentials: { resolve: () => ({ apiKey: 'test-key' }) },
  });

  it('splits system instructions, tools, and sampling into the Gemini REST body shape', async () => {
    seenBodies.length = 0;
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({
        model: {
          spec: TEST_MODEL.spec,
          sampling: { temperature: 0.2, topP: 0.9 },
          thinking: { effort: 'low' },
          maxOutputTokens: 128,
        },
        profile: {
          systemPrompt: 'be brief',
          tools: [{
            name: 'lookup',
            description: 'look up a value',
            parameters: { type: 'object', properties: { key: { type: 'string' } } },
          }],
        },
      }),
      endpoint: endpoint(),
      stream: false,
    });

    expect(outcome.type).toBe('done');
    expect(seenBodies).toHaveLength(1);
    expect(seenBodies[0]).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      systemInstruction: { role: 'user', parts: [{ text: 'be brief' }] },
      tools: [{
        functionDeclarations: [{
          name: 'lookup',
          description: 'look up a value',
          parametersJsonSchema: { type: 'object', properties: { key: { type: 'string' } } },
        }],
      }],
      generationConfig: {
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: 128,
        thinkingConfig: { includeThoughts: true, thinkingBudget: 1024 },
      },
    });
  });

  it('keeps x-request-id on non-JSON proxy errors', async () => {
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({ model: modelNamed('bad-gateway-model') }),
      endpoint: endpoint(),
      stream: false,
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      statusCode: 502,
      message: 'upstream connect error',
      requestId: 'req-proxy-502',
      headers: { 'x-request-id': 'req-proxy-502' },
    });
  });

  it('keeps initial HTTP response headers when an SSE error event arrives mid-stream', async () => {
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({ model: modelNamed('mid-stream-error-model') }),
      endpoint: endpoint(),
      stream: true,
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      kind: 'rate_limit',
      message: 'quota hit',
      requestId: 'trace-mid-stream',
      headers: { 'x-trace-id': 'trace-mid-stream' },
    });
  });
});
