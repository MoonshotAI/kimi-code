import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

import { estimateMessageTokens } from '#/llm/context-usage';
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
  isToolCallPart,
  type Message,
  type StreamedMessagePart,
  type ToolCall,
  type ToolCallPart,
} from '#/llm/message';
import type { LlmModule, Protocol } from '#/llm/protocol/protocol';
import { createRequester } from '#/llm/requester';
import type { FinishInfo, LlmRemoteErrorMessage, LlmRunEvent, TokenUsage } from '#/llm/response';
import {
  addUsage,
  emptyUsage,
  grandTotal,
  inputTotal,
  mergeUsagePatch,
  usageSourceOf,
} from '#/llm/usage';

import {
  asyncChunks,
  doneOutcome,
  failedOutcome,
  runGenerate,
  testModule,
} from './harness';

interface FakeChunk {
  readonly tool?: ToolCall;
  readonly part?: StreamedMessagePart;
  readonly usage?: Partial<TokenUsage>;
  readonly finish?: FinishInfo;
}

function fakeProtocol(options: {
  chunks?: readonly FakeChunk[];
  encode?: (module: LlmModule) => unknown;
  sendStream?: Protocol['sendStream'];
  emitToolCallEnd?: boolean;
  retryable?: boolean;
} = {}): Protocol {
  const chunks = options.chunks ?? [];
  const decode = (chunk: FakeChunk, sink: Parameters<Protocol['decoder']>[1]): void => {
    if (chunk.part !== undefined) sink.onDelta(chunk.part);
    if (chunk.tool !== undefined) {
      sink.onDelta(chunk.tool);
      if (options.emitToolCallEnd !== false) sink.onToolCallEnd(chunk.tool._streamIndex);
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
      retryable: options.retryable ?? false,
    }),
  };
}

function toolCallPartEvents(events: readonly LlmRunEvent[]): ToolCallPart[] {
  return events.flatMap((event) =>
    event.type === 'llm.delta.part' && isToolCallPart(event.part) ? [event.part] : []);
}

describe('streamed tool_call_part toolCallId settlement', () => {
  it('leaves orphan and cross-mode fragments unbound without corrupting settled tool calls', async () => {
    const generated = await runGenerate(fakeProtocol({
      emitToolCallEnd: false,
      chunks: [
        { part: { type: 'tool_call_part', argumentsPart: 'orphan-before', index: 7 } },
        { part: { type: 'text', text: 'hi' } },
        { part: { type: 'function', id: 'call_a', name: 'alpha', arguments: '', _streamIndex: 0 } },
        { part: { type: 'text', text: ' ' } },
        { part: { type: 'tool_call_part', argumentsPart: 'orphan-unknown', index: 9 } },
        { part: { type: 'tool_call_part', argumentsPart: '{"a":1}', index: 0 } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule() });

    const parts = toolCallPartEvents(generated.events);
    expect(parts).toEqual([
      { type: 'tool_call_part', argumentsPart: 'orphan-before', index: 7 },
      { type: 'tool_call_part', argumentsPart: 'orphan-unknown', index: 9 },
      { type: 'tool_call_part', argumentsPart: '{"a":1}', index: 0, toolCallId: 'call_a' },
    ]);
    expect('toolCallId' in parts[0]!).toBe(false);
    expect('toolCallId' in parts[1]!).toBe(false);
    expect(doneOutcome(generated.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_a', name: 'alpha', arguments: '{"a":1}' },
    ]);

    const crossMode = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'function', id: 'call_indexed', name: 'alpha', arguments: '', _streamIndex: 0 } },
        { part: { type: 'tool_call_part', argumentsPart: '{}' } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule() });
    const [unindexed] = toolCallPartEvents(crossMode.events);
    expect(unindexed).toEqual({ type: 'tool_call_part', argumentsPart: '{}' });
    expect(unindexed !== undefined && 'toolCallId' in unindexed).toBe(false);
  });

  it('stamps the normalized and deduplicated toolCallId rather than the raw provider id', async () => {
    const history: Message[] = [
      createUserMessage('hi'),
      createAssistantMessage([], [{ type: 'function', id: 'call_dup', name: 'alpha', arguments: '{}' }]),
    ];
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'function', id: 'call_dup', name: 'alpha', arguments: '', _streamIndex: 0 } },
        { part: { type: 'function', id: 'call_dup', name: 'beta', arguments: '', _streamIndex: 1 } },
        { part: { type: 'function', id: 'call|bad', name: 'gamma', arguments: '', _streamIndex: 2 } },
        { part: { type: 'tool_call_part', argumentsPart: '{"a":1}', index: 0 } },
        { part: { type: 'tool_call_part', argumentsPart: '{"b":2}', index: 1 } },
        { part: { type: 'tool_call_part', argumentsPart: '{"c":3}', index: 2 } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule({ messages: history }) });

    const headers = generated.events.flatMap((event) =>
      event.type === 'llm.delta.part' && event.part.type === 'function' ? [event.part] : []);
    expect(headers.map((part) => [part.id, part.rawId])).toEqual([
      ['call_dup__2', 'call_dup'],
      ['call_dup__3', 'call_dup'],
      ['call_bad', 'call|bad'],
    ]);
    expect(toolCallPartEvents(generated.events)).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"a":1}', index: 0, toolCallId: 'call_dup__2' },
      { type: 'tool_call_part', argumentsPart: '{"b":2}', index: 1, toolCallId: 'call_dup__3' },
      { type: 'tool_call_part', argumentsPart: '{"c":3}', index: 2, toolCallId: 'call_bad' },
    ]);
    expect(doneOutcome(generated.outcome).message.toolCalls.map((call) => [call.id, call.arguments])).toEqual([
      ['call_dup__2', '{"a":1}'],
      ['call_dup__3', '{"b":2}'],
      ['call_bad', '{"c":3}'],
    ]);
  });

  it('resolves fragments before accumulator flush without mutating frozen decoder parts', async () => {
    const header = Object.freeze({ type: 'function' as const, id: 'call_frozen', name: 'alpha', arguments: '', _streamIndex: 0 });
    const first = Object.freeze({ type: 'tool_call_part' as const, argumentsPart: '{"x":', index: 0 });
    const second = Object.freeze({ type: 'tool_call_part' as const, argumentsPart: '1}', index: 0 });
    const generated = await runGenerate(fakeProtocol({
      emitToolCallEnd: false,
      chunks: [
        { part: header },
        { part: first },
        { part: second },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule() });

    expect(toolCallPartEvents(generated.events)).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"x":', index: 0, toolCallId: 'call_frozen' },
      { type: 'tool_call_part', argumentsPart: '1}', index: 0, toolCallId: 'call_frozen' },
    ]);
    expect('toolCallId' in header).toBe(false);
    expect('toolCallId' in first).toBe(false);
    expect('toolCallId' in second).toBe(false);
    expect(doneOutcome(generated.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_frozen', name: 'alpha', arguments: '{"x":1}' },
    ]);
  });

  it('does not carry prior-attempt index bindings into a retried attempt', async () => {
    let attempts = 0;
    const protocol = fakeProtocol({
      retryable: true,
      sendStream: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            headers: {},
            body: (async function* (): AsyncGenerator<FakeChunk> {
              yield { part: { type: 'function', id: 'call_old', name: 'alpha', arguments: '', _streamIndex: 0 } };
              yield { part: { type: 'tool_call_part', argumentsPart: '{"old":', index: 0 } };
              throw new Error('mid-stream reset');
            })(),
          };
        }
        return {
          headers: {},
          body: asyncChunks([
            { part: { type: 'tool_call_part', argumentsPart: 'orphan-on-retry', index: 0 } },
            { part: { type: 'function', id: 'call_new', name: 'alpha', arguments: '', _streamIndex: 0 } },
            { part: { type: 'tool_call_part', argumentsPart: '{"new":1}', index: 0 } },
            { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
          ]),
        };
      },
    });

    const generated = await runGenerate(protocol, {
      module: testModule(),
      maxAttemptsPerStep: 2,
    });

    const parts = toolCallPartEvents(generated.events);
    expect(parts.map((part) => part.toolCallId)).toEqual(['call_old', undefined, 'call_new']);
    expect('toolCallId' in parts[1]!).toBe(false);
    expect(doneOutcome(generated.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_new', name: 'alpha', arguments: '{"new":1}' },
    ]);
  });

  it('isolates concurrent attempts sharing one requester when both reuse stream index 0', async () => {
    let releaseFirst!: () => void;
    const firstPaused = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const protocol = fakeProtocol({
      sendStream: async (_client, encoded) => {
        const [message] = encoded as readonly Message[];
        const firstPart = message?.role === 'user' ? message.content[0] : undefined;
        const prompt = firstPart?.type === 'text' ? firstPart.text : '';
        if (prompt === 'first') {
          return {
            headers: {},
            body: (async function* (): AsyncGenerator<FakeChunk> {
              yield { part: { type: 'function', id: 'call_one', name: 'alpha', arguments: '', _streamIndex: 0 } };
              await firstPaused;
              yield { part: { type: 'tool_call_part', argumentsPart: '{"one":1}', index: 0 } };
              yield { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } };
            })(),
          };
        }
        return {
          headers: {},
          body: (async function* (): AsyncGenerator<FakeChunk> {
            yield { part: { type: 'function', id: 'call_two', name: 'beta', arguments: '', _streamIndex: 0 } };
            yield { part: { type: 'tool_call_part', argumentsPart: '{"two":', index: 0 } };
            releaseFirst();
            yield { part: { type: 'tool_call_part', argumentsPart: '2}', index: 0 } };
            yield { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } };
          })(),
        };
      },
    });
    const requester = createRequester().with({
      protocol: { base: protocol },
      model: testModule().model,
    });
    const run = async (prompt: string) => {
      const events: LlmRunEvent[] = [];
      const outcome = await requester.generate(
        { content: { messages: [createUserMessage(prompt)] } },
        { signal: new AbortController().signal, onEvent: (event) => events.push(event) },
      );
      return { outcome, events };
    };

    const [first, second] = await Promise.all([run('first'), run('second')]);

    expect(toolCallPartEvents(first.events)).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"one":1}', index: 0, toolCallId: 'call_one' },
    ]);
    expect(toolCallPartEvents(second.events)).toEqual([
      { type: 'tool_call_part', argumentsPart: '{"two":', index: 0, toolCallId: 'call_two' },
      { type: 'tool_call_part', argumentsPart: '2}', index: 0, toolCallId: 'call_two' },
    ]);
    expect(doneOutcome(first.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_one', name: 'alpha', arguments: '{"one":1}' },
    ]);
    expect(doneOutcome(second.outcome).message.toolCalls).toEqual([
      { type: 'function', id: 'call_two', name: 'beta', arguments: '{"two":2}' },
    ]);
  });
});

describe('tool argument settlement', () => {
  it('normalizes malformed deferred tool arguments without retrying or injecting corrections', async () => {
    const encoded: (readonly Message[])[] = [];
    let attempts = 0;
    const protocol = fakeProtocol({
      encode: (module) => {
        encoded.push(module.content.messages);
        return module.content.messages;
      },
      sendStream: async () => {
        attempts += 1;
        const tool: ToolCall = {
          type: 'function',
          id: 'call-deferred',
          name: 'weather',
          arguments: '{"city":',
        };
        return {
          body: asyncChunks([
            { tool },
            { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
          ]),
        };
      },
    });
    const module = testModule({
      messages: [createUserMessage('weather?')],
      profile: {
        tools: [{
          name: 'weather',
          description: 'Get weather',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city'],
          },
          deferred: true,
        }],
      },
    });
    const generated = await runGenerate(protocol, {
      module,
      maxAttemptsPerStep: 2,
    });

    expect(attempts).toBe(1);
    const [call] = doneOutcome(generated.outcome).message.toolCalls;
    expect(call).toMatchObject({
      name: 'weather',
      arguments: '{}',
      argumentsError: expect.stringContaining('Tool arguments are not valid JSON:'),
    });
    expect(call?.argumentsError).toContain('Received arguments:\n{"city":');
    expect(generated.events.filter((event) => event.type === 'llm.delta.tool_call_end')).toMatchObject([
      { toolCall: call },
    ]);
    expect(generated.events.some((event) => event.type === 'llm.retry')).toBe(false);
    expect(encoded).toEqual([[createUserMessage('weather?')]]);

    attempts = 0;
    const infinite = await runGenerate(protocol, { module, infiniteRetry: true });
    expect(attempts).toBe(1);
    expect(doneOutcome(infinite.outcome).message.toolCalls).toEqual([call]);
    expect(infinite.events.some((event) => event.type === 'llm.retry')).toBe(false);
  });

  it('passes schema-invalid object arguments for disclosed tools through unchanged without retrying', async () => {
    const encoded: (readonly Message[])[] = [];
    let attempts = 0;
    const messages = [
      createUserMessage('weather?'),
      createSystemMessage('Loaded: weather', undefined, [{
        name: 'weather',
        description: 'Get weather',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
          additionalProperties: false,
        },
      }]),
    ];
    const protocol = fakeProtocol({
      encode: (module) => {
        encoded.push(module.content.messages);
        return module.content.messages;
      },
      sendStream: async () => {
        attempts += 1;
        const tool: ToolCall = {
          type: 'function',
          id: 'call-disclosed',
          name: 'weather',
          arguments: '{"city":42}',
        };
        return {
          body: asyncChunks([
            { tool },
            { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
          ]),
        };
      },
    });
    const generated = await runGenerate(protocol, {
      module: testModule({ messages }),
      maxAttemptsPerStep: 2,
    });

    expect(attempts).toBe(1);
    expect(doneOutcome(generated.outcome).message.toolCalls).toEqual([{
      type: 'function',
      id: 'call-disclosed',
      name: 'weather',
      arguments: '{"city":42}',
    }]);
    expect(generated.events.some((event) => event.type === 'llm.retry')).toBe(false);
    expect(encoded).toEqual([messages]);
  });

  it('passes calls to tools missing from the visible declarations through to execution', async () => {
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-ghost', name: 'ghost', arguments: '{"city":"sf"}' } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule(),
      maxAttemptsPerStep: 1,
    });

    expect(doneOutcome(generated.outcome).message.toolCalls).toMatchObject([
      { name: 'ghost', arguments: '{"city":"sf"}' },
    ]);

    const empty = await runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-ghost-empty', name: 'ghost', arguments: null } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule(),
      maxAttemptsPerStep: 1,
    });
    expect(doneOutcome(empty.outcome).message.toolCalls).toEqual([{
      type: 'function',
      id: 'call-ghost-empty',
      name: 'ghost',
      arguments: null,
    }]);
  });

  it('passes object arguments through unchanged across unload and reload boundaries', async () => {
    const weatherV1 = {
      name: 'weather',
      description: 'Get weather v1',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    };
    const weatherV2 = {
      name: 'weather',
      description: 'Get weather v2',
      parameters: {
        type: 'object',
        properties: { zip: { type: 'number' } },
        required: ['zip'],
      },
    };
    const unload = createSystemMessage([{
      type: 'text',
      text: 'The available tools changed during this session.',
      meta: { kind: 'tool_lifecycle', added: [], removed: ['weather'] },
    }]);
    const run = (messages: readonly Message[], args: string) => runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-boundary', name: 'weather', arguments: args } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages }),
      maxAttemptsPerStep: 1,
    });

    for (const [messages, args] of [
      [[createUserMessage('hi'), createSystemMessage('Loaded: weather', undefined, [weatherV1]), unload], '{"city":42}'],
      [[
        createUserMessage('hi'),
        createSystemMessage('Loaded: weather', undefined, [weatherV1]),
        unload,
        createSystemMessage('Loaded: weather', undefined, [weatherV2]),
      ], '{"city":"sf"}'],
      [[
        createUserMessage('hi'),
        createSystemMessage('Loaded: weather', undefined, [weatherV1]),
        unload,
        createSystemMessage('Loaded: weather', undefined, [weatherV2]),
      ], '{"zip":94107}'],
    ] as const) {
      const outcome = doneOutcome((await run(messages, args)).outcome);
      expect(outcome.message.toolCalls).toEqual([{
        type: 'function',
        id: 'call-boundary',
        name: 'weather',
        arguments: args,
      }]);
    }
  });

  it('passes object arguments through unchanged when one message discloses a tool twice', async () => {
    const weatherV1 = {
      name: 'weather',
      description: 'Get weather v1',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    };
    const weatherV2 = {
      name: 'weather',
      description: 'Get weather v2',
      parameters: {
        type: 'object',
        properties: { zip: { type: 'number' } },
        required: ['zip'],
      },
    };
    const run = (args: string) => runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-duplicate', name: 'weather', arguments: args } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({
        messages: [
          createUserMessage('hi'),
          createSystemMessage('Loaded: weather', undefined, [weatherV1, weatherV2]),
        ],
      }),
      maxAttemptsPerStep: 1,
    });

    for (const args of ['{"city":"sf"}', '{"zip":94107}']) {
      expect(doneOutcome((await run(args)).outcome).message.toolCalls).toEqual([{
        type: 'function',
        id: 'call-duplicate',
        name: 'weather',
        arguments: args,
      }]);
    }
  });

  it('keeps empty and omitted arguments as emitted without argumentsError', async () => {
    for (const args of [null, '']) {
      const generated = await runGenerate(fakeProtocol({
        chunks: [
          { tool: { type: 'function', id: 'call-noop', name: 'noop', arguments: args } },
          { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
        ],
      }), {
        module: testModule({
          messages: [
            createUserMessage('hi'),
            createSystemMessage('Loaded: noop', undefined, [{
              name: 'noop',
              description: 'No-op',
              parameters: { type: 'object', properties: {} },
            }]),
          ],
        }),
      });

      expect(doneOutcome(generated.outcome).message.toolCalls).toEqual([{
        type: 'function',
        id: 'call-noop',
        name: 'noop',
        arguments: args,
      }]);
    }
  });

  it.each([
    ['null', 'Tool arguments must be a JSON object.'],
    ['[]', 'Tool arguments must be a JSON object.'],
    ['42', 'Tool arguments must be a JSON object.'],
    ['"text"', 'Tool arguments must be a JSON object.'],
    ['true', 'Tool arguments must be a JSON object.'],
    ['   ', 'Tool arguments are not valid JSON:'],
    ['{"city":', 'Tool arguments are not valid JSON:'],
  ])('normalizes non-object arguments %s into an empty object with argumentsError', async (args, reason) => {
    for (const stream of [true, false]) {
      const generated = await runGenerate(fakeProtocol({
        chunks: [
          { tool: { type: 'function', id: 'call-arguments', name: 'weather', arguments: args } },
          { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
        ],
      }), {
        module: testModule({
          profile: {
            tools: [{
              name: 'weather',
              description: 'Get weather',
              parameters: { type: 'object', properties: {} },
            }],
          },
        }),
        stream,
      });

      const [call] = doneOutcome(generated.outcome).message.toolCalls;
      expect(call).toMatchObject({
        type: 'function',
        id: 'call-arguments',
        name: 'weather',
        arguments: '{}',
        argumentsError: expect.stringContaining(reason),
      });
      expect(call?.argumentsError).toContain(`\n\nReceived arguments:\n${args}`);
      expect(generated.events.filter((event) => event.type === 'llm.delta.tool_call_end')).toMatchObject([
        { toolCall: call },
      ]);
      expect(generated.events.some((event) => event.type === 'llm.retry')).toBe(false);
    }
  });

  it('retries transient failures with backoff and salvages assistant text on terminal failure', async () => {
    const encoded: (readonly Message[])[] = [];
    let attempts = 0;
    const profile = {
      tools: [{
        name: 'weather',
        description: 'Get weather',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      }],
    };
    const protocol = fakeProtocol({
      retryable: true,
      encode: (module) => {
        encoded.push(module.content.messages);
        return module.content.messages;
      },
      sendStream: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('temporary 429');
        const tool: ToolCall = {
          type: 'function',
          id: 'call-weather',
          name: 'weather',
          arguments: '{"city":"sf"}',
        };
        return {
          body: asyncChunks([
            { tool },
            { usage: { inputOther: 4, output: 3 } },
            { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
          ]),
        };
      },
    });
    const generated = await runGenerate(protocol, {
      module: testModule({ profile }),
      maxAttemptsPerStep: 3,
    });

    expect(attempts).toBe(2);
    expect(doneOutcome(generated.outcome).usage).toMatchObject({ inputOther: 4, output: 3 });
    expect(generated.events.filter((event) => event.type === 'llm.retry').map((event) => event.reason)).toEqual([
      'backoff',
    ]);
    expect(encoded).toHaveLength(2);
    expect(encoded[1]).toEqual(encoded[0]);

    const interrupted = fakeProtocol({
      retryable: false,
      sendStream: async () => ({
        headers: {},
        body: (async function* () {
          yield { part: { type: 'text', text: 'I will call weather' } } satisfies FakeChunk;
          throw new Error('stream reset');
        })(),
      }),
    });
    const rejected = failedOutcome((await runGenerate(interrupted, {
      module: testModule({ profile }),
      maxAttemptsPerStep: 1,
    })).outcome);
    expect(rejected.message?.content).toEqual([{ type: 'text', text: 'I will call weather' }]);
    expect(rejected.message?.toolCalls).toEqual([]);
  });

  it('normalizes finalized calls when tool-call-end is missing or arrives before later deltas', async () => {
    const profile = {
      tools: [{
        name: 'weather',
        description: 'Get weather',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      }],
    };
    const missingBoundary = await runGenerate(fakeProtocol({
      emitToolCallEnd: false,
      chunks: [
        { tool: { type: 'function', id: 'call-missing', name: 'weather', arguments: 'null' } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule({ profile }) });
    const [missingCall] = doneOutcome(missingBoundary.outcome).message.toolCalls;
    expect(missingCall).toMatchObject({
      id: 'call-missing',
      arguments: '{}',
      argumentsError: expect.stringContaining('Tool arguments must be a JSON object.'),
    });
    expect(missingBoundary.events.filter((event) => event.type === 'llm.delta.tool_call_end')).toMatchObject([
      { toolCall: missingCall },
    ]);

    const completed = await runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-interleaved', name: 'weather', arguments: '{"city":', _streamIndex: 0 } },
        { part: { type: 'tool_call_part', argumentsPart: '"sf"}', index: 0 } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule({ profile }) });
    expect(doneOutcome(completed.outcome).message.toolCalls).toEqual([{
      type: 'function',
      id: 'call-interleaved',
      name: 'weather',
      arguments: '{"city":"sf"}',
    }]);
    expect(completed.events.filter((event) => event.type === 'llm.delta.tool_call_end')).toMatchObject([
      { index: 0, toolCall: { id: 'call-interleaved' } },
    ]);

    const missingCompletion = await runGenerate(fakeProtocol({
      emitToolCallEnd: false,
      chunks: [
        { tool: { type: 'function', id: 'call-missing-valid', name: 'weather', arguments: '{"city":"sf"}' } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), { module: testModule({ profile }) });
    expect(doneOutcome(missingCompletion.outcome).message.toolCalls).toMatchObject([
      { id: 'call-missing-valid', arguments: '{"city":"sf"}' },
    ]);
    expect(missingCompletion.events.filter((event) => event.type === 'llm.delta.tool_call_end')).toMatchObject([
      { toolCall: { id: 'call-missing-valid' } },
    ]);
  });

  it('passes calls through when a tool parameter schema cannot compile', async () => {
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { tool: { type: 'function', id: 'call-broken', name: 'broken', arguments: '{}' } },
        { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({
        profile: {
          tools: [{
            name: 'broken',
            description: 'Broken schema',
            parameters: { $ref: '#/definitions/missing' },
          }],
        },
      }),
      maxAttemptsPerStep: 2,
    });

    expect(doneOutcome(generated.outcome).message.toolCalls).toMatchObject([
      { id: 'call-broken', name: 'broken', arguments: '{}' },
    ]);
    expect(generated.events.some((event) => event.type === 'llm.retry')).toBe(false);
  });
});

describe('usage completion and provenance', () => {
  it('estimates non-empty usage on the outbound attempt when the provider omits usage', async () => {
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'Hello world' } },
        { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({
        model: { spec: { provider: 'kimi', name: 'kimi-k3.1-pro' } },
        messages: [
          createUserMessage('Hi'),
          {
            role: 'user',
            content: [{
              type: 'image_url',
              imageUrl: { url: 'ms://img-1' },
              media: { width: 512, height: 512, byteLength: 1024 },
            }],
          },
        ],
      }),
    });

    const outcome = doneOutcome(generated.outcome);
    expect(outcome.usage.source).toBe('estimated');
    expect(outcome.usage.inputOther).toBeGreaterThan(363);
    expect(outcome.usage.output).toBeGreaterThan(0);
    expect(outcome.usage.inputCacheRead).toBeUndefined();
    expect(Number.isFinite(grandTotal(outcome.usage))).toBe(true);
    expect(outcome.message.attributes.usage).toEqual(outcome.usage);
  });

  it('keeps remote fields and estimates only the missing side for partial usage', async () => {
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'Hello world' } },
        { usage: { output: 7 } },
        { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages: [createUserMessage('Hi')] }),
    });

    const outcome = doneOutcome(generated.outcome);
    expect(outcome.usage.source).toBe('partial');
    expect(outcome.usage.output).toBe(7);
    expect(outcome.usage.inputOther).toBeGreaterThan(0);
  });

  it('anchors missing input side on the latest assistant usage for partial usage', async () => {
    const tail = createUserMessage('next question');
    const messages: Message[] = [
      createUserMessage('{"q":0}'.repeat(5_000)),
      {
        role: 'assistant',
        content: [{ type: 'text', text: '{"a":1}'.repeat(20_000) }],
        toolCalls: [],
        attributes: { usage: { inputOther: 30_000, output: 20_000, inputCacheCreation: 0 } },
      },
      tail,
    ];
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'Hello world' } },
        { usage: { output: 7 } },
        { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages }),
    });

    const outcome = doneOutcome(generated.outcome);
    expect(outcome.usage.source).toBe('partial');
    expect(outcome.usage.output).toBe(7);
    expect(outcome.usage.inputOther).toBe(50_000 + estimateMessageTokens(tail));
  });

  it('anchors estimated input on the latest assistant usage when the stream is aborted', async () => {
    const controller = new AbortController();
    const tail = createUserMessage('next question');
    const messages: Message[] = [
      createUserMessage('{"q":0}'.repeat(5_000)),
      {
        role: 'assistant',
        content: [{ type: 'text', text: '{"a":1}'.repeat(20_000) }],
        toolCalls: [],
        attributes: { usage: { inputOther: 30_000, output: 20_000, inputCacheCreation: 0 } },
      },
      tail,
    ];
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'kept partial' } },
        { part: { type: 'text', text: ' never reached' } },
        { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages }),
      maxAttemptsPerStep: 1,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === 'llm.delta.part') controller.abort();
      },
    });

    assert(generated.outcome.type === 'aborted');
    const usage = generated.outcome.message?.attributes?.usage;
    expect(usage?.source).toBe('estimated');
    expect(usage?.inputOther).toBe(50_000 + estimateMessageTokens(tail));
    expect(usage?.output).toBeGreaterThan(0);
  });

  it('marks complete remote usage without cache details as remote with numeric totals and preserved raw', async () => {
    const raw = { prompt_tokens: 120, completion_tokens: 11 };
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'ok' } },
        { usage: { inputOther: 120, output: 11, inputCacheCreation: 0, raw } },
        { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages: [createUserMessage('Hi')] }),
    });

    const outcome = doneOutcome(generated.outcome);
    expect(usageSourceOf(outcome.usage)).toBe('remote');
    expect(outcome.usage.inputCacheRead).toBeUndefined();
    expect(outcome.usage.raw).toBeUndefined();
    expect(inputTotal(outcome.usage)).toBe(120);
    expect(grandTotal(outcome.usage)).toBe(131);

    const cached = mergeUsagePatch(undefined, {
      inputOther: 40,
      output: 5,
      inputCacheRead: 80,
      inputCacheCreation: 0,
      raw: { prompt_tokens: 120, completion_tokens: 5, cached_tokens: 80 },
    });
    expect(cached.cacheReported).toBe(true);
    const aggregated = addUsage(outcome.usage, cached);
    expect(inputTotal(aggregated)).toBe(240);
    expect(aggregated.inputCacheRead).toBe(80);
    expect(aggregated.source).toBeUndefined();
    expect(addUsage(cached, cached).source).toBeUndefined();
    expect(addUsage(cached, emptyUsage('estimated')).source).toBe('partial');
  });

  it('stamps non-empty estimated usage onto failed salvaged output', async () => {
    const generated = await runGenerate(fakeProtocol({
      sendStream: async () => ({
        headers: { 'x-request-id': 'req-failed' },
        body: (async function* (): AsyncGenerator<FakeChunk> {
          yield { part: { type: 'text', text: 'kept partial' } };
          throw new Error('stream exploded');
        })(),
      }),
    }), {
      module: testModule({ messages: [createUserMessage('Hi')] }),
      maxAttemptsPerStep: 1,
    });

    assert(generated.outcome.type === 'failed');
    expect(generated.outcome.message?.attributes).toMatchObject({ source: 'llm' });
    expect(generated.outcome.message?.attributes?.partial).toBeUndefined();
    const usage = generated.outcome.message?.attributes?.usage;
    expect(usage?.source).toBe('estimated');
    expect(usage?.output).toBeGreaterThan(0);
    expect(grandTotal(usage!)).toBeGreaterThan(0);
  });

  it('stamps non-empty estimated usage onto aborted salvaged output', async () => {
    const controller = new AbortController();
    const generated = await runGenerate(fakeProtocol({
      chunks: [
        { part: { type: 'text', text: 'kept partial' } },
        { part: { type: 'text', text: ' never reached' } },
        { finish: { finishReason: 'completed' as const, rawFinishReason: 'stop' } },
      ],
    }), {
      module: testModule({ messages: [createUserMessage('Hi')] }),
      maxAttemptsPerStep: 1,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === 'llm.delta.part') controller.abort();
      },
    });

    assert(generated.outcome.type === 'aborted');
    expect(generated.outcome.message?.attributes).toMatchObject({ source: 'llm' });
    expect(generated.outcome.message?.attributes?.partial).toBeUndefined();
    const usage = generated.outcome.message?.attributes?.usage;
    expect(usage?.source).toBe('estimated');
    expect(usage?.output).toBeGreaterThan(0);
    expect(grandTotal(usage!)).toBeGreaterThan(0);
  });

  it('ignores empty header request ids instead of storing an empty requestId', async () => {
    const generated = await runGenerate(fakeProtocol({
      sendStream: async () => ({
        headers: { 'x-request-id': '' },
        body: asyncChunks([
          { part: { type: 'text', text: 'ok' } },
          { finish: { finishReason: 'completed', rawFinishReason: 'stop' } },
        ]),
      }),
    }), {
      module: testModule({ messages: [createUserMessage('Hi')] }),
      maxAttemptsPerStep: 1,
    });

    assert(generated.outcome.type === 'done');
    expect(generated.outcome.requestId).toBeUndefined();
  });
});
