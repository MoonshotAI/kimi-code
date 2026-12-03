import { describe, expect, it } from 'bun:test';

import {
  createAssistantMessage,
  createMessageAccumulator,
  createToolMessage,
  createUserMessage,
  type AssistantMessage,
  type StreamedMessagePart,
  type ToolCall,
} from '@moonshot-ai/core/llm/message';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { SyntaxRequestFormatError } from '@moonshot-ai/core/llm/protocol/errors';
import type { LlmModule, Protocol } from '#/llm/protocol/protocol';
import { emptyResponseError } from '#/llm/policy/settle';
import type { LlmModelSpec } from '@moonshot-ai/core/llm/request';
import {
  NO_FINISH,
  type FinishInfo,
  type LlmRemoteErrorMessage,
  type TokenUsage,
} from '@moonshot-ai/core/llm/response';

import {
  asyncChunks,
  doneOutcome,
  failedOutcome,
  runGenerate,
  testModule,
} from './harness';

interface FakeChunk {
  readonly id?: string;
  readonly text?: string;
  readonly tool?: ToolCall;
  readonly usage?: Partial<TokenUsage>;
  readonly finish?: FinishInfo;
}

function fakeProtocol(
  options: {
    chunks?: readonly FakeChunk[];
    encode?: (module: LlmModule) => unknown;
    sendStream?: Protocol['sendStream'];
  } = {},
): Protocol {
  const chunks = options.chunks ?? [];
  const decode = (chunk: FakeChunk, sink: Parameters<Protocol['decoder']>[1]): void => {
    if (chunk.id !== undefined) sink.onMessageId(chunk.id);
    if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
    if (chunk.tool !== undefined) {
      sink.onDelta(chunk.tool);
      sink.onToolCallEnd(chunk.tool._streamIndex);
    }
    if (chunk.usage !== undefined) sink.onUsage(chunk.usage);
    if (chunk.finish !== undefined) sink.onFinish(chunk.finish);
  };
  return {
    media: { kinds: {} },
    encode: options.encode ?? ((module) => module.content.messages),
    client: () => null,
    send: async () => ({
      body: chunks,
      headers: { 'x-request-id': 'req-success' },
    }),
    sendStream: options.sendStream ?? (async () => ({
      body: asyncChunks(chunks),
      headers: { 'x-request-id': 'req-success' },
    })),
    decoder: (_module, sink) => ({
      push: (chunk) => {
        decode(chunk, sink);
      },
      end: () => {},
    }),
    replay: (response) => response,
    requestId: (headers) => headers['x-request-id'],
    decodeError: (error): LlmRemoteErrorMessage => ({
      kind: 'provider',
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    }),
  };
}

function accumulatedMessage(parts: readonly StreamedMessagePart[]): AssistantMessage {
  const accumulator = createMessageAccumulator();
  for (const part of parts) accumulator.push(part);
  return accumulator.finish();
}

describe('LLM request settlement', () => {
  it('validates against the visible tool view declared in messages', async () => {
    const tool: ToolCall = {
      type: 'function',
      id: 'call_msg_bad',
      name: 'weather',
      arguments: '{"city":42}',
      _streamIndex: 0,
    };
    const protocol = fakeProtocol({
      chunks: [{ tool }, { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } }],
    });
    const streamed = await runGenerate(protocol, {
      module: testModule({
        messages: [
          {
            role: 'system',
            content: [{ type: 'text', text: 'declared tools' }],
            tools: [
              {
                name: 'weather',
                description: 'weather',
                parameters: {
                  type: 'object',
                  properties: { city: { type: 'string' } },
                  required: ['city'],
                },
              },
            ],
          },
          createUserMessage('hi'),
        ],
        profile: { tools: [] },
      }),
    });
    const failed = failedOutcome(streamed.outcome);
    expect(failed.error.kind).toBe('invalid_tool_arguments');
  });

  it('rejects a tool call with invalid arguments and asks for a corrected call', async () => {
    const tool: ToolCall = {
      type: 'function',
      id: 'call_bad',
      name: 'weather',
      arguments: '{"city":42}',
      _streamIndex: 0,
    };
    const protocol = fakeProtocol({
      chunks: [{ tool }, { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } }],
    });
    const streamed = await runGenerate(protocol, {
      module: testModule({
        profile: {
          tools: [
            {
              name: 'weather',
              description: 'weather',
              parameters: {
                type: 'object',
                properties: { city: { type: 'string' } },
                required: ['city'],
              },
            },
          ],
        },
      }),
    });
    const failed = failedOutcome(streamed.outcome);
    expect(failed.error.kind).toBe('invalid_tool_arguments');
    expect(failed.message).toBeUndefined();
    expect(streamed.events.map((event) => event.type)).not.toContain(
      'llm.delta.tool_call_end',
    );
  });

  it('emits ordered facts and gives streaming and replay the same final Message semantics', async () => {
    const finish = { finishReason: 'tool_calls', rawFinishReason: 'stop' } as const;
    const tool: ToolCall = {
      type: 'function',
      id: 'call_1',
      name: 'weather',
      arguments: '{}',
      _streamIndex: 0,
    };
    const protocol = fakeProtocol({
      chunks: [
        { id: 'msg-1', text: 'hello' },
        { tool },
        {
          usage: { inputOther: 8, output: 2, inputCacheCreation: 0 },
          finish,
        },
      ],
    });

    const streamed = await runGenerate(protocol, { module: testModule() });
    const done = doneOutcome(streamed.outcome);
    expect(done.message).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'hello' }],
      toolCalls: [{
        type: 'function',
        id: 'call_1',
        name: 'weather',
        arguments: '{}',
      }],
      attributes: {
        source: 'llm',
        model: { provider: 'test', model: 'test-model' },
        finish,
        messageId: 'msg-1',
      },
    });
    expect(done.usage).toMatchObject({ inputOther: 8, output: 2 });
    expect(done.requestId).toBe('req-success');
    expect(done.timing).toMatchObject({
      firstTokenLatencyMs: expect.any(Number),
      streamDurationMs: expect.any(Number),
    });
    expect(streamed.events.map((event) => event.type)).toEqual([
      'llm.started',
      'llm.requested',
      'llm.delta.response_header',
      'llm.delta.request_id',
      'llm.delta.message_id',
      'llm.delta.part',
      'llm.delta.part',
      'llm.delta.tool_call_end',
      'llm.delta.usage',
      'llm.delta.finish',
      'llm.delta.timing',
      'llm.ended',
    ]);
    expect(streamed.events.at(-1)).toMatchObject({ type: 'llm.ended', outcome: done });

    const replayed = doneOutcome((await runGenerate(protocol, {
      module: testModule(),
      stream: false,
    })).outcome);
    expect(replayed.message).toEqual(done.message);
    expect(replayed.usage).toEqual(done.usage);
    expect(replayed.finish).toEqual(done.finish);
    expect(replayed.requestId).toBe(done.requestId);

    const encoded = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('run tool', { promptId: 'p-1', origin: { kind: 'user' } }),
        createAssistantMessage([], [{ type: 'function', id: 'call_1', name: 'weather', arguments: '{}' }]),
        createToolMessage('call_1', 'boom', { isError: true, stopTurn: true }),
      ],
    }));
    expect(encoded.params.messages).toEqual([
      { role: 'user', content: 'run tool' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{}' } }],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: '<system>ERROR: Tool execution failed.</system>\nboom',
      },
    ]);
  });

  it('classifies empty and thinking-only responses without rejecting visible output', () => {
    const model: LlmModelSpec = { provider: 'test', name: 'test-model' };
    const empty = accumulatedMessage([]);
    expect(emptyResponseError(empty, model, NO_FINISH)).toMatchObject({
      kind: 'empty_response',
      finishReason: null,
      rawFinishReason: null,
      retryable: true,
    });
    expect(emptyResponseError(empty, model, {
      finishReason: 'filtered',
      rawFinishReason: 'content_filter',
    })).toMatchObject({ kind: 'empty_response', retryable: false });
    expect(
      emptyResponseError(accumulatedMessage([{ type: 'think', think: 'reasoning' }]), model, NO_FINISH)
        ?.message,
    ).toContain('only thinking content');
    expect(
      emptyResponseError(accumulatedMessage([{ type: 'text', text: '  \n' }]), model, NO_FINISH),
    ).toBeNull();
    expect(
      emptyResponseError(
        accumulatedMessage([
          { type: 'think', think: 'reasoning' },
          { type: 'text', text: ' ' },
        ]),
        model,
        NO_FINISH,
      )?.message,
    ).toContain('only thinking content');
    expect(
      emptyResponseError(accumulatedMessage([{ type: 'text', text: 'hi' }]), model, NO_FINISH),
    ).toBeNull();
    expect(
      emptyResponseError(
        accumulatedMessage([{ type: 'function', id: 'call_1', name: 'tool', arguments: '{}' }]),
        model,
        NO_FINISH,
      ),
    ).toBeNull();
  });

  it('rejects repeated output even when the provider returned visible content', async () => {
    const model: LlmModelSpec = { provider: 'test', name: 'test-model' };
    const finish = { finishReason: 'other', rawFinishReason: 'repeat' } as const;
    for (const message of [
      accumulatedMessage([{ type: 'text', text: 'repeated text' }]),
      accumulatedMessage([{ type: 'function', id: 'call_1', name: 'tool', arguments: '{}' }]),
    ]) {
      expect(emptyResponseError(message, model, finish)).toMatchObject({
        kind: 'empty_response',
        rawFinishReason: 'repeat',
        retryable: true,
        message: expect.stringContaining('repeated output'),
      });
    }

    const repeated = failedOutcome((await runGenerate(fakeProtocol({
      chunks: [{ text: 'repeated text', finish }],
    }), { module: testModule() })).outcome);
    expect(repeated.error).toMatchObject({
      kind: 'empty_response',
      rawFinishReason: 'repeat',
      retryable: true,
      message: expect.stringContaining('repeated output'),
    });
  });

  it('rejects incomplete streams without rejecting a completed non-streaming response', async () => {
    const incomplete = failedOutcome((await runGenerate(fakeProtocol({
      chunks: [{ text: 'incomplete text' }],
    }), { module: testModule() })).outcome);
    expect(incomplete.error).toMatchObject({
      kind: 'provider',
      retryable: true,
      message: expect.stringContaining('without a finish event'),
    });

    const nonStreaming = doneOutcome((await runGenerate(fakeProtocol({
      chunks: [{ text: 'completed text' }],
    }), { module: testModule(), stream: false })).outcome);
    expect(nonStreaming.message.content).toEqual([{ type: 'text', text: 'completed text' }]);
  });

  it('returns syntax and provider failures and preserves partial Message output on abort', async () => {
    const syntax = failedOutcome((await runGenerate(fakeProtocol({
      encode: () => {
        throw new SyntaxRequestFormatError('bad request');
      },
    }), { module: testModule() })).outcome);
    expect(syntax.error).toMatchObject({ kind: 'syntax', code: 'request_format' });

    const provider = failedOutcome((await runGenerate(fakeProtocol({
      sendStream: async () => {
        throw new Error('provider unavailable');
      },
    }), { module: testModule() })).outcome);
    expect(provider.error).toMatchObject({
      kind: 'provider',
      message: 'provider unavailable',
      retryable: false,
    });

    const controller = new AbortController();
    const aborted = await runGenerate(fakeProtocol({
      sendStream: async () => ({
        body: (async function* () {
          yield { text: 'partial' };
          controller.abort();
          throw new DOMException('The operation was aborted.', 'AbortError');
        })(),
      }),
    }), { module: testModule(), signal: controller.signal });
    expect(aborted.outcome).toMatchObject({
      type: 'aborted',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'partial' }],
        toolCalls: [],
        attributes: { source: 'salvaged' },
      },
      reason: { kind: 'abort' },
    });
    expect(aborted.events.at(-1)).toMatchObject({
      type: 'llm.ended',
      outcome: { type: 'aborted' },
    });
  });

  it('preserves block order across interleaved thinking and tool calls', () => {
    const message = accumulatedMessage([
      { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
      { type: 'function', id: 'call_1', name: 'one', arguments: '{}', blockIndex: 1 },
      { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
      { type: 'function', id: 'call_2', name: 'two', arguments: '{}', blockIndex: 3 },
    ]);

    expect(message.content).toEqual([
      { type: 'think', think: 'first', encrypted: 'signature-1', blockIndex: 0 },
      { type: 'think', think: 'second', encrypted: 'signature-2', blockIndex: 2 },
    ]);
    expect(message.toolCalls).toEqual([
      { type: 'function', id: 'call_1', name: 'one', arguments: '{}', blockIndex: 1 },
      { type: 'function', id: 'call_2', name: 'two', arguments: '{}', blockIndex: 3 },
    ]);
  });

  it('keeps adjacent content blocks separate when their block indexes differ', () => {
    const message = accumulatedMessage([
      { type: 'text', text: 'first', blockIndex: 0 },
      { type: 'text', text: 'second', blockIndex: 1 },
    ]);

    expect(message.content).toEqual([
      { type: 'text', text: 'first', blockIndex: 0 },
      { type: 'text', text: 'second', blockIndex: 1 },
    ]);
  });
});
