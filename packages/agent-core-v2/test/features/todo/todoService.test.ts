import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TurnOutcome } from '@moonshot-ai/core/loop/index';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IEventBus } from '#/app/event/eventBus';
import type { TodoTurnEndedEvent } from '#/app/telemetry/events';
import { IAgentTodoService } from '#/features/todo/todoService';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { createTestAgent, type TestAgentContext } from '../../harness';

describe('AgentTodoService telemetry', () => {
  let ctx: TestAgentContext;
  let records: TelemetryRecord[];

  beforeEach(async () => {
    records = [];
    ctx = createTestAgent({ telemetry: recordingTelemetry(records) });
    await ctx.restorePersisted();
    await ctx.get(IAgentTodoService).replace([{ title: 'task', status: 'in_progress' }]);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it.each<[TurnOutcome, TodoTurnEndedEvent['reason']]>([
    [{ type: 'done' }, 'completed'],
    [{ type: 'aborted' }, 'cancelled'],
    [{ type: 'failed', error: new Error('boom') }, 'failed'],
    [{ type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'hook_failed' } }, 'blocked'],
  ])('maps core outcome %j to todo_turn_ended reason %s', (outcome, expected) => {
    const bus = ctx.get(IEventBus);
    bus.publish(new AgentLoopEvent({
      agentId: 'main',
      event: { type: 'turn.started', turnId: 1, trigger: 'notify', promptOnly: true, promptIds: [] },
    }));
    bus.publish(new AgentLoopEvent({
      agentId: 'main',
      event: {
        type: 'message.appended',
        turnId: 1,
        source: 'notify',
        message: { role: 'user', content: [{ type: 'text', text: 'note' }] },
      },
    }));
    bus.publish(new AgentLoopEvent({
      agentId: 'main',
      event: { type: 'turn.ended', turnId: 1, outcome },
    }));

    expect(records.filter((record) => record.event === 'todo_turn_ended')).toEqual([
      {
        event: 'todo_turn_ended',
        properties: expect.objectContaining({
          turn_id: 1,
          reason: expected,
          item_count: 1,
          open_count: 1,
        }),
      },
    ]);
  });
});
