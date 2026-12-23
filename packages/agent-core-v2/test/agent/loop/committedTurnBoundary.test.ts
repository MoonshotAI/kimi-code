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
import { waitForPrompt } from './stubs';

function indexOfRecord(records: readonly WireRecord[], type: string, from = 0): number {
  return records.findIndex((record, index) => index >= from && record.type === type);
}

describe('committed turn.ended boundary subscribers (testkit engine)', () => {
  const persistence = new InMemoryWireRecordPersistence();
  const test = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures(wireRecordPersistenceServices(persistence), swarmServices(async () => [])),
  );

  test(
    'commits interaction cancellation and swarm auto-exit between turn.ended and prompt.completed',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const loop = agent.get(IAgentLoopService);
      const swarm = agent.get(IAgentSwarmService);
      const sessionId = agent.get(ISessionContext).sessionId;
      swarm.enter('task');

      let interactionId = '';
      const enqueueOnFinalStep = loop.addLoopHook({
        id: 'test-enqueue-interaction',
        point: 'step.stopping',
        blocking: false,
        hook: (ctx) => {
          if (interactionId !== '') return;
          interactionId = interactions.enqueue({
            kind: 'question',
            payload: { questions: [] },
            tags: {
              [INTERACTION_TAG_AGENT_ID]: 'main',
              [INTERACTION_TAG_SESSION_ID]: sessionId,
              turnId: ctx.turnId,
            },
          }).id;
        },
      });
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
      const interactionResolved = indexOfRecord(records, 'interaction.resolved');
      const swarmExited = indexOfRecord(records, 'swarm_mode.exit');

      expect(turnEnded).toBeGreaterThanOrEqual(0);
      expect(promptCompleted).toBeGreaterThan(turnEnded);
      expect(indexOfRecord(records, 'token_counting.turn_recorded')).toBe(-1);
      for (const derived of [interactionResolved, swarmExited]) {
        expect(derived).toBeGreaterThan(turnEnded);
        expect(derived).toBeLessThan(promptCompleted);
      }
      expect(records.slice(turnEnded, promptCompleted + 1).map((record) => record.type)).toEqual([
        'turn.ended',
        'interaction.resolved',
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
      expect(indexOfRecord(records, 'token_counting.turn_recorded')).toBe(-1);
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

  test('leaves the goal active and closes a gate-blocked turn with a blocked turn.ended that carries its prompt id but no prompt text', async ({ agent }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const goals = agent.get(IAgentGoalService);
    await goals.createGoal({ objective: 'stay active when blocked' });

    const gate = loop.addLoopHook({
      id: 'test-gate-block',
      point: 'turn.starting',
      hook: () => ({ type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } }),
    });
    try {
      loop.submit({ role: 'user', content: [{ type: 'text', text: 'blocked' }], attributes: { promptId: 'blocked-goal-turn', origin: { kind: 'user' } } });
      await expect(waitForPrompt(loop, 'blocked-goal-turn', 'settled')).resolves.toMatchObject({
        state: 'blocked',
      });
    } finally {
      gate.dispose();
    }
    await agent.wire.flush();

    expect(goals.getGoal().goal?.status).toBe('active');
    const endedIndex = indexOfRecord(persistence.records, 'turn.ended');
    expect(endedIndex).toBeGreaterThan(-1);
    expect(persistence.records[endedIndex]).toMatchObject({
      reason: 'blocked',
      error: { code: 'prompt.blocked' },
      continuation: 'none',
      promptIds: ['blocked-goal-turn'],
    });
    expect(indexOfRecord(persistence.records, 'prompt.completed')).toBeGreaterThan(endedIndex);
    expect(indexOfRecord(persistence.records, 'turn.prompt')).toBe(-1);
    expect(indexOfRecord(persistence.records, 'context.append_message')).toBe(-1);
    expect(indexOfRecord(persistence.records, 'token_counting.turn_recorded')).toBe(-1);
  });
});
