import { glob, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionNotification } from '@agentclientprotocol/sdk';
import { bash, httpError, read, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type SessionUpdate } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

async function shownAfterReopening(homeDir: string, workspace: string, sessionId: string): Promise<string[]> {
  const client = await createTestClient({ homeDir });
  onTestFinished(() => client.close());
  await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
  await client.send('session/load', { sessionId, cwd: workspace, mcpServers: [] });
  return client.sessionUpdates().flatMap((message) => {
    const { update } = message.params as SessionNotification;
    if (update.sessionUpdate === 'tool_call_update') return [`tool: ${update.status}`];
    if (update.sessionUpdate !== 'user_message_chunk' && update.sessionUpdate !== 'agent_message_chunk') return [];
    return update.content.type === 'text' ? [`${update.sessionUpdate === 'user_message_chunk' ? 'user' : 'agent'}: ${update.content.text}`] : [];
  });
}

test('replays the whole conversation of a compacted session', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  await writeFile(join(testHome.workspace, 'parser.ts'), 'parse();\n');
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(read('parser.ts'), say('It parses.'), say('It is tested.'), say('It is fast.'));
  model.lane('compaction').script(say('Summary one.'), say('Summary two.'));
  await session.prompt('What does it do?');
  await session.prompt('/compact');
  await session.prompt('Is it tested?');
  await session.prompt('/compact');
  await session.prompt('Is it fast?');
  await client.close();

  expect(await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id)).toEqual([
    'user: What does it do?',
    'tool: completed',
    'agent: It parses.',
    'user: Is it tested?',
    'agent: It is tested.',
    'user: Is it fast?',
    'agent: It is fast.',
  ]);
});

test.for(['compacted and then loaded', 'loaded and then compacted'])('gives a new command its own card after a session is %s, even when the model reuses a call id', { timeout: 30_000 }, async (order, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  model.script(bash('echo old one', { id: 'Bash_0' }), bash('echo old two', { id: 'Bash_1' }), say('Ran.'));
  model.lane('compaction').script(say('Summary.'));
  await session.prompt('Run both.');
  const steps = [
    () => session.prompt('/compact'),
    () => client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] }),
  ];
  for (const step of order === 'compacted and then loaded' ? steps : steps.toReversed()) await step();
  const cardIds = (updates: readonly SessionUpdate[]): string[] =>
    updates.flatMap((update) => (update.sessionUpdate === 'tool_call' ? [update.toolCallId] : []));
  const seen = session.updates().length;
  const replayed = new Set(cardIds(session.updates()));
  model.script(bash('echo new one', { id: 'Bash_0' }), say('One.'), bash('echo new two', { id: 'Bash_1' }), say('Two.'));

  await session.prompt('Run again.');
  await session.prompt('And again.');

  const fresh = cardIds(session.updates().slice(seen));
  expect(fresh).toHaveLength(2);
  expect(fresh.filter((id) => replayed.has(id))).toEqual([]);
});

test('replays the conversation once after a compaction that failed', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('It parses.'));
  model.lane('compaction').script(httpError(400, { message: 'The summary request was refused.' }));
  await session.prompt('What does it do?');
  await session.prompt('/compact');
  await client.close();

  expect(await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id)).toEqual(['user: What does it do?', 'agent: It parses.']);
});

test.for<{ damage: string; apply: (journal: string) => Promise<void> }>([
  { damage: 'emptied', apply: (journal) => writeFile(journal, '') },
  { damage: 'overwritten with garbage', apply: (journal) => writeFile(journal, Buffer.from([0, 159, 146, 150, 10, 0, 255, 10])) },
  { damage: 'deleted', apply: (journal) => rm(journal) },
  {
    damage: 'broken in the line of the answer',
    apply: async (journal) => {
      const lines = (await readFile(journal, 'utf8')).split('\n');
      const at = lines.findIndex((line) => line.includes('Blue it is.'));
      expect(at).toBeGreaterThan(0);
      lines[at] = lines[at]!.slice(0, 20);
      await writeFile(journal, lines.join('\n'));
    },
  },
])('does not open a session as if nothing were missing when its history file was $damage', { timeout: 30_000 }, async ({ apply }, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Blue it is.'), say('Noted.'));
  await session.prompt('My colour is blue.');
  await session.prompt('My animal is the otter.');
  await client.close();
  const journals: string[] = [];
  for await (const file of glob(`**/${session.id}/**/wire.jsonl`, { cwd: testHome.dataDir })) journals.push(file);
  expect(journals).toHaveLength(1);
  await apply(join(testHome.dataDir, journals[0]!));

  const reopened = await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id).then(
    (lines) => ({ failed: false, lines }),
    (error: unknown) => ({ failed: true, lines: [String(error)] }),
  );
  const told = reopened.lines.filter((line) => !['user: My colour is blue.', 'agent: Blue it is.', 'user: My animal is the otter.', 'agent: Noted.'].includes(line));

  expect(reopened.failed || told.length > 0).toBe(true);
});

test('lists the sessions of a folder under each path that leads to it', { timeout: 30_000 }, async ({ openEditor, testHome }) => {
  const { client } = await openEditor();
  const link = join(testHome.dataDir, 'linked');
  const other = join(testHome.dataDir, 'other');
  await symlink(testHome.workspace, link, 'junction');
  await mkdir(other);
  const open = async (cwd: string): Promise<string> =>
    ((await client.send('session/new', { cwd, mcpServers: [] })) as { sessionId: string }).sessionId;
  const listed = async (cwd: string): Promise<Set<string>> =>
    new Set(((await client.send('session/list', { cwd })) as { sessions: { sessionId: string }[] }).sessions.map(({ sessionId }) => sessionId));
  const [direct, linked, elsewhere] = [await open(testHome.workspace), await open(link), await open(other)];

  expect(await listed(testHome.workspace)).toEqual(new Set([direct, linked]));
  expect(await listed(link)).toEqual(new Set([direct, linked]));
  expect(await listed(other)).toEqual(new Set([elsewhere]));
  expect(await listed(join(testHome.dataDir, 'missing'))).toEqual(new Set());
});
