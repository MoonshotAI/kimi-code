import { deferred } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  fullCompactionActiveTurnIdKey,
  fullCompactionLastCompactedTokenCountKey,
} from '#/features/compaction/fullCompactionService';
import { ISessionPromptPredictionService } from '#/features/promptPrediction/promptPrediction';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { permissionModeServices, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const activityTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    { initialConfig: { loopControl: { compactionTriggerRatio: 0.5 } } },
  ),
);

describe('step.starting domain observers', () => {
  activityTest(
    'keeps session busy with mainTurnActive false before step.started and gates prediction during held step.starting',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        modelCapabilities: { maxContextSize: 1_000_000 },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 950_000);

      model.lane('compaction').script(say('Auto compacted summary.'));
      model.script(say('First turn answer.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'First turn' }] });
      await ctx.untilTurnEnd();

      const loop = ctx.get(IAgentLoopService);
      await loop.settled();
      const states = ctx.get(IAgentStateService);
      const activity = ctx.get(ISessionActivityView);
      const prediction = ctx.get(ISessionPromptPredictionService);
      const floorAfterFirstTurn = states.get(fullCompactionLastCompactedTokenCountKey);
      expect(floorAfterFirstTurn).toEqual(expect.any(Number));
      expect(states.get(fullCompactionActiveTurnIdKey)).toBeUndefined();
      expect(loop.rawHistory().some((message) => message.role === 'user' && JSON.stringify(message.content).includes('Auto compacted summary.'))).toBe(true);

      const entered = deferred();
      const release = deferred();
      const hook = loop.addLoopHook({
        id: 'lineb-hold-step-starting',
        point: 'step.starting',
        hook: async (event) => {
          if (event.turnId !== 1) return;
          entered.resolve();
          await release.promise;
        },
      });
      try {
        model.script(say('Second turn answer.'));
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Second turn' }] });
        await entered.promise;

        expect(activity.state()).toMatchObject({ busy: true, mainTurnActive: false, pendingInteraction: 'none' });
        expect(await prediction.predict({ predictionId: 'during-step-starting' })).toBeNull();
        expect(states.get(fullCompactionLastCompactedTokenCountKey)).toBeNull();
        expect(loop.snapshot().state).toBe('running');

        release.resolve();
        await ended;
        await loop.settled();

        expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
        expect(states.get(fullCompactionActiveTurnIdKey)).toBeUndefined();
        const secondRequest = model.requests('main').at(-1)!;
        expect(secondRequest.view.messages.some((message) => message.text.includes('Auto compacted summary.'))).toBe(true);
        expect(secondRequest.view.messages.at(-1)?.text).toContain('Second turn');
      } finally {
        release.resolve();
        hook.dispose();
      }
    },
  );

  activityTest(
    'keeps first-turn session busy and prediction gated while step.starting is held',
    async ({ agent: ctx, model }) => {
      const loop = ctx.get(IAgentLoopService);
      const activity = ctx.get(ISessionActivityView);
      const prediction = ctx.get(ISessionPromptPredictionService);
      const entered = deferred();
      const release = deferred();
      const hook = loop.addLoopHook({
        id: 'lineb-hold-turn-zero',
        point: 'step.starting',
        hook: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      try {
        model.script(say('Turn zero answer.'));
        const ended = ctx.untilTurnEnd();
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn zero' }] });
        await entered.promise;

        expect(activity.state()).toMatchObject({ busy: true, mainTurnActive: false, pendingInteraction: 'none' });
        expect(await prediction.predict({ predictionId: 'during-turn-zero-step-starting' })).toBeNull();
        expect(loop.rawHistory().some((message) => message.role === 'user')).toBe(true);
        expect(loop.rawHistory().some((message) => message.role === 'assistant')).toBe(false);

        release.resolve();
        await ended;
        await loop.settled();
        expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
      } finally {
        release.resolve();
        hook.dispose();
      }
    },
  );
});
