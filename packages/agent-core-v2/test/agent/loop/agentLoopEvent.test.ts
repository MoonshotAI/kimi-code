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

