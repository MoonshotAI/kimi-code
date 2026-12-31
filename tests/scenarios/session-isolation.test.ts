import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bash, held, say, withoutReminders } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test('retrying a queued prompt on reconnect keeps it once in its original session while another session finishes', { timeout: 30_000 }, async ({ kap, model }) => {
  const report = await kap.createSession();
  const budget = await kap.createSession();
  const live = await kap.connect();
  const before = await kap.connect();
  await live.subscribe(report.id);
  await live.subscribe(budget.id);
  await before.subscribe(report.id);
  const first = 'Draft the report.';
  const next = 'Include the appendix.';
  const other = 'Check the budget.';
  const retry = { promptId: 'appendix-request' };
  model.script(held('report', say('Report ready.')), say('Budget checked.'), say('Appendix added.'));

  const started = await kap.prompt(report.id, first);
  await model.hold('report').reached();
  await before.waitFor(frame => frame.type === 'turn.started' && frame['session_id'] === report.id);
  const queued = await kap.prompt(report.id, next, retry);
  expect(queued).toMatchObject({ prompt_id: retry.promptId, status: 'queued' });
  await before.close();
  await kap.prompt(budget.id, other);
  await kap.waitIdle(budget.id);
  await live.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === budget.id);

  const back = await kap.connect();
  await back.subscribe(budget.id);
  await back.subscribe(report.id);
  const finished = await kap.turns(budget.id);
  expect(finished).toMatchObject([{ items: [{ text: other }, { type: 'reasoning' }, { text: 'Budget checked.' }] }]);
  expect(back.turns(budget.id)).toEqual(finished);
  expect(back.turns(report.id)).toMatchObject([{ status: 'running', items: [{ type: 'user_message', text: first }] }]);
  expect(await kap.prompt(report.id, next, retry)).toEqual(queued);
  expect(await kap.prompts(report.id)).toMatchObject({
    active: { prompt_id: started.prompt_id },
    queued: [{ prompt_id: retry.promptId }],
  });
  expect(await kap.prompts(budget.id)).toMatchObject({ active: null, queued: [] });
  expect(model.requests('main')).toHaveLength(2);
  model.hold('report').release();

  await kap.waitIdle(report.id);
  const turns = await kap.turns(report.id);
  expect(turns).toMatchObject([
    { items: [{ prompt_ids: [started.prompt_id], text: first }, { type: 'reasoning' }, { text: 'Report ready.' }] },
    { items: [{ prompt_ids: [retry.promptId], text: next }, { type: 'reasoning' }, { text: 'Appendix added.' }] },
  ]);
  for (const client of [live, back]) {
    await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === report.id && (frame['turn'] as { turn_id: string }).turn_id === turns[1]!.turn_id);
    expect(client.turns(report.id)).toEqual(turns);
    expect(client.turns(budget.id)).toEqual(finished);
  }
  expect(model.requests('main').map(request => request.userTextsSinceReply)).toEqual([[first], [other], [next]]);
  expect(model.request(1).texts('user').map(withoutReminders).filter(Boolean)).toEqual([other]);
  expect(model.request(2).texts('user').map(withoutReminders).filter(Boolean)).toEqual([first, next]);
  expect(model.request(1).texts('assistant')).toEqual([]);
  expect(model.request(2).texts('assistant')).toEqual(['Report ready.']);
});

test('two pending approvals for the same file remain separate in live updates and a new subscription', { timeout: 30_000 }, async ({ kap, model }) => {
  const file = join(kap.home.workspace, 'entries.txt');
  const red = await kap.createSession();
  const blue = await kap.createSession();
  const live = await kap.connect();
  await live.subscribe(red.id);
  await live.subscribe(blue.id);
  model.script(
    bash("printf 'red\\n' >> entries.txt; cat entries.txt"),
    bash("printf 'blue\\n' >> entries.txt; cat entries.txt"),
    say('Blue recorded.'),
    say('Red skipped.'),
  );

  await kap.prompt(red.id, 'Record red.', { permissionMode: 'manual' });
  const first = await kap.waitForInteraction(red.id);
  await kap.prompt(blue.id, 'Record blue.', { permissionMode: 'manual' });
  const second = await kap.waitForInteraction(blue.id);
  expect(first.interaction_id).not.toBe(second.interaction_id);
  const late = await kap.connect();
  for (const [session, approval, index] of [[blue, second, 1], [red, first, 0]] as const) {
    const callId = model.callId(index, 0);
    expect(approval).toMatchObject({ kind: 'approval', session_id: session.id, tool_call_id: callId });
    await live.waitFor(frame => frame.type === 'interaction' && frame['session_id'] === session.id && frame['interaction_id'] === approval.interaction_id && frame['status'] === 'pending');
    await late.subscribe(session.id);
    const tools = late.turns(session.id).flatMap(turn => turn.items).filter(item => item.type === 'tool_call');
    expect(tools).toMatchObject([{ item_id: callId, stage: 'awaiting_approval', interaction_id: approval.interaction_id }]);
  }
  expect(existsSync(file)).toBe(false);
  await kap.answer(blue.id, second.interaction_id, { kind: 'approval', decision: 'approved' });
  await kap.waitIdle(blue.id);
  expect(await readFile(file, 'utf8')).toBe('blue\n');
  expect(await kap.interactions(blue.id)).toEqual([]);
  expect(await kap.interactions(red.id)).toMatchObject([{ interaction_id: first.interaction_id }]);
  expect(model.request(2).texts('tool')).toEqual([expect.stringMatching(/\nblue\n$/)]);

  await kap.answer(red.id, first.interaction_id, { kind: 'approval', decision: 'rejected', feedback: 'Skip the red entry.' });
  await kap.waitIdle(red.id);
  expect(await readFile(file, 'utf8')).toBe('blue\n');
  expect(model.request(3).texts('tool')).toEqual([expect.stringContaining('Skip the red entry.')]);
  expect(model.requests('main').map(request => request.firstUserText)).toEqual(['Record red.', 'Record blue.', 'Record blue.', 'Record red.']);
  for (const session of [blue, red]) {
    const turns = await kap.turns(session.id);
    for (const client of [live, late]) {
      await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id);
      expect(client.turns(session.id)).toEqual(turns);
    }
  }
});
