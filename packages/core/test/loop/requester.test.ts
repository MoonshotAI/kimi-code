import { describe, expect, it } from 'vitest';

import {
  convergeTurnOutcome,
  createLoop,
  createMaxStepsExceededError,
  createMaxStepsHook,
  createProviderFilteredError,
  LoopError,
  pairedRequestMessages,
  type LoopEmitted,
  type TurnOutcome,
} from '#/loop/index';
import { createLoopHookRegistry } from '#/hook/loop/registry';
import type { LoopToolContext, LoopToolExecutor } from '#/loop/create-loop';
import { createMediaDegradeRecovery } from '#/llm/builtin/policy/media-degrade';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  extractText,
  type ContentPart,
  type Message,
  type ToolCall,
} from '#/llm/message';
import { createLlmObserverRegistry } from '#/llm/policy/observer';
import { createLlmRequesterExecution, type LlmRunControl } from '#/llm/policy/policy';
import { emptyUsage, grandTotal } from '#/llm/usage';
import type { LlmRecoveryRecord } from '#/llm/policy/recovery';
import { SyntaxRequestFormatError } from '#/llm/protocol/errors';
import type { LlmModule, Protocol } from '#/llm/protocol/protocol';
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
import type { LlmOutcome, LlmRemoteErrorMessage } from '#/llm/response';
import { ToolExecutor } from '#/tool/tool-executor';
import type { FullLoopLlmRequester } from '#/loop/request';
import { loopProjection, toLoopRecord, type LoopRecord } from '#/loop/record';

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

function done(
  text: string,
  extra: { finish?: Extract<LlmOutcome, { type: 'done' }>['finish']; toolCalls?: ToolCall[] } = {},
): LlmOutcome {
  const usage = emptyUsage();
  return {
    type: 'done',
    message: createAssistantMessage(
      text.length === 0 ? [] : [{ type: 'text', text }],
      extra.toolCalls ?? [],
      { usage },
    ),
    usage,
    ...(extra.finish === undefined ? {} : { finish: extra.finish }),
  };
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

  it('uses the current full base for each turn', async () => {
    const seen: { readonly base: string; readonly messages: string[] }[] = [];
    const makeBase = (name: string): FullLoopLlmRequester => fullRequester((request) => {
      seen.push({
        base: name,
        messages: request.content.messages.map((message) => extractText(message)),
      });
      return done(`${name} response`);
    });
    const first = makeBase('first');
    const second = makeBase('second');
    const loop = createLoop({ requester: first, executor });

    expect(loop.baseRequester).toBe(first);
    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('done');
    loop.setRequester(second);
    expect((await loop.runTurn(createUserMessage('second'))).type).toBe('done');
    expect(seen).toEqual([
      { base: 'first', messages: ['first'] },
      { base: 'second', messages: ['first', 'first response', 'second'] },
    ]);
    expect(loop.baseRequester).toBe(second);
    await loop.close();
  });
});

describe('loop seedProfile', () => {
  const readTool = { name: 'Read', description: 'read', parameters: { type: 'object', properties: {} } };
  const bashTool = { name: 'Bash', description: 'bash', parameters: { type: 'object', properties: {} } };

  it('replaces the profile silently and settles tools on the first turn request', async () => {
    const seen: LlmRequest[] = [];
    const events: LoopEmitted[] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request);
        return done('ok');
      }),
      executor,
      input: {
        messages: [createUserMessage('restored')],
        profile: { systemPrompt: 'old system', tools: [readTool] },
      },
    });
    try {
      const gate = loop.acquireGate();
      loop.subscribe((event) => events.push(event));
      const seededTools = [bashTool];
      loop.seedProfile({ systemPrompt: 'seeded system', tools: seededTools });
      seededTools.push(readTool);

      expect(events).toEqual([]);
      expect(loop.state.profile).toEqual({ systemPrompt: 'seeded system', tools: [bashTool] });
      expect(loop.state.messages.map((message) => extractText(message))).toEqual(['restored']);

      gate?.dispose();
      loop.submit(createUserMessage('hello'));
      await loop.waitForIdle();

      expect(seen).toHaveLength(1);
      expect(seen[0]?.profile).toEqual({ systemPrompt: 'seeded system', tools: [bashTool] });
      expect(events.filter((event) => event.type === 'tools.settled')).toEqual([
        expect.objectContaining({ type: 'tools.settled', tools: [bashTool] }),
      ]);
      expect(events.some((event) => event.type === 'system_prompt.settled')).toBe(false);
    } finally {
      await loop.close();
    }
  });

  it('keeps setSystemPrompt recorded after seeding', async () => {
    const events: LoopEmitted[] = [];
    const loop = createLoop({ requester: fullRequester(() => done('ok')), executor });
    try {
      loop.subscribe((event) => events.push(event));
      loop.seedProfile({ systemPrompt: 'initial', tools: [readTool] });
      expect(events).toEqual([]);
      loop.setSystemPrompt('updated');
      expect(events).toEqual([
        expect.objectContaining({ type: 'system_prompt.settled', systemPrompt: 'updated' }),
      ]);
      expect(loop.state.profile).toEqual({ systemPrompt: 'updated', tools: [readTool] });
    } finally {
      await loop.close();
    }
  });

  it('validates input, requires an idle loop, and ignores closed loops', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const loop = createLoop({
      requester: fullRequester(async () => {
        await blocked;
        return done('ok');
      }),
      executor,
    });
    try {
      expect(() => loop.seedProfile({ systemPrompt: 1 as unknown as string })).toThrow(TypeError);
      const turn = loop.runTurn(createUserMessage('hi'));
      expect(() => loop.seedProfile({ systemPrompt: 'busy' })).toThrow('Loop seedProfile requires an idle open loop');
      release();
      await turn;
    } finally {
      release();
      await loop.close();
    }
    expect(() => loop.seedProfile({ systemPrompt: 'closed' })).not.toThrow();
  });
});

describe('loop side requester', () => {
  it('applies base, live, part, and rest priorities while sharing base recovery memory', async () => {
    const attempts: { readonly request: LlmRequest; readonly recoveries: readonly LlmRecoveryRecord[] }[] = [];
    const success = [{ text: 'side response', finish: { finishReason: 'completed' as const, rawFinishReason: 'stop' } }];
    const protocol: Protocol = {
      media: { kinds: {} },
      encode: (module) => module.content.messages,
      client: () => null,
      send: async () => ({ body: success }),
      sendStream: async () => {
        if (attempts.length === 1) throw new Error('request too large');
        return {
          body: (async function* () {
            yield* success;
          })(),
        };
      },
      decoder: (_module, sink) => ({
        push: (chunk: (typeof success)[number]) => {
          sink.onDelta({ type: 'text', text: chunk.text });
          sink.onFinish(chunk.finish);
        },
        end: () => {},
      }),
      replay: (response) => response,
      decodeError: (): LlmRemoteErrorMessage => ({
        kind: 'request_too_large',
        message: 'request too large',
        requestId: null,
        retryAfterMs: null,
        headers: null,
        retryable: false,
      }),
    };
    const mediaMessage = (text: string) => createUserMessage([
      { type: 'text', text },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,c2lkZQ==' } },
    ]);
    const baseMessage = mediaMessage('base history');
    const liveMessage = mediaMessage('live history');
    const partMessage = mediaMessage('part history');
    const restMessage = mediaMessage('rest history');
    const baseTools = [{ name: 'base_tool', description: 'base tool', parameters: { type: 'object' } }];
    const liveTools = [{ name: 'live_tool', description: 'live tool', parameters: { type: 'object' } }];
    const execution = createLlmRequesterExecution();
    const base = createRequester(execution).with({
      protocol: { base: protocol, stream: true },
      endpoint: {},
      model: { spec: { provider: 'test', name: 'test-model' } },
      content: { messages: [baseMessage] },
      profile: { systemPrompt: 'base system', tools: baseTools },
      policy: { retry: { maxAttemptsPerStep: 1 }, recoveries: [createMediaDegradeRecovery()] },
    });
    const loop = createLoop({
      requester: base,
      executor,
      input: { messages: [liveMessage], profile: { systemPrompt: 'live system', tools: liveTools } },
    });
    const resolver = { id: 'probe', resolve: async (request: LlmRequest) => request };
    loop.policy.addResolver(resolver);

    const defaults = loop.requester.request({});
    expect(defaults.content.messages).toEqual([liveMessage]);
    expect(defaults.profile).toEqual({ systemPrompt: 'live system', tools: liveTools });
    const resolvers = defaults.policy?.resolvers;
    expect(typeof resolvers === 'function' ? resolvers() : resolvers).toEqual([resolver]);

    const derived = loop.requester.with({
      content: { messages: [partMessage] },
      profile: { systemPrompt: 'part system' },
    });
    const part = derived.request({});
    expect(part.content.messages).toEqual([partMessage]);
    expect(part.profile).toEqual({ systemPrompt: 'part system', tools: liveTools });
    const rest = {
      content: { messages: [restMessage] },
      profile: { systemPrompt: 'rest system' },
    };
    const explicit = derived.request(rest);
    expect(explicit.content.messages).toEqual([restMessage]);
    expect(explicit.profile).toEqual({ systemPrompt: 'rest system', tools: liveTools });

    const control = {
      signal: new AbortController().signal,
      onAttempt: (request: LlmRequest, context: { readonly appliedRecoveries: readonly LlmRecoveryRecord[] }) => {
        attempts.push({ request, recoveries: [...context.appliedRecoveries] });
      },
    };
    expect((await base.generate({}, control)).type).toBe('done');
    expect((await derived.generate(rest, control)).type).toBe('done');
    expect(attempts.map(({ request }) => request.profile?.systemPrompt)).toEqual([
      'base system',
      'base system',
      'rest system',
    ]);
    expect(attempts.map(({ request }) => request.content.messages.flatMap((message) => message.content)
      .filter((part) => part.type === 'image_url' && part.omitted === undefined).length)).toEqual([1, 0, 0]);
    expect(attempts.map(({ recoveries }) => recoveries.map((recovery) =>
      `${recovery.strategy}:${recovery.action}`))).toEqual([
        [],
        ['media-degrade:stripped'],
        ['media-degrade:stripped'],
      ]);
    expect(attempts[2]?.request.content.messages[0]?.content[0]).toEqual({ type: 'text', text: 'rest history' });
    expect(loop.requester.request({}).profile).toEqual({ systemPrompt: 'live system', tools: liveTools });
    expect(loop.requester.request({}).content.messages).toEqual([liveMessage]);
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

  it('reports missing full bases and recovers after installing one', async () => {
    const loop = createLoop({ executor });
    const control = { signal: new AbortController().signal };

    expect(() => loop.requester.request({})).toThrow('loop has no full core requester');
    expect(() => loop.requester.generate({}, control)).toThrow('loop has no full core requester');
    const base = fullRequester(() => done('full response'));
    loop.setRequester(base);
    expect((await loop.runTurn(createUserMessage('full'))).type).toBe('done');
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['full', 'full response']);
    expect(loop.requester.request({}).content.messages.map((message) => extractText(message))).toEqual([
      'full',
      'full response',
    ]);
    await loop.close();
  });
});

describe('loop llm observer and policy merging', () => {
  it('observes turns and side calls, freezes the current turn base, and concatenates policy lists', async () => {
    const seen: { readonly base: string; readonly request: LlmRequest }[] = [];
    let firstCalls = 0;
    const baseResolver = { id: 'base', resolve: async (request: LlmRequest) => request };
    const loopResolver = { id: 'loop', resolve: async (request: LlmRequest) => request };
    const callResolver = { id: 'call', resolve: async (request: LlmRequest) => request };
    const resolverIds = (request: LlmRequest) => {
      const resolvers = request.policy?.resolvers;
      return (typeof resolvers === 'function' ? resolvers() : resolvers)?.map((resolver) => resolver.id);
    };
    const first = createRequester().with({
      protocol: { base: {} as never },
      model: { spec: { provider: 'test', name: 'first' } },
      policy: { resolvers: [baseResolver], retry: { maxAttemptsPerStep: 4 } },
    }).with({
      endpoint: {},
      content: { messages: [] },
      profile: {},
    });
    const started: LlmRequest[] = [];
    const settled: LlmOutcome[] = [];
    const addedSettled: LlmOutcome[] = [];
    const lateSettled: LlmOutcome[] = [];
    const registry = createLlmObserverRegistry(() => [{
      start: (request) => {
        started.push(request);
        seen.push({ base: request.model.spec.name, request });
        return {
          attempt: () => {
            if (started.length !== 1) return;
            registry.add({ start: () => ({ settle: (outcome) => lateSettled.push(outcome) }) });
          },
          settle: (outcome) => settled.push(outcome),
        };
      },
    }]);
    const removeAdded = registry.add({
      start: () => ({
        attempt: () => {
          if (started.length === 2) removeAdded();
        },
        settle: (outcome) => addedSettled.push(outcome),
      }),
    });
    const execution = createLlmRequesterExecution({ observer: registry.observer });
    const protocol: Protocol<unknown, LlmModule, readonly { text?: string; toolCallId?: string; finish?: boolean }[]> = {
      media: { kinds: {} },
      encode: (module) => module,
      client: () => null,
      send: async (_client, module) => ({ body: [{ text: `${module.model.spec.name} response`, finish: true }] }),
      sendStream: async (_client, module) => {
        if (module.model.spec.name === 'first' && firstCalls++ === 0) {
          return { body: (async function* () { yield { toolCallId: 'call-work', finish: true }; })() };
        }
        return { body: (async function* () { yield { text: `${module.model.spec.name} response`, finish: true }; })() };
      },
      decoder: (_module, sink) => ({
        push: (chunk) => {
          if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
          if (chunk.toolCallId !== undefined) {
            sink.onDelta({ type: 'function', id: chunk.toolCallId, name: 'work', arguments: '{}' });
            sink.onToolCallEnd(0);
          }
          if (chunk.finish === true) sink.onFinish({ finishReason: 'completed', rawFinishReason: 'stop' });
        },
        end: () => {},
      }),
      replay: (response) => response,
      decodeError: (error) => ({
        kind: 'provider',
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
      }),
    };
    const makeBase = (name: string): FullLoopLlmRequester => createRequester(execution).with({
      protocol: { base: protocol },
      endpoint: {},
      model: { spec: { provider: 'test', name } },
      policy: { resolvers: [baseResolver], retry: { maxAttemptsPerStep: 1 } },
    }).with({ content: { messages: [] }, profile: {} });
    const firstFull = makeBase('first');
    const second = makeBase('second');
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
      requester: firstFull,
      executor: tools,
    });
    loop.policy.addResolver(loopResolver);

    expect((await loop.runTurn(createUserMessage('first turn'))).type).toBe('done');
    expect(seen.map((entry) => entry.base)).toEqual(['first', 'first']);
    expect(seen[0]?.request.attributes).toEqual({ kind: 'loop', turnId: 0, step: 1 });
    expect(seen[1]?.request.attributes).toEqual({ kind: 'loop', turnId: 0, step: 2 });
    expect(loop.baseRequester).toBe(second);

    await loop.requester.with({
      attributes: { kind: 'compaction', turnId: 1, modelAlias: 'alias-a', logFields: { droppedCount: 0 } },
      policy: { resolvers: [callResolver], retry: { maxAttemptsPerStep: 1 } },
    }).generate({}, { signal: new AbortController().signal });
    expect(seen.map((entry) => entry.base)).toEqual(['first', 'first', 'second']);
    expect(seen[2]?.request.attributes).toEqual({
      kind: 'compaction',
      turnId: 1,
      modelAlias: 'alias-a',
      logFields: { droppedCount: 0 },
    });
    expect(seen[2]?.request.policy?.retry).toEqual({ maxAttemptsPerStep: 1 });
    const withLoopPolicy = createRequester().with(first).with({
      policy: { ...loop.policy.asPolicy(), resolvers: undefined },
    }).with({ policy: { resolvers: [loopResolver] } }).request({});
    expect(resolverIds(withLoopPolicy)).toEqual(['base', 'loop']);
    const mergedPolicy = createRequester().with(first).with({
      policy: { ...loop.policy.asPolicy(), resolvers: undefined },
    }).with({ policy: { resolvers: [loopResolver, callResolver], retry: { maxAttemptsPerStep: 1 } } }).request({});
    expect(resolverIds(mergedPolicy)).toEqual(['base', 'loop', 'call']);
    expect(started).toHaveLength(3);
    expect(settled.map((outcome) => outcome.type)).toEqual(['done', 'done', 'done']);
    expect(addedSettled).toHaveLength(2);
    expect(lateSettled).toHaveLength(2);
    expect(loop.baseRequester).toBe(second);
    await loop.close();
  });
});

describe('loop event envelope', () => {
  it('stamps turn and step on step, llm, and tool events across retries, steps, and turns', async () => {
    interface Chunk {
      readonly text?: string;
      readonly toolCallId?: string;
      readonly finish?: boolean;
    }
    const stepOne = (toolCallId: string): Chunk[] => [{ text: 'calling' }, { toolCallId }, { finish: true }];
    const stepTwo: Chunk[] = [{ text: 'done' }, { finish: true }];
    const requests: number[] = [];
    let stepOneAttempts = 0;
    const protocol: Protocol<unknown, readonly Message[]> = {
      media: { kinds: {} },
      encode: (module) => module.content.messages,
      client: () => null,
      send: async () => ({ body: stepTwo }),
      sendStream: async (_client, messages) => {
        if (messages.at(-1)?.role === 'tool') {
          requests.push(2);
          return { body: (async function* () { yield* stepTwo; })() };
        }
        requests.push(1);
        stepOneAttempts += 1;
        if (stepOneAttempts === 1) throw new Error('rate limited');
        const id = messages.length === 1 ? 'call-work' : 'call-work-2';
        return { body: (async function* () { yield* stepOne(id); })() };
      },
      decoder: (_module, sink) => ({
        push: (chunk: Chunk) => {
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
    const work = { name: 'work', description: 'work', parameters: { type: 'object' } };
    const requester = createRequester(createLlmRequesterExecution()).with({
      protocol: { base: protocol, stream: true },
      endpoint: {},
      model: { spec: { provider: 'test', name: 'envelope-model' } },
      policy: { retry: { maxAttemptsPerStep: 2 } },
    });
    const tools = new ToolExecutor<LoopToolContext>([{
      ...work,
      execute: async () => ({ content: [{ type: 'text', text: 'tool ok' }] }),
    }]);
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
    expect(steps.every((step) => typeof step.stepId === 'string' && step.stepId.length > 0)).toBe(true);
    expect(new Set(steps.map((step) => step.stepId)).size).toBe(steps.length);

    let active: { turnId: number; step: number } | undefined;
    const llmEnvelopes: Array<{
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
        llmEnvelopes.push({
          turnId: event.turnId,
          step: event.step,
          activeTurnId: active?.turnId,
          activeStep: active?.step,
        });
      }
    }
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
    expect(events.filter((event) => event.type === 'llm.delta.part').map((event) => [
      event.turnId,
      event.step,
      event.part.type === 'text' ? event.part.text : event.part.type,
    ])).toEqual([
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

function isBlankText(part: ContentPart): boolean {
  return part.type === 'text' &&
    part.meta?.['thought_signature_b64'] === undefined &&
    part.text.trim().length === 0;
}

function verifyToolExchanges(messages: readonly Message[]): readonly Message[] {
  const calls = new Set<string>();
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        if (calls.has(call.id)) {
          throw new SyntaxRequestFormatError(`Tool call id '${call.id}' is used by more than one tool call.`);
        }
        calls.add(call.id);
      }
    }
    if (message.role !== 'tool') continue;
    const id = message.toolCallId;
    if (!calls.has(id)) {
      throw new SyntaxRequestFormatError(`Tool result '${id}' has no preceding tool call.`);
    }
    if (answered.has(id)) {
      throw new SyntaxRequestFormatError(`Tool call '${id}' has more than one result.`);
    }
    if (message.content.every((part) => isBlankText(part))) {
      throw new SyntaxRequestFormatError(`Tool result for '${id}' is empty.`);
    }
    answered.add(id);
  }
  const unanswered = [...calls].filter((id) => !answered.has(id));
  if (unanswered.length > 0) {
    throw new SyntaxRequestFormatError(`Tool calls without a result: ${unanswered.join(', ')}.`);
  }
  return messages;
}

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
    expect(paired[2]?.role === 'assistant' ? paired[2].attributes : undefined).toBe(partial.attributes);
    expect(paired[2]?.role === 'assistant' ? paired[2].content : undefined).toBe(partial.content);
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
    let calls = 0;
    const base = fullRequester((request) => {
      seen.push(request);
      calls += 1;
      if (calls === 1) {
        return {
          type: 'failed',
          error: { kind: 'provider', message: 'stream broke', retryable: false },
          message: createAssistantMessage(
            [{ type: 'text', text: 'partial stream' }],
            [workCall('call_failed_stream_dangling')],
            { source: 'salvaged', partial: true },
          ),
        };
      }
      return done('recovered');
    });
    const loop = createLoop({ requester: base, executor });
    const emitted: LoopEmitted[] = [];
    loop.subscribe((event) => emitted.push(event));

    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('failed');
    const durablePartial = loop.state.messages[1]!;
    expect(durablePartial).toMatchObject({
      role: 'assistant',
      toolCalls: [workCall('call_failed_stream_dangling')],
    });
    if (durablePartial.role !== 'assistant') throw new Error('expected an assistant message');
    expect(durablePartial.attributes?.usage?.source).toBe('estimated');
    expect(grandTotal(durablePartial.attributes!.usage!)).toBeGreaterThan(0);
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
    let calls = 0;
    const base = fullRequester((request) => {
      seen.push(request);
      calls += 1;
      if (calls === 1) {
        return done('running batch', {
          toolCalls: [workCall('call_batch_ok', 'okTool'), workCall('call_batch_hook_failed', 'failTool')],
        });
      }
      return done('after failed batch');
    });
    const tools = new ToolExecutor<LoopToolContext>([
      {
        name: 'okTool',
        description: 'succeeds',
        parameters: { type: 'object' },
        execute: async () => ({ content: [{ type: 'text', text: 'ok result' }] }),
      },
      {
        name: 'failTool',
        description: 'fails in beforeExecute',
        parameters: { type: 'object' },
        execute: async () => ({ content: [{ type: 'text', text: 'unreachable' }] }),
      },
    ], {
      hook: {
        beforeExecute: ({ call }) => {
          if (call.name === 'failTool') throw new Error('beforeExecute rejected');
        },
      },
    });
    const loop = createLoop({ requester: base, executor: tools });
    const emitted: LoopEmitted[] = [];
    loop.subscribe((event) => emitted.push(event));

    expect((await loop.runTurn(createUserMessage('run batch'))).type).toBe('failed');
    expect(loop.state.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    const durableAssistant = loop.state.messages[1]!;
    expect(durableAssistant.role === 'assistant' ? durableAssistant.toolCalls.map((call) => call.id) : []).toEqual([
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
    expect(durableAssistant.role === 'assistant' ? durableAssistant.toolCalls.map((call) => call.id) : []).toEqual([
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
    let calls = 0;
    const base = fullRequester((request) => {
      seen.push(request);
      calls += 1;
      if (calls === 1) {
        return done('', { toolCalls: [workCall('call_live_answered')] });
      }
      return done('done');
    });
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'work',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'live ok' }] }),
    }]);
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
      (message) => message.role === 'assistant' && message.toolCalls.some((call) => call.id === 'call_live_answered'),
    );
    expect(liveAssistantIndex).toBeGreaterThan(0);
    expect(secondMessages[liveAssistantIndex]).toBe(loop.state.messages[liveAssistantIndex]);
    expect(secondMessages[liveAssistantIndex + 1]).toBe(loop.state.messages[liveAssistantIndex + 1]);
    expect(loop.state.messages[1]).toBe(seededOpen);
    await loop.close();
  });
});

describe('loop terminal outcome convergence', () => {
  it('converges filtered and max_steps while preserving gate and execution blocks', () => {
    const doneOutcome: TurnOutcome = { type: 'done' };
    const aborted: TurnOutcome = { type: 'aborted', reason: 'user' };
    const failed: TurnOutcome = { type: 'failed', error: new Error('boom') };
    const gateBlocked: TurnOutcome = {
      type: 'blocked',
      at: 'turn.starting',
      cause: { by: 'prompt', reason: 'blocked' },
    };
    const stepBlocked: TurnOutcome = {
      type: 'blocked',
      at: 'step.starting',
      cause: { by: 'guard', reason: 'no' },
    };
    const maxSteps: TurnOutcome = {
      type: 'blocked',
      at: 'step.continuing',
      cause: { by: 'max-steps', reason: 'max_steps', details: { maxSteps: 3 } },
    };
    const maxStepsWithoutDetails: TurnOutcome = {
      type: 'blocked',
      at: 'step.continuing',
      cause: { by: 'max-steps', reason: 'max_steps' },
    };

    expect(convergeTurnOutcome(doneOutcome)).toBe(doneOutcome);
    expect(convergeTurnOutcome(aborted, { filtered: true })).toBe(aborted);
    expect(convergeTurnOutcome(failed, { filtered: true })).toBe(failed);
    expect(convergeTurnOutcome(gateBlocked)).toBe(gateBlocked);
    expect(convergeTurnOutcome(stepBlocked)).toBe(stepBlocked);
    expect(convergeTurnOutcome(doneOutcome, { filtered: true })).toEqual({
      type: 'failed',
      error: createProviderFilteredError(),
    });
    expect(convergeTurnOutcome(maxSteps, { filtered: true })).toEqual({
      type: 'failed',
      error: createProviderFilteredError(),
    });
    expect(convergeTurnOutcome(maxSteps)).toEqual({
      type: 'failed',
      error: createMaxStepsExceededError(3),
    });
    expect(convergeTurnOutcome(maxStepsWithoutDetails)).toEqual({
      type: 'failed',
      error: createMaxStepsExceededError(0),
    });
  });

  it('prioritizes step-hook terminal outcomes over draft failures, filtered finishes, and max_steps', () => {
    const hookError = new Error('hook failed');
    const hookAbort = new Error('hook aborted');
    const terminalFailed = { type: 'failed' as const, error: hookError };
    const terminalAborted = { type: 'aborted' as const, reason: hookAbort };
    const maxSteps: TurnOutcome = {
      type: 'blocked',
      at: 'step.continuing',
      cause: { by: 'max-steps', reason: 'max_steps', details: { maxSteps: 2 } },
    };

    expect(convergeTurnOutcome({ type: 'done' }, { filtered: true, terminal: terminalFailed })).toBe(terminalFailed);
    expect(convergeTurnOutcome(maxSteps, { terminal: terminalFailed })).toBe(terminalFailed);
    expect(convergeTurnOutcome({ type: 'failed', error: new Error('llm') }, { terminal: terminalFailed })).toBe(terminalFailed);
    expect(convergeTurnOutcome({ type: 'done' }, { filtered: true, terminal: terminalAborted })).toBe(terminalAborted);
    expect(convergeTurnOutcome({ type: 'failed', error: hookError }, { terminal: terminalAborted })).toBe(terminalAborted);

    const actorAborted: TurnOutcome = { type: 'aborted', reason: 'actor' };
    expect(convergeTurnOutcome(actorAborted, { filtered: true, terminal: terminalFailed })).toBe(actorAborted);
  });

  it('converges step.starting and step.stopping turnOutcome at the turn boundary while preserving step.ended', async () => {
    const startingError = new Error('before step failed');
    const startingLoop = createLoop({
      requester: fullRequester(() => done('unreached')),
      executor,
      hook: {
        'step.starting': () => ({
          blocked: { by: 'step', reason: 'step_hook_failed', message: startingError.message },
          turnOutcome: { type: 'failed', error: startingError },
        }),
      },
    });
    const startingEvents: LoopEmitted[] = [];
    startingLoop.subscribe((event) => startingEvents.push(event));
    await expect(startingLoop.runTurn(createUserMessage('hello'))).resolves.toEqual({
      type: 'failed',
      error: startingError,
    });
    expect(startingEvents.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'step_hook_failed' } },
    });
    expect(startingEvents.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'failed', error: startingError },
    });
    await startingLoop.close();

    const abortReason = new Error('after step aborted');
    const stoppingLoop = createLoop({
      requester: fullRequester(() => done('partial', {
        finish: { finishReason: 'filtered', rawFinishReason: 'content_filter' },
      })),
      executor,
      hook: {
        'step.stopping': () => ({
          type: 'done',
          cause: { by: 'afterStep', reason: 'step_hook_failed' },
          turnOutcome: { type: 'aborted', reason: abortReason },
        }),
      },
    });
    const stoppingEvents: LoopEmitted[] = [];
    stoppingLoop.subscribe((event) => stoppingEvents.push(event));
    await expect(stoppingLoop.runTurn(createUserMessage('hello'))).resolves.toEqual({
      type: 'aborted',
      reason: abortReason,
    });
    expect(stoppingEvents.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: { type: 'done', cause: { by: 'afterStep', reason: 'step_hook_failed' } },
    });
    expect(stoppingEvents.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'aborted', reason: abortReason },
    });
    await stoppingLoop.close();
  });

  it('serializes LoopError with its coded payload through JSON', () => {
    const error = createMaxStepsExceededError(2);
    expect(error).toBeInstanceOf(Error);
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'loop.max_steps_exceeded',
      name: 'LoopError',
      message: 'Turn exceeded maxSteps=2. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".',
      details: { maxSteps: 2 },
      retryable: false,
    });
    expect(new LoopError('internal', 'plain').toJSON()).toEqual({
      code: 'internal',
      name: 'LoopError',
      message: 'plain',
    });
  });

  it('emits step.ended(done) and turn.ended(failed) for a filtered turn', async () => {
    const base = fullRequester(() => done('partial', {
      finish: { finishReason: 'filtered', rawFinishReason: 'content_filter' },
    }));
    const loop = createLoop({ requester: base, executor });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const outcome = await loop.runTurn(createUserMessage('hello'));
    expect(outcome).toEqual({ type: 'failed', error: createProviderFilteredError() });
    expect(events.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: { type: 'done' },
    });
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'failed', error: createProviderFilteredError() },
    });
    await loop.close();
  });

  it('keeps a step.stopping done verdict ahead of a filtered finish', async () => {
    const base = fullRequester(() => done('partial', {
      finish: { finishReason: 'filtered', rawFinishReason: 'content_filter' },
    }));
    const loop = createLoop({
      requester: base,
      executor,
      hook: {
        'step.stopping': () => ({ type: 'done', cause: { by: 'test', reason: 'stop_turn' } }),
      },
    });

    await expect(loop.runTurn(createUserMessage('hello'))).resolves.toEqual({
      type: 'done',
      cause: { by: 'test', reason: 'stop_turn' },
    });
    await loop.close();
  });

  it('emits step.ended(blocked) and turn.ended(failed) with the triggering maxSteps', async () => {
    const call: ToolCall = { type: 'function', id: 'call_1', name: 'work', arguments: '{}' };
    const base = fullRequester(() => done('', { toolCalls: [call] }));
    let currentMaxSteps: number | undefined = 1;
    const registry = createLoopHookRegistry();
    registry.addLoopHook(createMaxStepsHook(() => currentMaxSteps));
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'work',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    }]);
    const loop = createLoop({ requester: base, executor: tools, hook: registry.hook });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => {
      events.push(event);
      if (event.type === 'step.ended') currentMaxSteps = 9;
    });

    const outcome = await loop.runTurn(createUserMessage('hello'));
    expect(outcome).toEqual({ type: 'failed', error: createMaxStepsExceededError(1) });
    expect(events.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: {
        type: 'blocked',
        at: 'step.continuing',
        cause: { by: 'max-steps', reason: 'max_steps', details: { maxSteps: 1 } },
      },
    });
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'failed', error: createMaxStepsExceededError(1) },
    });
    await loop.close();
  });
});

describe('loop starting-window retraction', () => {
  function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((yes) => {
      resolve = yes;
    });
    return { promise, resolve };
  }

  it('retracts an unannounced cancelled turn, reuses its turnId, and carries reminders into the surviving turn', async () => {
    const seen: string[][] = [];
    const entered = deferred<number>();
    const release = deferred();
    const base = fullRequester((request) => {
      seen.push(request.content.messages.map((message) => extractText(message)));
      return done('survivor reply');
    });
    const loop = createLoop({
      requester: base,
      executor,
      hook: {
        'turn.starting': async (event) => {
          const isFirst = event.pending.some((item) => item.kind !== 'remind' && item.message.attributes?.promptId === 'p_first');
          if (!isFirst) return undefined;
          entered.resolve(event.turnId);
          await release.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.remind(createUserMessage('early reminder'));
      loop.submit(createUserMessage('retracted prompt', { promptId: 'p_first' }));
      loop.submit(createUserMessage('surviving prompt', { promptId: 'p_second' }));
      expect(await entered.promise).toBe(0);

      loop.remind(createUserMessage('late reminder'));
      expect(loop.cancel('p_first', { includeStarting: true })).toEqual({
        type: 'prompt.canceled',
        promptId: 'p_first',
        canceled: true,
        startingTurnId: 0,
      });
      release.resolve();
      await loop.waitForIdle();

      expect(seen).toEqual([['surviving prompt', 'early reminder', 'late reminder']]);
      expect(events.filter((event) => event.type === 'turn.started')).toMatchObject([
        { turnId: 0, trigger: 'normal', message: { attributes: { promptId: 'p_second' } } },
      ]);
      expect(events.filter((event) => event.type === 'turn.ended')).toMatchObject([
        { turnId: 0, outcome: { type: 'done' } },
      ]);
      expect(events.some((event) => event.type === 'message.appended' && extractText(event.message) === 'retracted prompt')).toBe(false);
      expect(loop.state.nextTurnId).toBe(1);

      const projection = loopProjection();
      const folded = events.reduce((state, event, seq) => {
        const record = toLoopRecord(event);
        return record === undefined ? state : projection.reduce(state, { seq, time: 0, event: record as LoopRecord });
      }, projection.initial());
      expect(folded.nextTurnId).toBe(1);
      expect(folded.messages).toEqual(loop.state.messages);

      const restored = createLoop({
        requester: base,
        executor,
        input: { messages: folded.messages, nextTurnId: folded.nextTurnId },
      });
      const restoredStarts: number[] = [];
      restored.subscribe((event) => {
        if (event.type === 'turn.started') restoredStarts.push(event.turnId);
      });
      restored.submit(createUserMessage('after cold restore', { promptId: 'p_third' }));
      await restored.waitForIdle();
      expect(restoredStarts).toEqual([1]);
      await restored.close();
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('resets completionHandoff when a detached completion arrives during a retracted starting turn', async () => {
    const seen: string[][] = [];
    let requestIndex = 0;
    const bgStarted = deferred();
    const bgDone = deferred();
    const startingEntered = deferred();
    const startingRelease = deferred();
    const asyncEnded = deferred();
    const call: ToolCall = { type: 'function', id: 'call_bg', name: 'bg', arguments: '{}' };
    const base = fullRequester((request) => {
      requestIndex += 1;
      seen.push(request.content.messages.map((message) => extractText(message)));
      if (requestIndex === 1) return done('', { toolCalls: [call] });
      if (requestIndex === 2) return done('seed reply');
      return done('notify reply');
    });
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'bg',
      description: 'background work',
      parameters: { type: 'object' },
      execute: async () => {
        bgStarted.resolve();
        await bgDone.promise;
        return { content: [{ type: 'text', text: 'bg finished' }] };
      },
    }]);
    const loop = createLoop({
      requester: base,
      executor: tools,
      hook: {
        'turn.starting': async (event) => {
          const isRetracted = event.pending.some((item) => item.kind !== 'remind' && item.message.attributes?.promptId === 'p_retract');
          if (!isRetracted) return undefined;
          startingEntered.resolve();
          await startingRelease.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => {
      events.push(event);
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
    });
    try {
      const seed = loop.runTurn(createUserMessage('seed'));
      await bgStarted.promise;
      loop.detachTool('call_bg');
      await expect(seed).resolves.toMatchObject({ type: 'done' });

      loop.submit(createUserMessage('retract me', { promptId: 'p_retract' }));
      await startingEntered.promise;
      bgDone.resolve();
      await asyncEnded.promise;

      expect(loop.cancel('p_retract', { includeStarting: true })).toMatchObject({
        canceled: true,
        startingTurnId: 1,
      });
      startingRelease.resolve();
      await loop.waitForIdle();

      expect(events.filter((event) => event.type === 'turn.started')).toMatchObject([
        { turnId: 0, trigger: 'normal' },
        { turnId: 1, trigger: 'notify' },
      ]);
      expect(events.filter((event) => event.type === 'turn.ended')).toMatchObject([
        { turnId: 0, outcome: { type: 'done' } },
        { turnId: 1, outcome: { type: 'done' } },
      ]);
      expect(seen).toHaveLength(3);
      expect(seen[2]?.some((text) => text.includes('bg finished'))).toBe(true);
      expect(seen[2]?.some((text) => text.includes('retract me'))).toBe(false);
      expect(loop.state.nextTurnId).toBe(2);
    } finally {
      bgDone.resolve();
      startingRelease.resolve();
      await loop.close();
    }
  });

  it('keeps an announced turn cancel non-retracted and advances nextTurnId', async () => {
    const announced = deferred();
    const appendGate = deferred();
    const appendEntered = deferred();
    const base = fullRequester(() => done('next reply'));
    const loop = createLoop({
      requester: base,
      executor,
      hook: {
        'message.appending': async (event) => {
          if (event.turnId !== 0) return undefined;
          appendEntered.resolve();
          await appendGate.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => {
      events.push(event);
      if (event.type === 'turn.started') announced.resolve();
    });
    try {
      loop.submit(createUserMessage('cancel active', { promptId: 'p_active' }));
      await announced.promise;
      await appendEntered.promise;

      expect(loop.cancel('p_active', { includeStarting: true })).toEqual({
        type: 'prompt.canceled',
        promptId: 'p_active',
        canceled: true,
      });
      appendGate.resolve();
      await loop.waitForIdle();

      expect(events.filter((event) => event.type === 'turn.ended')).toMatchObject([
        { turnId: 0, outcome: { type: 'aborted' } },
      ]);
      expect(loop.state.nextTurnId).toBe(1);

      loop.submit(createUserMessage('after cancel', { promptId: 'p_next' }));
      await loop.waitForIdle();
      expect(events.filter((event) => event.type === 'turn.started')).toMatchObject([
        { turnId: 0 },
        { turnId: 1 },
      ]);
    } finally {
      appendGate.resolve();
      await loop.close();
    }
  });
});
