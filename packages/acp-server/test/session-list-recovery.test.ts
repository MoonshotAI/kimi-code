import { appendFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { editorFixtures, type EditorFixtures } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

test.for(['nobody else', 'another process'])('opens new sessions again after the session list could not be written, when %s wrote to it meanwhile', { timeout: 30_000 }, async (writer, { openEditor, model, testHome }) => {
  const { openSession } = await openEditor();
  await openSession();
  const list = join(testHome.dataDir, 'session_index.jsonl');
  await chmod(list, 0o444);
  await expect(openSession()).rejects.toThrow();
  await chmod(list, 0o644);
  if (writer === 'another process') {
    const other = { sessionId: 'session_other', sessionDir: join(testHome.dataDir, 'sessions', 'other', 'session_other'), workDir: testHome.workspace };
    await appendFile(list, `${JSON.stringify(other)}\n`);
  }

  const session = await openSession();
  model.script(say('Hello.'));
  await session.prompt('Hi.');
  expect(session.shownTexts()).toEqual(['Hello.']);
});
