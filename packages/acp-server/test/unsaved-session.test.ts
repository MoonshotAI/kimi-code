import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { editorFixtures, type EditorFixtures } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

test('fails only the new session when it cannot be saved', { timeout: 30_000 }, async ({ openEditor, testHome, model }) => {
  const unhandled = vi.fn((error: Error) => error.message);
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => { process.off('unhandledRejection', unhandled); });
  model.script(say('Still here.'));
  const editor = await openEditor();
  const session = await editor.openSession();
  const project = join(testHome.root, 'other-project');
  await mkdir(project);
  const openProject = () => editor.client.send('session/new', { cwd: project, mcpServers: [] }) as Promise<{ sessionId: string }>;
  const sessions = join(testHome.dataDir, 'sessions');
  const others = await readdir(sessions);
  await editor.client.send('session/delete', { sessionId: (await openProject()).sessionId });
  const folder = join(sessions, (await readdir(sessions)).find((name) => !others.includes(name))!);
  await rm(folder, { recursive: true, force: true });
  await writeFile(folder, '');

  await expect(openProject()).rejects.toThrow('"code":-32603');

  expect(await session.prompt('Are you there?')).toMatchObject({ stopReason: 'end_turn' });
  expect(session.shownTexts()).toEqual(['Still here.']);
  expect(unhandled.mock.results.map(({ value }) => value)).toEqual([]);
});
