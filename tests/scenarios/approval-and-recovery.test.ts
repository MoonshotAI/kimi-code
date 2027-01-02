import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const processTest = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('a late answer to a cancelled approval cannot authorize the next command', async ({ kap, model }) => {
  const file = join(kap.home.workspace, 'actions.txt');
  model.script(bash("printf 'old\\n' >> actions.txt"), bash("printf 'current\\n' >> actions.txt; cat actions.txt"), say('Recorded the change.'));
  const { id } = await kap.createSession();
  const clients = await Promise.all([kap.connect(), kap.connect()]);
  await Promise.all(clients.map(client => client.subscribe(id)));

  await kap.prompt(id, 'Record the old action.', { permissionMode: 'manual' });
  const old = await kap.waitForInteraction(id);
  expect(old).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0) });
  for (const client of clients) {
    await client.waitFor(frame => frame.type === 'interaction' && frame['interaction_id'] === old.interaction_id && frame['status'] === 'pending');
  }
  expect(await kap.cancel(id)).toEqual({ cancelled: true });
  expect((await kap.waitIdle(id)).last_turn_outcome).toBe('interrupted');
  for (const client of clients) {
    const ended = await client.waitFor(frame => frame.type === 'interaction' && frame['interaction_id'] === old.interaction_id && frame['status'] === 'ended');
    expect(ended).toMatchObject({ outcome: 'cancelled' });
    await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === id);
  }

  await kap.prompt(id, 'Record the current action.', { permissionMode: 'manual' });
  const current = await kap.waitForInteraction(id);
  expect(current).toMatchObject({ kind: 'approval', tool_call_id: model.callId(1, 0) });
  expect(current.interaction_id).not.toBe(old.interaction_id);
  for (const client of clients) {
    await client.waitFor(frame => frame.type === 'interaction' && frame['interaction_id'] === current.interaction_id && frame['status'] === 'pending');
  }
  const approve = { kind: 'approval', decision: 'approved' } as const;
  await expect(kap.answer(id, old.interaction_id, approve)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40902 });
  expect(await kap.interactions(id)).toMatchObject([{ interaction_id: current.interaction_id }]);
  expect(existsSync(file)).toBe(false);
  expect(model.requests('main')).toHaveLength(2);

  const listeners = clients.map(client => ({ client, after: client.mark() }));
  await kap.answer(id, current.interaction_id, approve);
  expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
  expect(await kap.interactions(id)).toEqual([]);
  expect(await readFile(file, 'utf8')).toBe('current\n');
  expect(model.requests('main')).toHaveLength(3);
  expect(model.request(2).view.messages.filter(item => item.role === 'tool' && item.callId === current.tool_call_id))
    .toEqual([expect.objectContaining({ text: expect.stringMatching(/\ncurrent\n$/) })]);
  const turns = await kap.turns(id);
  expect(turns).toMatchObject([{ outcome: 'interrupted' }, { outcome: 'completed' }]);
  for (const { client, after } of listeners) {
    await client.waitFor(frame => frame.type === 'interaction' && frame['interaction_id'] === current.interaction_id && frame['outcome'] === 'approved', { after });
    await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === id, { after });
    expect(client.turns(id)).toEqual(turns);
  }
});

async function resultOnDisk(home: TestHome, id: string, callId: string): Promise<boolean> {
  const sessions = join(home.dataDir, 'sessions');
  for (const workspace of await readdir(sessions)) {
    const wire = join(sessions, workspace, id, 'agents', 'main', 'wire.jsonl');
    if (!existsSync(wire)) continue;
    const lines = (await readFile(wire, 'utf8')).split('\n');
    return lines.slice(0, -1).some(line => {
      const record = JSON.parse(line) as { type: string; event?: { type: string; toolCallId?: string } };
      return record.type === 'context.append_loop_event' && record.event?.type === 'tool.result' && record.event.toolCallId === callId;
    });
  }
  return false;
}

processTest('a persisted tool result survives a crash before the reply without running the command again', { timeout: 90_000 }, async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'manual' }, promptPrediction: { enabled: false } });
  const file = join(testHome.workspace, 'ledger.txt');
  const command = "printf 'posted\\n' >> ledger.txt; cat ledger.txt";
  model.script(bash(command), held('after-append', say('Unfinished answer.')), say('The entry was posted.'));
  const server = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
  try {
    const { id } = await server.createSession();
    await server.prompt(id, 'Post the entry.');
    const approval = await server.waitForInteraction(id);
    const callId = model.callId(0, 0);
    expect(approval).toMatchObject({ kind: 'approval', tool_call_id: callId });
    expect(existsSync(file)).toBe(false);
    await server.answer(id, approval.interaction_id, { kind: 'approval', decision: 'approved' });
    const pending = await model.hold('after-append').reached();
    expect(await readFile(file, 'utf8')).toBe('posted\n');
    const results = pending.view.messages.filter(item => item.role === 'tool');
    expect(results).toEqual([expect.objectContaining({ callId, text: expect.stringMatching(/\nposted\n$/) })]);
    await until('the approved tool result to reach the session journal', () => resultOnDisk(testHome, id, callId));

    const pid = server.pid;
    await server.restart('crash');
    model.hold('after-append').release();
    expect(server.pid).not.toBe(pid);
    const socket = await server.connect();
    await socket.subscribe(id);
    const history = socket.turns(id);
    expect(history).toMatchObject([{ outcome: 'interrupted' }]);
    expect(history.flatMap(turn => turn.items).filter(item => item.type === 'tool_call')).toMatchObject([
      { item_id: callId, outcome: 'completed', output: 'posted\n' },
    ]);
    expect(await server.interactions(id)).toEqual([]);
    expect(model.requests('main')).toHaveLength(2);
    expect(await readFile(file, 'utf8')).toBe('posted\n');

    await server.prompt(id, 'What happened to the entry?');
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    expect(model.requests('main')).toHaveLength(3);
    expect(model.request(2).view.messages.filter(item => item.role === 'tool')).toEqual(results);
    expect(model.request(2).texts('assistant').join('\n')).not.toContain('Unfinished answer.');
    expect(await readFile(file, 'utf8')).toBe('posted\n');
  } finally {
    await server.close();
  }
});
