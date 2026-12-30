import { deferred } from '@moonshot-ai/testkit/fixtures';
import { predictionLane, say, suggest } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { ISessionPromptPredictionService } from '#/features/promptPrediction/promptPrediction';
import { ISessionEventBus } from '#/app/event/eventBus';
import { TowerInboxSent } from '#/features/tower/towerOps';
import { TOWER_INBOX_WAKE_VARIANT } from '#/features/tower/towerService';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { IFlagService } from '#/app/flag/flag';
import { stubFlag } from '../../app/flag/stubs';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { appService, permissionModeServices, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const anchorTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
    { initialConfig: { promptPrediction: { enabled: true } } },
  ),
);

describe('stage 2 downstream commitment anchors', () => {
  anchorTest(
    'keeps busy with mainTurnActive false during turn.starting and preserves lastTurnReason on startup ESC',
    async ({ agent: ctx, model }) => {
      predictionLane(model).unscripted({ reply: suggest('follow up') });
      const loop = ctx.get(IAgentLoopService);
      const activity = ctx.get(ISessionActivityView);

      model.script(say('First answer.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'First turn' }] });
      await ctx.untilTurnEnd();
      await loop.settled();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });

      const entered = deferred();
      const release = deferred();
      const hook = loop.addLoopHook({
        id: 'hold-starting-for-esc',
        point: 'turn.starting',
        hook: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      try {
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Abort inside turn.starting' }] });
        await entered.promise;

        expect(activity.state()).toMatchObject({ busy: true, mainTurnActive: false, lastTurnReason: 'completed' });

        loop.cancel();
        release.resolve();
        await ended;
        await loop.settled();

        expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
        expect(model.requests('main')).toHaveLength(1);
      } finally {
        release.resolve();
        hook.dispose();
      }
    },
  );

  anchorTest(
    'keeps Swarm active across startup ESC and turn.starting hook block and exits only after a committed turn',
    async ({ agent: ctx, model }) => {
      predictionLane(model).unscripted({ reply: suggest('follow up') });
      const loop = ctx.get(IAgentLoopService);
      const swarm = ctx.get(IAgentSwarmService);
      swarm.enter('task');
      expect(swarm.isActive).toBe(true);

      const entered = deferred();
      const release = deferred();
      const holdHook = loop.addLoopHook({
        id: 'hold-starting-swarm',
        point: 'turn.starting',
        hook: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      try {
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Startup ESC in swarm' }] });
        await entered.promise;
        loop.cancel();
        release.resolve();
        await ended;
        await loop.settled();
        expect(swarm.isActive).toBe(true);
      } finally {
        release.resolve();
        holdHook.dispose();
      }

      const blockHook = loop.addLoopHook({
        id: 'block-starting-swarm',
        point: 'turn.starting',
        hook: () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }),
      });
      try {
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Blocked in swarm' }] });
        await ended;
        await loop.settled();
        expect(swarm.isActive).toBe(true);
      } finally {
        blockHook.dispose();
      }

      model.script(say('Committed answer.'));
      const committedEnd = ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Committed in swarm' }] });
      await committedEnd;
      await loop.settled();
      expect(swarm.isActive).toBe(false);
    },
  );

  anchorTest(
    'aborts an in-flight prompt prediction as soon as turn.starting fires during a slow hook',
    async ({ agent: ctx, model }) => {
      const loop = ctx.get(IAgentLoopService);
      const prediction = ctx.get(ISessionPromptPredictionService);

      model.script(say('Initial answer.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Initial turn' }] });
      await ctx.untilTurnEnd();
      await loop.settled();

      const predictionEntered = deferred();
      const predictionRelease = deferred();
      const lane = predictionLane(model).unscripted({ reply: suggest('follow up') });
      lane.script(async () => {
        predictionEntered.resolve();
        await predictionRelease.promise;
        return suggest('predicted next prompt');
      });

      const inFlight = prediction.predict({ predictionId: 'before-next-turn' });
      await predictionEntered.promise;

      const startingEntered = deferred();
      const startingRelease = deferred();
      const hook = loop.addLoopHook({
        id: 'hold-starting-prediction',
        point: 'turn.starting',
        hook: async () => {
          startingEntered.resolve();
          await startingRelease.promise;
        },
      });
      try {
        model.script(say('Next answer.'));
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next turn' }] });
        await startingEntered.promise;

        await expect(inFlight).resolves.toBeNull();
        await expect(prediction.predict({ predictionId: 'during-turn-starting' })).resolves.toBeNull();
        expect(lane.requests()).toHaveLength(1);

        startingRelease.resolve();
        await ended;
        await loop.settled();
      } finally {
        predictionRelease.resolve();
        startingRelease.resolve();
        hook.dispose();
      }
    },
  );

  anchorTest(
    'does not increment consecutiveAutoWakes when a Tower inbox wake turn is cancelled during turn.starting',
    async ({ agent: ctx }) => {
      const loop = ctx.get(IAgentLoopService);
      const tower = ctx.get(IAgentTowerService);
      await tower.enter();
      await ctx.restorePersisted();

      const entered = deferred();
      const release = deferred();
      const hook = loop.addLoopHook({
        id: 'hold-starting-wake',
        point: 'turn.starting',
        hook: async (event) => {
          const isWake = event.pending.some((item) => {
            const origin = item.message.attributes?.origin;
            if (origin?.kind !== 'injection') return false;
            return (origin as { readonly kind: 'injection'; readonly variant?: string }).variant === TOWER_INBOX_WAKE_VARIANT;
          });
          if (!isWake) return;
          entered.resolve();
          await release.promise;
        },
      });
      try {
        ctx.get(ISessionEventBus).publish(new TowerInboxSent({
          from: 'w1',
          to: 'tower',
          subject: 'wake then abort',
          messageId: 'msg-wake-abort',
          file: '.tower/comms/inbox/wake-abort.md',
        }));
        await entered.promise;
        expect(tower.autoWakeState().consecutive).toBe(0);

        loop.cancel();
        release.resolve();
        await loop.settled();

        expect(tower.autoWakeState().consecutive).toBe(0);
      } finally {
        release.resolve();
        hook.dispose();
      }
    },
  );
});
