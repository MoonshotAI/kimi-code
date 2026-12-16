import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapClient, type KapPromptItem } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { loseReply } from './support/lost-reply';
import { untilTurnEndedInWire } from './support/released-corpus';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

async function start(home: TestHome, model: FakeModel): Promise<KapProcess> {
  await model.listen();
  await writeKimiConfig(home.dataDir, { ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'yolo' });
  return KapProcess.start({ home, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
}

test('a lost submission receipt survives a process crash without a second append', { timeout: 65_000 }, async ({ model, testHome: home }) => {
  const kap = await start(home, model);
  try {
    const { id, workspace_id } = await kap.createSession();
    const prompts = `/api/v1/sessions/${id}/prompts`;
    const path = `${prompts}/receipt_1`;
    const content = [{ type: 'text', text: 'Append one entry.' }];
    const submit = (client: KapClient) => client.rest.put<KapPromptItem>(path, { content, metadata: { a: 1, b: 2 } });
    const read = () => readFile(join(home.workspace, 'ledger.txt'), 'utf8');
    const wire = join(home.dataDir, 'sessions', workspace_id, id, 'agents', 'main', 'wire.jsonl');
    const append = () => bash('echo entry >> ledger.txt');
    model.script(append(), say('Booked.'), append(), say('Booked again.'));

    const receipt = await loseReply(kap, submit, async upstream => {
      expect(upstream).toMatchObject({ accepted_as: 'turn', status: 'running', prompt_id: 'receipt_1', turn_id: expect.any(String) });
      await kap.waitIdle(id);
      const turns = await kap.turns(id);
      expect(turns).toMatchObject([{ turn_id: upstream.turn_id, outcome: 'completed' }]);
      await untilTurnEndedInWire(wire, 'the original append', turns[0]!['turn_number']);
      expect(await read()).toBe('entry\n');
      expect(model.requests('main')).toHaveLength(2);
    });
    await kap.restart('crash');
    const retry = await kap.rest.put(path, { metadata: { b: 2, a: 1 }, content });
    await kap.waitIdle(id);
    expect(await read()).toBe('entry\n');
    expect(retry).toEqual(receipt);
    expect(model.requests('main')).toHaveLength(2);
    expect(await kap.turns(id)).toMatchObject([{ turn_id: receipt.turn_id, outcome: 'completed' }]);

    await kap.restart('close');
    await expect(kap.rest.put(path, { content, metadata: { a: 1, b: 3 } })).rejects.toMatchObject({ code: 40927 });
    expect(await submit(kap)).toEqual(receipt);
    expect(await read()).toBe('entry\n');
    const next = await kap.rest.put<KapPromptItem>(`${prompts}/receipt_2`, { content, metadata: { a: 1, b: 2 } });
    await kap.waitIdle(id);
    expect(next.turn_id).not.toBe(receipt.turn_id);
    expect(await read()).toBe('entry\nentry\n');
    expect(model.requests('main')).toHaveLength(4);
    expect(await kap.turns(id)).toMatchObject([{ turn_id: receipt.turn_id }, { turn_id: next.turn_id }]);
  } finally {
    await kap.close();
  }
});

test('a withdrawn queue entry stays withdrawn and skill receipts cannot cross submission routes', { timeout: 65_000 }, async ({ model, testHome }) => {
  const dir = join(testHome.workspace, '.agents', 'skills', 'receipt-check');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), '---\nname: receipt-check\ndescription: Check one receipt\n---\n\nInspect the ledger.\n');
  const kap = await start(testHome, model);
  try {
    const { id } = await kap.createSession();
    const path = `/api/v1/sessions/${id}`;
    const queue = (client: KapClient) => client.prompt(id, 'Withdraw this.', { promptId: 'withdrawn' });
    const activate = (client: KapClient, prompt_id: string) => client.rest.post(`${path}/skills/receipt-check:activate`, { prompt_id });
    model.script(held('busy', say('Ready.')), say('Inspected.'));
    await kap.prompt(id, 'Stay busy.');
    await model.hold('busy').reached();
    let queued: KapPromptItem;
    try {
      queued = await loseReply(kap, queue, async upstream => {
        expect(upstream).toMatchObject({ accepted_as: 'queue', status: 'queued' });
        expect((await kap.prompts(id)).queued).toMatchObject([{ prompt_id: 'withdrawn' }]);
      });
      expect(await kap.rest.post(`${path}/prompts/withdrawn:abort`)).toMatchObject({ aborted: true });
    } finally {
      model.hold('busy').release();
    }
    await kap.waitIdle(id);
    const skill = await loseReply(kap, client => activate(client, 'inspect'), async upstream => {
      expect(upstream).toMatchObject({ activated: true, skill_name: 'receipt-check' });
      await kap.waitIdle(id);
      expect(model.requests('main')).toHaveLength(2);
    });
    await kap.restart('close');
    await expect(activate(kap, 'withdrawn')).rejects.toMatchObject({ code: 40927 });
    await expect(kap.steer(id, 'Different route.', { promptId: 'inspect' })).rejects.toMatchObject({ code: 40927 });
    expect(await queue(kap)).toEqual(queued);
    expect(await activate(kap, 'inspect')).toEqual(skill);
    await kap.waitIdle(id);
    expect(await kap.prompts(id)).toEqual({ active: null, queued: [] });
    expect(await kap.turns(id)).toHaveLength(2);
    expect(model.requests('main')).toHaveLength(2);
    expect(model.request(1).rawBody).not.toContain('Withdraw this.');
  } finally {
    await kap.close();
  }
});
