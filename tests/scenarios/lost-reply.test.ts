import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { KapClient, KapPromptItem } from '@moonshot-ai/testkit/kap';
import { bash, held, say, withoutReminders } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { loseReply } from './support/lost-reply';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const approve = { kind: 'approval', decision: 'approved' } as const;

test('a lost PUT receipt cannot repeat an append, even when another session uses the same prompt ID', async ({ kap, model }) => {
  const roots = ['east', 'west'].map(side => join(kap.home.workspace, side));
  await Promise.all(roots.map(root => mkdir(root)));
  const east = await kap.createSession({ cwd: roots[0] });
  const west = await kap.createSession({ cwd: roots[1] });
  const file = (dir: string) => readFile(join(dir, 'ledger.txt'), 'utf8');
  const options = { promptId: 'same-receipt' };
  const text = 'Post the pending entry.';
  const submit = (client: KapClient) => client.prompt(east.id, text, options);
  model.script(
    bash('echo east >> ledger.txt; cat ledger.txt'), held('posted', say('Booked east.')),
    bash('echo west >> ledger.txt; cat ledger.txt'), say('Booked west.'),
    say('One entry in the east.'),
  );

  let receipt: KapPromptItem;
  try {
    receipt = await loseReply(kap, submit, async upstream => {
      expect(upstream).toMatchObject({ prompt_id: options.promptId, accepted_as: 'turn', turn_id: expect.any(String) });
      const result = await model.hold('posted').reached();
      expect(result.view.messages.filter(m => m.role === 'tool')).toEqual([
        expect.objectContaining({ callId: model.callId(0, 0), text: expect.stringMatching(/\neast\n$/) }),
      ]);
      expect(await file(roots[0]!)).toBe('east\n');
      await expect(file(roots[1]!)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    const retries = await Promise.all([submit(kap), submit(kap)]);
    expect(retries).toEqual([receipt, receipt]);
    await expect(kap.prompt(east.id, 'Replace the entry.', options)).rejects.toMatchObject({ code: 40927 });
    expect(model.requests('main')).toHaveLength(2);
    expect((await kap.prompts(east.id)).queued).toEqual([]);
  } finally {
    model.hold('posted').release();
  }
  await kap.waitIdle(east.id);
  const other = await kap.prompt(west.id, text, options);
  await kap.waitIdle(west.id);
  expect(other.prompt_id).toBe(options.promptId);
  expect(await submit(kap)).toEqual(receipt);
  expect(await kap.prompt(west.id, text, options)).toEqual(other);
  const fresh = await kap.connect();
  await fresh.subscribe(west.id);
  await fresh.subscribe(east.id);
  for (const [id, original, answer] of [[east.id, receipt, 'Booked east.'], [west.id, other, 'Booked west.']] as const) {
    const history = await kap.turns(id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ turn_id: original.turn_id, outcome: 'completed' });
    expect(history[0]!.items.filter(item => item.type === 'user_message')).toMatchObject([{ text, prompt_ids: [options.promptId] }]);
    expect(history[0]!.items.filter(item => item.type === 'assistant_message')).toMatchObject([{ text: answer }]);
    expect(fresh.turns(id)).toEqual(history);
  }
  const follow = 'What was posted here?';
  await kap.prompt(east.id, follow);
  await kap.waitIdle(east.id);
  const main = model.requests('main');
  expect(main).toHaveLength(5);
  expect(main[2]?.texts('tool')).toEqual([]);
  expect(main[4]?.texts('user').map(withoutReminders).filter(Boolean)).toEqual([text, follow]);
  expect(main[4]?.texts('tool')).toEqual(main[1]?.texts('tool'));
  expect(main[4]?.rawBody).not.toContain('Booked west.');
  expect(await Promise.all(roots.map(file))).toEqual(['east\n', 'west\n']);
});

test('losing a successful approval response cannot authorize the next append', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const file = join(kap.home.workspace, 'log.txt');
  const read = () => readFile(file, 'utf8');
  model.script(bash('echo alpha >> log.txt'), bash('echo beta >> log.txt'), say('Both booked.'));
  await kap.prompt(id, 'Record alpha then beta.', { permissionMode: 'manual' });
  const first = await kap.waitForInteraction(id);
  expect(first).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0) });
  await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
  const answer = (client: KapClient) => client.answer(id, first.interaction_id, approve);
  await loseReply(kap, answer, async () => {
    const second = await kap.waitForInteraction(id);
    expect(second.tool_call_id).toBe(model.callId(1, 0));
    expect(await read()).toBe('alpha\n');
  });
  const next = await kap.waitForInteraction(id);
  expect(next.interaction_id).not.toBe(first.interaction_id);
  await expect(answer(kap)).rejects.toMatchObject({ code: 40902 });
  expect(await kap.interactions(id)).toMatchObject([{ interaction_id: next.interaction_id, tool_call_id: model.callId(1, 0) }]);
  expect(model.requests('main')).toHaveLength(2);
  expect(await read()).toBe('alpha\n');
  await kap.answer(id, next.interaction_id, approve);
  await kap.waitIdle(id);
  expect(await read()).toBe('alpha\nbeta\n');
  expect(model.requests('main')).toHaveLength(3);
  expect(model.request(2).view.messages.filter(m => m.role === 'tool').map(m => m.callId)).toEqual([model.callId(0, 0), model.callId(1, 0)]);
});

test('retrying a save after its response was lost cannot replace a later writer', async ({ kap }) => {
  const file = join(kap.home.dataDir, 'AGENTS.md');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const save = (client: KapClient, revision: string, body: string) => fetch(
    `${client.origin}/api/v1/fs:content?${new URLSearchParams({ path: file, revision }).toString()}`,
    { method: 'PUT', headers: { authorization: `Bearer ${client.token}`, 'content-type': 'text/plain' }, body },
  );
  const initial = 'draft';
  const mine = 'first';
  const theirs = 'later';
  await writeFile(file, initial);
  const attempt = (client: KapClient) => save(client, hash(initial), mine);
  const expectStale = async () => {
    const retry = await attempt(kap);
    expect(retry.status).toBe(412);
    expect(await retry.json()).toMatchObject({ code: 41201 });
  };
  await loseReply(kap, client => attempt(client).then(response => response.json()), async () => {
    expect(await readFile(file, 'utf8')).toBe(mine);
  });
  await expectStale();
  expect(await readFile(file, 'utf8')).toBe(mine);
  const update = await save(kap, hash(mine), theirs);
  expect(await update.json()).toMatchObject({ code: 0 });
  await expectStale();
  expect(await readFile(file, 'utf8')).toBe(theirs);
});

test('an upstream rejection is never counted as a lost success and leaves the prompt ID reusable', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const path = `/api/v1/sessions/${id}/prompts/reusable`;
  const content = [{ type: 'text', text: 'Validate this.' }];
  await expect(loseReply(kap, client => client.rest.put(path, { content, skills: [{ name: 'absent-skill' }] }), async () => {
    throw new Error('An invalid skill was accepted.');
  })).rejects.toThrow(/Upstream rejected the write: .*40415/);
  expect(model.requests('main')).toHaveLength(0);
  expect(await kap.turns(id)).toEqual([]);
  model.script(say('Validated.'));
  expect(await kap.rest.put(path, { content })).toMatchObject({ prompt_id: 'reusable', accepted_as: 'turn' });
  await kap.waitIdle(id);
  expect(model.requests('main')).toHaveLength(1);
});
