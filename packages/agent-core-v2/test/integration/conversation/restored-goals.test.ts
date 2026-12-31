import { say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openTestAgent, permissionModeServices, useTestkitModel, type TestAgentContext } from '../../harness';

const model = useTestkitModel();
const open = () => openTestAgent(permissionModeServices('auto'), { model: model() });
const goalOf = async (session: TestAgentContext) => (await session.rpc.getGoal({})).goal;
const goalRecords = async (session: TestAgentContext) =>
  (await session.persistedWireRecords()).filter(({ type }) => type.startsWith('goal.'));
const goalUpdates = (session: TestAgentContext) => (session.newEvents() as readonly { event: string }[]).filter(({ event }) => event === 'goal.updated');

describe('a goal', () => {
  it('is saved when it is created and paused, and restored without telling clients it changed', async () => {
    const session = await open();
    const created = await session.rpc.createGoal({ objective: 'Ship feature X' });
    expect(await goalOf(session)).toMatchObject({ goalId: created.goalId, objective: 'Ship feature X', status: 'active' });
    await session.rpc.pauseGoal({});
    expect(await goalOf(session)).toMatchObject({ status: 'paused' });
    expect(goalUpdates(session).length).toBeGreaterThanOrEqual(2);
    expect(await goalRecords(session)).toEqual([
      expect.objectContaining({ type: 'goal.create', goalId: created.goalId, objective: 'Ship feature X' }),
      expect.objectContaining({ type: 'goal.update', status: 'paused' }),
    ]);

    const restarted = await session.resumeFromWire();
    expect(await goalOf(restarted)).toMatchObject({ goalId: created.goalId, objective: 'Ship feature X', status: 'paused' });
    expect(goalUpdates(restarted)).toEqual([]);
    await restarted.dispose();
    await session.dispose();
  });

  it('stays gone after it was cancelled', async () => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'work' });
    await session.rpc.cancelGoal({});
    expect(await goalOf(session)).toBeNull();
    expect((await goalRecords(session)).map(({ type }) => type)).toEqual(['goal.create', 'goal.clear']);

    const restarted = await session.resumeFromWire();
    expect(await goalOf(restarted)).toBeNull();
    await restarted.dispose();
    await session.dispose();
  });

  it('that was active is paused after a restart, and stays paused after the next one', async () => {
    const session = await open();
    const { goalId } = await session.rpc.createGoal({ objective: 'resume me' });
    const paused = { goalId, status: 'paused', terminalReason: 'Paused after agent resume' };

    const restarted = await session.resumeFromWire();
    expect(await goalOf(restarted)).toMatchObject(paused);
    expect((await goalRecords(restarted)).filter(({ type }) => type === 'goal.update')).toEqual([
      expect.objectContaining({ status: 'paused', reason: 'Paused after agent resume' }),
    ]);
    const again = await restarted.resumeFromWire();
    expect(await goalOf(again)).toMatchObject(paused);
    for (const each of [again, restarted, session]) await each.dispose();
  });
});

describe('goal records of a saved session', () => {
  const metadata = { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 0 };
  const create = { type: 'goal.create', goalId: 'goal-1', objective: 'work' };
  const noBudget = { tokenBudget: null, turnBudget: null, wallClockBudgetMs: null };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  afterEach(() => { errors.mockClear(); });

  async function restore(records: readonly object[]) {
    const session = await open();
    await session.restore([metadata, ...records] as unknown as Parameters<TestAgentContext['restore']>[0]);
    const goal = await goalOf(session);
    await session.dispose();
    return goal;
  }

  it.each([
    ['without optional fields', [create, { type: 'goal.update' }], { status: 'paused', budget: noBudget }],
    ['with the audit fields of older versions', [{ ...create, status: 'active', actor: 'user', budgetLimits: {} }], { status: 'paused', budget: noBudget }],
    ['with the goal id older versions wrote on updates', [create, { type: 'goal.update', goalId: 'goal-1', status: 'blocked', reason: 'waiting' }], { status: 'blocked', terminalReason: 'waiting' }],
    ['with fields of a newer version', [{ ...create, futureField: true }], { objective: 'work' }],
  ])('%s are restored', async (_, records, expected) => {
    expect(await restore(records)).toMatchObject({ goalId: 'goal-1', ...expected });
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown status', { status: 'cancelled' }],
    ['an unknown actor', { actor: 'assistant' }],
    ['negative turns', { turnsUsed: -1 }],
    ['endless tokens', { tokensUsed: Number.POSITIVE_INFINITY }],
    ['no valid elapsed time', { wallClockMs: Number.NaN }],
    ['no valid start time', { wallClockResumedAt: Number.NaN }],
    ['a negative turn budget', { budgetLimits: { turnBudget: -1 } }],
    ['an endless token budget', { budgetLimits: { tokenBudget: Number.POSITIVE_INFINITY } }],
    ['no valid time budget', { budgetLimits: { wallClockBudgetMs: Number.NaN } }],
  ])('skip an update with %s and keep the goal', async (_, update) => {
    expect(await restore([create, { type: 'goal.update', status: 'blocked', ...update, reason: 'damaged' }])).toMatchObject({
      goalId: 'goal-1', status: 'paused', terminalReason: 'Paused after agent resume',
      turnsUsed: 0, tokensUsed: 0, wallClockMs: 0, budget: noBudget,
    });
  });

  it('that are damaged do not keep the session from opening', async () => {
    const session = await open();
    await session.restore([metadata, { ...create, budgetLimits: { unexpected: true } }] as unknown as Parameters<TestAgentContext['restore']>[0]);
    expect(await goalOf(session)).toBeNull();
    model().script(say('Ready.'));
    await session.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
    await session.untilTurnEnd();
    expect(model().requests('main')).toHaveLength(1);
    await session.dispose();
  });
});
