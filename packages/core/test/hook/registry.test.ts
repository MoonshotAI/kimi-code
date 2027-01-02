import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  BugIndicatingError,
  createHookRegistry,
  type HookChains,
  type HookRegistryEvent,
} from '#/hook/registry';
import { createLoopHookRegistry } from '#/hook/loop/registry';
import { runStepEnding, runStepStarting } from '#/hook/loop/run';
import { createToolExecutorHookRegistry } from '#/hook/tool-executor/registry';
import { createUserMessage } from '#/llm/message';
import type {
  StepContinuingEvent,
  StepContinuingVerdict,
  StepStartingEvent,
  ToolBatchStartingDecision,
  ToolBatchStartingEvent,
  TurnStartingEvent,
  TurnStartingVerdict,
} from '#/loop/contract/hook';
import { textToolContent } from '#/tool/tool-executor';
import type {
  ToolArgsRewriteHook,
  ToolDecisionContext,
  ToolPermitHook,
  ToolResultSettleHook,
} from '#/tool/types';

interface TestHooks {
  readonly deciding: (event: { readonly value: number }) => { readonly reject: string } | void;
  readonly notifying: (event: { readonly value: number }) => void;
}

function createTestRegistry() {
  const chains: HookChains<TestHooks> = {
    async deciding(items, [event], control) {
      for (const item of items) {
        const decision = await control.invoke(item, [event]) as { readonly reject: string } | void;
        if (decision !== undefined) return decision;
      }
      return undefined;
    },
    notifying(items, [event], control) {
      for (const item of items) control.invokeSync(item, [event]);
    },
  };
  return createHookRegistry(chains);
}

function stepEvent(step = 1): StepStartingEvent {
  return { turnId: 0, step, messages: [createUserMessage('hello')], profile: {}, append: () => {} };
}

function toolContext(args: unknown = {}): ToolDecisionContext {
  return {
    call: { type: 'function', id: 'call-1', name: 'Bash', arguments: JSON.stringify(args) },
    taskId: 'task-1',
    args,
    context: undefined,
    signal: new AbortController().signal,
    prepared: undefined,
    defer: () => {},
  };
}

describe('single-implementer hook guard', () => {
  it('rejects a second active implementer on the same point without mutating registry state', () => {
    const { registry } = createTestRegistry();
    const events: HookRegistryEvent[] = [];
    registry.subscribe((event) => events.push(event));
    registry.addImplementer({ point: 'deciding', id: 'first', hook: () => undefined });

    expect(() =>
      registry.addImplementer({ point: 'deciding', id: 'second', hook: () => ({ reject: 'no' }) }),
    ).toThrow(BugIndicatingError);
    expect(() =>
      registry.addImplementer({ point: 'deciding', id: 'second', hook: () => ({ reject: 'no' }) }),
    ).toThrow('already has an active implementer ("first")');
    expect(registry.list().map((item) => item.id)).toEqual(['first']);
    expect(events).toEqual([
      { type: 'hook.added', hookId: 'first', point: 'deciding', mode: 'blocking' },
    ]);
  });

  it('allows re-registration after pause or remove, and rejects resuming a second active implementer', async () => {
    const { hook, registry } = createTestRegistry();
    registry.addImplementer({ point: 'deciding', id: 'first', hook: () => ({ reject: 'from-first' }) });
    expect(registry.pause('first')).toBe(true);
    registry.addImplementer({ point: 'deciding', id: 'second', hook: () => ({ reject: 'from-second' }) });

    expect(() => registry.resume('first')).toThrow(BugIndicatingError);
    expect(registry.list()).toEqual([
      { id: 'first', point: 'deciding', onFailure: 'pause', paused: true, mode: 'blocking' },
      { id: 'second', point: 'deciding', onFailure: 'pause', paused: false, mode: 'blocking' },
    ]);
    await expect(hook.deciding({ value: 1 })).resolves.toEqual({ reject: 'from-second' });

    expect(registry.remove('second')).toBe(true);
    expect(registry.resume('first')).toBe(true);
    await expect(hook.deciding({ value: 1 })).resolves.toEqual({ reject: 'from-first' });

    expect(registry.remove('first')).toBe(true);
    registry.addImplementer({ point: 'deciding', id: 'third', hook: () => undefined });
    await expect(hook.deciding({ value: 1 })).resolves.toBeUndefined();
  });

  it('scopes implementer guards per point and leaves multi-participant registration unchanged', () => {
    const { registry } = createTestRegistry();
    registry.addImplementer({ point: 'deciding', id: 'decider', hook: () => undefined });
    expect(() =>
      registry.addImplementer({ point: 'notifying', id: 'notifier', hook: () => undefined }),
    ).not.toThrow();
    expect(() => registry.add({ point: 'deciding', id: 'participant-a', hook: () => undefined })).not.toThrow();
    expect(() => registry.add({ point: 'deciding', id: 'participant-b', hook: () => undefined })).not.toThrow();
  });

  it('guards narrowed tool permitting, argument rewrite, and result settlement implementers', async () => {
    const registry = createToolExecutorHookRegistry();
    const permit: ToolPermitHook = () => undefined;
    const rewrite: ToolArgsRewriteHook = (context) => ({ args: { ...(context.args as object), rewritten: true } });
    const settle: ToolResultSettleHook = (context) => ({
      ...context.result,
      content: textToolContent('settled'),
    });
    registry.addToolImplementer({ point: 'permitting', id: 'permission-gate', hook: permit });
    registry.addToolImplementer({ point: 'validating', id: 'pre-tool-use-rewrite', hook: rewrite });
    registry.addToolImplementer({ point: 'afterExecute', id: 'result-pipeline', hook: settle });

    expect(() =>
      registry.addToolImplementer({ point: 'permitting', id: 'other-gate', hook: () => undefined }),
    ).toThrow(BugIndicatingError);
    expect(() =>
      registry.addToolImplementer({ point: 'validating', id: 'other-rewrite', hook: () => undefined }),
    ).toThrow(BugIndicatingError);
    expect(() =>
      registry.addToolImplementer({ point: 'afterExecute', id: 'other-settler', hook: () => undefined }),
    ).toThrow(BugIndicatingError);

    const context = toolContext({ original: true });
    expect(await registry.hook.validating?.(context)).toEqual({ args: { original: true, rewritten: true } });
    await expect(registry.hook.permitting?.(context)).resolves.toBeUndefined();
    const settled = await registry.hook.afterExecute?.({
      ...context,
      fields: {},
      result: { toolCallId: 'call-1', content: textToolContent('raw'), outcome: { type: 'success' } },
      set: () => {},
    });
    expect(settled?.content).toEqual(textToolContent('settled'));
  });

  it('settles async onFailure=block step.stopping errors as done while preserving the blocking failure for turn convergence', async () => {
    const registry = createLoopHookRegistry();
    registry.addLoopHook({
      point: 'step.stopping',
      id: 'blocking-stop',
      onFailure: 'block',
      hook: async () => {
        await Promise.resolve();
        throw new Error('stop failed');
      },
    });
    const run = await runStepEnding(
      registry.hook,
      { turnId: 1, step: 1, draft: { type: 'continue' }, messages: [], tools: [] },
      new AbortController().signal,
    );
    expect(run.stoppingDecided).toBe(true);
    expect(run.outcome).toMatchObject({
      type: 'done',
      cause: { by: 'blocking-stop', reason: 'step_hook_failed' },
    });
    expect(run.failures).toHaveLength(1);
    expect(run.failures[0]!.failure.blocking).toBe(true);
  });

  it('exposes the loop implementer registrar for single-owner step recovery', () => {
    const registry = createLoopHookRegistry();
    registry.addLoopImplementer({
      point: 'step.stopping',
      id: 'full-compaction-recovery',
      hook: (event) => event.draft.type === 'failed'
        ? { type: 'continue', cause: { reason: 'retry' } }
        : undefined,
    });
    expect(() =>
      registry.addLoopImplementer({ point: 'step.stopping', id: 'other-recovery', hook: () => undefined }),
    ).toThrow(BugIndicatingError);
    expect(() =>
      registry.addLoopHook({ point: 'step.stopping', id: 'step-facts', blocking: false, hook: () => {} }),
    ).not.toThrow();
  });
});

describe('nonblocking notification isolation', () => {
  it('does not await pending notifications and isolates sync and async failures to hook.failed', async () => {
    const registry = createLoopHookRegistry();
    const events: HookRegistryEvent[] = [];
    registry.subscribe((event) => events.push(event));
    let releasePending!: () => void;
    const pending = new Promise<void>((resolve) => { releasePending = resolve; });
    const laterBlocking = vi.fn(() => ({ blocked: { reason: 'veto' } }));

    // @ts-expect-error notifications must not return decisions
    registry.addLoopHook({
      point: 'step.starting',
      id: 'slow-notice',
      blocking: false,
      hook: async () => {
        await pending;
        return { blocked: { reason: 'notification-should-not-veto' } };
      },
    });
    registry.addLoopHook({
      point: 'step.starting',
      id: 'sync-throw',
      blocking: false,
      hook: () => {
        throw new Error('sync notice failed');
      },
    });
    registry.addLoopHook({
      point: 'step.starting',
      id: 'async-reject',
      blocking: false,
      hook: async () => {
        await Promise.resolve();
        throw new Error('async notice failed');
      },
    });
    registry.addLoopHook({ point: 'step.starting', id: 'veto', hook: laterBlocking });

    const run = await runStepStarting(registry.hook, stepEvent(), new AbortController().signal);
    expect(run.blocked).toEqual({ by: 'veto', reason: 'veto' });
    expect(run.failures).toEqual([]);
    expect(laterBlocking).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    await Promise.resolve();
    expect(events.filter((event) => event.type === 'hook.failed')).toEqual([
      {
        type: 'hook.failed',
        hookId: 'sync-throw',
        point: 'step.starting',
        error: new Error('sync notice failed'),
        paused: true,
        blocking: false,
        mode: 'nonblocking',
      },
      {
        type: 'hook.failed',
        hookId: 'async-reject',
        point: 'step.starting',
        error: new Error('async notice failed'),
        paused: true,
        blocking: false,
        mode: 'nonblocking',
      },
    ]);
    expect(registry.list().find((item) => item.id === 'slow-notice')?.paused).toBe(false);
    expect(registry.list().find((item) => item.id === 'sync-throw')?.paused).toBe(true);
    expect(registry.list().find((item) => item.id === 'async-reject')?.paused).toBe(true);

    releasePending();
    await pending;
  });

  it('isolates nonblocking tool notifications from the permitting implementer decision', async () => {
    const registry = createToolExecutorHookRegistry();
    const failedEvents: HookRegistryEvent[] = [];
    registry.subscribe((event) => {
      if (event.type === 'hook.failed') failedEvents.push(event);
    });
    registry.addToolHook({
      point: 'permitting',
      id: 'telemetry-notice',
      blocking: false,
      hook: () => {
        throw new Error('telemetry failed');
      },
    });
    registry.addToolImplementer({
      point: 'permitting',
      id: 'gate',
      hook: () => ({ reject: 'denied by policy' }),
    });

    await expect(registry.hook.permitting?.(toolContext())).resolves.toEqual({ reject: 'denied by policy' });
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]).toMatchObject({ type: 'hook.failed', hookId: 'telemetry-notice', blocking: false });
  });
});

describe('hook chain execution frames', () => {
  it('returns plain decisions without internal markers and isolates failures across concurrent calls', async () => {
    const registry = createLoopHookRegistry();
    let failNext = true;
    registry.addLoopHook({
      point: 'step.starting',
      id: 'flaky',
      hook: () => {
        if (!failNext) return undefined;
        failNext = false;
        throw new Error('transient failure');
      },
    });
    registry.addLoopHook({
      point: 'step.starting',
      id: 'compaction',
      hook: async (event) => {
        await Promise.resolve();
        return event.step === 2 ? { blocked: { reason: 'compaction-blocked' } } : undefined;
      },
    });

    const [first, second] = await Promise.all([
      runStepStarting(registry.hook, stepEvent(1), new AbortController().signal),
      runStepStarting(registry.hook, stepEvent(2), new AbortController().signal),
    ]);
    expect(first.blocked).toBeUndefined();
    expect(first.failures).toHaveLength(1);
    expect(first.failures[0]).toMatchObject({ hookId: 'flaky', paused: true, blocking: false });
    expect(second.blocked).toEqual({ by: 'compaction', reason: 'compaction-blocked' });
    expect(second.failures).toEqual([]);

    const direct = await registry.hook['step.starting'](stepEvent(3), new AbortController().signal);
    expect(Object.getOwnPropertySymbols(direct ?? {})).toEqual([]);
  });
});

describe('read-only hook point contracts', () => {
  it('enforces readonly events and single-purpose decisions at compile time', () => {
    const registry = createLoopHookRegistry();
    registry.addLoopHook({
      point: 'turn.starting',
      hook: (event) => {
        expectTypeOf(event).toEqualTypeOf<Readonly<TurnStartingEvent>>();
        // @ts-expect-error turn.starting event is readonly
        event.turnId = 99;
        return { type: 'blocked', cause: { reason: 'no' } } satisfies TurnStartingVerdict;
      },
    });
    registry.addLoopHook({
      point: 'step.starting',
      hook: (event) => {
        expectTypeOf(event).toEqualTypeOf<Readonly<StepStartingEvent>>();
        // @ts-expect-error step.starting event is readonly
        event.messages = [];
        return undefined;
      },
    });
    registry.addLoopHook({
      point: 'tool.batch-starting',
      hook: (event) => {
        expectTypeOf(event).toEqualTypeOf<Readonly<ToolBatchStartingEvent>>();
        // @ts-expect-error tool.batch-starting event is readonly
        event.toolCalls = [];
        const decision: ToolBatchStartingDecision = { blocked: { reason: 'batch denied' } };
        // @ts-expect-error batch decision is readonly
        decision.blocked = { reason: 'mutated' };
        return decision;
      },
    });
    registry.addLoopHook({
      point: 'step.continuing',
      hook: (event) => {
        expectTypeOf(event).toEqualTypeOf<Readonly<StepContinuingEvent>>();
        // @ts-expect-error step.continuing event is readonly
        event.step = 3;
        const verdict: StepContinuingVerdict = { type: 'done', cause: { reason: 'finished' } };
        // @ts-expect-error continuing verdict is readonly
        verdict.type = 'blocked';
        return verdict;
      },
    });

    // @ts-expect-error ordering hints are not part of flat hook registrations
    registry.addLoopHook({ point: 'step.starting', before: 'other', hook: () => undefined });
    // @ts-expect-error priority hints are not part of flat hook registrations
    registry.addLoopHook({ point: 'step.starting', priority: 1, hook: () => undefined });

    const invalidPermit: ToolPermitHook = () =>
      // @ts-expect-error permitting implementers only reject or allow, never rewrite args
      ({ args: { rewritten: true } });
    const invalidFinal: ToolPermitHook = () =>
      // @ts-expect-error permitting implementers cannot return authorization bypass decisions
      ({ final: true });
    void invalidPermit;
    void invalidFinal;
  });
});
