import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import {
  CAN_HOLD_A_PATH,
  createGitRepositoryTemplate,
  gitOutput,
  holdPathIn,
  startHangingGitRemote,
  type GitRepositoryTemplate,
  type HangingGitRemote,
} from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { isDirty, listLocalBranches, resolveRemoteRef } from '../../src/services/worktrees/gitRefs';
import {
  WorktreeCreation,
  abbreviateHome,
  displayCommand,
  plannedRecreationSteps,
  recreateWorktree,
  removeWorktreeArtifacts,
  type SetupProgress,
  type WorktreeCreationOptions,
} from '../../src/services/worktrees/worktreeSetup';

describe('worktree setup engine', () => {
  let scratch: string;
  let template: GitRepositoryTemplate;
  let hangingRemote: HangingGitRemote;

  beforeAll(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'kimi-worktree-setup-')));
    template = await createGitRepositoryTemplate({ files: { 'README.md': 'hello\n' } });
    hangingRemote = await startHangingGitRemote();
  });

  afterAll(async () => {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await template.dispose();
    await hangingRemote.close();
  });

  function createRepo(name: string): Promise<string> {
    return template.copyTo(join(scratch, name));
  }

  function progressOf(creation: WorktreeCreation): SetupProgress {
    return { steps: creation.plannedSteps(), commandsRan: 0, notify: () => {} };
  }

  function plan(root: string, name: string, options: Partial<WorktreeCreationOptions> = {}): Promise<WorktreeCreation> {
    return WorktreeCreation.plan({
      repoRoot: root,
      projectDir: join(scratch, `${name}-worktrees`),
      osHomeDir: scratch,
      request: { source_branch: 'main' },
      ...options,
    });
  }

  function run(creation: WorktreeCreation, progress = progressOf(creation)) {
    return creation.run(progress, new AbortController().signal);
  }

  async function worktreeHeldDeepInside(name: string) {
    const root = await createRepo(name);
    const target = { path: join(scratch, `${name}-worktrees`, '1207-0001'), branch: 'kimi/1207-0001' };
    gitOutput(root, 'worktree', 'add', '-q', '-b', target.branch, target.path);
    const held = await holdPathIn(join(target.path, 'node_modules', 'pkg', 'dist'));
    onTestFinished(() => held.release());
    return { root, target, held };
  }

  it('abbreviates the home directory and quotes only what needs quoting', () => {
    const home = join(scratch, 'dev');
    const worktree = join(home, '.kimi-code', 'worktrees', 'app', '1109-a3f2');
    const other = join(scratch, 'developer', 'x');
    expect(abbreviateHome(worktree, home)).toBe(`~${sep}${join('.kimi-code', 'worktrees', 'app', '1109-a3f2')}`);
    expect(abbreviateHome(home, home)).toBe('~');
    expect(abbreviateHome(other, home)).toBe(other);
    expect(
      displayCommand('git', ['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']),
    ).toBe('git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main');
    expect(displayCommand('git', ['worktree', 'add', '~/my project/x', "it's"])).toBe(
      `git worktree add '~/my project/x' 'it'\\''s'`,
    );
  });

  it('avoids names taken by local branches, remote-tracking branches and directories', async () => {
    const root = await createRepo('collide');
    gitOutput(root, 'branch', 'kimi/0102-beef');
    gitOutput(root, 'update-ref', 'refs/remotes/origin/kimi/0102-beef-2', 'HEAD');
    gitOutput(root, 'remote', 'add', 'origin', join(scratch, 'nowhere.git'));
    const projectDir = join(scratch, 'collide-worktrees');
    await mkdir(join(projectDir, '0102-beef-3'), { recursive: true });

    const creation = await plan(root, 'collide', { now: () => new Date(2026, 0, 2), randomSuffix: () => 'beef' });
    expect(creation.target).toEqual({
      branch: 'kimi/0102-beef-4',
      path: join(projectDir, '0102-beef-4'),
    });
    expect(creation.plannedSteps()).toEqual([
      {
        kind: 'create',
        state: 'pending',
        ref: 'main',
        command: process.platform === 'win32'
          ? `git worktree add --no-track -b kimi/0102-beef-4 '~\\collide-worktrees\\0102-beef-4' refs/heads/main`
          : 'git worktree add --no-track -b kimi/0102-beef-4 ~/collide-worktrees/0102-beef-4 refs/heads/main',
      },
    ]);

    expect(await run(creation)).toMatchObject({
      kind: 'done',
      value: { branch: 'kimi/0102-beef-4', base: { ref: 'main', remote: false } },
    });
    expect(gitOutput(join(projectDir, '0102-beef-4'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(
      'kimi/0102-beef-4',
    );
  });

  it('leaves the worktree of a setup that picked the same name first untouched', async () => {
    const root = await createRepo('same-name');
    const fixed = { now: () => new Date(2026, 0, 2), randomSuffix: () => 'cafe' };
    const [first, second] = [await plan(root, 'same-name', fixed), await plan(root, 'same-name', fixed)];
    expect(second.target).toEqual(first.target);

    expect(await run(first)).toMatchObject({ kind: 'done' });
    const progress = progressOf(second);
    expect(await run(second, progress)).toMatchObject({ kind: 'failed', step: 'create' });

    expect(progress.steps[0]?.output).toMatch(/EEXIST|already exists/);
    expect(gitOutput(first.target.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(first.target.branch);
    expect(gitOutput(root, 'branch', '--list', first.target.branch)).toContain(first.target.branch);
  });

  it('leaves a checkout that another recreation already put in place untouched', async () => {
    const root = await createRepo('recreate-twice');
    const path = join(scratch, 'recreate-twice-worktrees', 'feature');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'feature', path);
    await writeFile(join(path, 'edit.txt'), 'new work\n');
    const options = { repoRoot: root, osHomeDir: scratch, path, branch: 'feature' };

    const outcome = await recreateWorktree(
      options,
      { steps: plannedRecreationSteps(options), commandsRan: 0, notify: () => {} },
      new AbortController().signal,
    );

    expect(outcome).toMatchObject({ kind: 'failed', step: 'create' });
    expect(await readFile(join(path, 'edit.txt'), 'utf-8')).toBe('new work\n');
    expect(gitOutput(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');
  });

  it('keeps a branch of the same name that appeared after planning', async () => {
    const root = await createRepo('late-branch');
    const creation = await plan(root, 'late-branch');
    gitOutput(root, 'branch', creation.target.branch);

    expect(await run(creation)).toMatchObject({ kind: 'failed', step: 'create' });

    expect(gitOutput(root, 'branch', '--list', creation.target.branch)).toContain(creation.target.branch);
    expect(existsSync(creation.target.path)).toBe(false);
  });

  it('stops and removes the worktree when cancelled while the included files are copied', async () => {
    const root = await createRepo('include-cancel');
    await writeFile(join(root, '.worktreeinclude'), '.env\n');
    const controller = new AbortController();
    const creation = await plan(root, 'include-cancel', {
      copyIncludedFiles: async () => {
        controller.abort();
        return [];
      },
    });

    expect(await creation.run(progressOf(creation), controller.signal)).toEqual({ kind: 'stopped', step: 'include' });
    expect(existsSync(creation.target.path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', creation.target.branch)).toBe('');
  });

  it('stops and removes the worktree when cancelled as the checkout finishes', async () => {
    const root = await createRepo('create-cancel');
    const controller = new AbortController();
    const creation = await plan(root, 'create-cancel');
    const progress = progressOf(creation);
    progress.notify = () => {
      if (progress.steps.some((step) => step.kind === 'create' && step.state === 'done')) controller.abort();
    };

    expect(await creation.run(progress, controller.signal)).toEqual({ kind: 'stopped', step: 'create' });
    expect(progress.steps).toMatchObject([{ kind: 'create', state: 'stopped' }]);
    expect(existsSync(creation.target.path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', creation.target.branch)).toBe('');
  });

  it('starts from the branch when a tag has the same name', async () => {
    const root = await createRepo('ambiguous');
    gitOutput(root, 'tag', 'main', gitOutput(root, 'commit-tree', '-m', 'tagged', gitOutput(root, 'rev-parse', 'HEAD^{tree}')));
    const creation = await plan(root, 'ambiguous');

    expect(await run(creation)).toMatchObject({ kind: 'done' });
    expect(gitOutput(creation.target.path, 'rev-parse', 'HEAD')).toBe(gitOutput(root, 'rev-parse', 'refs/heads/main'));
  });

  it('fails with a timeout and creates nothing when the fetch hangs', async () => {
    const root = await createRepo('fetch-timeout');
    hangingRemote.addTo(root);
    const creation = await plan(root, 'fetch-timeout', {
      request: { source_branch: 'main', use_remote: true },
      fetchTimeoutMs: 50,
    });
    const progress = progressOf(creation);

    expect(await run(creation, progress)).toEqual({
      kind: 'failed',
      step: 'fetch',
      failure: { kind: 'fetch_timeout', remote_ref: 'origin/main', timeout_seconds: 1 },
    });
    expect(progress.steps).toMatchObject([
      { kind: 'fetch', state: 'failed', timed_out: true },
      { kind: 'create', state: 'pending' },
    ]);
    expect(progress.commandsRan).toBe(1);
    expect(existsSync(creation.target.path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', 'kimi/*')).toBe('');
  });

  it('resolves the remote branch from the upstream, then by name, without the network', async () => {
    const root = await createRepo('remotes');
    const head = gitOutput(root, 'rev-parse', 'HEAD');
    for (const remote of ['origin', 'fork', 'mirror']) {
      gitOutput(root, 'remote', 'add', remote, join(scratch, `${remote}-does-not-exist.git`));
    }
    const track = (remote: string, branch: string) =>
      gitOutput(root, 'update-ref', `refs/remotes/${remote}/${branch}`, head);

    gitOutput(root, 'branch', 'tracked');
    track('fork', 'renamed');
    gitOutput(root, 'branch', '--set-upstream-to=fork/renamed', 'tracked');
    track('origin', 'tracked');
    expect(await resolveRemoteRef(root, 'tracked')).toEqual({
      remote: 'fork',
      source: 'upstream',
      ref: 'fork/renamed',
      remoteRef: 'refs/heads/renamed',
      trackingRef: 'refs/remotes/fork/renamed',
    });

    gitOutput(root, 'branch', 'single');
    track('mirror', 'single');
    expect(await resolveRemoteRef(root, 'single')).toMatchObject({ remote: 'mirror', source: 'same_name', ref: 'mirror/single' });

    gitOutput(root, 'branch', 'both');
    track('origin', 'both');
    track('fork', 'both');
    expect((await resolveRemoteRef(root, 'both'))?.ref).toBe('origin/both');
    gitOutput(root, 'config', 'remote.pushDefault', 'fork');
    expect((await resolveRemoteRef(root, 'both'))?.ref).toBe('fork/both');
    gitOutput(root, 'config', 'checkout.defaultRemote', 'origin');
    expect((await resolveRemoteRef(root, 'both'))?.ref).toBe('origin/both');
    gitOutput(root, 'config', '--unset', 'remote.pushDefault');
    gitOutput(root, 'config', 'checkout.defaultRemote', 'fork');
    expect((await resolveRemoteRef(root, 'both'))?.ref).toBe('fork/both');

    gitOutput(root, 'branch', 'ambiguous');
    track('mirror', 'ambiguous');
    track('origin', 'ambiguous');
    gitOutput(root, 'config', 'checkout.defaultRemote', 'elsewhere');
    expect((await resolveRemoteRef(root, 'ambiguous'))?.ref).toBe('origin/ambiguous');
    gitOutput(root, 'update-ref', '-d', 'refs/remotes/origin/ambiguous');
    track('fork', 'ambiguous');
    expect(await resolveRemoteRef(root, 'ambiguous')).toBeUndefined();

    gitOutput(root, 'branch', 'never-pushed');
    expect(await resolveRemoteRef(root, 'never-pushed')).toBeUndefined();
    gitOutput(root, 'branch', 'local-upstream');
    gitOutput(root, 'branch', '--set-upstream-to=main', 'local-upstream');
    expect(await resolveRemoteRef(root, 'local-upstream')).toBeUndefined();

    const listed = await listLocalBranches(root);
    expect(listed.headBranch).toBe('main');
    expect(listed.remotes).toEqual(['fork', 'mirror', 'origin']);
    expect(Object.fromEntries(listed.branches.map((branch) => [branch.name, branch.remote?.ref]))).toEqual({
      main: undefined,
      tracked: 'fork/renamed',
      single: 'mirror/single',
      both: 'origin/both',
      ambiguous: undefined,
      'never-pushed': undefined,
      'local-upstream': undefined,
    });
  });

  it.runIf(CAN_HOLD_A_PATH)(
    'gives up within seconds on a worktree directory that something keeps holding, and still unregisters it and deletes its branch',
    async () => {
      const { root, target, held } = await worktreeHeldDeepInside('held-for-good');
      const warn = vi.fn();

      await removeWorktreeArtifacts(root, target, true, { warn });

      expect(gitOutput(root, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
      expect(gitOutput(root, 'branch', '--list', target.branch)).toBe('');
      expect(existsSync(held.path)).toBe(true);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        { path: target.path, err: expect.stringContaining(held.path) },
        'worktree directory could not be removed',
      );
    },
    20_000,
  );

  it.runIf(CAN_HOLD_A_PATH)(
    'keeps retrying the whole worktree directory while a path in it is held, and removes it once the path is released',
    async () => {
      const { root, target, held } = await worktreeHeldDeepInside('held-briefly');
      const writtenDuringRemoval = join(target.path, 'written-during-removal');
      const warn = vi.fn();

      const removal = removeWorktreeArtifacts(root, target, true, { warn });
      await vi.waitFor(() => expect(existsSync(join(target.path, 'README.md'))).toBe(false), { timeout: 5_000 });
      await writeFile(writtenDuringRemoval, 'x');
      await vi.waitFor(() => expect(existsSync(writtenDuringRemoval)).toBe(false), { timeout: 5_000 });
      expect(existsSync(held.path)).toBe(true);
      await held.release();
      await removal;

      expect(existsSync(target.path)).toBe(false);
      expect(gitOutput(root, 'branch', '--list', target.branch)).toBe('');
      expect(warn).not.toHaveBeenCalled();
    },
    20_000,
  );

  it('lists local branches newest commit first with their remote, and reads HEAD and local changes', async () => {
    const root = await createRepo('branch-list');
    const commitAt = (branch: string, date: string) => {
      gitOutput(root, 'checkout', '-q', '-b', branch, 'main');
      execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', branch], {
        cwd: root,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Dev',
          GIT_AUTHOR_EMAIL: 'dev@example.com',
          GIT_COMMITTER_NAME: 'Dev',
          GIT_COMMITTER_EMAIL: 'dev@example.com',
          GIT_COMMITTER_DATE: date,
          GIT_AUTHOR_DATE: date,
        },
      });
    };
    commitAt('older', '2030-01-01T00:00:00Z');
    commitAt('newest', '2031-06-01T12:00:00Z');
    gitOutput(root, 'checkout', '-q', 'main');
    gitOutput(root, 'remote', 'add', 'fork', join(scratch, 'branch-list-fork-does-not-exist.git'));
    gitOutput(root, 'update-ref', 'refs/remotes/fork/older', 'older');

    const listed = await listLocalBranches(root);
    expect(listed.headBranch).toBe('main');
    expect(listed.branches.map((branch) => branch.name)).toEqual(['newest', 'older', 'main']);
    expect(listed.branches[0]).toEqual({ name: 'newest', committedAt: '2031-06-01T12:00:00.000Z', remote: undefined });
    expect(listed.branches[1]?.remote).toMatchObject({ remote: 'fork', source: 'same_name', ref: 'fork/older' });
    expect(await isDirty(root)).toBe(false);

    await writeFile(join(root, 'untracked.txt'), 'x\n');
    gitOutput(root, 'checkout', '-q', '--detach');
    expect((await listLocalBranches(root)).headBranch).toBeUndefined();
    expect(await isDirty(root)).toBe(true);
  });
});
