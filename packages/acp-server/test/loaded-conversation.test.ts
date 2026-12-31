import { glob, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionNotification } from '@agentclientprotocol/sdk';
import { getLiveSessionById, IAgentLifecycleService, IAgentLoopService, IWireService, type IAgentScopeHandle } from '@moonshot-ai/agent-core-v2';
import { bash, call, held, httpError, read, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type EditorSession, type SessionUpdate } from './_helpers/editor';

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
  return shown(client.sessionUpdates().map((message) => (message.params as SessionNotification).update));
}

function shown(updates: readonly SessionUpdate[]): string[] {
  return updates.flatMap((update) => {
    if (update.sessionUpdate === 'notice') return [`notice: ${update.title}: ${update.description}`];
    if (update.sessionUpdate === 'tool_call_update') return [`tool: ${update.status}`];
    if (update.sessionUpdate !== 'user_message_chunk' && update.sessionUpdate !== 'agent_message_chunk') return [];
    return update.content.type === 'text' ? [`${update.sessionUpdate === 'user_message_chunk' ? 'user' : 'agent'}: ${update.content.text}`] : [];
  });
}

async function shownByLoading(client: TestClient, session: EditorSession, workspace: string): Promise<string[]> {
  const seen = session.updates().length;
  await client.send('session/load', { sessionId: session.id, cwd: workspace, mcpServers: [] });
  return shown(session.updates().slice(seen));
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

test('gives each card the same title after a session is reopened', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  const calls: Array<[string, Record<string, unknown>]> = [
    ['Bash', { command: 'true' }],
    ['TodoList', {}],
    ['TaskList', {}],
    ['TaskStop', { task_id: 'bash-missing' }],
    ['CronList', {}],
    ['CreateGoal', { objective: 'Test the parser.' }],
    ['GetGoal', {}],
    ['UpdateGoal', { status: 'complete' }],
  ];
  model.script(...calls.map(([name, args]) => call(name, args)), say('Done.'));
  await session.prompt('Use every tool.');
  const titles = (updates: readonly SessionUpdate[]): unknown[] => {
    const cards = new Map<string, unknown>();
    for (const update of updates) {
      if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && typeof update.title === 'string') cards.set(update.toolCallId, update.title);
    }
    return [...cards.values()];
  };
  const live = titles(session.updates());
  const seen = session.updates().length;

  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });

  expect(live).toHaveLength(calls.length);
  expect(live).not.toContain('TaskList');
  expect(titles(session.updates().slice(seen))).toEqual(live);
});

test.for(['close', 'disconnect'] as const)('keeps what was already said when the server ends in the middle of an answer: %s', { timeout: 30_000 }, async (ending, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(held('rest', say(['It parses ', 'and prints.']), 1));
  const answered = session.prompt('What does it do?').catch(() => undefined);
  await vi.waitFor(() => { expect(session.shownTexts().join('')).toBe('It parses '); });

  await client[ending]();
  void answered;

  expect(await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id)).toEqual(['user: What does it do?', 'agent: It parses ']);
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

const editors = [
  { shows: 'a notice', capabilities: { session: { notices: {} } }, warning: (title: string, text: string) => `notice: ${title}: ${text}` },
  { shows: 'a message', capabilities: {}, warning: (_title: string, text: string) => `agent: \n\nWarning: ${text}\n\n` },
];

function agentOf(client: TestClient, sessionId: string): IAgentScopeHandle {
  return getLiveSessionById(client.server.core.accessor, sessionId)!.accessor.get(IAgentLifecycleService).handleOf('main')!;
}

test.for(editors)('says with $shows that the earlier messages cannot be shown, and lets the conversation go on', { timeout: 30_000 }, async ({ capabilities, warning }, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ capabilities });
  const session = await openSession();
  model.script(say('Blue it is.'));
  await session.prompt('My colour is blue.');
  const broken = vi.spyOn(agentOf(client, session.id).accessor.get(IAgentLoopService), 'messages').mockImplementation(() => { throw new RangeError('Invalid string length'); });

  const notice = await shownByLoading(client, session, testHome.workspace);
  broken.mockRestore();

  expect(notice).toEqual([warning('Earlier messages not shown', 'The earlier messages of this session could not be shown here. You can still continue the session.')]);
  model.script(say('Still blue.'));
  await session.prompt('Which colour?');
  const sent = JSON.stringify(model.requests('main').at(-1)!.body);
  expect(sent).toContain('My colour is blue.');
  expect(sent).toContain('Blue it is.');
  expect(sent).not.toContain('could not be shown');
  const conversation = ['user: My colour is blue.', 'agent: Blue it is.', 'user: Which colour?', 'agent: Still blue.'];
  expect(await shownByLoading(client, session, testHome.workspace)).toEqual(conversation);
  await client.close();
  expect(await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id)).toEqual(conversation);
});

test.for(editors)('says with $shows that only the messages from before a compaction are missing', { timeout: 30_000 }, async ({ capabilities, warning }, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ capabilities });
  const session = await openSession();
  model.script(say('It parses.'), say('It is fast.'));
  model.lane('compaction').script(say('Summary.'));
  await session.prompt('What does it do?');
  await session.prompt('/compact');
  await session.prompt('Is it fast?');
  const broken = vi.spyOn(agentOf(client, session.id).accessor.get(IWireService), 'readJournalChain').mockImplementation(() => { throw new Error('EIO: i/o error, read'); });

  const partial = await shownByLoading(client, session, testHome.workspace);
  broken.mockRestore();

  expect(partial[0]).toBe(warning('Some earlier messages not shown', 'Some earlier messages of this session could not be shown here. You can still continue the session.'));
  expect(partial).not.toContain('agent: It parses.');
  expect(partial.slice(-2)).toEqual(['user: Is it fast?', 'agent: It is fast.']);
  const conversation = ['user: What does it do?', 'agent: It parses.', 'user: Is it fast?', 'agent: It is fast.'];
  expect(await shownByLoading(client, session, testHome.workspace)).toEqual(conversation);
  await client.close();
  expect(await shownAfterReopening(testHome.dataDir, testHome.workspace, session.id)).toEqual(conversation);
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
