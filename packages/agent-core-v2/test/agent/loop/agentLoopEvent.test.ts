import { describe, expect, it } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { EventBusService } from '#/app/event/eventBusService';
import { AgentLoopEvent, onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { AgentTurnRuntime } from '#/agent/loop/turnRuntime';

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

