import { describe, expect, it } from 'bun:test';

import { createLoop, pairedRequestMessages, type LoopEmitted } from '#/loop/index';
import type { LoopToolContext, LoopToolExecutor } from '#/loop/create-loop';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  extractText,
  type Message,
  type ToolCall,
} from '#/llm/message';
import { createLlmRequesterExecution, type LlmRunControl } from '#/llm/policy/policy';
import type { Protocol } from '#/llm/protocol/protocol';
import { verifyToolExchanges } from '#/llm/protocol/rules/structure';
import type { LlmRequest } from '#/llm/request';
import {
  contentsOf,
  createRequester,
  mergeFields,
  requesterContents,
  type LlmDimension,
  type LlmRequester,
  type LlmRequestPart,
} from '#/llm/requester';
import type { LlmNotice, LlmOutcome, LlmRemoteErrorMessage } from '#/llm/response';
import { ToolExecutor } from '#/tool/tool-executor';
import type { FullLoopLlmRequester, LoopLlmRequester } from '#/loop/request';

type Fields = Readonly<Record<string, unknown>>;
type Generate = (request: LlmRequest, control: LlmRunControl) => LlmOutcome | Promise<LlmOutcome>;

function fullRequester(generate: Generate, filled: LlmRequestPart = {}): FullLoopLlmRequester {
  const complete = (rest: LlmRequestPart): LlmRequest =>
    mergeFields(filled as Fields, rest as Fields) as unknown as LlmRequest;
  return {
    [requesterContents]: filled,
    with: ((next: LlmRequestPart | LlmRequester<LlmDimension>) =>
      fullRequester(generate, mergeFields(filled as Fields, contentsOf(next) as Fields) as LlmRequestPart)) as FullLoopLlmRequester['with'],
    request: complete,
    generate: async (rest, control) => generate(complete(rest), control),
  };
}

function done(text: string): LlmOutcome {
  return { type: 'done', message: createAssistantMessage([{ type: 'text', text }]) };
}

function noticesOf(events: readonly LoopEmitted[]): LlmNotice[] {
  return events
    .filter((event): event is Extract<LoopEmitted, { type: 'llm.notice' }> => event.type === 'llm.notice')
    .map((event) => event.notice);
}

const executor: LoopToolExecutor = {
  execute: () => {
    throw new Error('unexpected tool call');
  },
};

describe('loop requester compatibility', () => {
  it('runs a real turn with a full requester and exposes the raw base', async () => {
    const seen: LlmRequest[] = [];
    const base = fullRequester((request) => {
      seen.push(request);
      return done('full response');
    });
    const loop = createLoop({
      requester: base,
      executor,
      input: { profile: { systemPrompt: 'loop system' } },
    });

    expect(loop.baseRequester).toBe(base);
    expect((await loop.runTurn(createUserMessage('hello'))).type).toBe('done');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.content.messages.map((message) => extractText(message))).toEqual(['hello']);
    expect(seen[0]?.profile).toEqual({ systemPrompt: 'loop system' });
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['hello', 'full response']);
    expect(loop.baseRequester).toBe(base);
    await loop.close();
  });

  it('keeps legacy snapshot requesters on the existing per-turn path', async () => {
    const seen: string[][] = [];
    let snapshots = 0;
    const base: LoopLlmRequester = {
      snapshot: () => {
        snapshots += 1;
        return {
          generate: (rest) => {
            seen.push(rest.content?.messages?.map((message) => extractText(message)) ?? []);
            return Promise.resolve(done(`legacy ${String(snapshots)}`));
          },
        };
      },
      generate: () => Promise.reject(new Error('unsnapshotted requester must not run')),
    };
    const loop = createLoop({ requester: base, executor });

    expect(loop.baseRequester).toBe(base);
    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('done');
    expect((await loop.runTurn(createUserMessage('second'))).type).toBe('done');
    expect(snapshots).toBe(2);
    expect(seen).toEqual([
      ['first'],
      ['first', 'legacy 1', 'second'],
    ]);
    expect(loop.baseRequester).toBe(base);
    await loop.close();
  });
});

describe('loop side requester', () => {
  it('fills live defaults and applies explicit overrides without mutating the facade', async () => {
    const seen: LlmRequest[] = [];
    const messages = [createUserMessage('live history')];
    const tools = [{ name: 'live_tool', description: 'live tool', parameters: { type: 'object' } }];
    const base = fullRequester((request) => {
      seen.push(request);
      return done('side response');
    });
    const loop = createLoop({
      requester: base,
      executor,
      input: { messages, profile: { systemPrompt: 'live system', tools } },
    });
    const resolver = { id: 'probe', resolve: async (request: LlmRequest) => request };
    loop.policy.addResolver(resolver);

    const defaults = loop.requester.request({});
    expect(defaults.content.messages).toEqual(messages);
    expect(defaults.profile).toEqual({ systemPrompt: 'live system', tools });
    const resolvers = defaults.policy?.resolvers;
    expect(typeof resolvers === 'function' ? resolvers() : resolvers).toEqual([resolver]);

    const derived = loop.requester.with({ profile: { systemPrompt: 'derived system' } });
    const explicit = createUserMessage('explicit history');
    expect((await derived.generate(
      { content: { messages: [explicit] } },
      { signal: new AbortController().signal },
    )).type).toBe('done');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.content.messages).toEqual([explicit]);
    expect(seen[0]?.profile).toEqual({ systemPrompt: 'derived system', tools });
    expect(loop.requester.request({}).profile).toEqual({ systemPrompt: 'live system', tools });
    expect(loop.requester.request({}).content.messages).toEqual(messages);
    expect(loop.baseRequester).toBe(base);
    await loop.close();
  });

  it('re-reads the latest raw base and live loop state on every call', async () => {
    const seen: { readonly base: string; readonly request: LlmRequest }[] = [];
    const makeBase = (name: string): FullLoopLlmRequester => fullRequester((request) => {
      seen.push({ base: name, request });
      return done(name);
    });
    const first = makeBase('first');
    const second = makeBase('second');
    const loop = createLoop({
      requester: first,
      executor,
      input: { messages: [createUserMessage('old')], profile: { systemPrompt: 'old system' } },
    });
    const control = { signal: new AbortController().signal };

    await loop.requester.generate({}, control);
    loop.setRequester(second);
    loop.setContext([createUserMessage('new')]);
    loop.setSystemPrompt('new system');
    await loop.requester.generate({}, control);

    expect(seen.map((entry) => entry.base)).toEqual(['first', 'second']);
    expect(seen[0]?.request.content.messages.map((message) => extractText(message))).toEqual(['old']);
    expect(seen[1]?.request.content.messages.map((message) => extractText(message))).toEqual(['new']);
    expect(seen[1]?.request.profile).toEqual({ systemPrompt: 'new system' });
    expect(loop.baseRequester).toBe(second);
    await loop.close();
  });

  it('reports missing full bases without affecting legacy normal turns', async () => {
    const loop = createLoop({ executor });
    const control = { signal: new AbortController().signal };

    expect(() => loop.requester.request({})).toThrow('loop has no full core requester');
    expect(() => loop.requester.generate({}, control)).toThrow('loop has no full core requester');
    const legacy: LoopLlmRequester = { generate: () => Promise.resolve(done('legacy response')) };
    loop.setRequester(legacy);
    expect(() => loop.requester.request({})).toThrow('loop has no full core requester');
    expect((await loop.runTurn(createUserMessage('legacy'))).type).toBe('done');
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['legacy', 'legacy response']);
    await loop.close();
  });
});

describe('loop request observation isolation', () => {
  it('settles the turn with the real outcome when an observation callback throws', async () => {
    const base = fullRequester((request, control) => {
      control.onAttempt?.(request, { appliedRecoveries: [] });
      control.onEvent?.({ type: 'llm.delta.request_id', requestId: 'req-1' });
      return done('observed response');
    });
    const settled: LlmOutcome[] = [];
    const loop = createLoop({
      requester: base,
      executor,
      llmObserver: {
        start: () => ({
          attempt: () => {
            throw new Error('attempt observation failed');
          },
          event: () => {
            throw new Error('event observation failed');
          },
          settle: (outcome) => {
            settled.push(outcome);
            throw new Error('settle observation failed');
          },
        }),
      },
    });

    expect((await loop.runTurn(createUserMessage('observe'))).type).toBe('done');
    expect(settled).toHaveLength(1);
    expect(settled[0]?.type).toBe('done');
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      'observe',
      'observed response',
    ]);
    await loop.close();
  });

  it('reports a throwing observation callback as a loop notice', async () => {
    const events: LoopEmitted[] = [];
    const base = fullRequester((request, control) => {
      control.onAttempt?.(request, { appliedRecoveries: [] });
      return done('observed response');
    });
    const loop = createLoop({
      requester: base,
      executor,
      llmObserver: {
        start: () => ({
          attempt: () => {
            throw new Error('attempt observation failed');
          },
          settle: () => {
            throw new Error('settle observation failed');
          },
        }),
      },
    });
    loop.subscribe((event) => {
      events.push(event);
    });

    expect((await loop.runTurn(createUserMessage('observe'))).type).toBe('done');
    const notices = noticesOf(events);
    expect(notices.map((notice) => notice.code)).toEqual([
      'observation_failed',
      'observation_failed',
    ]);
    expect(notices.map((notice) => notice.data?.['callback'])).toEqual(['attempt', 'settle']);
    expect(notices.every((notice) => notice.source === 'loop.request')).toBe(true);
    expect(notices[0]?.message).toContain('attempt observation failed');
    expect(notices[1]?.message).toContain('settle observation failed');
    await loop.close();
  });
});

describe('turn requester decoration', () => {
  it('decorates once per turn, freezes the current turn, and keeps side requests raw', async () => {
    const seen: { readonly base: string; readonly request: LlmRequest }[] = [];
    let firstCalls = 0;
    const first = fullRequester((request) => {
      seen.push({ base: 'first', request });
      firstCalls += 1;
      if (firstCalls === 1) {
        return {
          type: 'done',
          message: createAssistantMessage([], [
            { type: 'function', id: 'call-work', name: 'work', arguments: '{}' },
          ]),
        };
      }
      return done('first response');
    });
    const second = fullRequester((request) => {
      seen.push({ base: 'second', request });
      return done('second response');
    });
    const decorated: FullLoopLlmRequester[] = [];
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'switch the next turn base',
      parameters: { type: 'object' },
      execute: async () => {
        loop.setRequester(second);
        return { content: [] };
      },
    }]);
    const loop = createLoop({
      requester: first,
      decorateTurnRequester: (requester) => {
        decorated.push(requester);
        return requester.with({ endpoint: { headers: { 'x-turn-requester': 'true' } } });
      },
      executor: tools,
    });

    expect((await loop.runTurn(createUserMessage('first turn'))).type).toBe('done');
    expect(decorated).toHaveLength(1);
    expect(decorated[0]).toBe(first);
    expect(seen.map((entry) => entry.base)).toEqual(['first', 'first']);
    expect(seen.every((entry) => entry.request.endpoint?.headers?.['x-turn-requester'] === 'true')).toBe(true);
    expect(loop.baseRequester).toBe(second);

    expect((await loop.runTurn(createUserMessage('second turn'))).type).toBe('done');
    expect(decorated).toHaveLength(2);
    expect(decorated[1]).toBe(second);
    expect(seen.map((entry) => entry.base)).toEqual(['first', 'first', 'second']);
    expect(seen[2]?.request.endpoint?.headers?.['x-turn-requester']).toBe('true');

    await loop.requester.generate({}, { signal: new AbortController().signal });
    expect(seen.map((entry) => entry.base)).toEqual(['first', 'first', 'second', 'second']);
    expect(seen[3]?.request.endpoint?.headers?.['x-turn-requester']).toBeUndefined();
    expect(decorated).toHaveLength(2);
    expect(loop.baseRequester).toBe(second);
    await loop.close();
  });
});

function collectLlmEnvelopes(events: readonly LoopEmitted[]) {
  let active: { turnId: number; step: number } | undefined;
  const envelopes: Array<{
    turnId: number;
    step: number;
    activeTurnId: number | undefined;
    activeStep: number | undefined;
  }> = [];
  for (const event of events) {
    if (event.type === 'step.started') {
      active = { turnId: event.turnId, step: event.step };
      continue;
    }
    if (event.type === 'step.ended') {
      active = undefined;
      continue;
    }
    if (!('turnId' in event) || !('step' in event)) continue;
    if (event.type.startsWith('llm.')) {
      envelopes.push({
        turnId: event.turnId,
        step: event.step,
        activeTurnId: active?.turnId,
        activeStep: active?.step,
      });
    }
  }
  return envelopes;
}

function assistantToolCallIds(message: Message | undefined): string[] {
  return message?.role === 'assistant' ? message.toolCalls.map((call) => call.id) : [];
}

function assistantAttributes(message: Message | undefined) {
  return message?.role === 'assistant' ? message.attributes : undefined;
}

function assistantContent(message: Message | undefined) {
  return message?.role === 'assistant' ? message.content : undefined;
}

interface EnvelopeChunk {
  readonly text?: string;
  readonly toolCallId?: string;
  readonly finish?: boolean;
}

function asyncChunkStream(chunks: readonly EnvelopeChunk[]): AsyncIterable<EnvelopeChunk> {
  return {
    [Symbol.asyncIterator]: () => {
      let index = 0;
      return {
        next: () => {
          const chunk = chunks[index];
          index += 1;
          return Promise.resolve(
            chunk === undefined ? { value: undefined, done: true } : { value: chunk, done: false },
          );
        },
      };
    },
  };
}

function createEnvelopeProtocol(requests: number[]): Protocol<unknown, readonly Message[]> {
  const stepOne = (toolCallId: string): EnvelopeChunk[] => [{ text: 'calling' }, { toolCallId }, { finish: true }];
  const stepTwo: EnvelopeChunk[] = [{ text: 'done' }, { finish: true }];
  let stepOneAttempts = 0;
  return {
    media: { kinds: {} },
    encode: (module) => module.content.messages,
    client: () => null,
    send: () => Promise.resolve({ body: stepTwo }),
    sendStream: (_client, messages) => {
      if (messages.at(-1)?.role === 'tool') {
        requests.push(2);
        return Promise.resolve({ body: asyncChunkStream(stepTwo) });
      }
      requests.push(1);
      stepOneAttempts += 1;
      if (stepOneAttempts === 1) return Promise.reject(new Error('rate limited'));
      const id = messages.length === 1 ? 'call-work' : 'call-work-2';
      return Promise.resolve({ body: asyncChunkStream(stepOne(id)) });
    },
    decoder: (_module, sink) => ({
      push: (chunk: EnvelopeChunk) => {
        if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
        if (chunk.toolCallId !== undefined) {
          sink.onDelta({ type: 'function', id: chunk.toolCallId, name: 'work', arguments: '{}' });
          sink.onToolCallEnd();
        }
        if (chunk.finish === true) sink.onFinish({ finishReason: 'completed', rawFinishReason: 'stop' });
      },
      end: () => {},
    }),
    replay: (response) => response,
    decodeError: (): LlmRemoteErrorMessage => ({
      kind: 'rate_limit',
      message: 'rate limited',
      requestId: null,
      retryAfterMs: 1,
      headers: null,
      retryable: true,
    }),
  };
}

function collectDeltaLabels(events: readonly LoopEmitted[]): Array<[number, number, string]> {
  return events
    .filter((event): event is Extract<LoopEmitted, { type: 'llm.delta.part' }> => event.type === 'llm.delta.part')
    .map((event) => [
      event.turnId,
      event.step,
      event.part.type === 'text' ? event.part.text : event.part.type,
    ]);
}

function hasValidStepIds(steps: readonly Extract<LoopEmitted, { type: 'step.started' }>[]): boolean {
  return steps.every((step) => typeof step.stepId === 'string' && step.stepId.length > 0);
}

function scriptedOutcomeRequester(
  seen: LlmRequest[],
  firstOutcome: LlmOutcome,
  fallbackText: string,
): FullLoopLlmRequester {
  let calls = 0;
  return fullRequester((request) => {
    seen.push(request);
    calls += 1;
    return calls === 1 ? firstOutcome : done(fallbackText);
  });
}

function createStaticExecutor(text: string): ToolExecutor<LoopToolContext> {
  return new ToolExecutor<LoopToolContext>([{
    name: 'work',
    description: 'work',
    parameters: { type: 'object' },
    execute: () => Promise.resolve({ content: [{ type: 'text', text }] }),
  }]);
}

function createRejectedBatchExecutor(): ToolExecutor<LoopToolContext> {
  return new ToolExecutor<LoopToolContext>([
    {
      name: 'okTool',
      description: 'succeeds',
      parameters: { type: 'object' },
      execute: () => Promise.resolve({ content: [{ type: 'text', text: 'ok result' }] }),
    },
    {
      name: 'failTool',
      description: 'fails in beforeExecute',
      parameters: { type: 'object' },
      execute: () => Promise.resolve({ content: [{ type: 'text', text: 'unreachable' }] }),
    },
  ], {
    hook: {
      beforeExecute: ({ call }) => {
        if (call.name === 'failTool') throw new Error('beforeExecute rejected');
      },
    },
  });
}

function assistantContainsToolCall(message: Message, callId: string): boolean {
  return message.role === 'assistant' && message.toolCalls.some((call) => call.id === callId);
}

describe('loop event envelope', () => {
  it('stamps turn and step on step, llm, and tool events across retries, steps, and turns', async () => {
    const requests: number[] = [];
    const protocol = createEnvelopeProtocol(requests);
    const work = { name: 'work', description: 'work', parameters: { type: 'object' } };
    const requester = createRequester(createLlmRequesterExecution()).with({
      protocol: { base: protocol, stream: true },
      endpoint: {},
      model: { spec: { provider: 'test', name: 'envelope-model' } },
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });
    const tools = createStaticExecutor('tool ok');
    const loop = createLoop({ requester, executor: tools, input: { profile: { tools: [work] } } });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('done');
    expect((await loop.runTurn(createUserMessage('second'))).type).toBe('done');
    expect(requests).toEqual([1, 1, 2, 1, 2]);

    const steps = events.filter((event) => event.type === 'step.started');
    expect(steps.map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 2],
      [1, 1],
      [1, 2],
    ]);
    expect(hasValidStepIds(steps)).toBe(true);
    expect(new Set(steps.map((step) => step.stepId)).size).toBe(steps.length);

    const llmEnvelopes = collectLlmEnvelopes(events);
    expect(llmEnvelopes.length).toBeGreaterThan(0);
    expect(llmEnvelopes).toEqual(
      llmEnvelopes.map(({ turnId, step }) => ({ turnId, step, activeTurnId: turnId, activeStep: step })),
    );

    expect(events.filter((event) => event.type === 'llm.started').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 2],
      [1, 1],
      [1, 2],
    ]);
    expect(events.filter((event) => event.type === 'llm.requested').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 1],
      [0, 2],
      [1, 1],
      [1, 2],
    ]);
    expect(events.filter((event) => event.type === 'llm.retry').map((event) => [event.turnId, event.step])).toEqual([[0, 1]]);
    expect(events.find((event) => event.type === 'llm.retry')).toMatchObject({ reason: 'backoff', failedAttempt: 1, nextAttempt: 2 });
    expect(events.filter((event) => event.type === 'llm.ended').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 2],
      [1, 1],
      [1, 2],
    ]);
    expect(collectDeltaLabels(events)).toEqual([
      [0, 1, 'calling'],
      [0, 1, 'function'],
      [0, 2, 'done'],
      [1, 1, 'calling'],
      [1, 1, 'function'],
      [1, 2, 'done'],
    ]);
    expect(events.filter((event) => event.type === 'tool.ended').map((event) => [
      event.turnId,
      event.step,
      event.toolCallId,
      event.outcome.type,
    ])).toEqual([
      [0, 1, 'call-work', 'succeeded'],
      [1, 1, 'call-work-2', 'succeeded'],
    ]);
    await loop.close();
  });
});

describe('loop request history pairing', () => {
  const workCall = (id: string, name = 'work'): ToolCall => ({ type: 'function', id, name, arguments: '{}' });

  it('returns the original array reference when every tool call is answered', () => {
    const messages: Message[] = [
      createUserMessage('first'),
      createAssistantMessage([{ type: 'text', text: 'working' }], [workCall('call_pair_a'), workCall('call_pair_b')]),
      createToolMessage('call_pair_a', 'a ok'),
      { role: 'system', content: [{ type: 'text', text: 'reminder between calls and results' }] },
      createToolMessage('call_pair_b', 'b ok'),
      createAssistantMessage([{ type: 'text', text: 'done' }]),
      createUserMessage('second'),
    ];
    expect(pairedRequestMessages(messages)).toBe(messages);
    expect(verifyToolExchanges(pairedRequestMessages(messages))).toBe(messages);
    expect(pairedRequestMessages([])).toEqual([]);
  });

  it('prunes only unanswered tool calls without mutating inputs or dropping orphan results', () => {
    const orphan = createToolMessage('call_orphan_result', 'orphan');
    const partial = createAssistantMessage(
      [{ type: 'text', text: 'partial output' }],
      [workCall('call_kept'), workCall('call_dangling')],
      { partial: true },
    );
    const trailing = createAssistantMessage([{ type: 'text', text: 'trailing' }], [workCall('call_trailing_open')]);
    const messages: Message[] = [
      createUserMessage('start'),
      orphan,
      partial,
      createToolMessage('call_kept', 'kept result'),
      createUserMessage('continue'),
      trailing,
    ];
    const snapshot = structuredClone(messages);
    const paired = pairedRequestMessages(messages);

    expect(paired).not.toBe(messages);
    expect(paired).toHaveLength(messages.length);
    expect(paired[0]).toBe(messages[0]);
    expect(paired[1]).toBe(orphan);
    expect(paired[2]).not.toBe(partial);
    expect(paired[2]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'partial output' }],
      toolCalls: [workCall('call_kept')],
    });
    expect(assistantAttributes(paired[2])).toBe(partial.attributes);
    expect(assistantContent(paired[2])).toBe(partial.content);
    expect(paired[3]).toBe(messages[3]);
    expect(paired[4]).toBe(messages[4]);
    expect(paired[5]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'trailing' }],
      toolCalls: [],
    });
    expect(messages).toEqual(snapshot);
  });

  it('does not pair tool calls across a subsequent assistant boundary', () => {
    const messages: Message[] = [
      createUserMessage('start'),
      createAssistantMessage([], [workCall('call_unanswered_before_boundary')]),
      createAssistantMessage([], [workCall('call_answered_after_boundary')]),
      createToolMessage('call_answered_after_boundary', 'ok'),
    ];
    const paired = pairedRequestMessages(messages);
    expect(paired[1]).toMatchObject({ role: 'assistant', toolCalls: [] });
    expect(paired[2]).toBe(messages[2]);
    expect(verifyToolExchanges(paired)).toBe(paired);
  });

  it('prunes partial tool calls left by a failed llm outcome on the next turn while keeping durable history intact', async () => {
    const seen: LlmRequest[] = [];
    const base = scriptedOutcomeRequester(seen, {
      type: 'failed',
      error: { kind: 'provider', message: 'stream broke', retryable: false },
      message: createAssistantMessage(
        [{ type: 'text', text: 'partial stream' }],
        [workCall('call_failed_stream_dangling')],
        { source: 'salvaged', partial: true },
      ),
    }, 'recovered');
    const loop = createLoop({ requester: base, executor });
    const emitted: LoopEmitted[] = [];
    loop.subscribe((event) => emitted.push(event));

    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('failed');
    const durablePartial = loop.state.messages[1]!;
    expect(durablePartial).toMatchObject({
      role: 'assistant',
      toolCalls: [workCall('call_failed_stream_dangling')],
    });
    expect(loop.state.messages).toHaveLength(2);

    expect((await loop.runTurn(createUserMessage('second'))).type).toBe('done');
    const nextMessages = seen[1]!.content.messages;
    expect(verifyToolExchanges(nextMessages)).toBe(nextMessages);
    expect(nextMessages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(nextMessages[1]).not.toBe(durablePartial);
    expect(nextMessages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'partial stream' }],
      attributes: { source: 'salvaged', partial: true },
      toolCalls: [],
    });
    expect(loop.state.messages[1]).toBe(durablePartial);
    expect(loop.state.messages[1]).toMatchObject({
      role: 'assistant',
      toolCalls: [workCall('call_failed_stream_dangling')],
    });
    const appended = emitted.filter((event) => event.type === 'message.appended');
    expect(appended[1]).toMatchObject({
      source: 'partial',
      message: { toolCalls: [workCall('call_failed_stream_dangling')] },
    });
    await loop.close();
  });

  it('prunes unanswered calls from a failed parallel tool batch while keeping answered calls and durable records', async () => {
    const seen: LlmRequest[] = [];
    const base = scriptedOutcomeRequester(seen, {
      type: 'done',
      message: createAssistantMessage([{ type: 'text', text: 'running batch' }], [
        workCall('call_batch_ok', 'okTool'),
        workCall('call_batch_hook_failed', 'failTool'),
      ]),
    }, 'after failed batch');
    const tools = createRejectedBatchExecutor();
    const loop = createLoop({ requester: base, executor: tools });
    const emitted: LoopEmitted[] = [];
    loop.subscribe((event) => emitted.push(event));

    expect((await loop.runTurn(createUserMessage('run batch'))).type).toBe('failed');
    expect(loop.state.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    const durableAssistant = loop.state.messages[1]!;
    expect(assistantToolCallIds(durableAssistant)).toEqual([
      'call_batch_ok',
      'call_batch_hook_failed',
    ]);

    expect((await loop.runTurn(createUserMessage('next'))).type).toBe('done');
    const nextMessages = seen[1]!.content.messages;
    expect(verifyToolExchanges(nextMessages)).toBe(nextMessages);
    expect(nextMessages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(nextMessages[1]).not.toBe(durableAssistant);
    expect(nextMessages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'running batch' }],
      toolCalls: [workCall('call_batch_ok', 'okTool')],
    });
    expect(nextMessages[2]).toBe(loop.state.messages[2]);
    expect(nextMessages[2]).toMatchObject({ role: 'tool', toolCallId: 'call_batch_ok' });

    expect(loop.state.messages[1]).toBe(durableAssistant);
    expect(assistantToolCallIds(durableAssistant)).toEqual([
      'call_batch_ok',
      'call_batch_hook_failed',
    ]);
    expect([...loop.state.danglingToolCallIds]).toEqual(['call_batch_hook_failed']);
    const durableNow = loop.state.messages;
    expect(pairedRequestMessages(durableNow.slice(0, 4), loop.state.danglingToolCallIds)).toEqual(nextMessages);
    const appended = emitted
      .filter((event) => event.type === 'message.appended')
      .map((event) => `${event.source}:${event.message.role}`);
    expect(appended).toEqual(['normal:user', 'llm:assistant', 'tool:tool', 'normal:user', 'llm:assistant']);
    await loop.close();
  });

  it('prunes open exchanges installed via setContext and preserves references for paired exchanges', async () => {
    const seen: LlmRequest[] = [];
    const base = scriptedOutcomeRequester(seen, {
      type: 'done',
      message: createAssistantMessage([], [workCall('call_live_answered')]),
    }, 'done');
    const tools = createStaticExecutor('live ok');
    const seededOpen = createAssistantMessage([{ type: 'text', text: 'seeded open' }], [workCall('call_seed_open')]);
    const loop = createLoop({
      requester: base,
      executor: tools,
      input: { messages: [createUserMessage('seed'), seededOpen, createUserMessage('after seed')] },
    });
    expect(loop.state.danglingToolCallIds.size).toBe(0);
    expect(pairedRequestMessages(loop.state.messages, loop.state.danglingToolCallIds)).toBe(loop.state.messages);
    expect(pairedRequestMessages(loop.state.messages)[1]).toMatchObject({ role: 'assistant', toolCalls: [] });

    expect((await loop.runTurn(createUserMessage('live turn'))).type).toBe('done');
    expect(seen).toHaveLength(2);

    const firstMessages = seen[0]!.content.messages;
    expect(verifyToolExchanges(firstMessages)).toBe(firstMessages);
    expect(firstMessages[1]).not.toBe(seededOpen);
    expect(firstMessages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'seeded open' }],
      toolCalls: [],
    });
    expect(firstMessages[0]).toBe(loop.state.messages[0]);
    expect(firstMessages[2]).toBe(loop.state.messages[2]);
    expect(firstMessages[3]).toBe(loop.state.messages[3]);

    const secondMessages = seen[1]!.content.messages;
    expect(verifyToolExchanges(secondMessages)).toBe(secondMessages);
    const liveAssistantIndex = loop.state.messages.findIndex(
      (message) => assistantContainsToolCall(message, 'call_live_answered'),
    );
    expect(liveAssistantIndex).toBeGreaterThan(0);
    expect(secondMessages[liveAssistantIndex]).toBe(loop.state.messages[liveAssistantIndex]);
    expect(secondMessages[liveAssistantIndex + 1]).toBe(loop.state.messages[liveAssistantIndex + 1]);
    expect(loop.state.messages[1]).toBe(seededOpen);
    await loop.close();
  });
});
