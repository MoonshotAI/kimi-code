import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionNotification } from '@agentclientprotocol/sdk';
import { httpError, read, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures } from './_helpers/editor';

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
