import { describe, expect, it } from 'vitest';

import { createUserMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';
import { userCancellationReason } from '#/_base/utils/abort';
import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import {
  CoreLoopEvent,
  coreTurnStart,
  onCoreLoopEvent,
  onCoreTurnLifecycle,
  type CoreTurnStart,
} from '#/agent/loop/coreLoopEvent';
import { turnOutcomeReason, turnResultFromCoreEnded } from '#/agent/loop/turnOutcome';
import {
  subscribeLegacyTurnEvents,
  type LegacyTurnEventProjectorOptions,
  type ProjectedTurnEvent,
} from '#/agent/loop/legacyTurnEventProjector';
import { createMaxStepsExceededError, type AgentActivityTurnSnapshot, type LoopSnapshot } from '#/agent/loop/loop';
import { turnEndedPayloadFromCore, type TurnModelStep } from '#/agent/loop/turnOps';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { EventBusService } from '#/app/event/eventBusService';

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
        event: { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' },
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

  it('starts a normal turn at the first step.started, ignores turn.started and turn-level appends, and ends it at turn.ended', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'message.appended', turnId: 0, source: 'normal', message: createUserMessage('hello') });
      expect(calls).toEqual([]);
      emit(bus, agent, { type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
      expect(calls).toEqual(['started:0:step.started']);

      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });
      expect(calls).toEqual(['started:0:step.started', 'ended:0:done']);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });

  it('deduplicates multi-step turns and resumed turns per turnId', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'step.started', turnId: 0, step: 2, stepId: 'step-2' });
      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });

      emit(bus, agent, { type: 'turn.resumed', trigger: 'continue', promptIds: [], turnId: 1, step: 2 });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 2, stepId: 'step-2-resumed' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 3, stepId: 'step-3-resumed' });
      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 1, outcome: { type: 'aborted' } });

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
      emit(bus, agent, { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'notify', promptOnly: true });
      emit(bus, agent, {
        type: 'turn.ended', promptIds: [],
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

  it('ignores gate-blocked turns that emit turn.started, a payload-only append, and turn.ended without a step', () => {
    const { bus, agent, calls, subscription } = setup();
    try {
      emit(bus, agent, {
        type: 'turn.started',
        promptIds: [],
        turnId: 0,
        trigger: 'normal',
      });
      emit(bus, agent, { type: 'message.appended', turnId: 0, source: 'normal', promptId: 'p0', blocked: { by: 'gate', reason: 'blocked' } });
      emit(bus, agent, {
        type: 'turn.ended', promptIds: [],
        turnId: 0,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } },
      });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'turn.started', promptIds: [], turnId: 1, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 1, outcome: { type: 'done' } });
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
      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'aborted' } });
      expect(calls).toEqual([]);

      emit(bus, agent, { type: 'turn.started', promptIds: [], turnId: 1, trigger: 'normal' });
      emit(bus, agent, { type: 'step.started', turnId: 1, step: 1, stepId: 'step-1' });
      emit(bus, agent, { type: 'turn.ended', promptIds: [], turnId: 1, outcome: { type: 'done' } });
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
      emit(bus, second, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });
      expect(ended).toEqual([]);

      emit(bus, second, { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'notify', promptOnly: true });
      emit(bus, first, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });
      subscription.dispose();
      emit(bus, second, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });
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
        type: 'turn.started', promptIds: [],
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

  it('uses the envelope message for notify turns', () => {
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
        type: 'turn.started', promptIds: [],
        turnId: 1,
        trigger: 'notify',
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

  it('uses the envelope message on continue and resumed turns', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const starts: CoreTurnStart[] = [];
    const message: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'earlier user prompt' }],
      attributes: { origin: TOWER_WAKE_ORIGIN },
    };
    const subscription = onCoreTurnLifecycle(bus, {
      onStarted: (_turnId, _envelope, started) => starts.push(started),
    });
    const emit = (event: LoopEmitted) =>
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }), agent);
    try {
      emit({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'continue', message });
      emit({ type: 'step.started', turnId: 2, step: 1, stepId: 's2' });
      emit({ type: 'turn.ended', promptIds: [], turnId: 2, outcome: { type: 'done' } });
      emit({ type: 'turn.resumed', trigger: 'normal', promptIds: [], turnId: 3, step: 2, message });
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
        type: 'turn.started', promptIds: [],
        turnId: 0,
        trigger: 'normal',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'blocked prompt' }],
          attributes: { origin: TOWER_WAKE_ORIGIN },
        },
      });
      emit({
        type: 'turn.ended', promptIds: [],
        turnId: 0,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
      });
      emit({ type: 'turn.started', promptIds: [], turnId: 1, trigger: 'continue' });
      emit({ type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
      expect(starts).toEqual([{ turnId: 1, origin: { kind: 'user' } }]);
    } finally {
      subscription.dispose();
      bus.dispose();
    }
  });
});

describe('subscribeLegacyTurnEvents', () => {
  function activeSnapshot(turn: AgentActivityTurnSnapshot): LoopSnapshot {
    return {
      state: 'running',
      activeTurnId: turn.turnId,
      queue: [],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: true,
      turn,
    };
  }

  function setupProjector(
    options: Partial<LegacyTurnEventProjectorOptions> = {},
  ) {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    const events: ProjectedTurnEvent[] = [];
    const subscription = subscribeLegacyTurnEvents(bus, {
      agentId: 'main',
      ...options,
      onEvent: (event) => events.push(event),
    });
    const emit = (event: LoopEmitted, time = 100): void => {
      bus.publish(new CoreLoopEvent({ agentId: 'main', event }, time), agent);
    };
    return {
      bus,
      events,
      emit,
      dispose: () => {
        subscription.dispose();
        bus.dispose();
      },
    };
  }

  it('emits turn.prompt before turn.started for promptOnly and continue turns but never on turn.resumed', () => {
    const fallback: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'earlier prompt' }],
      attributes: { promptId: 'fallback-id', origin: { kind: 'user' } },
    };
    const queued: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'queued prompt' }],
      attributes: { promptId: 'queued-id', origin: { kind: 'user' } },
    };
    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.resumed', trigger: 'normal', promptIds: ['fallback-id'], turnId: 4, step: 2, message: fallback });
      projector.emit({ type: 'step.started', turnId: 4, step: 2, stepId: 's4-2' });
      projector.emit({ type: 'turn.ended', promptIds: [], turnId: 4, outcome: { type: 'done' } });

      projector.emit({ type: 'turn.started', promptIds: [], turnId: 5, trigger: 'normal', promptOnly: true, message: queued });
      projector.emit({ type: 'turn.ended', promptIds: [], turnId: 5, outcome: { type: 'done' } });

      projector.emit({ type: 'turn.started', promptIds: ['fallback-id'], turnId: 6, trigger: 'continue', message: fallback });
      projector.emit({ type: 'step.started', turnId: 6, step: 1, stepId: 's6-1' });
      projector.emit({ type: 'turn.ended', promptIds: [], turnId: 6, outcome: { type: 'done' } });
    } finally {
      projector.dispose();
    }

    expect(
      projector.events.map((event) =>
        event.type === 'turn.step.started' ? `${event.type}:${String(event.turnId)}:${String(event.step)}` : `${event.type}:${String(event.turnId)}`,
      ),
    ).toEqual([
      'turn.started:4',
      'turn.step.started:4:2',
      'turn.ended:4',
      'turn.prompt:5',
      'turn.started:5',
      'turn.ended:5',
      'turn.prompt:6',
      'turn.started:6',
      'turn.step.started:6:1',
      'turn.ended:6',
    ]);
    expect(projector.events.filter((event) => event.type === 'turn.prompt')).toEqual([
      {
        type: 'turn.prompt',
        time: 100,
        agentId: 'main',
        turnId: 5,
        promptId: 'queued-id',
        origin: { kind: 'user' },
        input: [{ type: 'text', text: 'queued prompt' }],
        trigger: 'normal',
      },
      {
        type: 'turn.prompt',
        time: 100,
        agentId: 'main',
        turnId: 6,
        origin: { kind: 'user' },
        input: [],
        trigger: 'continue',
      },
    ]);
    expect(projector.events[0]).toMatchObject({
      type: 'turn.started',
      turnId: 4,
      promptId: 'fallback-id',
      prompt: 'earlier prompt',
    });
    expect(projector.events[7]).toMatchObject({
      type: 'turn.started',
      turnId: 6,
      promptId: 'fallback-id',
      prompt: 'earlier prompt',
    });
  });

  it('seeds a mid-turn streaming subscription so deltas and later steps flow without turn.prompt or turn.started', () => {
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 9,
          phase: 'running',
          step: 1,
          stepId: 's9-1',
          ending: false,
          activeToolCalls: [],
        }),
    });
    try {
      expect(projector.events).toEqual([]);
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        block: 0,
        part: { type: 'think', think: 'planning' },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        block: 1,
        part: { type: 'text', text: 'working' },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        part: { type: 'function', id: 'call-1', name: 'Glob', arguments: '{"pattern":', _streamIndex: 0 },
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 1,
        part: { type: 'tool_call_part', index: 0, toolCallId: 'call-1', argumentsPart: '"*.ts"}' },
      });
      projector.emit({ type: 'step.started', turnId: 9, step: 2, stepId: 's9-2' });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 9,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'done' },
      });
      projector.emit({ type: 'turn.ended', promptIds: [], turnId: 9, outcome: { type: 'done' } });
    } finally {
      projector.dispose();
    }

    expect(projector.events.map((event) => event.type)).toEqual([
      'thinking.delta',
      'assistant.delta',
      'tool.call.delta',
      'tool.call.delta',
      'turn.step.started',
      'assistant.delta',
      'turn.ended',
    ]);
    expect(projector.events[0]).toMatchObject({ turnId: 9, delta: 'planning', block: 0 });
    expect(projector.events[1]).toMatchObject({ turnId: 9, delta: 'working', block: 1 });
    expect(projector.events[2]).toMatchObject({ toolCallId: 'call-1', name: 'Glob', argumentsPart: '{"pattern":' });
    expect(projector.events[3]).toMatchObject({ toolCallId: 'call-1', argumentsPart: '"*.ts"}' });
    expect(projector.events[4]).toMatchObject({ turnId: 9, step: 2, stepId: 's9-2' });
    expect(projector.events[6]).toMatchObject({ turnId: 9, reason: 'completed' });
  });

  it('seeds a retrying turn so the retry llm.requested reuses the stepId without a spurious turn.started', () => {
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 3,
          phase: 'retrying',
          step: 2,
          stepId: 's3-2',
          ending: false,
          retry: { failedAttempt: 1, nextAttempt: 2, maxAttempts: 3, delayMs: 5 },
          activeToolCalls: [],
        }),
    });
    try {
      projector.emit({
        type: 'llm.requested',
        turnId: 3,
        step: 2,
        provider: 'openai',
        model: 'mock-model',
        systemPromptHash: 'sys',
        toolsHash: 'tools',
        messageCount: 2,
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 3,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'recovered' },
      });
      projector.emit({ type: 'turn.ended', promptIds: [], turnId: 3, outcome: { type: 'done' } });
    } finally {
      projector.dispose();
    }

    expect(projector.events.map((event) => event.type)).toEqual([
      'turn.step.started',
      'assistant.delta',
      'turn.ended',
    ]);
    expect(projector.events[0]).toMatchObject({ turnId: 3, step: 2, stepId: 's3-2' });
    expect(projector.events[1]).toMatchObject({ turnId: 3, delta: 'recovered' });
  });

  it('seeds step usage, timing, and finish reasons from the attach snapshot for an in-flight tool step', () => {
    const usage = { inputOther: 120, output: 34, inputCacheRead: 56, inputCacheCreation: 8 };
    const projector = setupProjector({
      snapshot: () =>
        activeSnapshot({
          turnId: 5,
          phase: 'tool_call',
          step: 1,
          stepId: 's5-1',
          ending: false,
          activeToolCalls: [{ toolCallId: 'call-1', name: 'Bash' }],
          usage,
          timing: {
            firstTokenLatencyMs: 42,
            streamDurationMs: 150,
            serverDecodeMs: 90,
            clientConsumeMs: 12,
          },
          providerFinishReason: 'tool_calls',
          rawFinishReason: 'tool_calls',
        }),
    });
    try {
      projector.emit({
        type: 'tool.ended',
        turnId: 5,
        step: 1,
        toolCallId: 'call-1',
        outcome: {
          type: 'succeeded',
          message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'ok' }] },
        },
        detached: false,
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events).toEqual([
      {
        type: 'turn.step.completed',
        time: 100,
        agentId: 'main',
        turnId: 5,
        step: 1,
        stepId: 's5-1',
        usage,
        finishReason: 'tool_use',
        llmFirstTokenLatencyMs: 42,
        llmStreamDurationMs: 150,
        llmRequestBuildMs: undefined,
        llmServerFirstTokenMs: undefined,
        llmServerDecodeMs: 90,
        llmClientConsumeMs: 12,
        llmClientBlockedMs: undefined,
        providerFinishReason: 'tool_calls',
        rawFinishReason: 'tool_calls',
      },
    ]);
  });

  it('preserves core durationMs and stopReason on a promptOnly fallback turn.ended', () => {
    const projector = setupProjector();
    try {
      projector.emit({
        type: 'turn.started',
        promptIds: ['np1'],
        turnId: 0,
        trigger: 'notify',
        promptOnly: true,
        message: createUserMessage('background done', { promptId: 'np1' }),
      });
      projector.emit({
        type: 'turn.ended',
        promptIds: ['np1'],
        turnId: 0,
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        durationMs: 0,
        stopReason: 'prompt_only',
        continuation: 'none',
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events.filter((event) => event.type === 'turn.ended')).toEqual([
      {
        type: 'turn.ended',
        time: 100,
        agentId: 'main',
        turnId: 0,
        reason: 'completed',
        durationMs: 0,
        stopReason: 'prompt_only',
        requestId: undefined,
        continuation: 'none',
      },
    ]);
  });
});

describe('core turn.ended payload projection', () => {
  const replyModel = { provider: 'openai-responses', model: 'test-model' };
  const modelSteps: TurnModelStep[] = [{ step: 1, role: 'step', model: 'test-model', provider: 'openai_responses', isKfc: false, requestId: 'req-ending' }];

  it('clears requestId when cancellation overrides a done turn in the ending window', () => {
    const event: Extract<LoopEmitted, { type: 'turn.ended' }> = {
      type: 'turn.ended', promptIds: [],
      turnId: 3,
      outcome: { type: 'done' },
      durationMs: 12,
      requestId: 'req-ending',
      continuation: 'none',
    };
    const result = turnResultFromCoreEnded(event, { cancellation: { reason: userCancellationReason() }, steps: 1 });
    expect(result.type).toBe('cancelled');
    expect(turnEndedPayloadFromCore('main', event, result, { modelSteps })).toEqual({
      agentId: 'main',
      turnId: 3,
      reason: 'cancelled',
      error: undefined,
      durationMs: 12,
      interruptReason: 'user_cancelled',
      stopReason: undefined,
      requestId: undefined,
      replyModel: undefined,
      modelSteps,
      continuation: 'none',
    });
  });

  it('projects gate-blocked and gate-failed turns with their consumed promptIds', () => {
    for (const [causeReason, expected] of [['blocked', 'blocked'], ['hook_failed', 'failed']] as const) {
      const event: Extract<LoopEmitted, { type: 'turn.ended' }> = {
        type: 'turn.ended', promptIds: [],
        turnId: 5,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: causeReason, message: 'Not now.' } },
        durationMs: 3,
        continuation: 'none',
      };
      const result = turnResultFromCoreEnded(event);
      const payload = turnEndedPayloadFromCore('main', event, result, { promptIds: ['p5'] });
      expect(payload).toMatchObject({
        turnId: 5,
        reason: expected,
        error: { message: 'Not now.' },
        interruptReason: expected === 'blocked' ? 'blocked' : 'error',
        promptIds: ['p5'],
      });
    }
  });

  it('projects settled replyModel and modelSteps while keeping max-steps interruption details on failures', () => {
    const event: Extract<LoopEmitted, { type: 'turn.ended' }> = {
      type: 'turn.ended', promptIds: [],
      turnId: 6,
      outcome: { type: 'failed', error: createMaxStepsExceededError(2) },
      durationMs: 20,
      requestId: 'req-6',
      continuation: 'none',
    };
    const result = turnResultFromCoreEnded(event, { steps: 2 });
    expect(turnEndedPayloadFromCore('main', event, result, { modelSteps, replyModel })).toMatchObject({
      reason: 'failed',
      interruptReason: 'max_steps',
      requestId: 'req-6',
      replyModel,
      modelSteps,
    });
  });
});
