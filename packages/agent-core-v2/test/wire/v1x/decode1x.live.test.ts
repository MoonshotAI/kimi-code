import { bash, batch, held, say, updateGoal, withUsage } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { contextFromHistoryEntry } from '#/wire/v1x/messageCodec';
import type { TestAgentContext } from '../../harness';
import { openTestAgent, permissionModeServices, useTestkitModel } from '../../harness';

import { decode1xRecords } from '#/wire/v1x/decode1x';
import { assertPlainFrames, restoreFromRecords } from './live-helpers';

const model = useTestkitModel();
const active: TestAgentContext[] = [];

afterEach(async () => {
  await Promise.all(active.splice(0).map((ctx) => ctx.dispose()));
});

async function open(realPermission = false): Promise<TestAgentContext> {
  const ctx = realPermission
    ? await openTestAgent({ model: model() })
    : await openTestAgent(permissionModeServices('yolo'), { model: model() });
  ctx.skipResumeCheck('test explicitly asserts decode1x parity against resumeFromWire() cold history and next turnId');
  active.push(ctx);
  await ctx.restorePersisted();
  return ctx;
}

describe('decode1x live harness parity', () => {
  it('matches live history and cold restore after multi-step parallel tools and steer', async () => {
    const ctx = await open();
    model().script(
      withUsage({ input: 50, output: 10 }, batch(
        bash("printf 'alpha'", { id: 'call_alpha' }),
        bash("printf 'beta'", { id: 'call_beta' }),
      )),
      held('steer-gate', say(['first-chunk ', 'dropped-chunk']), 1),
      withUsage({ input: 80, output: 8 }, say('steered final answer')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run both tools' }] });
    await model().hold('steer-gate').reached();
    await ctx.rpc.steer({ input: [{ type: 'text', text: 'steer now' }] });
    await ctx.get(IAgentLoopService).settled();

    const persisted = await ctx.persistedWireRecords();
    assertPlainFrames(persisted);
    const decodedState = restoreFromRecords(persisted);

    const liveHistory = (await ctx.rpc.getContext({})).history;
    const reopened = await ctx.resumeFromWire();
    reopened.skipResumeCheck('model script is already exhausted by explicit reopen assertions');
    active.push(reopened);
    await reopened.restorePersisted();
    const coldHistory = (await reopened.rpc.getContext({})).history;

    expect(decodedState.input.messages.map((m) => contextFromHistoryEntry(m))).toEqual(coldHistory);
    expect(coldHistory).toEqual(liveHistory);
  });

  it('preserves exact wire semantics across cancel, manual compaction, and undo at EOF', async () => {
    const ctx = await open();
    model().script(
      withUsage({ input: 60, output: 10 }, say('first reply kept')),
      held('cancel-gate', say(['partial ', 'never-sent']), 1),
      withUsage({ input: 90, output: 12 }, say('second reply undone')),
    );
    model().lane('compaction').script(withUsage({ input: 120, output: 20 }, say('Compacted summary of first reply.')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }] });
    await ctx.untilTurnEnd();

    void ctx.rpc.prompt({ input: [{ type: 'text', text: 'cancel me' }] });
    await model().hold('cancel-gate').reached();
    await ctx.rpc.cancel({});
    await ctx.get(IAgentLoopService).settled();
    const afterCancel = await ctx.persistedWireRecords();
    assertPlainFrames(afterCancel);
    expect(restoreFromRecords(afterCancel).input.messages.map((m) => contextFromHistoryEntry(m))).toEqual((await ctx.rpc.getContext({})).history);

    model().expectCacheBreak('cancel salvages partial reply before compaction', { at: 'history' });
    await ctx.rpc.beginCompaction({ instruction: 'summarize first reply' });
    await ctx.get(IAgentLoopService).settled();
    const afterCompaction = await ctx.persistedWireRecords();
    assertPlainFrames(afterCompaction);
    expect(restoreFromRecords(afterCompaction).input.messages.map((m) => contextFromHistoryEntry(m))).toEqual((await ctx.rpc.getContext({})).history);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'after compaction' }] });
    await ctx.untilTurnEnd();
    const afterSecondTurn = await ctx.persistedWireRecords();
    assertPlainFrames(afterSecondTurn);
    expect(restoreFromRecords(afterSecondTurn).input.messages.map((m) => contextFromHistoryEntry(m))).toEqual((await ctx.rpc.getContext({})).history);

    expect(await ctx.rpc.undoHistory({ count: 1 })).toBe(1);
    await ctx.get(IAgentLoopService).settled();
    await ctx.wire.flush();
    const afterUndo = await ctx.persistedWireRecords();
    assertPlainFrames(afterUndo);

    const reopened = await ctx.resumeFromWire();
    reopened.skipResumeCheck('model script is already exhausted by explicit reopen assertions');
    active.push(reopened);
    await reopened.restorePersisted();
    const decodedState = restoreFromRecords(afterUndo);
    const coldHistory = (await reopened.rpc.getContext({})).history;
    expect(decodedState.input.messages.map((m) => contextFromHistoryEntry(m))).toEqual(coldHistory);
    expect(decodedState.input.nextTurnId).toBe(3);

    model().expectCacheBreak('undo rewinds history before reopen prompt', { at: 'history' });
    model().script(say('fresh turn after undo at EOF'));
    await reopened.rpc.prompt({ input: [{ type: 'text', text: 'after reopen' }] });
    await reopened.untilTurnEnd();
    const reopenWire = await reopened.persistedWireRecords();
    const lastEnded = reopenWire.filter((record) => record.type === 'turn.ended').at(-1);
    expect(lastEnded?.['turnId']).toBe(decodedState.input.nextTurnId);
  });

  it('replays goal, plan mode, and permission mode records as flat domain fact frames', async () => {
    const ctx = await open(true);
    const { goalId } = await ctx.rpc.createGoal({ objective: 'Ship parity', completionCriterion: 'All green' });
    await ctx.rpc.enterPlan({});
    await ctx.rpc.setPermission({ mode: 'yolo' });
    model().script(updateGoal('complete'), say('goal turn done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'work on goal' }] });
    await ctx.get(IAgentLoopService).settled();
    await ctx.rpc.cancelPlan({});

    const persisted = await ctx.persistedWireRecords();
    const decoded = assertPlainFrames(persisted);
    const domainTypes = decoded.frames.map((frame) => frame.event.type);
    expect(domainTypes).toEqual(expect.arrayContaining([
      'goal.create',
      'goal.update',
      'plan_mode.enter',
      'plan_mode.cancel',
      'permission.set_mode',
    ]));
    const goalCreate = decoded.frames.find((frame) => frame.event.type === 'goal.create');
    expect(goalCreate?.event).toMatchObject({ goalId, objective: 'Ship parity', completionCriterion: 'All green' });
    expect(decoded.frames.some((frame) => frame.event.type === 'goal_created')).toBe(false);

    const reopened = await ctx.resumeFromWire();
    reopened.skipResumeCheck('model script is already exhausted by explicit reopen assertions');
    active.push(reopened);
    await reopened.restorePersisted();
    expect(restoreFromRecords(await reopened.persistedWireRecords()).input.messages)
      .toEqual(restoreFromRecords(persisted).input.messages);
  });
});
