import { describe, expect, it } from 'vitest';

import { createUserMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, LoopTurn } from '@moonshot-ai/core/loop/index';
import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { TestInstantiationService } from '#/_base/di/test';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import {
  AgentLoopEvent,
  onLoopEvent,
  onLoopTurnStarted,
  turnStartFromFacts,
  type TurnStart,
} from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { stubTurnFacts } from './turnFactsStub';
import { AgentTurnRuntime } from '#/agent/loop/turnRuntime';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { registerTestEventDispatcher } from '../../wire/stubs';
import {
  subscribeLegacyTurnEvents,
  type LegacyTurnEventProjectorOptions,
  type ProjectedTurnEvent,
} from '#/agent/loop/legacyTurnEventProjector';
import type { AgentActivityTurnSnapshot, LoopSnapshot } from '#/agent/loop/loop';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';

import { stubAgentContext } from '../agentContext/stubs';


describe('AgentLoopEvent', () => {
  it('declares a non-durable observable agent-domain event', () => {
    expect(AgentLoopEvent.type).toBe('agent.loop.event');
    expect(AgentLoopEvent.durable).toBe(false);
    expect(AgentLoopEvent.observable).toBe(true);
    expect(AgentLoopEvent.agentDomain).toBe(true);
  });

  it('subscribes by core event type with the narrowed payload and agent envelope until disposed', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    try {
      const seen: Array<{ stepId: string; agentId: string; type: string }> = [];
      const subscription = onLoopEvent(bus, 'step.started', (event, envelope) => {
        seen.push({ stepId: event.stepId, agentId: envelope.agentId, type: envelope.type });
      });

      bus.publish(new AgentLoopEvent({
        agentId: 'main',
        event: { type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' },
      }), agent);
      bus.publish(new AgentLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId: 0, step: 1, stepId: 'step-a' },
      }), agent);
      subscription.dispose();
      bus.publish(new AgentLoopEvent({
        agentId: 'main',
        event: { type: 'step.started', turnId: 0, step: 2, stepId: 'step-b' },
      }), agent);

      expect(seen).toEqual([{ stepId: 'step-a', agentId: 'main', type: 'agent.loop.event' }]);
    } finally {
      bus.dispose();
    }
  });
});

describe('onLoopTurnStarted lifecycle', () => {
  function setup() {
    const sessionBus = new EventBusService();
    const ix = new TestInstantiationService();
    const scopeContext = makeAgentScopeContext({ agentId: 'main', agentScope: 'test' });
    const agent = scopeContext.agentContext;
    sessionBus.activateAgent(agent);
    ix.stub(ISessionEventBus, sessionBus);
    ix.stub(IAgentScopeContext, scopeContext);
    const bus = ix.createInstance(AgentEventBusView);
    ix.stub(IEventBus, bus);
    registerTestEventDispatcher(ix);
    const history: UserMessage[] = [];
    ix.stub(IAgentLoopService, { snapshot: () => ({ queue: [] }), messages: () => history } as unknown as IAgentLoopService);
    const starts: TurnStart[] = [];
    let currentTurn: LoopTurn | undefined;
    const subscription = onLoopTurnStarted(bus, (view) => {
      starts.push(turnStartFromFacts(view));
    });
    const emit = (event: LoopEmitted, message?: UserMessage): void => {
      const facts = stubTurnFacts(event, message ?? (event.type === 'turn.resumed' ? history.findLast((m) => m.role === 'user') : undefined));
      if (facts !== undefined) currentTurn = facts;
      else if (currentTurn !== undefined && 'turnId' in event && event.turnId === currentTurn.id) {
        if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')) {
          currentTurn = {
            ...currentTurn,
            gatePassed: true,
            ...(event.message.role !== 'user' ? {} : {
              message: event.message,
              headPromptId: event.message.attributes?.promptId ?? currentTurn.headPromptId,
              origin: event.message.attributes?.origin ?? currentTurn.origin,
            }),
          };
        } else if (event.type === 'step.started') {
          currentTurn = { ...currentTurn, gatePassed: true, step: event.step };
        }
      }
      bus.publish(new AgentLoopEvent({ agentId: 'main', event, ...(currentTurn === undefined ? {} : { turn: currentTurn }) }), agent);
    };
    return { ix, bus, agent, history, starts, subscription, emit };
  }

  it('starts a normal turn on message.appended(normal), deduplicates later steps, and resolves origin from attributes', () => {
    const { ix, starts, emit } = setup();
    try {
      const message = createUserMessage([
        userPromptSubmitHookPart('hook grant'),
        { type: 'text', text: 'Do the work' },
      ], { promptId: 'p1', origin: { kind: 'user' } });
      emit({ type: 'prompt.submitted', message });
      emit({ type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p1'] }, message);
      expect(starts).toEqual([]);
      emit({ type: 'message.appended', turnId: 0, source: 'normal', promptId: 'p1', message });
      emit({ type: 'step.started', turnId: 0, step: 1, stepId: 's1' });
      emit({ type: 'step.started', turnId: 0, step: 2, stepId: 's2' });
      emit({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      expect(starts).toEqual([{ turnId: 0, promptId: 'p1', origin: { kind: 'user' }, prompt: 'Do the work' }]);
    } finally {
      ix.dispose();
    }
  });

  it('does not fire twice when normal append is followed by multiple steps', () => {
    const { ix, starts, emit } = setup();
    try {
      const entry = createUserMessage('do it', { promptId: 'p-stop' });
      emit({ type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p-stop'] }, entry);
      emit({ type: 'message.appended', turnId: 0, source: 'normal', promptId: 'p-stop', message: entry });
      emit({ type: 'step.started', turnId: 0, step: 1, stepId: 's1' });
      emit({ type: 'step.started', turnId: 0, step: 2, stepId: 's2' });
      emit({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
      expect(starts).toEqual([{ turnId: 0, promptId: 'p-stop', origin: { kind: 'user' }, prompt: 'do it' }]);
    } finally {
      ix.dispose();
    }
  });

  it('derives completed TurnResult.stopReason from step.ended done causes', () => {
    const runtime = new AgentTurnRuntime({
      agentId: 'main',
      isGatePassed: () => true,
      recordStreamPart: () => {},
      warn: () => {},
    });
    const entry = createUserMessage('do it', { promptId: 'p-stop' });
    runtime.observe({ type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p-stop'] });
    runtime.observe({ type: 'message.appended', turnId: 0, source: 'normal', promptId: 'p-stop', message: entry });
    runtime.observe({ type: 'step.started', turnId: 0, step: 1, stepId: 's1' });
    runtime.observe({
      type: 'step.ended',
      turnId: 0,
      step: 1,
      outcome: { type: 'done', cause: { by: 'tool', reason: 'stop_turn', message: 'subagent finished early' } },
    });
    const transition = runtime.observe({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
    expect(transition?.kind === 'settled' && transition.result).toMatchObject({
      type: 'completed',
      stopReason: 'subagent finished early',
    });
  });

  it('starts promptOnly and resumed turns immediately and never fires for gate-blocked turns', () => {
    const { ix, history, starts, emit } = setup();
    try {
      const note = createUserMessage([{ type: 'text', text: 'background done' }], {
        promptId: 'n1',
        origin: { kind: 'task', taskId: 't1', status: 'completed' } as PromptOrigin,
      });
      emit({ type: 'prompt.notified', message: note });
      emit({ type: 'turn.started', turnId: 0, trigger: 'notify', promptOnly: true, promptIds: ['n1'] }, note);
      emit({ type: 'message.appended', turnId: 0, source: 'notify', promptId: 'n1', message: note });
      emit({ type: 'turn.ended', turnId: 0, outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } } });

      emit({ type: 'turn.started', turnId: 1, trigger: 'normal', promptIds: ['blocked-p'] });
      emit({
        type: 'turn.ended',
        turnId: 1,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'denied' } },
      });
      expect(starts).toHaveLength(1);

      const resumed = createUserMessage('resumed prompt', { promptId: 'r1', origin: { kind: 'system_trigger', name: 'stop_hook' } as PromptOrigin });
      history.push(resumed);
      emit({ type: 'turn.resumed', turnId: 2, step: 2, trigger: 'normal', promptIds: [] });
      emit({ type: 'step.started', turnId: 2, step: 2, stepId: 's2' });
      emit({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' } });

      expect(starts).toEqual([
        { turnId: 0, promptId: 'n1', origin: { kind: 'task', taskId: 't1', status: 'completed' }, prompt: 'background done' },
        { turnId: 2, promptId: 'r1', origin: { kind: 'system_trigger', name: 'stop_hook' }, prompt: 'resumed prompt' },
      ]);
    } finally {
      ix.dispose();
    }
  });

  it('starts continue turns at step.started with default user origin and supports turnId reuse after silent cancel', () => {
    const { ix, starts, emit } = setup();
    try {
      emit({ type: 'prompt.submitted', message: createUserMessage('first', { promptId: 'p-cancel' }) });
      emit({ type: 'prompt.canceled', promptId: 'p-cancel', canceled: true });

      emit({ type: 'turn.started', turnId: 3, trigger: 'continue', promptIds: [] });
      emit({ type: 'step.started', turnId: 3, step: 1, stepId: 's1' });
      emit({ type: 'turn.ended', turnId: 3, outcome: { type: 'done' } });

      const reused = createUserMessage('reused id', { promptId: 'p-reuse' });
      emit({ type: 'prompt.submitted', message: reused });
      emit({ type: 'turn.started', turnId: 3, trigger: 'normal', promptIds: ['p-reuse'] }, reused);
      emit({ type: 'message.appended', turnId: 3, source: 'normal', promptId: 'p-reuse', message: reused });
      emit({ type: 'step.started', turnId: 3, step: 1, stepId: 's-reuse' });

      expect(starts).toEqual([
        { turnId: 3, origin: { kind: 'user' } },
        { turnId: 3, promptId: 'p-reuse', origin: { kind: 'user' }, prompt: 'reused id' },
      ]);
    } finally {
      ix.dispose();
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
    let lastEmittedUserMessage: UserMessage | undefined;
    const views = new Map<number, LoopTurn>();
    const subscription = subscribeLegacyTurnEvents(bus, {
      agentId: 'main',
      ...options,
      onEvent: (event) => events.push(event),
    });
    const emit = (event: LoopEmitted, time = 100, turnOverride?: LoopTurn): void => {
      if (turnOverride !== undefined && 'turnId' in event) {
        views.set(event.turnId, turnOverride);
      } else if (event.type === 'turn.started' || event.type === 'turn.resumed') {
        const message = event.trigger === 'continue' ? undefined : event.type === 'turn.resumed' ? fallbackResumedMessage : lastEmittedUserMessage;
        const facts = stubTurnFacts(event, message);
        if (facts !== undefined) views.set(event.turnId, facts);
      }
      if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify') && event.message.role === 'user') {
        lastEmittedUserMessage = event.message;
      }
      const turn = turnOverride ?? ('turnId' in event ? views.get(event.turnId) : undefined);
      bus.publish(new AgentLoopEvent({ agentId: 'main', event, ...(turn === undefined ? {} : { turn }) }, time), agent);
    };
    let fallbackResumedMessage: UserMessage | undefined;
    return {
      bus,
      events,
      emit,
      setResumedMessage: (message: UserMessage) => { fallbackResumedMessage = message; },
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
      projector.setResumedMessage(fallback);
      projector.emit({ type: 'turn.resumed', trigger: 'normal', promptIds: [], turnId: 4, step: 2 });
      projector.emit({ type: 'step.started', turnId: 4, step: 2, stepId: 's4-2' });
      projector.emit({ type: 'turn.ended', turnId: 4, outcome: { type: 'done' } });

      projector.emit({ type: 'message.appended', turnId: 5, source: 'normal', promptId: 'queued-id', message: queued });
      projector.emit({ type: 'turn.started', promptIds: ['queued-id'], turnId: 5, trigger: 'normal', promptOnly: true });
      projector.emit({ type: 'message.appended', turnId: 5, source: 'notify', promptId: 'queued-id', message: queued });
      projector.emit({ type: 'turn.ended', turnId: 5, outcome: { type: 'done' } });

      projector.emit({ type: 'turn.started', promptIds: [], turnId: 6, trigger: 'continue' });
      projector.emit({ type: 'step.started', turnId: 6, step: 1, stepId: 's6-1' });
      projector.emit({ type: 'turn.ended', turnId: 6, outcome: { type: 'done' } });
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
      origin: { kind: 'user' },
    });
    expect(projector.events[7]).not.toHaveProperty('promptId');
    expect(projector.events[7]).not.toHaveProperty('prompt');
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
      projector.emit({ type: 'turn.ended', turnId: 9, outcome: { type: 'done' } });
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
        attempt: 1,
      });
      projector.emit({
        type: 'llm.delta.part',
        turnId: 3,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'recovered' },
      });
      projector.emit({ type: 'turn.ended', turnId: 3, outcome: { type: 'done' } });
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
          output: 'ok',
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
        finishReason: 'tool_calls',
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
      const note = createUserMessage('background done', { promptId: 'np1' });
      projector.emit({ type: 'message.appended', turnId: 0, source: 'notify', promptId: 'np1', message: note });
      projector.emit({
        type: 'turn.started',
        promptIds: ['np1'],
        turnId: 0,
        trigger: 'notify',
        promptOnly: true,
      });
      projector.emit({
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
        durationMs: 0,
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

  it('suppresses replyModel on cancelled turn.ended projections', () => {
    const projector = setupProjector({
      turnSummary: () => ({
        replyModel: { provider: 'openai', model: 'mock-model' },
        modelSteps: [{ step: 1, role: 'step', model: 'mock-model', provider: 'openai', isKfc: false }],
      }),
    });
    try {
      projector.emit({
        type: 'turn.started',
        promptIds: ['p1'],
        turnId: 2,
        trigger: 'normal',
      });
      projector.emit({
        type: 'step.started',
        turnId: 2,
        step: 1,
        stepId: 's2-1',
      });
      projector.emit({
        type: 'turn.ended',
        turnId: 2,
        outcome: { type: 'aborted', reason: 'user_cancelled' },
      });
    } finally {
      projector.dispose();
    }

    expect(projector.events.filter((event) => event.type === 'turn.ended')).toEqual([
      expect.objectContaining({
        type: 'turn.ended',
        turnId: 2,
        reason: 'cancelled',
        replyModel: undefined,
      }),
    ]);
  });

  it('clears replyModel on aborted turns in SessionRequestAttributionService', () => {
    const attribution = new SessionRequestAttributionService();
    try {
      attribution.noteModel('main', 1, 1, { model: 'm1', provider: 'openai', isKfc: false });
      attribution.observe('main', { type: 'turn.started', turnId: 1, trigger: 'normal', promptIds: ['p1'] });
      attribution.observe('main', { type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
      attribution.observe('main', { type: 'llm.delta.request_id', turnId: 1, step: 1, requestId: 'req-1' });
      attribution.observe('main', {
        type: 'message.appended',
        turnId: 1,
        step: 1,
        source: 'llm',
        message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }], toolCalls: [], attributes: { model: { provider: 'openai', model: 'm1' } } },
      });
      attribution.observe('main', { type: 'turn.ended', turnId: 1, outcome: { type: 'aborted', reason: 'user_cancelled' } });
      expect(attribution.turnSummary('main', 1)?.replyModel).toBeUndefined();
    } finally {
      attribution.dispose();
    }
  });

  it('emits turn.prompt, turn.started, and turn.ended when a gated continue turn ends before step.started, and strips origin on startBlocked turns', () => {
    const gatedContinueTurn = (id: number): LoopTurn => ({
      id,
      kind: 'continue',
      trigger: 'continue',
      step: 0,
      bypassMaxSteps: false,
      promptOnly: false,
      pending: [],
      starting: false,
      startBlocked: false,
      gatePassed: true,
      promptIds: [],
    });

    const projector = setupProjector();
    try {
      projector.emit({ type: 'turn.started', turnId: 10, trigger: 'continue', promptIds: [] }, 100, gatedContinueTurn(10));
      projector.emit(
        { type: 'turn.ended', turnId: 10, outcome: { type: 'aborted', reason: 'user_cancelled' } },
        110,
        gatedContinueTurn(10),
      );
      expect(projector.events.map((event) => event.type)).toEqual(['turn.prompt', 'turn.started', 'turn.ended']);

      const notifyStarting: LoopTurn = {
        id: 11,
        kind: 'prompt',
        trigger: 'notify',
        step: 0,
        bypassMaxSteps: false,
        promptOnly: false,
        pending: [],
        starting: true,
        startBlocked: false,
        gatePassed: false,
        promptIds: ['task-note-1'],
        headPromptId: 'task-note-1',
        origin: { kind: 'task' },
      };
      const notifyBlocked: LoopTurn = {
        ...notifyStarting,
        starting: false,
        startBlocked: true,
        promptIds: [],
        headPromptId: undefined,
      };
      projector.emit({ type: 'turn.started', turnId: 11, trigger: 'notify', promptIds: ['task-note-1'] }, 200, notifyStarting);
      projector.emit(
        {
          type: 'turn.ended',
          turnId: 11,
          outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'wait' } },
        },
        210,
        notifyBlocked,
      );
      const started11 = projector.events.find((event) => event.type === 'turn.started' && event.turnId === 11);
      expect(started11).toBeDefined();
      expect(started11).toMatchObject({ origin: { kind: 'user' } });
      expect(started11).not.toHaveProperty('promptId');
    } finally {
      projector.dispose();
    }
  });
});
