import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import type { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import type { ProjectThreadRecord, ThreadWorkspace } from '#/features/project/projectTypes';

import { type ProjectEngine, projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';
import { commit, git, initRepo, write } from './worktree/gitRepo';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

interface Folders {
  readonly engine: ProjectEngine;
  readonly main: string;
  readonly ofAlpha: string;
}

/** A project whose sub-session Alpha works in a worktree, while notes.md in the main folder has a change of the user. */
async function openWithWorktree(open: ProjectEngineFixtures['open']): Promise<Folders> {
  let ofAlpha = '';
  const acquire: IProjectWorktreeService['acquire'] = async () => {
    const workspace: ThreadWorkspace = {
      kind: 'worktree',
      worktreeId: 'wt-1',
      path: ofAlpha,
      branch: 'kimi/alpha',
      baseRef: 'main',
      baseCommit: git(ofAlpha, 'rev-parse', 'HEAD'),
      link: 'attached',
    };
    return { kind: 'ready', workspace, notes: [] };
  };
  const engine = await open({ worktrees: { acquire } });
  const main = engine.home.workspace;
  initRepo(main);
  commit(main, 'notes.md', 'first\n');
  commit(main, 'app.ts', 'app\n');
  ofAlpha = join(engine.home.home, 'alpha');
  git(main, 'worktree', 'add', '-q', '-b', 'kimi/alpha', ofAlpha);
  appendFileSync(join(main, 'notes.md'), 'of the user\n');
  return { engine, main, ofAlpha };
}

async function finished(engine: ProjectEngine, id: string): Promise<ProjectThreadRecord> {
  await engine.untilStatus(id, 'idle');
  await until('the report is sent', () => engine.model.lane('main').requests().length > 0);
  return engine.thread(id);
}

test('what the user and merges change in the main folder is not blamed on a sub-session at work', async ({ open, model }) => {
  const { engine, main, ofAlpha } = await openWithWorktree(open);
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(
    bash('echo dark > theme.css'),
    held('at work', bash('echo darker >> theme.css')),
    bash(`cat "${main}/app.ts"`),
    say('Done.'),
  );
  const { id } = await engine.create('Alpha');
  await model.hold('at work').reached();

  git(main, 'commit', '--quiet', '--only', '-m', 'notes of the user', '--', ':(literal)notes.md');
  git(main, 'branch', 'kimi/beta');
  git(main, 'worktree', 'add', '-q', join(engine.home.home, 'beta'), 'kimi/beta');
  const merged = commit(join(engine.home.home, 'beta'), 'notes.md', 'of Beta\n');
  git(main, 'merge', '--quiet', '--ff-only', merged);
  write(main, 'app.ts', 'edited by the user\n');
  model.hold('at work').release();

  expect((await finished(engine, id)).mainFolderChanges).toBeUndefined();
  expect(readFileSync(join(ofAlpha, 'theme.css'), 'utf8')).toBe('dark\ndarker\n');
  expect(model.lane('main').requests()[0]!.rawBody).toContain('finished its turn');
  expect(model.lane('main').requests()[0]!.rawBody).not.toContain('files in the main folder');
});

test('a sub-session that writes into the main folder with a command is reported', async ({ open, model }) => {
  const { engine, main } = await openWithWorktree(open);
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(
    bash(`cd "${main}" && node -e "fs.appendFileSync('app.ts', 'x')"`),
    bash(`git -C "${main}" checkout -- notes.md`),
    say('Done.'),
  );
  const { id } = await engine.create('Alpha');

  expect((await finished(engine, id)).mainFolderChanges?.files).toEqual(['app.ts', 'notes.md']);
  expect(readFileSync(join(main, 'app.ts'), 'utf8')).toBe('app\nx');
  expect(model.lane('main').requests()[0]!.rawBody).toContain('It changed files in the main folder');
});
