import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { isLoopEvent, LOOP_EMITTED_TYPES } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { AgentTurnRuntime } from '#/agent/loop/turnRuntime';

import { stubAgentContext } from '../agentContext/stubs';


describe('flat LoopEmitted on IEventBus', () => {
  it('recognizes all flat loop events via LOOP_EMITTED_TYPES and isLoopEvent', () => {
    expect(LOOP_EMITTED_TYPES.has('turn.started')).toBe(true);
    expect(LOOP_EMITTED_TYPES.has('step.started')).toBe(true);
    expect(isLoopEvent({ type: 'step.started', agentId: 'main', time: 1, turnId: 0, step: 1, stepId: 's1' })).toBe(true);
    expect(isLoopEvent({ type: 'step.started', time: 1 })).toBe(false);
    expect(isLoopEvent({ type: 'tool.result', agentId: 'main', time: 1 })).toBe(false);
  });

  it('subscribes by core event type with the narrowed flat payload until disposed', () => {
    const bus = new EventBusService();
    const agent = stubAgentContext('main');
    bus.activateAgent(agent);
    try {
      const seen: Array<{ stepId: string; agentId: string; type: string }> = [];
      const subscription = bus.subscribe('step.started', (event) => {
        seen.push({ stepId: event.stepId, agentId: event.agentId, type: event.type });
      });

      bus.publish({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal', agentId: 'main', time: 1 }, agent);
      bus.publish({ type: 'step.started', turnId: 0, step: 1, stepId: 'step-a', agentId: 'main', time: 2 }, agent);
      subscription.dispose();
      bus.publish({ type: 'step.started', turnId: 0, step: 2, stepId: 'step-b', agentId: 'main', time: 3 }, agent);

      expect(seen).toEqual([{ stepId: 'step-a', agentId: 'main', type: 'step.started' }]);
    } finally {
      bus.dispose();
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

