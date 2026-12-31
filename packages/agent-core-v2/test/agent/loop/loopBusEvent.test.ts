import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { LOOP_EMITTED_TYPES } from '@moonshot-ai/core/loop/index';
import { TestInstantiationService } from '#/_base/di/test';
import { isLoopEvent, type AgentLoopBusEvent } from '#/agent/loop/loopBusEvent';
import { AgentTurnRuntime } from '#/agent/loop/turnRuntime';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';

import { stubAgentContext } from '../agentContext/stubs';

describe('loopBusEvent', () => {
  it('identifies flat loop bus events across all emitted loop types and rejects non-loop types', () => {
    expect(LOOP_EMITTED_TYPES.length).toBeGreaterThan(0);
    for (const type of LOOP_EMITTED_TYPES) {
      expect(isLoopEvent({ type })).toBe(true);
    }
    expect(isLoopEvent({ type: 'agent.loop.event' })).toBe(false);
    expect(isLoopEvent({ type: 'turn.prompt' })).toBe(false);
    expect(isLoopEvent({ type: 'unknown.event' })).toBe(false);
  });

  it('subscribes by core event type with narrowed flat payload, agentId and time until disposed', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    try {
      const seen: Array<{ stepId: string; agentId: string; time: number; type: string }> = [];
      const subscription = bus.subscribe('step.started', (event) => {
        seen.push({ stepId: event.stepId, agentId: event.agentId, time: event.time, type: event.type });
      });

      bus.publish({
        type: 'turn.started',
        promptIds: [],
        turnId: 0,
        trigger: 'normal',
        agentId: 'main',
        time: 1000,
      }, agent);
      bus.publish({
        type: 'step.started',
        turnId: 0,
        step: 1,
        stepId: 'step-a',
        agentId: 'main',
        time: 1001,
      }, agent);
      subscription.dispose();
      bus.publish({
        type: 'step.started',
        turnId: 0,
        step: 2,
        stepId: 'step-b',
        agentId: 'main',
        time: 1002,
      }, agent);

      expect(seen).toEqual([{ stepId: 'step-a', agentId: 'main', time: 1001, type: 'step.started' }]);
    } finally {
      bus.dispose();
    }
  });

  it('rejects flat loop events without a matching active lifecycle context', () => {
    const bus = new EventBusService();
    const main = stubAgentContext('main');
    const child = stubAgentContext('child');
    const flatEvent: AgentLoopBusEvent = {
      type: 'step.started',
      turnId: 0,
      step: 1,
      stepId: 'step-a',
      agentId: 'main',
      time: 1000,
    };
    try {
      expect(() => bus.publish(flatEvent)).toThrow("Agent event 'step.started' has no active lifecycle context");
      expect(() => bus.publish(flatEvent, main)).toThrow("Agent event 'step.started' has no active lifecycle context");
      bus.activateAgent(child);
      expect(() => bus.publish(flatEvent, child)).toThrow("Agent event 'step.started' has no active lifecycle context");
      bus.activateAgent(main);
      expect(() => bus.publish(flatEvent, main)).not.toThrow();
    } finally {
      bus.dispose();
    }
  });

  it('isolates AgentEventBusView delivery by agentId and stops delivery after deactivation', () => {
    const sessionBus = new EventBusService();
    const main = stubAgentContext('main');
    const child = stubAgentContext('child');
    sessionBus.activateAgent(main);
    sessionBus.activateAgent(child);
    const ix = new TestInstantiationService();
    try {
      const seenMain: number[] = [];
      const seenChild: number[] = [];

      ix.stub(ISessionEventBus, sessionBus);
      ix.stub(IAgentScopeContext, { agentContext: main, agentId: 'main' } as unknown as IAgentScopeContext);
      const mainBus = ix.createInstance(AgentEventBusView);
      mainBus.subscribe('turn.started', (event) => seenMain.push(event.turnId));

      const childIx = new TestInstantiationService();
      try {
        childIx.stub(ISessionEventBus, sessionBus);
        childIx.stub(IAgentScopeContext, { agentContext: child, agentId: 'child' } as unknown as IAgentScopeContext);
        const childBus = childIx.createInstance(AgentEventBusView);
        childBus.subscribe('turn.started', (event) => seenChild.push(event.turnId));

        sessionBus.publish({ type: 'turn.started', promptIds: [], turnId: 1, trigger: 'normal', agentId: 'main', time: 1 }, main);
        sessionBus.publish({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'normal', agentId: 'child', time: 2 }, child);
        sessionBus.deactivateAgent(child);
        expect(() => sessionBus.publish({ type: 'turn.started', promptIds: [], turnId: 3, trigger: 'normal', agentId: 'child', time: 3 }, child))
          .toThrow("Agent event 'turn.started' has no active lifecycle context");
        sessionBus.publish({ type: 'turn.started', promptIds: [], turnId: 4, trigger: 'normal', agentId: 'main', time: 4 }, main);

        expect(seenMain).toEqual([1, 4]);
        expect(seenChild).toEqual([2]);
      } finally {
        childIx.dispose();
      }
    } finally {
      ix.dispose();
      sessionBus.dispose();
    }
  });
});

describe('AgentTurnRuntime', () => {
  it('derives completed TurnResult.stopReason from step.ended done causes', () => {
    const runtime = new AgentTurnRuntime({
      agentId: 'main',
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
    const transition = runtime.observe({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' }, promptIds: ['p-stop'] });
    expect(transition?.kind === 'settled' && transition.result).toMatchObject({
      type: 'completed',
      stopReason: 'subagent finished early',
    });
  });
});
