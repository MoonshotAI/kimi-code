import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bash, held, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { startServer, type RunningServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer, env: PRODUCT_DEFAULT_READ_MODEL }));

async function onlyReceipt(home: string, session: { workspace_id: string; id: string }): Promise<string> {
  const directory = join(home, 'sessions', session.workspace_id, session.id, 'kap-receipts');
  const records = await readdir(directory);
  expect(records).toHaveLength(1);
  return join(directory, records[0]!);
}

test('a valid receipt for the same request in another session cannot stand in for this one', async ({ kap, model }) => {
  const first = await kap.createSession();
  const second = await kap.createSession();
  const submit = (id: string) => kap.prompt(id, 'Record the total.', { promptId: 'same-id' });
  model.script(say('First total.'), say('Second total.'));
  const one = await submit(first.id);
  await kap.waitIdle(first.id);
  const two = await submit(second.id);
  await kap.waitIdle(second.id);
  expect(two.turn_id).not.toBe(one.turn_id);
  const file = await onlyReceipt(kap.home.dataDir, first);
  const other = await onlyReceipt(kap.home.dataDir, second);
  const original = await readFile(file);
  const damaged = JSON.parse(original.toString()) as { result: { turn_id: string } };
  damaged.result.turn_id = 't_wrong';
  await writeFile(file, JSON.stringify(damaged));
  const unknown = { code: 50001, body: { details: { reason: 'prompt_outcome_unknown' } } };
  await expect(submit(first.id)).rejects.toMatchObject(unknown);
  await writeFile(file, await readFile(other));
  await kap.restart();
  await expect(submit(first.id)).rejects.toMatchObject(unknown);
  expect(await submit(second.id)).toEqual(two);
  await writeFile(file, original);
  expect(await submit(first.id)).toEqual(one);
  expect(model.requests('main')).toHaveLength(2);
});

test('the original turn still prevents a second execution when its receipt is missing', async ({ kap, model }) => {
  const session = await kap.createSession();
  const submit = () => kap.prompt(session.id, 'Only once.', { promptId: 'once', permissionMode: 'yolo' });
  model.script(bash('echo saved >> journal-check.txt'), say('Recorded.'));
  const first = await submit();
  await kap.waitIdle(session.id);
  const ledger = join(kap.home.workspace, 'journal-check.txt');
  expect(await readFile(ledger, 'utf8')).toBe('saved\n');
  const file = await onlyReceipt(kap.home.dataDir, session);
  await unlink(file);
  await kap.restart();
  await expect(submit()).rejects.toMatchObject({ code: 50001 });
  expect(await kap.turns(session.id)).toMatchObject([{ turn_id: first.turn_id }]);
  expect(model.requests('main')).toHaveLength(2);
  expect(await readFile(ledger, 'utf8')).toBe('saved\n');
  const fork = await kap.fork(session.id);
  model.script(say('Independent branch.'));
  const other = await kap.prompt(fork.id, 'Independent prompt.', { promptId: 'once' });
  await kap.waitIdle(fork.id);
  expect(other.turn_id).not.toBe(first.turn_id);
  expect(model.requests('main')).toHaveLength(3);
});

test('a queued receipt still replays after launch and withdrawal, including after the process leaves the session', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const submit = (promptId: string) => kap.prompt(id, 'Check ' + promptId, { promptId });
  model.script(held('start', say('Started.')), say('Processed.'));
  await submit('start');
  await model.hold('start').reached();
  let queued;
  let withdrawn;
  try {
    queued = await submit('kept');
    withdrawn = await submit('withdrawn');
    expect(queued.accepted_as).toBe('queue');
    expect(await submit('kept')).toEqual(queued);
    expect(await kap.rest.post(`/api/v1/sessions/${id}/prompts/withdrawn:abort`)).toEqual({ aborted: true });
    expect(await submit('withdrawn')).toEqual(withdrawn);
    expect((await kap.prompts(id)).queued.map(item => item.prompt_id)).toEqual(['kept']);
  } finally {
    model.hold('start').release();
  }
  await kap.waitIdle(id);
  await kap.restart();
  expect(await submit('kept')).toEqual(queued);
  expect(await submit('withdrawn')).toEqual(withdrawn);
  expect(await kap.prompts(id)).toEqual({ active: null, queued: [] });
  const turns = await kap.turns(id);
  expect(turns.flatMap(turn => turn.items.filter(item => item.type === 'user_message').map(item => item['text']))).toEqual(['Check start', 'Check kept']);
  expect(model.requests('main')).toHaveLength(2);
});
