import { until } from '@moonshot-ai/testkit/fixtures';
import { say, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';
import { withoutThinkingTime } from './support/turns';

const test = base.extend<ScenarioFixtures>(scenarioFixtures({ config: { promptPrediction: { enabled: false } } }));

test('continuous Turn1 -> Turn2 -> Undo -> Fork+prompt -> compact -> restart -> Undo stays consistent across REST and WebSocket', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const ws = await kap.connect();
  await ws.subscribe(id);

  model.script(
    withUsage({ input: 80, output: 12 }, say('t1-answer')),
    withUsage({ input: 90, output: 12 }, say('t2-answer')),
  );
  model.lane('compaction').script(withUsage({ input: 120, output: 30 }, say('compact-summary')));

  await kap.prompt(id, 'turn1 question');
  await kap.waitIdle(id);
  await kap.prompt(id, 'turn2 question');
  await kap.waitIdle(id);
  expect((await kap.turns(id)).map((t) => t['outcome'])).toEqual(['completed', 'completed']);

  const [t1] = await kap.turns(id);
  expect(t1).toBeDefined();
  model.expectCacheBreak('undo turn1', { at: 'history' });
  await kap.undo(id, t1!.turn_id);
  expect(await kap.turns(id)).toEqual([]);

  model.script(withUsage({ input: 70, output: 10 }, say('t1-rebuilt')));
  await kap.prompt(id, 'turn1 rebuilt');
  await kap.waitIdle(id);
  const rebuilt = (await kap.turns(id)).findLast((t) => t['kind'] === 'agent')!;

  const forked = await kap.fork(id, { turn_index: rebuilt['turn_number'] as number, title: 'fork at t1' });
  await ws.subscribe(forked.id);
  model.script(withUsage({ input: 60, output: 8 }, say('fork-branch-answer')));
  await kap.prompt(forked.id, 'fork follow up');
  await kap.waitIdle(forked.id);
  expect((await kap.turns(forked.id)).filter((t) => t['kind'] === 'agent')).toHaveLength(2);

  await kap.compact(forked.id);
  await kap.waitIdle(forked.id);
  const beforeRestart = await kap.turns(forked.id);

  await kap.restart();
  expect(withoutThinkingTime(await kap.turns(forked.id))).toEqual(withoutThinkingTime(beforeRestart));

  const agentTurns = (await kap.turns(forked.id)).filter((t) => t['kind'] === 'agent');
  await expect(kap.undo(forked.id, agentTurns[0]!.turn_id)).rejects.toMatchObject({ code: 40911 });

  model.script(withUsage({ input: 40, output: 8 }, say('post-compact-answer')));
  await kap.prompt(forked.id, 'after restart and compact');
  await kap.waitIdle(forked.id);
  const postTurn = (await kap.turns(forked.id)).findLast((t) => t['kind'] === 'agent')!;
  await kap.undo(forked.id, postTurn.turn_id);

  const remaining = (await kap.turns(forked.id)).filter((t) => t['kind'] === 'agent');
  expect(remaining.map((t) => t.items.at(-1)?.['text'])).toEqual(['t1-rebuilt', 'fork-branch-answer']);

  const reopened = await kap.connect();
  await reopened.subscribe(forked.id);
  await until('reopened ws converged', () => reopened.turns(forked.id).length > 0 || undefined);
  expect(reopened.turns(forked.id)).toEqual(await kap.turns(forked.id));
});
