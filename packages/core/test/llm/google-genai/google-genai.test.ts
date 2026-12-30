import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import { stripPrefixBoundSignatures, type Message } from '#/llm/message';

import {
  aimockEndpoint,
  failedOutcome,
  rawMockResponse,
  runDecodeFixtures,
  runEncodeFixtures,
  runGenerate,
  runTransportFixtures,
  TEST_MODEL,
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

  it('produces gemini-4-neon requests accepted by the Google model-scoped acceptance rules', () => {
    const request = googleGenAIProtocol.encode(testModule({
      model: {
        ...TEST_MODEL,
        spec: { ...TEST_MODEL.spec, provider: 'google', name: 'gemini-4-neon' },
      },
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Run the Skill tool.' }] },
        {
          role: 'assistant',
          content: [],
          toolCalls: [
            { type: 'function', id: 'call_one', name: 'Skill', arguments: '{"name":"ticket-to-pr"}', extras: { thought_signature_b64: 'sig-1' } },
            { type: 'function', id: 'call_two', name: 'Read', arguments: '{"path":"AGENTS.md"}' },
          ],
        },
        { role: 'tool', toolCallId: 'call_one', content: [{ type: 'text', text: 'skill body' }] },
        { role: 'tool', toolCallId: 'call_two', content: [{ type: 'text', text: 'agents body' }] },
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>Skill tool loaded instructions</system-reminder>' }] },
        { role: 'user', content: [{ type: 'text', text: 'Continue to the next phase.' }] },
      ],
    }));
    expect(acceptanceProblems('google', {
      contents: request.params.contents,
      tools: request.params.config?.tools,
      systemInstruction: request.params.config?.systemInstruction,
    }, { model: request.params.model })).toEqual([]);
  });
});

describe('Google GenAI decode fixtures', () => {
  runDecodeFixtures(googleGenAIProtocol, googleGenAIDecodeFixtures);
});

describe('Google GenAI parallel tool calls', () => {
  const requestOf = (...answered: string[]) => googleGenAIProtocol.encode(testModule({
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Compare both.' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: ['first', 'second'].map((name) => ({ type: 'function', id: name, name, arguments: '{}' })),
      },
      ...answered.map((name) => ({ role: 'tool' as const, toolCallId: name, content: [{ type: 'text' as const, text: `${name} done` }] })),
    ],
  }));

  it('answers the calls in the order in which the model made them, whichever finished first', () => {
    expect(requestOf('second', 'first').params.contents).toEqual(requestOf('first', 'second').params.contents);
    expect(requestOf('second', 'first').params.contents).toMatchObject([
      { role: 'user' },
      { role: 'model', parts: [{ functionCall: { name: 'first' } }, { functionCall: { name: 'second' } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'first' } }, { functionResponse: { name: 'second' } }] },
    ]);
  });

  it.each([
    { problem: 'a call without an answer', answered: ['first'], reason: 'Missing tool responses for ids: second' },
    { problem: 'a call answered twice', answered: ['first', 'second', 'first'], reason: 'Duplicate tool response for id: first' },
    { problem: 'an answer to no call', answered: ['first', 'second', 'third'], reason: 'Unexpected tool responses for ids: ["third"]' },
  ])('names $problem before the request is sent', ({ answered, reason }) => {
    expect(() => requestOf(...answered)).toThrow(reason);
  });
});

describe('Google GenAI finish reasons', () => {
  const finishesOf = (candidate: Record<string, unknown>) => {
    const finishes: unknown[] = [];
    const decoder = googleGenAIProtocol.decoder(testModule(), {
      onDelta: () => {},
      onFinish: (finish) => finishes.push(finish),
      onMessageId: () => {},
      onUsage: () => {},
      onError: () => {},
      onToolCallEnd: () => {},
    });
    decoder.push({ candidates: [candidate] } as never);
    decoder.end();
    return finishes;
  };

  it.each([
    { sent: 'STOP', finishReason: 'completed' },
    { sent: 'max_tokens', finishReason: 'truncated' },
    { sent: 'SAFETY', finishReason: 'filtered' },
    { sent: 'RECITATION', finishReason: 'filtered' },
    { sent: 'BLOCKLIST', finishReason: 'filtered' },
    { sent: 'PROHIBITED_CONTENT', finishReason: 'filtered' },
    { sent: 'SPII', finishReason: 'filtered' },
    { sent: 'IMAGE_SAFETY', finishReason: 'filtered' },
    { sent: 'MALFORMED_FUNCTION_CALL', finishReason: 'other' },
    { sent: 7, finishReason: 'other' },
  ])('reports an answer that ended with $sent as $finishReason', ({ sent, finishReason }) => {
    expect(finishesOf({ finishReason: sent })).toEqual([{ finishReason, rawFinishReason: String(sent).toUpperCase() }]);
    expect(finishesOf({ finish_reason: sent })).toEqual([{ finishReason, rawFinishReason: String(sent).toUpperCase() }]);
  });

  it.each(['FINISH_REASON_UNSPECIFIED', '', {}])('does not invent a reason when the answer names none: %j', (sent) => {
    expect(finishesOf({ finishReason: sent })).toEqual([{ finishReason: null, rawFinishReason: null }]);
  });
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

  it.each([
    { code: 400, status: 'INVALID_ARGUMENT', kind: 'status', retryable: false },
    { code: 429, status: 'RESOURCE_EXHAUSTED', kind: 'rate_limit', retryable: true },
    { code: 503, status: 'UNAVAILABLE', kind: 'status', retryable: true },
  ])('reports the $code error that ends a stream after part of the reply', async ({ code, status, kind, retryable }) => {
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      headers: { 'x-request-id': 'req-stream-error' },
      sse: {
        done: false,
        events: [
          { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Partial "error" answer' }] } }] },
          { error: { code, status, message: `Original ${status}` } },
        ],
      },
    }));

    const { outcome, events } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1beta'),
    });

    expect(failedOutcome(outcome).error).toMatchObject({
      kind,
      message: `Original ${status}`,
      retryable,
      requestId: 'req-stream-error',
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'llm.delta.part',
      part: { type: 'text', text: 'Partial "error" answer' },
    }));
  });

  it.each(['FINISH_REASON_UNSPECIFIED', ''])('reports the error that ends a stream whose chunks carry the finish reason %j', async (finishReason) => {
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      sse: {
        done: false,
        events: [
          { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Partial answer' }] }, finishReason }] },
          { error: { code: 503, status: 'UNAVAILABLE', message: 'Original UNAVAILABLE' } },
        ],
      },
    }));

    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1beta'),
    });

    expect(failedOutcome(outcome).error).toMatchObject({ kind: 'status', message: 'Original UNAVAILABLE', retryable: true });
  });

  it('keeps a finished reply when an error follows it', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('gemini', {
      sse: {
        done: false,
        events: [
          { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Complete answer' }] }, finishReason: 'STOP' }] },
          { error: { code: 503, status: 'UNAVAILABLE', message: 'too late' } },
        ],
      },
    }));

    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1beta'),
    });

    expect(outcome).toMatchObject({ type: 'done' });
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

describe('Google GenAI prefix-invalidated signature stripping', () => {
  it('strips prefix-bound thought signatures across think, text, and toolCalls while preserving fresh turns', () => {
    const retainedAssistant: Message = stripPrefixBoundSignatures({
      role: 'assistant',
      content: [
        { type: 'think', think: 'Inspecting file.', encrypted: 'sig_think_old' },
        { type: 'text', text: '', meta: { thought_signature_b64: 'sig_blank_carrier' } },
        { type: 'text', text: 'Calling Read.', meta: { thought_signature_b64: 'sig_text_old', customTag: 'keep-me' } },
      ],
      toolCalls: [{ type: 'function', id: 'Read_call_1', rawId: 'call_1', name: 'Read', arguments: '{"path":"a.ts"}', extras: { thought_signature_b64: 'sig_tool_old' } }],
    });
    const request = googleGenAIProtocol.encode(
      testModule({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Compacted summary' }] },
          retainedAssistant,
          { role: 'tool', toolCallId: 'Read_call_1', content: [{ type: 'text', text: 'export const x = 1;' }] },
          { role: 'assistant', content: [{ type: 'think', think: 'Fresh reasoning.', encrypted: 'sig_fresh' }, { type: 'text', text: 'Done.' }], toolCalls: [] },
          { role: 'user', content: [{ type: 'text', text: 'Next' }] },
        ],
      }),
    );
    const modelTurns = (request.params.contents as readonly { role: string; parts: readonly Record<string, unknown>[] }[]).filter((turn) => turn.role === 'model');
    expect(modelTurns[0]?.parts).toEqual([
      { text: 'Inspecting file.', thought: true },
      { text: 'Calling Read.', thoughtSignature: undefined },
      { functionCall: { id: 'call_1', name: 'Read', args: { path: 'a.ts' } } },
    ]);
    expect(modelTurns[1]?.parts[0]).toEqual({ text: 'Fresh reasoning.', thought: true, thoughtSignature: 'sig_fresh' });
  });
});
