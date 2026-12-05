import { say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentLoopService, WIRE_PROTOCOL_VERSION } from '#/index';
import {
  estimateMessagesTokens,
  estimateTextTokens,
} from '@moonshot-ai/core/llm/context-usage';
import { grandTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IWireService } from '#/wire/wire';

import { appendContext, compactContext } from '../../../agent/contextMemory/stubs';
import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  openTestAgent,
  useTestkitModel,
  type TestAgentContext,
} from '../../../harness';

function totalOf(usage: TokenUsage | undefined): number {
  return usage === undefined ? 0 : grandTotal(usage);
}

describe('Agent token counting (stateless projection)', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let tokenCounting: TestAgentContext['tokenCounting'];
  let profile: IAgentLoopService;
  let usage: TestAgentContext['usage'];

  beforeEach(async () => {
    ctx = createTestAgent({ model: model() });
    await ctx.open();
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

    model().script(say('Hi there!'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await ctx.untilTurnEnd();

    const exchangeTotal = totalOf(usage.status().total);
    expect(exchangeTotal).toBeGreaterThan(0);
    expect(context.history()).toHaveLength(2);

    const size = tokenCounting.get();
    expect(size.measured).toBe(exchangeTotal);
    expect(size.estimated).toBe(0);
    expect(size.size).toBe(exchangeTotal);
    expect(tokenCounting.latestMeasured()).toBe(exchangeTotal);
    expect((await ctx.rpc.getContext({})).tokenCount).toBe(exchangeTotal);
  });

  it('repoints the measured size at the last exchange across turns', async () => {
    profile.update({ activeToolNames: [] });

    model().script(say('first'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await ctx.untilTurnEnd();

    model().script(say('second reply, a longer one'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
    await ctx.untilTurnEnd();

    const lastExchangeTotal = totalOf(usage.status().currentTurn);
    expect(lastExchangeTotal).toBeGreaterThan(0);
    expect(context.history()).toHaveLength(4);
    expect(tokenCounting.get().measured).toBe(lastExchangeTotal);
    expect((await ctx.rpc.getContext({})).tokenCount).toBe(lastExchangeTotal);
  });

  it('estimates the not-yet-measured tail instead of dropping it', () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);
    ctx.appendUserMessage([{ type: 'text', text: 'hello world, not measured yet' }]);

    const size = tokenCounting.get();
    expect(size.measured).toBe(1_000);
    expect(size.estimated).toBe(estimateMessagesTokens(context.history().slice(2)));
    expect(size.size).toBe(1_000 + size.estimated);
  });

  it('restores the size of the surviving prefix when undo truncates history', async () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);
    ctx.appendTurnExchange('u2', 'a2', 2_000);
    expect(tokenCounting.get()).toEqual({ size: 2_000, measured: 2_000, estimated: 0 });

    await ctx.undoHistory(1);

    expect(context.history().map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(tokenCounting.get()).toEqual({ size: 1_000, measured: 1_000, estimated: 0 });
    expect(tokenCounting.latestMeasured()).toBe(1_000);
  });

  it('estimates compacted history until the next assistant usage arrives', () => {
    ctx.appendTurnExchange('u1', 'a1', 1_000);

    compactContext(context, {
      summary: 'summary of u1',
      compactedCount: 2,
      tokensBefore: 1_000,
      summaryOutputTokens: 500,
    }, { dispatcher: ctx.dispatcher });

    expect(tokenCounting.latestMeasured()).toBe(0);
    const size = tokenCounting.get();
    expect(size.measured).toBe(0);
    expect(size.estimated).toBeGreaterThan(0);
    expect(size.size).toBe(size.estimated);
  });

  it('resets to zero when the context is cleared', () => {
    ctx.appendAssistantTextWithUsage(1, 'answer', 1_000);
    expect(tokenCounting.get().measured).toBe(1_000);

    ctx.clearContext();

    expect(tokenCounting.get()).toEqual({ size: 0, measured: 0, estimated: 0 });
    expect(tokenCounting.statusSize()).toBe(0);
  });

  it('keeps estimates and measured reads live under the measured strategy', async () => {
    const measured = createTestAgent({ initialConfig: { tokenCounting: { strategy: 'measured' } } });
    try {
      await measured.restorePersisted();
      const counting = measured.tokenCounting;
      expect(counting.strategy).toBe('measured');
      expect(counting.estimateText('abcd')).toBe(estimateTextTokens('abcd'));

      measured.appendUserMessage([{ type: 'text', text: 'hello world, not measured yet' }]);
      const tailEstimate = estimateMessagesTokens(measured.get(IAgentLoopService).history());
      expect(counting.get()).toEqual({ size: tailEstimate, measured: 0, estimated: tailEstimate });
      expect(counting.statusSize()).toBe(0);

      measured.appendTurnExchange('u1', 'a1', 1_000);
      measured.appendUserMessage([{ type: 'text', text: 'pending' }]);
      expect(counting.get().measured).toBe(1_000);
      expect(counting.statusSize()).toBe(1_000);

      appendContext(measured.get(IAgentLoopService), {
        role: 'assistant',
        content: [{ type: 'text', text: 'fallback without remote usage' }],
        toolCalls: [],
        usage: { inputOther: 2_000, output: 50, inputCacheCreation: 0, source: 'estimated' },
      });
      expect(counting.get().measured).toBe(2_050);
      expect(counting.latestMeasured()).toBe(1_000);
      expect(counting.statusSize()).toBe(1_000);
    } finally {
      await measured.dispose();
    }
  });

  it('keeps measured reads available while statusSize uses full estimation under the estimated strategy', async () => {
    const estimated = createTestAgent({
      initialConfig: { tokenCounting: { strategy: 'estimated' } },
    });
    try {
      await estimated.restorePersisted();
      const counting = estimated.tokenCounting;
      expect(counting.strategy).toBe('estimated');

      estimated.appendTurnExchange('u1', 'a1', 1_000_000);
      const history = estimated.get(IAgentLoopService).history();
      expect(counting.get()).toEqual({ size: 1_000_000, measured: 1_000_000, estimated: 0 });
      expect(counting.latestMeasured()).toBe(1_000_000);
      expect(counting.statusSize()).toBe(estimateMessagesTokens(history));
    } finally {
      await estimated.dispose();
    }
  });

  it('keeps the measured size across a close → resume round trip without writing token_counting records', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const live = await openTestAgent({ persistence, autoStart: false });
    try {
      await live.restorePersisted();
      live.appendTurnExchange('u1', 'a1', 1_000);
      live.appendTurnExchange('u2', 'a2', 2_000);
      const liveCounting = live.tokenCounting;
      expect(liveCounting.statusSize()).toBe(2_000);
      await live.get(IWireService).flush();

      expect(
        persistence.records.some((record) => record.type.startsWith('token_counting.')),
      ).toBe(false);

      const resumed = createTestAgent({ persistence, autoConfigure: false });
      try {
        await resumed.restorePersisted();
        const resumedCounting = resumed.tokenCounting;
        expect(resumedCounting.latestMeasured()).toBe(2_000);
        expect(resumedCounting.statusSize()).toBe(liveCounting.statusSize());
      } finally {
        await resumed.dispose();
      }
    } finally {
      await live.dispose();
    }
  });

  it('ignores legacy token_counting wire records during cold restore', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    persistence.records.push(
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      {
        type: 'context.append_message',
        message: { role: 'user', content: [{ type: 'text', text: 'legacy prompt' }] },
      },
      { type: 'token_counting.measured', agentId: 'main', length: 99, tokens: 999_999, time: 2 },
      { type: 'token_counting.turn_recorded', agentId: 'main', length: 99, tokens: 999_999, turnId: 1, time: 3 },
    );
    const resumed = createTestAgent({ persistence, autoConfigure: false });
    try {
      await resumed.restorePersisted();
      expect(resumed.tokenCounting.latestMeasured()).toBe(0);
      expect(resumed.tokenCounting.get().measured).toBe(0);
      expect(resumed.tokenCounting.get().estimated).toBeGreaterThan(0);
    } finally {
      await resumed.dispose();
    }
  });
});
