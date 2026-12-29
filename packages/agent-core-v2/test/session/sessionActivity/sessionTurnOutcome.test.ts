import { finishWith, held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';


import { abortError } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import { lastRecordedTurnEnd } from '#/agent/loop/outcome';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import type { WireRecord } from '#/wire/record';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';
import { waitForPrompt } from '../../agent/loop/stubs';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('SessionActivityView and SessionOutcomeMirror (testkit engine)', () => {
  test(
    'tracks live activity and mirrors terminal outcomes across completion, cancel, abort, gate-block, failure, steer, and promptOnly',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const activity = agent.get(ISessionActivityView);
      const metadata = agent.get(ISessionMetadata);
      const loop = agent.get(IAgentLoopService);
      const mirrored = async () => {
        await drainSessionMetadataWrites();
        return (await metadata.read()).lastTurnReason;
      };

      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: undefined });
      await expect(mirrored()).resolves.toBeUndefined();

      model.script(say('First answer.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'complete' }] });
      await agent.untilTurnEnd();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
      await expect(mirrored()).resolves.toBe('completed');

      model.script(held('user-cancel', say('Streaming until cancelled.'), 1));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'cancel me' }] });
      await model.hold('user-cancel').reached();
      expect(activity.state()).toMatchObject({ busy: true, mainTurnActive: true, lastTurnReason: undefined });
      await expect(mirrored()).resolves.toBeUndefined();
      expect(loop.cancel()).toBe(true);
      await agent.untilTurnEnd();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'cancelled' });
      await expect(mirrored()).resolves.toBe('cancelled');

      model.script(held('parent-abort', say('Streaming until parent aborts.'), 1));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'abort me' }] });
      await model.hold('parent-abort').reached();
      expect(activity.state()).toMatchObject({ busy: true, mainTurnActive: true, lastTurnReason: undefined });
      expect(loop.cancel(undefined, abortError('parent aborted'))).toBe(true);
      await agent.untilTurnEnd();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'cancelled' });
      await expect(mirrored()).resolves.toBeUndefined();

      const gate = loop.addLoopHook({
        id: 'test-gate-block',
        point: 'turn.starting',
        hook: () => ({ type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } }),
      });
      try {
        loop.submit({ role: 'user', content: [{ type: 'text', text: 'blocked by gate' }], attributes: { promptId: 'blocked-prompt', origin: { kind: 'user' } } });
        await expect(waitForPrompt(loop, 'blocked-prompt', 'settled')).resolves.toMatchObject({ state: 'blocked' });
      } finally {
        gate.dispose();
      }
      await agent.untilTurnEnd();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'cancelled' });
      await expect(mirrored()).resolves.toBeUndefined();

      model.script(finishWith('filtered', say('blocked content')));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'filtered' }] });
      await agent.untilTurnEnd();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'failed' });
      await expect(mirrored()).resolves.toBe('failed');

      model.script(held('steer-hold', say('Streaming before steer.'), 1), say('Answer after steer.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'steer target' }] });
      await model.hold('steer-hold').reached();
      const steered = loop.sendNow({ role: 'user', content: [{ type: 'text', text: 'steer follow-up' }] });
      await expect(waitForPrompt(loop, steered.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
      await loop.settled();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
      await expect(mirrored()).resolves.toBe('completed');

      const notification = loop.notify({
        role: 'user',
        content: [{ type: 'text', text: 'prompt-only note' }],
        attributes: { promptOnly: true },
      });
      await expect(waitForPrompt(loop, notification.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
      await loop.settled();
      expect(activity.state()).toMatchObject({ busy: false, mainTurnActive: false, lastTurnReason: 'completed' });
      await expect(mirrored()).resolves.toBe('completed');
      expect(model.requests('main')).toHaveLength(6);

      await agent.expectResumeMatches();
    },
  );
});

describe('lastRecordedTurnEnd', () => {
  const doneTurn = (turnId: number): WireRecord[] => [
    { type: 'turn.prompt', agentId: 'main', turnId, promptId: `p${turnId}`, input: [{ type: 'text', text: 'hi' }], origin: { kind: 'user' }, trigger: 'normal' },
    { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', turnId: String(turnId), step: 1 } },
    { type: 'turn.ended', agentId: 'main', turnId, reason: 'completed' },
  ];

  base('tracks only the latest settled turn across crashes, start-blocks, and undo', () => {
    expect(lastRecordedTurnEnd(doneTurn(0))).toEqual({ turnId: 0, reason: 'completed' });

    const killedTail = [...doneTurn(0), ...doneTurn(1).slice(0, 2)];
    expect(lastRecordedTurnEnd(killedTail)).toBeUndefined();

    const promptOnlyTail = [...doneTurn(0), doneTurn(1)[0]!];
    expect(lastRecordedTurnEnd(promptOnlyTail)).toEqual({ turnId: 0, reason: 'completed' });
    expect(lastRecordedTurnEnd([...promptOnlyTail, { type: 'context.undo', agentId: 'main', count: 1 }])).toEqual({ turnId: 0, reason: 'completed' });

    const undoneSettled = [...doneTurn(0), ...doneTurn(1), { type: 'context.undo', agentId: 'main', count: 1 }];
    expect(lastRecordedTurnEnd(undoneSettled)).toBeUndefined();

    const startBlocked = [...doneTurn(0), { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'blocked', promptIds: ['p1'] }];
    expect(lastRecordedTurnEnd(startBlocked)).toEqual({ turnId: 0, reason: 'completed' });
    expect(lastRecordedTurnEnd([])).toBeUndefined();
  });
});
