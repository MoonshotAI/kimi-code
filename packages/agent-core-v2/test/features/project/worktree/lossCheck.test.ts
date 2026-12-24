import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ProjectWorktreeRecord } from '#/features/project/projectWorktrees';
import { checkLoss, toWorktreeLossCheck, type LossReport } from '#/features/project/worktree/lossCheck';
import { ProjectGit } from '#/features/project/worktree/projectGit';
import { stampOf } from '#/features/project/worktree/worktreeFiles';

import { commit, createTestRepo, git, initRepo, localEnvironments, recordOf, write, type TestRepo } from './gitRepo';

describe('worktree loss check', () => {
  let env: TestRepo;
  let worktree: string;
  let record: ProjectWorktreeRecord;
  const projectGit = new ProjectGit(localEnvironments());

  beforeEach(() => {
    env = createTestRepo();
    worktree = join(env.home, 'worktrees', '1224-abcd');
    const lock = ['--lock', '--reason', 'Kimi Code project worktree'];
    git(env.repo, 'worktree', 'add', '-q', ...lock, '-b', 'kimi/1224-abcd', worktree);
    record = recordOf(env.repo, worktree);
  });

  afterEach(() => env.dispose());

  function check(overrides: Partial<ProjectWorktreeRecord> = {}): Promise<LossReport> {
    record = { ...record, ...overrides };
    return checkLoss(projectGit, record, { mainPath: env.repo, homeDir: env.home });
  }

  async function filesAtRisk(): Promise<string[]> {
    const report = await check();
    expect(report.error).toBeUndefined();
    expect(report.checked).toBe(true);
    return report.files.map((file) => file.path);
  }

  it('finds nothing to lose in an untouched worktree', async () => {
    const report = await check();
    expect(toWorktreeLossCheck(report, record, false)).toEqual({
      worktreeId: record.id,
      checked: true,
      uncommittedFiles: [],
      unmergedCommits: 0,
      mergeInProgress: false,
      submoduleWork: false,
      inUse: false,
    });
    expect(report.commits.branchMerged).toBe(true);
  });

  describe('files', () => {
    it('counts changed, staged, deleted and untracked files, also inside new folders', async () => {
      commit(worktree, 'gone.txt', 'x\n');
      write(worktree, 'README.md', 'changed\n');
      write(worktree, 'new/deep/file.txt', 'new\n');
      write(worktree, 'staged.txt', 'staged\n');
      git(worktree, 'add', 'staged.txt');
      rmSync(join(worktree, 'gone.txt'));
      expect(await filesAtRisk()).toEqual(['README.md', 'gone.txt', 'new/deep/file.txt', 'staged.txt']);
    });

    it('counts untracked files when the repository hides them from git status', async () => {
      git(env.repo, 'config', 'status.showUntrackedFiles', 'no');
      write(worktree, 'notes.txt', 'mine\n');
      expect(await filesAtRisk()).toEqual(['notes.txt']);
    });

    it('counts edits hidden with assume-unchanged and skip-worktree', async () => {
      git(worktree, 'update-index', '--assume-unchanged', 'README.md');
      git(worktree, 'update-index', '--skip-worktree', '.gitignore');
      expect(await filesAtRisk()).toEqual([]);
      write(worktree, 'README.md', 'hidden edit\n');
      write(worktree, '.gitignore', '.env\nlocal/\nnode_modules/\ndist/\nmore\n');
      expect(await filesAtRisk()).toEqual(['.gitignore', 'README.md']);
    });

    it('tells an edited .env from an unchanged copy', async () => {
      write(worktree, '.env', 'KEY=1\n');
      record = { ...record, includedFiles: [{ path: '.env', sha256: await stampOf(worktree, '.env') }] };
      expect(await filesAtRisk()).toEqual([]);
      write(worktree, '.env', 'KEY=2\n');
      expect(await filesAtRisk()).toEqual(['.env']);
    });

    it('does not count an ignored file that the main folder holds with the same content', async () => {
      write(env.repo, '.env', 'KEY=1\n');
      write(worktree, '.env', 'KEY=1\n');
      expect(await filesAtRisk()).toEqual([]);
      write(env.repo, '.env', 'KEY=changed\n');
      expect(await filesAtRisk()).toEqual(['.env']);
    });

    it('counts files in ignored folders, except when the ignored folder itself is rebuildable', async () => {
      write(worktree, 'local/data/app.db', 'rows\n');
      write(worktree, 'local/node_modules/x/index.js', 'x\n');
      write(worktree, 'node_modules/x/index.js', 'x\n');
      write(worktree, 'packages/a/dist/index.js', 'x\n');
      expect(await filesAtRisk()).toEqual(['local/data/app.db', 'local/node_modules/x/index.js']);
    });

    it('counts a rebuildable folder that is not ignored', async () => {
      write(worktree, 'build/notes.md', 'mine\n');
      expect(await filesAtRisk()).toEqual(['build/notes.md']);
    });

    it('reports an ignored folder with very many files as one entry', async () => {
      mkdirSync(join(worktree, 'local'));
      for (let i = 0; i < 2_001; i++) writeFileSync(join(worktree, 'local', `${i}.txt`), '');
      expect(await filesAtRisk()).toEqual(['local/']);
    });

    it('does not count files the setup script changed until somebody changes them again', async () => {
      write(worktree, 'README.md', 'by setup\n');
      record = { ...record, includedFiles: [{ path: 'README.md', sha256: await stampOf(worktree, 'README.md') }] };
      const report = await check();
      expect(report.files).toEqual([]);
      expect(report.gitNeedsForce).toBe(true);
      git(worktree, 'add', 'README.md');
      expect(await filesAtRisk()).toEqual(['README.md']);
    });

    it('counts a repository nested in the worktree', async () => {
      const nested = join(worktree, 'nested');
      initRepo(nested);
      commit(nested, 'a.txt', 'a\n');
      expect(await filesAtRisk()).toEqual(['nested/']);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'answers "could not check" when a folder cannot be read',
      async () => {
        write(worktree, 'secret/file.txt', 'mine\n');
        chmodSync(join(worktree, 'secret'), 0o000);
        const report = await check();
        chmodSync(join(worktree, 'secret'), 0o755);
        expect(report.checked).toBe(false);
        expect(report.error).toBeDefined();
      },
    );
  });

  describe('commits', () => {
    it('counts commits that are not in the target branch', async () => {
      commit(worktree, 'a.txt', 'a\n');
      commit(worktree, 'b.txt', 'b\n');
      const report = await check();
      expect(report.commits.unmerged).toBe(2);
      expect(report.commits.branchMerged).toBe(false);
      expect((await check({ leftOnBranch: true, leftCommits: [git(worktree, 'rev-parse', 'HEAD')] })).commits).toMatchObject({
        unmerged: 2,
        unmergedSinceLeft: 0,
      });
    });

    it('sees a merge, also after the target moved on', async () => {
      commit(worktree, 'a.txt', 'a\n');
      git(env.repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'kimi/1224-abcd');
      commit(env.repo, 'later.txt', 'later\n');
      const report = await check();
      expect(report.commits.unmerged).toBe(0);
      expect(report.commits.branchMerged).toBe(true);
    });

    it('sees a squash merge', async () => {
      commit(worktree, 'a.txt', 'a\n');
      commit(worktree, 'b.txt', 'b\n');
      git(env.repo, 'merge', '-q', '--squash', 'kimi/1224-abcd');
      git(env.repo, 'commit', '-q', '-m', 'squashed');
      const { commits } = await check();
      expect(commits).toMatchObject({ unmerged: 0, branchMerged: false });
      expect(commits.landed).toEqual([git(worktree, 'rev-parse', 'HEAD')]);
    });

    it('sees a squash merge of several commits to the same file, but keeps the branch', async () => {
      for (const text of ['one\n', 'two\n', 'three\n']) commit(worktree, 'README.md', text);
      git(env.repo, 'merge', '-q', '--squash', 'kimi/1224-abcd');
      git(env.repo, 'commit', '-q', '-m', 'squashed');
      commit(env.repo, 'other.txt', 'later\n');
      expect((await check()).commits).toMatchObject({ unmerged: 0, branchMerged: false });
    });

    it('is not sure after the target changed the same lines again, unless it saw the merge before', async () => {
      const tip = commit(worktree, 'README.md', 'thread\n');
      git(env.repo, 'merge', '-q', '--squash', 'kimi/1224-abcd');
      git(env.repo, 'commit', '-q', '-m', 'squashed');
      commit(env.repo, 'README.md', 'changed again\n');
      expect((await check()).commits).toMatchObject({ unmerged: 1, branchMerged: false });
      expect((await check({ landedCommits: [tip] })).commits).toMatchObject({ unmerged: 0, branchMerged: false });
    });

    it('frees the folder but not the branch for a commit and its revert', async () => {
      commit(worktree, 'a.txt', 'a\n');
      git(worktree, 'revert', '--no-edit', 'HEAD');
      expect((await check()).commits).toMatchObject({ unmerged: 0, branchMerged: false });
    });

    it('lets an empty branch go', async () => {
      commit(env.repo, 'later.txt', 'later\n');
      expect((await check()).commits).toMatchObject({ unmerged: 0, landed: [], branchMerged: true });
    });

    it('compares with the target branch of the remote as last fetched, also without tracking', async () => {
      const remote = join(env.root, 'remote.git');
      git(env.root, 'init', '-q', '--bare', '-b', 'main', remote);
      git(env.repo, 'remote', 'add', 'origin', remote);
      git(env.repo, 'push', '-q', 'origin', 'main');
      commit(worktree, 'a.txt', 'a\n');
      commit(worktree, 'a.txt', 'b\n');
      const other = join(env.root, 'other');
      git(env.root, 'clone', '-q', remote, other);
      git(other, 'config', 'user.email', 'test@example.com');
      git(other, 'config', 'user.name', 'Test');
      commit(other, 'a.txt', 'b\n', 'squashed on the server');
      git(other, 'push', '-q', 'origin', 'main');
      expect((await check()).commits.unmerged).toBe(2);
      git(env.repo, 'fetch', '-q', 'origin');
      expect((await check()).commits).toMatchObject({ unmerged: 0, branchMerged: false });
    });

    it('does not count commits that were only pushed', async () => {
      const remote = join(env.root, 'remote.git');
      git(env.root, 'init', '-q', '--bare', remote);
      git(env.repo, 'remote', 'add', 'origin', remote);
      git(env.repo, 'push', '-q', '-u', 'origin', 'main');
      commit(worktree, 'a.txt', 'a\n');
      git(worktree, 'push', '-q', '-u', 'origin', 'kimi/1224-abcd');
      expect((await check()).commits.unmerged).toBe(1);
      git(worktree, 'push', '-q', 'origin', 'HEAD:main');
      expect((await check()).commits.unmerged).toBe(0);
    });

    it('does not blame a thread for commits of the branch it started from', async () => {
      git(env.repo, 'switch', '-q', '-c', 'feature');
      const base = commit(env.repo, 'feature.txt', 'f\n');
      git(env.repo, 'switch', '-q', 'main');
      git(worktree, 'reset', '-q', '--hard', 'feature');
      expect((await check({ baseRef: 'feature', baseCommit: base })).commits.unmerged).toBe(0);
      git(env.repo, 'branch', '-q', '-D', 'feature');
      expect((await check()).commits.unmerged).toBe(1);
    });

    it('finds commits on no branch, even when the work was left on its branch', async () => {
      git(worktree, 'checkout', '-q', '--detach');
      commit(worktree, 'a.txt', 'a\n');
      const report = await check({ leftOnBranch: true });
      expect(report.commits.orphaned).toBe(1);
      expect(toWorktreeLossCheck(report, record, false).unmergedCommits).toBe(1);
    });

    it('counts all commits of the thread when the target branch is gone', async () => {
      commit(worktree, 'a.txt', 'a\n');
      git(env.repo, 'branch', '-m', 'main', 'trunk');
      expect((await check()).commits.unmerged).toBe(1);
    });
  });

  it.each([
    ['merge', (dir: string) => git(dir, 'merge', 'side')],
    ['rebase', (dir: string) => git(dir, 'rebase', 'side')],
    ['cherry-pick', (dir: string) => git(dir, 'cherry-pick', 'side')],
    ['bisect', (dir: string) => git(dir, 'bisect', 'start')],
  ])('sees a %s in progress', async (_name, start) => {
    git(env.repo, 'switch', '-q', '-c', 'side');
    commit(env.repo, 'README.md', 'side\n');
    git(env.repo, 'switch', '-q', 'main');
    commit(worktree, 'README.md', 'thread\n');
    try {
      start(worktree);
    } catch {}
    expect((await check()).mergeInProgress).toBe(true);
  });

  it('finds commits, stashes and files that live only in a submodule', async () => {
    const library = join(env.root, 'library');
    initRepo(library);
    commit(library, 'lib.txt', 'lib\n');
    git(worktree, 'submodule', '-q', 'add', library, 'lib');
    git(worktree, 'commit', '-q', '-m', 'add lib');
    const inner = join(worktree, 'lib');
    git(inner, 'config', 'user.email', 'test@example.com');
    git(inner, 'config', 'user.name', 'Test');
    const clean = await check();
    expect(clean.submoduleWork).toBe(false);
    expect(clean.gitNeedsForce).toBe(true);

    write(inner, 'lib.txt', 'edited\n');
    expect((await check()).submoduleWork).toBe(true);
    git(inner, 'stash', '-q');
    expect((await check()).submoduleWork).toBe(true);
    git(inner, 'stash', 'drop', '-q');
    expect((await check()).submoduleWork).toBe(false);

    commit(inner, 'lib.txt', 'committed\n');
    git(worktree, 'commit', '-q', '-am', 'bump lib');
    const bumped = await check();
    expect(bumped.files).toEqual([]);
    expect(bumped.submoduleWork).toBe(true);
  });

  it('does not count a release tag of a submodule that the main folder has too', async () => {
    const library = join(env.root, 'library');
    initRepo(library);
    commit(library, 'lib.txt', 'lib\n');
    git(library, 'switch', '-q', '-c', 'release');
    commit(library, 'lib.txt', 'released\n');
    git(library, 'tag', 'v1');
    git(library, 'switch', '-q', 'main');
    git(library, 'branch', '-q', '-D', 'release');
    git(env.repo, 'submodule', '-q', 'add', library, 'lib');
    git(join(env.repo, 'lib'), 'fetch', '-q', '--tags');
    git(env.repo, 'commit', '-q', '-m', 'add lib');
    git(worktree, 'merge', '-q', 'main');
    git(worktree, 'submodule', '-q', 'update', '--init');
    git(join(worktree, 'lib'), 'fetch', '-q', '--tags');
    expect((await check()).submoduleWork).toBe(false);
  });

  it.runIf(process.platform === 'linux')('answers "could not check" for a name that is not UTF-8', async () => {
    writeFileSync(Buffer.concat([Buffer.from(`${worktree}/`), Buffer.from([0x66, 0xff, 0x2e, 0x74])]), 'mine\n');
    expect((await check()).checked).toBe(false);
  });

  describe('folder', () => {
    it('is missing after somebody deleted it, and its commits are still counted', async () => {
      commit(worktree, 'a.txt', 'a\n');
      rmSync(worktree, { recursive: true });
      const report = await check();
      expect(report).toMatchObject({ folder: 'missing', checked: true });
      expect(report.commits.unmerged).toBe(1);
    });

    it('is offline when its custom parent folder is gone', async () => {
      const report = await check({ path: join(env.root, 'drive', 'worktrees', 'x') });
      expect(report).toMatchObject({ folder: 'offline', checked: false });
    });

    it('is broken when it no longer belongs to the repository', async () => {
      rmSync(join(worktree, '.git'));
      expect(await check()).toMatchObject({ folder: 'broken', checked: false });
      rmSync(worktree, { recursive: true });
      symlinkSync(env.repo, worktree);
      expect(await check()).toMatchObject({ folder: 'broken', checked: false });
    });

    it('cannot be checked without its repository', async () => {
      renameSync(env.repo, join(env.root, 'elsewhere'));
      expect((await check()).checked).toBe(false);
    });
  });
});
