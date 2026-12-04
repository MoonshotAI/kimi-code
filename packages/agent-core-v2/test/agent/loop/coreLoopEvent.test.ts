import { describe, expect, it } from 'vitest';

import type { LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';
import { createMaxStepsExceededError } from '@moonshot-ai/core/loop/index';
import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import {
  CoreLoopEvent,
  coreTurnStart,
  lastUserMessage,
  onCoreLoopEvent,
  onCoreTurnLifecycle,
  turnOutcomeReason,
  turnOutcomeResult,
  type CoreTurnStart,
} from '#/agent/loop/coreLoopEvent';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { EventBusService } from '#/app/event/eventBusService';
import { ErrorCodes } from '#/errors';

import { stubAgentContext } from '../agentContext/stubs';

const STOP_HOOK_ORIGIN: PromptOrigin = { kind: 'system_trigger', name: 'stop_hook' };
const TOWER_WAKE_ORIGIN: PromptOrigin = { kind: 'injection', variant: 'tower_inbox' };
const GOAL_CONTINUATION_ORIGIN: PromptOrigin = { kind: 'system_trigger', name: 'goal_continuation' };

describe('CoreLoopEvent', () => {
  it('declares a non-durable observable agent-domain event', () => {
    expect(CoreLoopEvent.type).toBe('core.loop.event');
    expect(CoreLoopEvent.durable).toBe(false);
    expect(CoreLoopEvent.observable).toBe(true);
    expect(CoreLoopEvent.agentDomain).toBe(true);
  });

  it('subscribes by core event type with the narrowed payload and agent envelope until disposed', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    try {
      const seen: Array<{ stepId: string; agentId: string; type: string }> = [];
      const subscription = onCoreLoopEvent(bus, 'step.started', (event, envelope) => {
        seen.push({ stepId: event.stepId, agentId: envelope.agentId, type: envelope.type });
      });

      bus.publish(new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'turn.started', turnId: 0, trigger: 'normal' },
      }), agent);
      bus.publish(new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId: 0, step: 1, stepId: 'step-a' },
      }), agent);
      subscription.dispose();
      bus.publish(new CoreLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId: 0, step: 2, stepId: 'step-b' },
      }), agent);

      expect(seen).toEqual([{ stepId: 'step-a', agentId: 'main', type: 'core.loop.event' }]);
    } finally {
      bus.dispose();
    }
  });
});

describe('turnOutcomeReason', () => {
  it.each<[TurnOutcome, ReturnType<typeof turnOutcomeReason>]>([
    [{ type: 'done' }, 'completed'],
    [{ type: 'done', cause: { by: 'afterStep', reason: 'stop_turn' } }, 'completed'],
    [{ type: 'aborted' }, 'cancelled'],
    [{ type: 'aborted', reason: new Error('stop') }, 'cancelled'],
    [{ type: 'failed' }, 'failed'],
    [{ type: 'failed', error: new Error('boom') }, 'failed'],
    [{ type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } }, 'blocked'],
    [{ type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'step_hook_failed' } }, 'blocked'],
  ])('maps %j to %s', (outcome, expected) => {
    expect(turnOutcomeReason(outcome)).toBe(expected);
  });
});

describe('onCoreTurnLifecycle', () => {
  function emit(bus: EventBusService, agent: AgentContext, event: LoopEmitted): void {
    bus.publish(new CoreLoopEvent({ agentId: agent.agentId, event }), agent);
  }

  function setup(handlers: Parameters<typeof onCoreTurnLifecycle>[1] = {}) {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const calls: string[] = [];
    const subscription = onCoreTurnLifecycle(bus, {
      onStarted: (turnId, envelope, started) => {
        calls.push(`started:${String(turnId)}:${envelope.event.type}`);
        handlers.onStarted?.(turnId, envelope, started);
      },
      onEnded: (event, envelope) => {
        calls.push(`ended:${String(event.turnId)}:${event.outcome.type}`);
        handlers.onEnded?.(event, envelope);
      },
    });
    return { bus, agent, calls, subscription };
  }

  it('starts a normal turn at step.started rather than turn.started and ends it at turn.ended', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', turnId: 0, trigger: 'normal' });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
      expect(calls).toEqual(['started:0:step.started']);

      emit(bus, agent, { type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      expect(calls).toEqual(['started:0:step.started', 'ended:0:done']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('deduplicates multi-step turns and resumed turns per turnId', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', turnId: 0, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'step.started', turnId: 0, step: 2, stepId: 'step-2' });
      emit(bus, agent, { type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });

      emit(bus, agent, { type: 'turn.resumed', turnId: 1, step: 2 });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 2, stepId: 'step-2-resumed' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 3, stepId: 'step-3-resumed' });
      emit(bus, agent, { type: 'turn.ended', turnId: 1, outcome: { type: 'aborted' } });

      expect(calls).toEqual([
        'started:0:step.started',
        'ended:0:done',
        'started:1:turn.resumed',
        'ended:1:aborted',
      ]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('starts a promptOnly turn at turn.started and ends it without step.started', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', turnId: 0, trigger: 'notify', promptOnly: true });
      emit(bus, agent, {
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        continuation: 'turn',
      });

      expect(calls).toEqual(['started:0:turn.started', 'ended:0:done']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('ignores gate-blocked turns that emit turn.started and turn.ended without step.started', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', turnId: 0, trigger: 'normal' });
      emit(bus, agent, {
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } },
      });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'turn.started', turnId: 1, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'turn.ended', turnId: 1, outcome: { type: 'done' } });
      expect(calls).toEqual(['started:1:step.started', 'ended:1:done']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('ignores unannounced turns cancelled in the starting window', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'prompt.canceled', promptId: 'p1', canceled: true, startingTurnId: 0 });
      emit(bus, agent, { type: 'turn.ended', turnId: 0, outcome: { type: 'aborted' } });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'turn.started', turnId: 1, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'turn.ended', turnId: 1, outcome: { type: 'done' } });
      expect(calls).toEqual(['started:1:step.started', 'ended:1:done']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('tracks active turns independently per agent and stops after disposal', () => {
    const bus = new EventBusService();
    const first = stubAgentContext('agent-a');
    const second = stubAgentContext('agent-b');
    bus.activateAgent(first);
    bus.activateAgent(second);
    const ended: string[] = [];
    const subscription = onCoreTurnLifecycle(bus, {
      onEnded: (event, envelope) => {
        ended.push(`${envelope.agentId}:${String(event.turnId)}`);
      },
    });
    try {
      emit(bus, first, { type: 'step.started', turnId: 0, step: 1, stepId: 'a-1' });
      emit(bus, second, { type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      expect(ended).toEqual([]);

      emit(bus, second, { type: 'turn.started', turnId: 0, trigger: 'notify', promptOnly: true });
      emit(bus, first, { type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      subscription.dispose();
      emit(bus, second, { type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      expect(ended).toEqual(['agent-a:0']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });
});

describe('coreTurnStart', () => {
  it('defaults to a user origin with no prompt when the turn has no message', () => {
    expect(coreTurnStart(7)).toEqual({ turnId: 7, origin: { kind: 'user' } });
  });

  it('excludes UserPromptSubmit hook parts and derives origin from message attributes', () => {
    const started = coreTurnStart(4, {
      role: 'user',
      content: [
        userPromptSubmitHookPart('<hook_result hook_event="UserPromptSubmit">secret</hook_result>'),
        { type: 'text', text: 'hello ' },
        { type: 'text', text: 'world' },
      ],
      attributes: { origin: STOP_HOOK_ORIGIN },
    });
    expect(started).toEqual({
      turnId: 4,
      origin: { kind: 'system_trigger', name: 'stop_hook' },
      prompt: 'hello world',
    });
  });
});

describe('turnOutcomeResult', () => {
  it('maps done and aborted outcomes without an error payload', () => {
    expect(turnOutcomeResult({ type: 'done' })).toEqual({ reason: 'completed' });
    expect(turnOutcomeResult({ type: 'aborted', reason: new Error('stop') })).toEqual({
      reason: 'cancelled',
    });
  });

  it('serializes coded loop failures and missing failure errors like TurnEnded', () => {
    expect(turnOutcomeResult({ type: 'failed', error: createMaxStepsExceededError(2) })).toMatchObject({
      reason: 'failed',
      error: { code: 'loop.max_steps_exceeded', details: { maxSteps: 2 }, retryable: false },
    });
    expect(turnOutcomeResult({ type: 'failed' })).toMatchObject({
      reason: 'failed',
      error: { code: ErrorCodes.INTERNAL, message: 'Turn failed' },
    });
  });

  it('maps activated step-blocked outcomes to failed with an internal error', () => {
    expect(
      turnOutcomeResult({
        type: 'blocked',
        at: 'step.starting',
        cause: { by: 'step', reason: 'step_hook_failed', message: 'hook exploded' },
      }),
    ).toMatchObject({
      reason: 'failed',
      error: { code: ErrorCodes.INTERNAL, message: 'hook exploded' },
    });
  });
});

describe('onCoreTurnLifecycle prompt and origin resolution', () => {
  it('uses the enriched turn.started message for normal turns', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const starts: CoreTurnStart[] = [];
    const subscription = onCoreTurnLifecycle(bus, {
      onStarted: (_turnId, _envelope, started) => starts.push(started),
    });
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }), agent);
    try {
      emit({
        type: 'turn.started',
        turnId: 0,
        trigger: 'normal',
        message: {
          role: 'user',
          content: [userPromptSubmitHookPart('hook note'), { type: 'text', text: 'real prompt' }],
          attributes: { origin: TOWER_WAKE_ORIGIN },
        },
      });
      emit({
        type: 'message.appended',
        turnId: 0,
        step: 0,
        source: 'normal',
        message: {
          role: 'user',
          content: [userPromptSubmitHookPart('hook note'), { type: 'text', text: 'real prompt' }],
          attributes: { origin: TOWER_WAKE_ORIGIN },
        },
      });
      emit({ type: 'step.started', turnId: 0, step: 1, stepId: 's1' });
      expect(starts).toEqual([
        {
          turnId: 0,
          origin: { kind: 'injection', variant: 'tower_inbox' },
          prompt: 'real prompt',
        },
      ]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('uses the materialized message.appended entry for notify turns', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const starts: CoreTurnStart[] = [];
    const subscription = onCoreTurnLifecycle(bus, {
      onStarted: (_turnId, _envelope, started) => starts.push(started),
    });
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }), agent);
    try {
      emit({
        type: 'turn.started',
        turnId: 1,
        trigger: 'notify',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'daemon://file/raw' }],
          attributes: { origin: GOAL_CONTINUATION_ORIGIN },
        },
      });
      emit({
        type: 'message.appended',
        turnId: 1,
        step: 0,
        source: 'notify',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'materialized prompt' }],
          attributes: { origin: GOAL_CONTINUATION_ORIGIN },
        },
      });
      emit({ type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
      expect(starts).toEqual([
        {
          turnId: 1,
          origin: { kind: 'system_trigger', name: 'goal_continuation' },
          prompt: 'materialized prompt',
        },
      ]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('falls back to the latest user message for continue and resumed turns', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const starts: CoreTurnStart[] = [];
    const history = [
      {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'earlier user prompt' }],
        attributes: { origin: TOWER_WAKE_ORIGIN },
      },
    ];
    const subscription = onCoreTurnLifecycle(
      bus,
      { onStarted: (_turnId, _envelope, started) => starts.push(started) },
      { fallbackMessage: () => lastUserMessage(history) },
    );
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }), agent);
    try {
      emit({ type: 'turn.started', turnId: 2, trigger: 'continue' });
      emit({ type: 'step.started', turnId: 2, step: 1, stepId: 's2' });
      emit({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' } });
      emit({ type: 'turn.resumed', turnId: 3, step: 2 });
      expect(starts).toEqual([
        {
          turnId: 2,
          origin: { kind: 'injection', variant: 'tower_inbox' },
          prompt: 'earlier user prompt',
        },
        {
          turnId: 3,
          origin: { kind: 'injection', variant: 'tower_inbox' },
          prompt: 'earlier user prompt',
        },
      ]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('clears blocked-turn messages so a later continue turn does not reuse them', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const starts: CoreTurnStart[] = [];
    const subscription = onCoreTurnLifecycle(bus, {
      onStarted: (_turnId, _envelope, started) => starts.push(started),
    });
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }), agent);
    try {
      emit({
        type: 'turn.started',
        turnId: 0,
        trigger: 'normal',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'blocked prompt' }],
          attributes: { origin: TOWER_WAKE_ORIGIN },
        },
      });
      emit({
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
      });
      emit({ type: 'turn.started', turnId: 1, trigger: 'continue' });
      emit({ type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
      expect(starts).toEqual([{ turnId: 1, origin: { kind: 'user' } }]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });
});
