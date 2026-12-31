import { batch, call, createGoal, held, say, updateGoal, withUsage, type Step } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import {
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const model = useTestkitModel();
const setBudget = (value: number, unit = 'turns') => call('SetGoalBudget', { value, unit });
const goalOf = async (session: TestAgentContext) => (await session.rpc.getGoal({})).goal;
const prompt = (session: TestAgentContext, text = 'Work on it.') => session.rpc.prompt({ input: [{ type: 'text', text }] });
const lastResults = (count: number) => model().requests('main').at(-1)!.texts('tool').slice(-count);

const open = () => openTestAgent(permissionModeServices('auto'), { model: model() });

/** Runs one model step and stops at the next one, before the goal can start another turn. */
async function afterStep(session: TestAgentContext, step: Step, check: () => Promise<void> | void): Promise<void> {
  model().script(step, held('next', say('Done.')));
  await prompt(session);
  await model().hold('next').reached();
  await check();
  if ((await goalOf(session)) !== null) await session.rpc.cancelGoal({});
  model().hold('next').release();
  await session.untilTurnEnd();
}

describe('a goal tool call held for approval', () => {
  const askFirst = () => openTestAgent(
    permissionModeServices('manual'),
    permissionRulesServices(['SetGoalBudget', 'UpdateGoal'].map((pattern) => ({ decision: 'ask', scope: 'user', pattern }))),
    { model: model() },
  );
  const calls = [
    ['CreateGoal', createGoal({ objective: 'stale task', replace: true }), 'Goal not created: the current goal changed.'],
    ['SetGoalBudget', setBudget(5), 'Goal budget not set: the current goal changed.'],
    ['UpdateGoal complete', updateGoal('complete'), 'Goal not completed: the current goal changed.'],
    ['UpdateGoal blocked', updateGoal('blocked'), 'Goal not blocked: the current goal changed.'],
  ] as const satisfies readonly (readonly [string, Step, string])[];

  it.each(calls.flatMap(([name, step, result]) => [
    [name, 'replaced the goal', 'old task', step, result],
    [name, 'created a goal', undefined, step, result],
  ] as const))('%s changes nothing after the user %s', async (_name, _change, before, step, result) => {
    const session = await askFirst();
    if (before !== undefined) await session.rpc.createGoal({ objective: before });
    let current: string | undefined;
    const approved = session.takeApprovalRequest().then(async ({ respond }) => {
      current = (await session.rpc.createGoal({ objective: 'new task', replace: true })).goalId;
      respond({ decision: 'approved' });
    });
    await afterStep(session, step, async () => {
      await approved;
      expect(lastResults(1)).toEqual([result]);
      expect(await goalOf(session)).toMatchObject({
        goalId: current, objective: 'new task', status: 'active', budget: { turnBudget: null },
      });
    });
    await session.dispose();
  });
});

it('a goal tool call is ignored when the goal was replaced while the model was answering', async () => {
  const session = await open();
  await session.rpc.createGoal({ objective: 'old task' });
  model().script(held('answer', setBudget(5)), held('next', say('Done.')));
  await prompt(session);
  await model().hold('answer').reached();
  const { goalId } = await session.rpc.createGoal({ objective: 'new task', replace: true });
  model().hold('answer').release();
  await model().hold('next').reached();
  expect(lastResults(1)).toEqual([expect.stringContaining('Goal changed since this turn started; ignored stale goal tool call.')]);
  expect(await goalOf(session)).toMatchObject({ goalId, budget: { turnBudget: null } });
  await session.rpc.cancelGoal({});
  model().hold('next').release();
  await session.untilTurnEnd();
  await session.dispose();
});

describe('goal tool calls in the same message as CreateGoal', () => {
  it.each([
    ['a new goal', undefined, 'new task'],
    ['a goal that replaces another', 'old task', { objective: 'new task', replace: true }],
  ] as const)('set the budget of %s', async (_, before, create) => {
    const session = await open();
    if (before !== undefined) await session.rpc.createGoal({ objective: before });
    await afterStep(session, batch(createGoal(create), setBudget(5)), async () => {
      expect(lastResults(1)).toEqual(['Goal budget set: 5 turns.']);
      expect(await goalOf(session)).toMatchObject({ objective: 'new task', budget: { turnBudget: 5 } });
    });
    await session.dispose();
  });

  it.each([
    ['complete', 'a new goal', undefined],
    ['complete', 'a goal that replaces another', 'old task'],
    ['blocked', 'a new goal', undefined],
    ['blocked', 'a goal that replaces another', 'old task'],
  ] as const)('mark as %s %s', async (status, _, before) => {
    const session = await open();
    if (before !== undefined) await session.rpc.createGoal({ objective: before });
    await afterStep(session, batch(createGoal({ objective: 'new task', replace: true }), updateGoal(status)), async () => {
      expect(lastResults(1)).toEqual([expect.stringContaining(status === 'complete' ? 'Goal completed successfully' : 'Goal blocked.')]);
      expect((await goalOf(session))?.status).toBe(status === 'complete' ? undefined : 'blocked');
    });
    await session.dispose();
  });
});

describe('SetGoalBudget', () => {
  it('leaves the goal active while the budget has room', async () => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'work' });
    await afterStep(session, setBudget(5), async () => {
      expect(lastResults(1)).toEqual(['Goal budget set: 5 turns.']);
      expect(await goalOf(session)).toMatchObject({ status: 'active', budget: { turnBudget: 5, overBudget: false } });
    });
    await session.dispose();
  });

  it('stops the goal when the budget is already used up', async () => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'work' });
    await afterStep(session, setBudget(1), async () => {
      expect(lastResults(1)).toEqual([expect.stringContaining('will stop now')]);
      expect(await goalOf(session)).toMatchObject({ status: 'blocked', budget: { overBudget: true } });
    });
    await session.dispose();
  });
});

describe('the last turn of a turn budget', () => {
  const twoTurns = batch(createGoal('work'), setBudget(2));
  const look = call('GetGoal', {});

  it('can use tools and complete the goal', async () => {
    const session = await open();
    model().script(twoTurns, say('Half done.'), look, look, updateGoal('complete'), held('last', say('All done.')));
    await prompt(session);
    await model().hold('last').reached();
    expect(lastResults(3)).toEqual([
      expect.stringContaining('"status": "active"'),
      expect.stringContaining('"status": "active"'),
      expect.stringContaining('Goal completed successfully'),
    ]);
    expect(await goalOf(session)).toBeNull();
    model().hold('last').release();
    await session.untilTurnEnd();
    await session.dispose();
  });

  it('stops the goal when it ends without completing it', async () => {
    const session = await open();
    model().script(twoTurns, say('Half done.'), look, look, say('Almost done.'));
    await prompt(session);
    await session.untilTurnEnd();
    await session.untilTurnEnd();
    expect(await goalOf(session)).toMatchObject({ status: 'blocked', turnsUsed: 2, terminalReason: 'Blocked after goal budget reached: turn budget 2' });
    expect(model().requests('main')).toHaveLength(5);
    await session.dispose();
  });

  it('still ends at once when the tokens run out', async () => {
    const session = await open();
    model().script(batch(createGoal('work'), setBudget(2), setBudget(50, 'tokens')), say('Half done.'), withUsage({ output: 60 }, look), look);
    await prompt(session);
    await session.untilTurnEnd();
    await session.untilTurnEnd();
    expect(await goalOf(session)).toMatchObject({ status: 'blocked', turnsUsed: 2, terminalReason: expect.stringContaining('token budget 50') });
    expect(model().requests('main')).toHaveLength(4);
    await session.dispose();
  });
});

describe('UpdateGoal', () => {
  it.each([
    ['complete', ['Goal completed successfully', 'Worked 1 turn', 'Write a concise final message for the user'], undefined],
    ['blocked', ['Goal blocked.', 'Worked 1 turn', 'concrete blocker'], 'blocked'],
  ] as const)('%s asks for a final message and ends the work in the same turn', async (status, texts, left) => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'ship it' });
    model().script(updateGoal(status), say('Here is the summary.'));
    await prompt(session);
    const ended = await session.untilTurnEnd();
    expect(ended.filter((event): event is { event: string } => (event as { event?: unknown }).event === 'turn.ended')).toHaveLength(1);
    for (const text of texts) expect(lastResults(1)).toEqual([expect.stringContaining(text)]);
    expect(model().requests('main')).toHaveLength(2);
    expect(model().requests('main')[1]?.userTextsSinceReply).toEqual([]);
    expect((await goalOf(session))?.status).toBe(left);
    await session.dispose();
  });

  it.each(['paused', 'impossible', 'cancelled', ''])('refuses the status "%s"', async (status) => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'work' });
    await afterStep(session, call('UpdateGoal', { status }, { invalid: true }), async () => {
      expect(lastResults(1)).toEqual([expect.stringContaining('ERROR')]);
      expect(await goalOf(session)).toMatchObject({ status: 'active' });
    });
    await session.dispose();
  });

  it('refuses a reason, which belongs in the message to the user', async () => {
    const session = await open();
    await session.rpc.createGoal({ objective: 'work' });
    await afterStep(session, call('UpdateGoal', { status: 'blocked', reason: 'x' }, { invalid: true }), async () => {
      expect(lastResults(1)).toEqual([expect.stringContaining('ERROR')]);
      expect(await goalOf(session)).toMatchObject({ status: 'active' });
    });
    await session.dispose();
  });
});

it.each([
  ['SetGoalBudget', setBudget(20), 'Goal budget not set: no current goal.'],
  ['UpdateGoal complete', updateGoal('complete'), 'Goal not completed: no active goal.'],
  ['UpdateGoal blocked', updateGoal('blocked'), 'Goal not blocked: no active goal.'],
  ['UpdateGoal active', updateGoal('active'), 'Goal not resumed: no current goal.'],
] satisfies [string, Step, string][])('%s without a goal says so without failing', async (_, step, result) => {
  const session = await open();
  await afterStep(session, step, () => { expect(lastResults(1)).toEqual([result]); });
  await session.dispose();
});
