import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { held, httpError, read, say, withUsage } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type EditorFixtures, type EditorSession } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures & { session: EditorSession }>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
  session: async ({ openEditor, testHome }, use) => {
    await writeFile(join(testHome.workspace, 'parser.ts'), 'export const parser = 1;');
    const editor = await openEditor({
      modelOptions: { maxContextSize: 40_000 },
      config: { loopControl: { compaction_trigger_ratio: 0.7, compaction_max_attempts: 1 } },
    });
    await use(await editor.openSession());
  },
});

test('tells the user an automatic compaction started and finished without asking for a retry', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(say('Summary: the parser was read.'));
  model.script(withUsage({ input: 30_000, output: 10 }, read('parser.ts')), say('It returns a tree.'));

  expect(await session.prompt('Explain the parser.')).toEqual({ stopReason: 'end_turn' });

  expect(session.shownTexts()).toEqual([
    'Compacting conversation context…',
    expect.stringMatching(/^Compaction completed\.\n/),
    'It returns a tree.',
  ]);
});

test('tells the user why a requested compaction failed', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(httpError(400, { message: 'The summary request was refused.' }));
  model.script(say('The parser reads tokens.'));
  await session.prompt('Explain the parser.');

  await session.prompt('/compact');

  await vi.waitFor(() => {
    expect(session.shownTexts().at(-1)).toMatch(/^Compaction failed: .*The summary request was refused\./);
  }, { timeout: 10_000 });
});

test('reports a compaction the user stopped as cancelled, not failed', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(withUsage({ input: 30_000, output: 10 }, read('parser.ts')));
  const answer = session.prompt('Explain the parser.');
  await model.hold('summary').reached();

  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  expect(session.shownTexts()).toEqual(['Compacting conversation context…', 'Compaction cancelled.']);
});

test('does not blame compaction for a prompt that failed on its own', { timeout: 30_000 }, async ({ session, model }) => {
  model.script(httpError(400, { message: 'The request was refused.' }));

  await expect(session.prompt('Explain the parser.')).rejects.toThrow('The request was refused.');
  await session.prompt('/status');

  expect(session.shownTexts()).toEqual([expect.stringContaining('(thinking:')]);
});
