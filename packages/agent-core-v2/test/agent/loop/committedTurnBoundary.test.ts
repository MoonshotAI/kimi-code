import { call, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { PromptCompleted, PromptSubmitted } from '#/agent/prompt/promptEvents';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
} from '#/human/interaction/interaction';
import { interactions } from '#/human/interaction/facade';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { WireRecord } from '#/wire/record';

import {
  InMemoryWireRecordPersistence,
  swarmServices,
  testkitAgentFixtures,
  wireRecordPersistenceServices,
  type TestkitAgentFixtures,
} from '../../harness';

function indexOfRecord(records: readonly WireRecord[], type: string, from = 0): number {
  return records.findIndex((record, index) => index >= from && record.type === type);
}

describe('committed turn.ended boundary subscribers (testkit engine)', () => {
  const persistence = new InMemoryWireRecordPersistence();
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures(wireRecordPersistenceServices(persistence), swarmServices(async () => [])),
  );

  test(
    'commits token counting, interaction cancellation, and swarm auto-exit between turn.ended and prompt.completed',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const loop = agent.get(IAgentLoopService);
      const swarm = agent.get(IAgentSwarmService);
      const sessionId = agent.get(ISessionContext).sessionId;
      swarm.enter('task');

      let interactionId = '';
      const enqueueOnFinalStep = loop.hooks.onDidFinishStep.register(
        'test-enqueue-interaction',
        async (ctx, next) => {
          if (interactionId === '') {
            interactionId = interactions.enqueue({
              kind: 'question',
              payload: { questions: [] },
              tags: {
                [INTERACTION_TAG_AGENT_ID]: 'main',
                [INTERACTION_TAG_SESSION_ID]: sessionId,
                turnId: ctx.turnId,
              },
            }).id;
          }
          await next();
        },
      );
      try {
        model.script(say('answer'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'run turn' }] });
        await loop.settled();
      } finally {
        enqueueOnFinalStep.dispose();
      }
      await agent.wire.flush();

      expect(interactions.findOne({ id: interactionId })).toMatchObject({
        resolved: true,
        response: { cancelled: true, reason: 'turn_ended' },
      });
      expect(swarm.isActive).toBe(false);

      const records = persistence.records;
      const turnEnded = indexOfRecord(records, 'turn.ended');
      const promptCompleted = indexOfRecord(records, 'prompt.completed');
      const tokenRecorded = indexOfRecord(records, 'token_counting.turn_recorded');
      const interactionResolved = indexOfRecord(records, 'interaction.resolved');
      const swarmExited = indexOfRecord(records, 'swarm_mode.exit');

      expect(turnEnded).toBeGreaterThanOrEqual(0);
      expect(promptCompleted).toBeGreaterThan(turnEnded);
      for (const derived of [tokenRecorded, interactionResolved, swarmExited]) {
        expect(derived).toBeGreaterThan(turnEnded);
        expect(derived).toBeLessThan(promptCompleted);
      }
      expect(records.slice(turnEnded, promptCompleted + 1).map((record) => record.type)).toEqual([
        'turn.ended',
        'interaction.resolved',
        'token_counting.turn_recorded',
        'swarm_mode.exit',
        'prompt.completed',
      ]);

      await agent.expectResumeMatches();
    },
  );
});

describe('goal continuation at the committed turn.ended boundary (testkit engine)', () => {
  const persistence = new InMemoryWireRecordPersistence();
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures(wireRecordPersistenceServices(persistence), swarmServices(async () => [])),
  );

  test(
    'submits the continuation synchronously during turn.ended commit before prompt.completed and orders turn.prompt after it',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const loop = agent.get(IAgentLoopService);
      const goals = agent.get(IAgentGoalService);
      const bus = agent.get(IEventBus);
      const busOrder: string[] = [];
      bus.subscribe(CoreLoopEvent, (envelope) => {
        if (envelope.event.type === 'turn.ended') {
          busOrder.push(`core:turn.ended:${String(envelope.event.turnId)}`);
        }
      });
      bus.subscribe(PromptSubmitted, (event) => {
        busOrder.push(`submitted:${event.promptId}:${event.origin.kind}`);
      });
      bus.subscribe(PromptCompleted, (event) => {
        busOrder.push(`completed:${event.promptId}`);
      });

      await goals.createGoal({ objective: 'finish two bounded slices' });
      model.script(
        say('first slice done'),
        call('UpdateGoal', { status: 'complete' }),
        say('goal complete'),
      );
      await agent.rpc.prompt({ promptId: 'starter', input: [{ type: 'text', text: 'start goal' }] });
      await loop.settled();
      await agent.wire.flush();

      const firstEndedIndex = busOrder.indexOf('core:turn.ended:0');
      const starterCompletedIndex = busOrder.indexOf('completed:starter');
      const secondEndedIndex = busOrder.indexOf('core:turn.ended:1');
      expect(busOrder[0]).toBe('submitted:starter:user');
      expect(firstEndedIndex).toBeGreaterThan(0);
      expect(busOrder[firstEndedIndex + 1]?.startsWith('submitted:')).toBe(true);
      expect(busOrder[firstEndedIndex + 1]?.endsWith(':system_trigger')).toBe(true);
      expect(starterCompletedIndex).toBe(firstEndedIndex + 2);
      expect(secondEndedIndex).toBeGreaterThan(starterCompletedIndex);
      expect(goals.getGoal().goal).toBeNull();

      const records = persistence.records;
      const firstEnded = indexOfRecord(records, 'turn.ended');
      const firstCompleted = indexOfRecord(records, 'prompt.completed');
      const secondPrompt = records.findIndex(
        (record) =>
          record.type === 'turn.prompt' &&
          (record as { origin?: { kind?: string; name?: string } }).origin?.name === 'goal_continuation',
      );
      const secondEnded = indexOfRecord(records, 'turn.ended', firstEnded + 1);
      const secondCompleted = indexOfRecord(records, 'prompt.completed', firstCompleted + 1);

      expect(firstCompleted).toBeGreaterThan(firstEnded);
      expect(indexOfRecord(records, 'token_counting.turn_recorded')).toBeGreaterThan(firstEnded);
      expect(indexOfRecord(records, 'token_counting.turn_recorded')).toBeLessThan(firstCompleted);
      expect(secondPrompt).toBeGreaterThan(firstCompleted);
      expect(secondEnded).toBeGreaterThan(secondPrompt);
      expect(secondCompleted).toBeGreaterThan(secondEnded);

      await agent.expectResumeMatches();
    },
  );
});

describe('gate-blocked prompt during an active goal (testkit engine)', () => {
  const persistence = new InMemoryWireRecordPersistence();
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures(wireRecordPersistenceServices(persistence), swarmServices(async () => [])),
  );

  test('leaves the goal active and writes no turn.ended when a prompt is gate-blocked', async ({ agent }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const goals = agent.get(IAgentGoalService);
    await goals.createGoal({ objective: 'stay active when blocked' });

    const gate = loop.hooks.onBeforeSubmitPrompt.register('test-gate-block', async (ctx, next) => {
      ctx.block = true;
      await next();
    });
    try {
      await loop.submit({ input: [{ type: 'text', text: 'blocked' }], promptId: 'blocked-goal-turn' });
      await expect(loop.promptHandle('blocked-goal-turn')!.completion).resolves.toMatchObject({
        state: 'blocked',
      });
    } finally {
      gate.dispose();
    }
    await agent.wire.flush();

    expect(goals.getGoal().goal?.status).toBe('active');
    expect(indexOfRecord(persistence.records, 'turn.ended')).toBe(-1);
    expect(indexOfRecord(persistence.records, 'token_counting.turn_recorded')).toBe(-1);
  });
});
