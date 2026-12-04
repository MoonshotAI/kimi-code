import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  IAgentLoopService,
  IAgentToolRegistryService,
  type ExecutableTool,
} from '#/index';
import type { TurnOutcome } from '@moonshot-ai/core/loop/index';

import { appendContext, compactContext } from '../../../agent/contextMemory/stubs';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { project } from '#/agent/loop/projection';
import { IEventBus } from '#/app/event/eventBus';
import {
  anchorsEqual,
  normalizeAnchorLength,
  TokenCountingMeasured,
  TokenCountingRebased,
  TokenCountingTruncated,
  TokenCountingTurnRecorded,
  type TokenAnchor,
  type TokenCountingState,
} from '#/features/tokenCounting/agent/tokenCountingOps';
import { TokenCountingAgentModelDefinition } from '#/features/tokenCounting/session/tokenCountingAgentModel';
import { estimateTokensForMessages } from '#/features/tokenCounting/session/tokens';
import { grandTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IWireService } from '#/wire/wire';

import {
  createMockProvider,
  createTestAgent,
  InMemoryWireRecordPersistence,
  llmGenerateServices,
  type TestAgentContext,
} from '../../../harness';

function totalOf(usage: TokenUsage | undefined): number {
  return usage === undefined ? 0 : (grandTotal(usage) ?? 0);
}

function tokenCountingState(ctx: TestAgentContext) {
  return ctx.readModel(TokenCountingAgentModelDefinition, (model) => model._state());
}

function publishCoreTurnEnded(ctx: TestAgentContext, turnId: number, outcome: TurnOutcome): void {
  const bus = ctx.get(IEventBus);
  const agent = ctx.agentContext;
  bus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: {
        type: 'turn.started',
        turnId,
        trigger: 'normal',
        message: { role: 'user', content: [{ type: 'text', text: 'prompt' }] },
      },
    }),
    agent,
  );
  bus.publish(
    new CoreLoopEvent({
      agentId: 'main',
      event: { type: 'step.started', turnId, step: 1, stepId: `step-${String(turnId)}` },
    }),
    agent,
  );
  bus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'turn.ended', turnId, outcome } }), agent);
}

type ReferenceEvent = {
  readonly kind: 'measured' | 'truncated' | 'rebased' | 'turn';
  readonly length: number;
  readonly tokens: number;
  readonly measured?: boolean;
};

function referenceFold(events: readonly ReferenceEvent[]): TokenCountingState {
  let anchors: readonly TokenAnchor[] = [];
  let tokens = 0;
  for (const event of events) {
    const length = normalizeAnchorLength(event.length);
    const clamped = Math.max(0, event.tokens);
    let next: readonly TokenAnchor[];
    switch (event.kind) {
      case 'measured':
        next = [
          ...anchors.filter((anchor) => anchor.length < length),
          { length, tokens: clamped, measured: true },
        ];
        break;
      case 'truncated':
        next = anchors.filter((anchor) => anchor.length <= length);
        break;
      case 'rebased':
        next = [{ length, tokens: clamped, measured: event.measured ?? false }];
        break;
      case 'turn':
        next = anchors.some((anchor) => anchor.length === length)
          ? anchors
          : [
            ...anchors.filter((anchor) => anchor.length < length),
            { length, tokens: clamped, measured: false },
          ];
        break;
    }
    if (!(tokens === clamped && anchorsEqual(anchors, next))) {
      anchors = next;
      tokens = clamped;
    }
  }
  return { anchors, tokens };
}

async function dispatchReference(ctx: TestAgentContext, event: ReferenceEvent): Promise<void> {
  switch (event.kind) {
    case 'measured':
      await ctx.dispatcher.dispatch(
        new TokenCountingMeasured({ agentId: 'main', length: event.length, tokens: event.tokens }),
      );
      return;
    case 'truncated':
      await ctx.dispatcher.dispatch(
        new TokenCountingTruncated({ agentId: 'main', length: event.length, tokens: event.tokens }),
      );
      return;
    case 'rebased':
      await ctx.dispatcher.dispatch(
        new TokenCountingRebased({
          agentId: 'main',
          length: event.length,
          tokens: event.tokens,
          measured: event.measured ?? false,
        }),
      );
      return;
    case 'turn':
      await ctx.dispatcher.dispatch(
        new TokenCountingTurnRecorded({
          agentId: 'main',
          turnId: 1,
          length: event.length,
          tokens: event.tokens,
        }),
      );
      return;
  }
}

describe('Agent token counting', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let tokenCounting: TestAgentContext['tokenCounting'];
  let profile: IAgentLoopService;
  let usage: TestAgentContext['usage'];

  beforeEach(async () => {
    ctx = createTestAgent();
    context = ctx.get(IAgentLoopService);
    tokenCounting = ctx.tokenCounting;
    profile = ctx.get(IAgentLoopService);
    usage = ctx.usage;
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('adopts the exchange totals as the measured context size after a turn', async () => {
    profile.update({ activeToolNames: [] });

    ctx.mockNextResponse({ type: 'text', text: 'Hi there!' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await ctx.untilTurnEnd();

    const exchangeTotal = totalOf(usage.status().total);
    expect(exchangeTotal).toBeGreaterThan(0);
    expect(context.history()).toHaveLength(2);

    expect(tokenCountingState(ctx)).toEqual({
      anchors: [{ length: context.history().length, tokens: exchangeTotal, measured: true }],
      tokens: exchangeTotal,
    });

    const size = tokenCounting.get();
    expect(size.measured).toBe(exchangeTotal);
    expect(size.estimated).toBe(0);
    expect(size.size).toBe(exchangeTotal);
    expect((await ctx.rpc.getContext({})).tokenCount).toBe(exchangeTotal);
  });

  it('repoints the measured size at the last exchange across turns', async () => {
    profile.update({ activeToolNames: [] });

    ctx.mockNextResponse({ type: 'text', text: 'first' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await ctx.untilTurnEnd();

    ctx.mockNextResponse({ type: 'text', text: 'second reply, a longer one' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
    await ctx.untilTurnEnd();

    const lastExchangeTotal = totalOf(usage.status().currentTurn);
    expect(lastExchangeTotal).toBeGreaterThan(0);
    expect(context.history()).toHaveLength(4);

    expect(tokenCountingState(ctx).anchors).toHaveLength(2);
    expect(tokenCountingState(ctx).anchors[1]).toEqual({
      length: context.history().length,
      tokens: lastExchangeTotal,
      measured: true,
    });
    expect(tokenCounting.get().measured).toBe(lastExchangeTotal);
    expect((await ctx.rpc.getContext({})).tokenCount).toBe(lastExchangeTotal);
  });

  it('estimates the not-yet-measured tail instead of dropping it', () => {
    ctx.appendUserMessage([{ type: 'text', text: 'hello world, not measured yet' }]);

    const size = tokenCounting.get();
    expect(size.measured).toBe(0);
    expect(size.estimated).toBeGreaterThan(0);
    expect(size.size).toBe(size.estimated);

    tokenCounting.measured(context.history(), [], {
      inputOther: 10,
      output: 2,
      inputCacheRead: undefined,
      inputCacheCreation: 0,
    });
    expect(tokenCountingState(ctx)).toEqual({ anchors: [], tokens: 0 });
  });

  it('ignores a stored anchor that overshoots the live context', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'only one message' }]);

    await ctx.dispatcher.dispatch(new TokenCountingMeasured({ agentId: 'main', length: 5, tokens: 1234 }));
    const size = tokenCounting.get();
    expect(size.measured).toBe(0);
    expect(size.size).toBe(estimateTokensForMessages(context.history()));
  });

  it('restores the REAL size of the surviving prefix when undo truncates the ledger', async () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);
    ctx.appendTurnExchange('u2', 'a2', 2_000);
    expect(tokenCounting.get()).toEqual({ size: 2_000, measured: 2_000, estimated: 0 });

    await ctx.undoHistory(1);

    expect(context.history().map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(tokenCounting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
    expect(tokenCounting.latestMeasured()).toBe(1_000);
  });

  it('rebases the ledger on compaction and blends in the measured summary tokens', () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);

    compactContext(context,{
      summary: 'summary of u1',
      compactedCount: 2,
      tokensBefore: 1_000,
      summaryOutputTokens: 500,
    }, { dispatcher: ctx.dispatcher });

    const history = context.history();
    const kept = estimateTokensForMessages(history.filter((m) => m.origin?.kind !== 'compaction_summary'));
    const expected = 500 + kept;
    expect(tokenCountingState(ctx).anchors).toEqual([
      { length: history.length, tokens: expected, measured: false },
    ]);
    expect(tokenCounting.get()).toEqual({ size: expected, measured: expected, estimated: 0 });
  });

  it('resets the ledger when the context is cleared', () => {
    ctx.appendAssistantTextWithUsage(1, 'answer', 1_000);
    expect(tokenCounting.get().measured).toBe(1_000);

    context.replaceHistory([], 'clear');

    expect(tokenCounting.get()).toEqual({ size: 0, measured: 0, estimated: 0 });
    expect(tokenCountingState(ctx).anchors).toEqual([
      { length: 0, tokens: 0, measured: true },
    ]);
  });

  it('keeps estimates and anchors live for internal reads under the measured strategy', async () => {
    const measured = createTestAgent({ initialConfig: { tokenCounting: { strategy: 'measured' } } });
    try {
      await measured.restorePersisted();
      const counting = measured.tokenCounting;
      expect(counting.strategy).toBe('measured');
      expect(counting.estimateText('abcd')).toBeGreaterThan(0);

      measured.appendUserMessage([{ type: 'text', text: 'hello world, not measured yet' }]);
      const tailEstimate = estimateTokensForMessages(
        measured.get(IAgentLoopService).history(),
      );
      expect(tailEstimate).toBeGreaterThan(0);
      expect(counting.get()).toEqual({ size: tailEstimate, measured: 0, estimated: tailEstimate });

      measured.appendTurnExchange('u1', 'a1', 1_000);
      expect(counting.get().measured).toBe(1_000);
    } finally {
      void measured.dispose();
    }
  });

  it('keeps anchors in internal reads under the estimated strategy', async () => {
    const estimated = createTestAgent({
      initialConfig: { tokenCounting: { strategy: 'estimated' } },
    });
    try {
      await estimated.restorePersisted();
      const counting = estimated.tokenCounting;
      expect(counting.strategy).toBe('estimated');

      estimated.appendTurnExchange('u1', 'a1', 1_000);
      expect(counting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
    } finally {
      void estimated.dispose();
    }
  });

  it('keeps the measured size across a close → resume round trip', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const live = createTestAgent({ persistence });
    try {
      live.appendTurnExchange('u1', 'a1', 1_000);
      live.appendTurnExchange('u2', 'a2', 2_000);
      const liveCounting = live.tokenCounting;
      expect(liveCounting.statusSize()).toBe(2_000);
      await live.get(IWireService).flush();

      expect(persistence.records.map((record) => record.type)).toContain('token_counting.measured');

      const resumed = createTestAgent({ persistence, autoConfigure: false });
      try {
        await resumed.restorePersisted();
        const resumedCounting = resumed.tokenCounting;
        expect(tokenCountingState(resumed)).toEqual(tokenCountingState(live));
        expect(resumedCounting.latestMeasured()).toBe(2_000);
        expect(resumedCounting.statusSize()).toBe(liveCounting.statusSize());
      } finally {
        await resumed.dispose();
      }
    } finally {
      await live.dispose();
    }
  });

  it('statusSize reports the strategy-selected reading', async () => {
    const measured = createTestAgent({ initialConfig: { tokenCounting: { strategy: 'measured' } } });
    try {
      await measured.restorePersisted();
      const counting = measured.tokenCounting;
      expect(counting.statusSize()).toBe(0);

      measured.appendTurnExchange('u1', 'a1', 1_000);
      measured.appendUserMessage([{ type: 'text', text: 'not measured yet' }]);
      expect(counting.statusSize()).toBe(1_000);
    } finally {
      void measured.dispose();
    }

    const estimated = createTestAgent({
      initialConfig: { tokenCounting: { strategy: 'estimated' } },
    });
    try {
      await estimated.restorePersisted();
      const counting = estimated.tokenCounting;
      estimated.appendTurnExchange('u1', 'a1', 1_000_000);
      const estimate = estimateTokensForMessages(estimated.get(IAgentLoopService).history());
      expect(counting.latestMeasured()).toBe(1_000_000);
      expect(counting.statusSize()).toBe(estimate);
    } finally {
      void estimated.dispose();
    }

    ctx.appendTurnExchange('u1', 'a1', 1_000);
    expect(tokenCounting.statusSize()).toBe(
      Math.max(tokenCounting.get().size, tokenCounting.latestMeasured()),
    );
  });

  it('journals the reported size as a durable record at every turn end', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const live = createTestAgent({ persistence });
    try {
      live.get(IAgentLoopService).update({ activeToolNames: [] });

      live.mockNextResponse({ type: 'text', text: 'Hi there!' });
      await live.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
      await live.untilTurnEnd();

      const counting = live.tokenCounting;
      const reported = counting.statusSize();
      expect(reported).toBeGreaterThan(0);
      await live.get(IWireService).flush();

      const records = persistence.records.filter(
        (record) => record.type === 'token_counting.turn_recorded',
      );
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        agentId: 'main',
        length: live.get(IAgentLoopService).history().length,
        tokens: reported,
      });
      expect(tokenCountingState(live).anchors).toEqual([
        { length: 2, tokens: reported, measured: true },
      ]);
    } finally {
      await live.dispose();
    }
  });

  it('pins the reported size at turn end when no measured anchor covers it', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'unmeasured tail' }]);
    const expected = tokenCounting.statusSize();
    expect(expected).toBeGreaterThan(0);
    expect(tokenCountingState(ctx).anchors).toEqual([]);

    publishCoreTurnEnded(ctx, 1, { type: 'done' });
    await ctx.dispatcher.flush();

    expect(tokenCountingState(ctx).anchors).toEqual([
      { length: 1, tokens: expected, measured: false },
    ]);
    expect(tokenCounting.statusSize()).toBe(expected);
  });

  it('does not pin turn readings for gate-blocked or unannounced cancelled turns', async () => {
    const bus = ctx.get(IEventBus);
    const agent = ctx.agentContext;
    ctx.appendUserMessage([{ type: 'text', text: 'unmeasured tail' }]);

    bus.publish(
      new CoreLoopEvent({ agentId: 'main', event: { type: 'turn.started', turnId: 1, trigger: 'normal' } }),
      agent,
    );
    bus.publish(
      new CoreLoopEvent({
        agentId: 'main',
        event: {
          type: 'turn.ended',
          turnId: 1,
          outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
        },
      }),
      agent,
    );
    bus.publish(
      new CoreLoopEvent({ agentId: 'main', event: { type: 'prompt.canceled', promptId: 'p2', canceled: true, startingTurnId: 2 } }),
      agent,
    );
    bus.publish(
      new CoreLoopEvent({ agentId: 'main', event: { type: 'turn.ended', turnId: 2, outcome: { type: 'aborted' } } }),
      agent,
    );
    await ctx.dispatcher.flush();

    expect(tokenCountingState(ctx).anchors).toEqual([]);
  });

  it('drops the pinned turn reading on compaction', async () => {
    ctx.appendUserMessage([{ type: 'text', text: 'unmeasured tail' }]);
    publishCoreTurnEnded(ctx, 1, { type: 'done' });
    await ctx.dispatcher.flush();
    expect(tokenCountingState(ctx).anchors).toHaveLength(1);

    compactContext(context,{
      summary: 'summary of the tail',
      compactedCount: 1,
      tokensBefore: 100,
      summaryOutputTokens: 50,
    }, { dispatcher: ctx.dispatcher });

    const history = context.history();
    const anchors = tokenCountingState(ctx).anchors;
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toEqual({
      length: history.length,
      tokens: tokenCounting.get().size,
      measured: false,
    });
    expect(tokenCounting.statusSize()).toBe(tokenCounting.get().size);
  });

  it('dedups and replaces anchors by length across the four event kinds', async () => {
    await dispatchReference(ctx, { kind: 'measured', length: 2, tokens: 100 });
    await dispatchReference(ctx, { kind: 'measured', length: 4, tokens: 200 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [
        { length: 2, tokens: 100, measured: true },
        { length: 4, tokens: 200, measured: true },
      ],
      tokens: 200,
    });

    await dispatchReference(ctx, { kind: 'turn', length: 6, tokens: 250 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [
        { length: 2, tokens: 100, measured: true },
        { length: 4, tokens: 200, measured: true },
        { length: 6, tokens: 250, measured: false },
      ],
      tokens: 250,
    });

    const pinned = tokenCountingState(ctx);
    await dispatchReference(ctx, { kind: 'turn', length: 6, tokens: 250 });
    expect(tokenCountingState(ctx)).toBe(pinned);

    await dispatchReference(ctx, { kind: 'turn', length: 6, tokens: 260 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [
        { length: 2, tokens: 100, measured: true },
        { length: 4, tokens: 200, measured: true },
        { length: 6, tokens: 250, measured: false },
      ],
      tokens: 260,
    });

    await dispatchReference(ctx, { kind: 'measured', length: 4, tokens: 300 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [
        { length: 2, tokens: 100, measured: true },
        { length: 4, tokens: 300, measured: true },
      ],
      tokens: 300,
    });

    await dispatchReference(ctx, { kind: 'truncated', length: 3, tokens: 150 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [{ length: 2, tokens: 100, measured: true }],
      tokens: 150,
    });

    const afterTruncate = tokenCountingState(ctx);
    await dispatchReference(ctx, { kind: 'truncated', length: 3, tokens: 150 });
    expect(tokenCountingState(ctx)).toBe(afterTruncate);

    await dispatchReference(ctx, { kind: 'rebased', length: 1, tokens: 50, measured: false });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [{ length: 1, tokens: 50, measured: false }],
      tokens: 50,
    });

    await dispatchReference(ctx, { kind: 'measured', length: 3.9, tokens: -10 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [
        { length: 1, tokens: 50, measured: false },
        { length: 3, tokens: 0, measured: true },
      ],
      tokens: 0,
    });

    await dispatchReference(ctx, { kind: 'measured', length: -5, tokens: 10 });
    expect(tokenCountingState(ctx)).toEqual({
      anchors: [{ length: 0, tokens: 10, measured: true }],
      tokens: 10,
    });
  });

  it('grows the anchor ledger across many events matching a reference fold', async () => {
    const events: ReferenceEvent[] = [];
    for (let i = 1; i <= 240; i += 1) {
      events.push({ kind: 'measured', length: i, tokens: i * 10 });
      if (i % 5 === 0) events.push({ kind: 'turn', length: i, tokens: i * 10 });
      if (i % 10 === 0) events.push({ kind: 'turn', length: i, tokens: i * 10 + 1 });
      if (i % 50 === 0) {
        events.push({ kind: 'truncated', length: Math.floor(i / 2), tokens: i });
      }
    }

    for (const event of events) {
      await dispatchReference(ctx, event);
    }

    const state = tokenCountingState(ctx);
    expect(state).toEqual(referenceFold(events));
    expect(state.anchors[0]).toEqual({ length: 1, tokens: 10, measured: true });
    expect(state.anchors.at(-1)).toEqual({
      length: 240,
      tokens: 2_400,
      measured: true,
    });
    expect(state.anchors.length).toBeGreaterThan(50);
  });

  it('restores a large anchor ledger from the wire byte-for-byte', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const live = createTestAgent({ persistence });
    try {
      for (let i = 1; i <= 150; i += 1) {
        await live.dispatcher.dispatch(
          new TokenCountingMeasured({ agentId: 'main', length: i, tokens: i * 10 }),
        );
        if (i % 10 === 0) {
          await live.dispatcher.dispatch(
            new TokenCountingTurnRecorded({
              agentId: 'main',
              turnId: i,
              length: i,
              tokens: i * 10 + 1,
            }),
          );
        }
      }
      const liveState = tokenCountingState(live);
      expect(liveState.anchors).toHaveLength(150);
      const liveCounting = live.tokenCounting;
      await live.get(IWireService).flush();

      const resumed = createTestAgent({ persistence, autoConfigure: false });
      try {
        await resumed.restorePersisted();
        expect(tokenCountingState(resumed)).toEqual(liveState);
        expect(resumed.tokenCounting.latestMeasured()).toBe(liveCounting.latestMeasured());
        expect(resumed.tokenCounting.statusSize()).toBe(liveCounting.statusSize());
      } finally {
        await resumed.dispose();
      }
    } finally {
      await live.dispose();
    }
  });

  it('continues recording measured anchors across live and resumed turns after tool notes, errors, wall times, and empty outputs', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const makeTools = (): readonly ExecutableTool[] => [
      {
        name: 'PagedRead',
        description: 'Reads a page with a pagination note',
        parameters: { type: 'object', properties: {} },
        resolveExecution: () => ({
          approvalRule: 'PagedRead',
          execute: async () => ({
            output: '1\talpha\n2\tbeta',
            note: 'Lines 1-2 of 200; read next page from offset 3.',
          }),
        }),
      },
      {
        name: 'FailingCheck',
        description: 'Returns a tool error with a note',
        parameters: { type: 'object', properties: {} },
        resolveExecution: () => ({
          approvalRule: 'FailingCheck',
          execute: async () => ({
            output: 'permission denied',
            isError: true,
            note: 'exit code 1',
          }),
        }),
      },
      {
        name: 'QuietStep',
        description: 'Returns empty output',
        parameters: { type: 'object', properties: {} },
        resolveExecution: () => ({
          approvalRule: 'QuietStep',
          execute: async () => ({ output: '' }),
        }),
      },
      {
        name: 'mcp__srv__timed',
        description: 'Renders wall time in projected requests',
        parameters: { type: 'object', properties: {} },
        resolveExecution: () => ({
          approvalRule: 'mcp__srv__timed',
          execute: async () => ({ output: 'timed ok' }),
        }),
      },
    ];

    let stepNo = 0;
    const stepTotals = [12_000, 24_000, 36_000, 48_000, 60_000, 75_000];
    const makeProvider = () =>
      llmGenerateServices(
        createMockProvider(async () => {
          const index = stepNo;
          stepNo += 1;
          const total = stepTotals[index] ?? 90_000;
          const usage: TokenUsage = {
            inputOther: total - 10,
            output: 10,
            inputCacheRead: 0,
            inputCacheCreation: 0,
          };
          const callsByStep = [
            { id: 'call_paged', name: 'PagedRead' },
            { id: 'call_fail', name: 'FailingCheck' },
            { id: 'call_empty', name: 'QuietStep' },
            { id: 'call_timed', name: 'mcp__srv__timed' },
          ] as const;
          const call = callsByStep[index];
          if (call !== undefined) {
            return {
              id: `resp-${String(index)}`,
              message: {
                role: 'assistant',
                content: [],
                toolCalls: [{ type: 'function', id: call.id, name: call.name, arguments: '{}' }],
              },
              usage,
              finishReason: 'tool_calls',
              rawFinishReason: 'tool_calls',
            };
          }
          return {
            id: `resp-${String(index)}`,
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: `done-${String(index)}` }],
              toolCalls: [],
            },
            usage,
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        }),
      );

    const live = createTestAgent({ persistence }, makeProvider());
    try {
      await live.restorePersisted();
      await live.rpc.setPermission({ mode: 'yolo' });
      const registry = live.get(IAgentToolRegistryService);
      for (const tool of makeTools()) {
        registry.register(tool, { source: tool.name.startsWith('mcp__') ? 'mcp' : 'builtin' });
      }

      await live.rpc.prompt({ input: [{ type: 'text', text: 'run all four tools' }] });
      await live.untilTurnEnd();

      expect(stepNo).toBe(5);
      expect(live.tokenCounting.latestMeasured()).toBe(60_000);
      expect(tokenCountingState(live).anchors.at(-1)).toEqual({
        length: live.get(IAgentLoopService).history().length,
        tokens: 60_000,
        measured: true,
      });
      await live.get(IWireService).flush();
    } finally {
      await live.dispose();
    }

    const resumed = createTestAgent({ persistence }, makeProvider());
    try {
      await resumed.restorePersisted();
      await resumed.rpc.setPermission({ mode: 'yolo' });
      const registry = resumed.get(IAgentToolRegistryService);
      for (const tool of makeTools()) {
        registry.register(tool, { source: tool.name.startsWith('mcp__') ? 'mcp' : 'builtin' });
      }

      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'follow up after resume' }] });
      await resumed.untilTurnEnd();

      expect(stepNo).toBe(6);
      expect(resumed.tokenCounting.latestMeasured()).toBe(75_000);
      expect(tokenCountingState(resumed).anchors.at(-1)).toEqual({
        length: resumed.get(IAgentLoopService).history().length,
        tokens: 75_000,
        measured: true,
      });
    } finally {
      await resumed.dispose();
    }
  });

  it('matches projected tool messages and rejects mismatched note or error metadata', () => {
    appendContext(
      context,
      { role: 'user', content: [{ type: 'text', text: 'inspect files' }] },
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_read', name: 'Read', arguments: '{}' },
          { type: 'function', id: 'call_bash', name: 'Bash', arguments: '{}' },
          { type: 'function', id: 'call_err', name: 'Write', arguments: '{}' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_read',
        content: [{ type: 'text', text: '1\thello' }],
        note: 'More lines follow from offset 2.',
        durationMs: 12,
      },
      {
        role: 'tool',
        toolCallId: 'call_bash',
        content: [{ type: 'text', text: 'Tool output is empty.' }],
        durationMs: 250,
      },
      {
        role: 'tool',
        toolCallId: 'call_err',
        content: [{ type: 'text', text: 'disk full' }],
        isError: true,
        note: 'errno ENOSPC',
      },
    );

    const history = context.history();
    const projected = project(history);
    const mismatchedNote = projected.map((msg) =>
      msg.role === 'tool' && msg.toolCallId === 'call_read'
        ? { ...msg, content: [{ type: 'text' as const, text: '1\thello\nWrong note.' }] }
        : msg,
    );
    tokenCounting.measured(mismatchedNote, [], {
      inputOther: 4_000,
      output: 10,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    });
    expect(tokenCountingState(ctx).anchors).toEqual([]);

    const missingError = history.map((msg) =>
      msg.role === 'tool' && msg.toolCallId === 'call_err'
        ? { role: 'tool' as const, toolCallId: 'call_err', content: msg.content }
        : msg,
    );
    tokenCounting.measured(missingError, [], {
      inputOther: 4_000,
      output: 10,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    });
    expect(tokenCountingState(ctx).anchors).toEqual([]);

    tokenCounting.measured(projected, [], {
      inputOther: 8_990,
      output: 10,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    });
    expect(tokenCountingState(ctx).anchors).toEqual([
      { length: history.length, tokens: 9_000, measured: true },
    ]);
  });
});
