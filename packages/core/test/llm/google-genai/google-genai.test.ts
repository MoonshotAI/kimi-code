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

describe('Google GenAI prefix-invalidated signature stripping', () => {
  it('clears thought_signature_b64 across think parts, text metadata, and tool-call extras while preserving fresh signed turns', () => {
    const retainedAssistant: Message = stripPrefixBoundSignatures({
      role: 'assistant',
      content: [
        { type: 'think', think: 'Inspecting file.', encrypted: 'sig_think_old' },
        { type: 'text', text: '', meta: { thought_signature_b64: 'sig_blank_carrier' } },
        {
          type: 'text',
          text: 'Calling Read.',
          meta: { thought_signature_b64: 'sig_text_old', customTag: 'keep-me' },
        },
      ],
      toolCalls: [
        {
          type: 'function',
          id: 'Read_call_1',
          rawId: 'call_1',
          name: 'Read',
          arguments: '{"path":"a.ts"}',
          extras: { thought_signature_b64: 'sig_tool_old' },
        },
      ],
    });

    expect(retainedAssistant).toEqual({
      role: 'assistant',
      content: [
        { type: 'think', think: 'Inspecting file.' },
        { type: 'text', text: 'Calling Read.', meta: { customTag: 'keep-me' } },
      ],
      toolCalls: [
        {
          type: 'function',
          id: 'Read_call_1',
          rawId: 'call_1',
          name: 'Read',
          arguments: '{"path":"a.ts"}',
        },
      ],
    });

    const request = googleGenAIProtocol.encode(
      testModule({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Compacted summary' }] },
          retainedAssistant,
          { role: 'tool', toolCallId: 'Read_call_1', content: [{ type: 'text', text: 'export const x = 1;' }] },
          {
            role: 'assistant',
            content: [
              { type: 'think', think: 'Fresh reasoning.', encrypted: 'sig_fresh' },
              { type: 'text', text: 'Done.' },
            ],
            toolCalls: [],
          },
          { role: 'user', content: [{ type: 'text', text: 'Next' }] },
        ],
      }),
    );

    const contents = request.params.contents as readonly {
      readonly role: string;
      readonly parts: readonly Record<string, unknown>[];
    }[];
    const modelTurns = contents.filter((turn) => turn.role === 'model');
    expect(modelTurns[0]?.parts).toEqual([
      { text: 'Inspecting file.', thought: true },
      { text: 'Calling Read.', thoughtSignature: undefined },
      { functionCall: { id: 'call_1', name: 'Read', args: { path: 'a.ts' } } },
    ]);
    expect(modelTurns[1]?.parts[0]).toEqual({
      text: 'Fresh reasoning.',
      thought: true,
      thoughtSignature: 'sig_fresh',
    });
  });
});
