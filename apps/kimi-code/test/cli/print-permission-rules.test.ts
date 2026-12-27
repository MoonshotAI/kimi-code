import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { askUserQuestion, bash, say, write } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { preparePrintRun, restoreAfterPrintRuns, startPrint } from '../helpers/print-run';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

restoreAfterPrintRuns();

test.for(['manual', 'yolo'] as const)('kimi -p edits files, runs risky commands and asks nobody when default_permission_mode is %s', { timeout: TIMEOUTS.server }, async (defaultPermissionMode, { model, testHome }) => {
  const notes = join(testHome.workspace, 'notes.txt');
  await mkdir(join(testHome.workspace, 'build'));
  model.script(
    write({ path: notes, content: 'kept\n' }),
    bash('rm -rf build'),
    askUserQuestion({ questions: [{ question: 'Which one?', options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }] }] }),
    say('Done'),
  );
  await preparePrintRun(testHome, model, { defaultPermissionMode });

  const run = startPrint('Tidy up.');
  await run.done;

  expect(await readFile(notes, 'utf8')).toBe('kept\n');
  expect(existsSync(join(testHome.workspace, 'build'))).toBe(false);
  expect(model.requests('main')[3]?.texts('tool').at(-1)).toContain('AskUserQuestion is disabled');
  expect(run.stdout.text()).toBe('• Done\n\n');
});

test('kimi -p refuses what deny rules of the user and the project name, in new and continued sessions, and runs what an ask rule names', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(bash('git push origin main'), bash('npm publish'), bash('echo asked'), say('First'), bash('git push origin main'), say('Second'));
  await mkdir(join(testHome.workspace, '.kimi-code'));
  await writeFile(join(testHome.workspace, '.kimi-code', 'local.toml'), '[[permission.rules]]\ndecision = "deny"\npattern = "Bash(npm publish*)"\n');
  await preparePrintRun(testHome, model, {
    extra: {
      permission: {
        rules: [
          { decision: 'allow', pattern: 'Bash' },
          { decision: 'ask', pattern: 'Bash(echo*)' },
          { decision: 'deny', pattern: 'Bash(git push*)' },
        ],
      },
    },
  });

  await startPrint('Release it.').done;
  await startPrint('Try again.', { continue: true }).done;

  const denied = expect.stringContaining('Tool "Bash" was denied by permission rule.');
  expect(model.requests('main')[3]?.texts('tool')).toEqual([denied, denied, expect.stringContaining('asked')]);
  expect(model.requests('main')[5]?.texts('tool').at(-1)).toEqual(denied);
});
