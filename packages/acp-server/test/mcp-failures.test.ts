import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type EditorFixtures, type EditorSession } from './_helpers/editor';

useNetworkGuard();

const T = { timeout: 30_000 };
const NOTICES = { session: { notices: {} } };
const MISSING = { name: 'shots', command: 'no-such-program-for-this-test', args: [], env: [] };
const MISSING_NOTICE = /^MCP server "shots" failed, so its tools are not available: .*no-such-program-for-this-test.*Send \/mcp/;

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const notices = (session: EditorSession) =>
  session.updates().flatMap((update) => (update.sessionUpdate === 'notice' ? [update.description] : []));

test('tells the user that an MCP server did not start, once', T, async ({ openEditor, model, testHome }) => {
  model.script(say('Hello.'), say('Bye.'));
  const { client, openSession } = await openEditor({ capabilities: NOTICES });
  const session = await openSession({ mcpServers: [MISSING] });
  await vi.waitFor(() => { expect(notices(session)).toEqual([expect.stringMatching(MISSING_NOTICE)]); }, 10_000);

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

  expect(session.shownTexts()).toEqual(['Hello.', expect.stringMatching(/MCP server "slow" failed.*missing TOKEN/)]);
});
