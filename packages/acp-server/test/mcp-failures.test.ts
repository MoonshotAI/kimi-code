import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getLiveSessionById, IAgentLifecycleService, IAgentMcpService, IEventBus, McpServerStatusChanged } from '@moonshot-ai/agent-core-v2';
import { call, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import type { TestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type EditorSession } from './_helpers/editor';

useNetworkGuard();

const T = { timeout: 30_000 };
const NOTICES = { session: { notices: {} } };
const MISSING = { name: 'shots', command: 'no-such-program-for-this-test', args: [], env: [] };
const MISSING_NOTICE = 'MCP server "shots" is not connected, so its tools are not available right now. Send /mcp to see why.';

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const notices = (session: EditorSession) =>
  session.updates().flatMap((update) => (update.sessionUpdate === 'notice' ? [update.description] : []));

function mcpStatus(client: TestClient, sessionId: string) {
  const bus = getLiveSessionById(client.server.core.accessor, sessionId)!.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IEventBus);
  return (name: string, status: 'pending' | 'connected' | 'failed') => {
    bus.publish(new McpServerStatusChanged({ agentId: 'main', server: { name, transport: 'stdio', status, toolCount: 0 } }));
  };
}

test('tells the user that an MCP server did not start, once', T, async ({ openEditor, model, testHome }) => {
  model.script(say('Hello.'), say('Bye.'));
  const { client, openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession({ mcpServers: [MISSING] });
  await vi.waitFor(() => { expect(notices(session)).toEqual([MISSING_NOTICE]); }, 10_000);

  await session.prompt('Hi.');
  await session.prompt('Go on.');
  expect(notices(session)).toHaveLength(1);

  await client.send('session/close', { sessionId: session.id });
  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [MISSING] });
  await vi.waitFor(() => { expect(notices(session)).toHaveLength(2); }, 10_000);
});

test('tells an editor without notices in a message, after the answer', T, async ({ openEditor, model, testHome }) => {
  await writeFile(join(testHome.workspace, 'slow.mjs'), "import { existsSync } from 'node:fs';\nsetInterval(() => { if (existsSync('fail')) { console.error('missing TOKEN'); process.exit(3); } }, 20);\n");
  model.script(held('answer', say('Hello.')));
  const { client, openSession } = await openEditor();
  const session = await openSession({ mcpServers: [{ name: 'slow', command: process.execPath, args: ['slow.mjs'], env: [] }] });
  const answer = session.prompt('Hi.');
  await model.hold('answer').reached();

  await writeFile(join(testHome.workspace, 'fail'), '');
  await vi.waitFor(async () => {
    const seen = await client.server.klient.session(session.id).agent('main').getMcpServers();
    expect(seen).toMatchObject([{ name: 'slow', status: 'failed' }]);
  }, 10_000);
  expect(session.shownTexts()).toEqual([]);
  model.hold('answer').release();
  await answer;

  await vi.waitFor(() => {
    expect(session.shownTexts()).toEqual(['Hello.', expect.stringMatching(/MCP server "slow" is not connected(?!.*TOKEN)/)]);
  }, 10_000);
});

test('waits for the end of an answer the agent started by itself', T, async ({ openEditor, model, testHome }) => {
  await writeFile(join(testHome.workspace, 'slow.mjs'), "import { existsSync } from 'node:fs';\nsetInterval(() => { if (existsSync('fail')) process.exit(3); }, 20);\n");
  model.script(
    call('Bash', { command: 'until [ -e finish ]; do sleep 0.05; done', run_in_background: true, description: 'quick task' }),
    say('Started.'),
    held('report', say(['The task ', 'is done.']), 1),
  );
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession({ mcpServers: [{ name: 'slow', command: process.execPath, args: ['slow.mjs'], env: [] }] });
  await session.prompt('Run it in the background.');
  await writeFile(join(testHome.workspace, 'finish'), '');
  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('The task '); }, 10_000);

  await writeFile(join(testHome.workspace, 'fail'), '');
  await vi.waitFor(async () => {
    const seen = await client.server.klient.session(session.id).agent('main').getMcpServers();
    expect(seen).toMatchObject([{ name: 'slow', status: 'failed' }]);
  }, 10_000);
  model.hold('report').release();

  await vi.waitFor(() => {
    expect(session.shownTexts().slice(1)).toEqual(['The task ', 'is done.', expect.stringContaining('MCP server "slow" is not connected')]);
  }, 10_000);
});

test('warns about a server that keeps crashing only once, and not again when the open session is resumed', T, async ({ openEditor, testHome }) => {
  await writeFile(join(testHome.workspace, 'crash.mjs'), "console.error(`crash at ${process.pid} ${Date.now()}`);\nprocess.exit(3);\n");
  const crashing = { name: 'crashing', command: process.execPath, args: ['crash.mjs'], env: [] };
  const { client, openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession({ mcpServers: [crashing] });
  await vi.waitFor(() => { expect(notices(session)).toHaveLength(1); }, 10_000);

  const reopen = { sessionId: session.id, cwd: testHome.workspace };
  const failed = async () => (await client.server.klient.session(session.id).agent('main').getMcpServers()).map(({ name, status }) => `${name} ${status}`).toSorted();
  await client.send('session/resume', { ...reopen, mcpServers: [crashing, MISSING] });
  await vi.waitFor(async () => { expect(await failed()).toEqual(['crashing failed', 'shots failed']); }, 10_000);
  await client.send('session/resume', { ...reopen, mcpServers: [crashing, MISSING] });
  await client.send('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text: '/mcp' }] });

  await vi.waitFor(() => {
    expect(notices(session)).toEqual([expect.stringContaining('"crashing"'), expect.stringContaining('"shots"')]);
  }, 10_000);
});

test('names the servers that fail together in one warning, without waiting for one that hangs', T, async ({ openEditor, testHome }) => {
  await writeFile(join(testHome.workspace, 'hangs.mjs'), 'setInterval(() => {}, 1000);\n');
  const hangs = { name: 'hangs', command: process.execPath, args: ['hangs.mjs'], env: [] };
  const { openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession({ mcpServers: [MISSING, hangs, { ...MISSING, name: 'files' }] });

  await vi.waitFor(() => {
    expect(notices(session)).toEqual([
      expect.stringMatching(/^MCP servers ("shots", "files"|"files", "shots") are not connected, so their tools are not available right now\./),
    ]);
  }, 10_000);
});

test('warns below the replayed messages when an open session is loaded with a server that does not start', T, async ({ openEditor, model, testHome }) => {
  model.script(say('Hello.'));
  const { client, openSession } = await openEditor();
  const session = await openSession();
  await session.prompt('Hi.');

  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [MISSING] });
  await vi.waitFor(() => { expect(session.shownTexts().slice(1)).toEqual(['Hello.', expect.stringContaining('MCP server "shots" is not connected')]); }, 10_000);
});

test('warns about a server that drops out only when it does not come back', T, async ({ openEditor }) => {
  const { client, openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession();
  const report = mcpStatus(client, session.id);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });

  report('shots', 'connected');
  report('shots', 'failed');
  vi.advanceTimersByTime(6000);
  report('shots', 'connected');
  vi.advanceTimersByTime(20_000);
  expect(notices(session)).toEqual([]);

  report('shots', 'failed');
  report('files', 'failed');
  vi.advanceTimersByTime(1000);
  await vi.waitFor(() => { expect(notices(session)).toEqual([expect.stringContaining('MCP server "files" is not connected')]); });
  vi.advanceTimersByTime(9000);
  await vi.waitFor(() => { expect(notices(session).slice(1)).toEqual([expect.stringContaining('MCP server "shots" is not connected')]); });
});

test('warns in a session opened while a server that keeps failing is being tried again', T, async ({ openEditor }) => {
  const { client, openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession();
  const status = vi.spyOn(getLiveSessionById(client.server.core.accessor, session.id)!.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentMcpService), 'list');
  const entry = { name: 'shots', transport: 'http', toolCount: 0 } as const;
  status.mockReturnValue([{ ...entry, status: 'pending' }]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  mcpStatus(client, session.id)('shots', 'pending');
  await vi.waitFor(() => {
    vi.advanceTimersByTime(2000);
    expect(status.mock.calls.length).toBeGreaterThan(3);
  });
  expect(notices(session)).toEqual([]);

  status.mockReturnValue([{ ...entry, status: 'failed', error: 'timed out' }]);
  await vi.waitFor(() => {
    vi.advanceTimersByTime(2000);
    expect(notices(session)).toEqual([MISSING_NOTICE]);
  });
});

test('waits for the end of a compaction', T, async ({ openEditor, model }) => {
  model.script(say('Hello.'));
  model.lane('compaction').script(held('summary', say('Summary.')));
  const { client, openSession } = await openEditor();
  const session = await openSession();
  await session.prompt('Hi.');
  const compacted = session.prompt('/compact');
  await model.hold('summary').reached();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  mcpStatus(client, session.id)('shots', 'failed');
  vi.advanceTimersByTime(1000);
  vi.useRealTimers();
  model.hold('summary').release();
  await compacted;

  await vi.waitFor(() => {
    expect(session.shownTexts().slice(1)).toEqual([
      expect.stringContaining('Compacting'),
      expect.stringContaining('Compaction completed'),
      expect.stringContaining('MCP server "shots"'),
    ]);
  }, 10_000);
});
