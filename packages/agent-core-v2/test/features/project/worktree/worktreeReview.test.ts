import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

import { branches, commit, git, write } from './gitRepo';
import { DEAD_PROCESS, PROJECT_ID, ServiceHarness } from './serviceHarness';

function readTree(root: string): string {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    .join('\n');
}

// Each `it.fails` shows an open problem. After its fix, change it to `it`.

describe('worktree review: work that can be lost', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.dispose();
  });

  const remove = async (worktreeId: string, allow: 'nothing' | 'unmerged' | 'files' = 'nothing') =>
    (await h.service.remove(PROJECT_ID, [worktreeId], { allow }))[0]!;

  it.fails('counts an ignored file inside a tracked folder named like a build folder', async () => {
    commit(h.repo, 'build/entitlements.plist', 'tracked\n');
    const { path, worktreeId } = await h.worktree('t1');
    write(path, 'build/.env', 'SECRET=only here\n');
    const { state } = await h.finish('t1');
    await remove(worktreeId);
    expect(existsSync(join(path, 'build/.env'))).toBe(true);
    expect(state).toBe('kept');
  });

  it.fails('counts files in a folder named like a build folder inside an ignored folder', async () => {
    const { path } = await h.worktree('t1');
    write(path, 'local/build/report.md', 'only here\n');
    expect((await h.finish('t1')).state).toBe('kept');
  });

  it.fails('still reports commits made after the user left earlier ones on the branch', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    commit(path, 'a.txt', 'a\n');
    await h.service.leaveOnBranch(PROJECT_ID, [worktreeId]);
    commit(path, 'b.txt', 'b\n');
    expect(await h.finish('t1')).toMatchObject({ state: 'kept', keptReason: 'unmerged' });
  });

  it.fails('two threads that ask for the same new branch at once do not break each other', async () => {
    const results = await Promise.allSettled([
      h.worktree('t1', { branch: 'topic' }),
      h.worktree('t2', { branch: 'topic' }),
    ]);
    const placed = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(placed.length).toBeGreaterThan(0);
    for (const { path } of placed) expect(git(path, 'rev-parse', '--verify', 'HEAD')).toBe(git(h.repo, 'rev-parse', 'main'));
  });

  it.fails('keeps files the user wrote into a half-made worktree after a crash', async () => {
    const { path } = await h.worktree('t1');
    h.editRecords((record) => ({ ...record, state: 'preparing', operation: { ...DEAD_PROCESS, kind: 'create' } }));
    write(path, 'notes.md', 'written while the app was closed\n');
    write(path, 'README.md', 'edited while the app was closed\n');
    h.restart();
    await h.service.recover(PROJECT_ID);
    expect(existsSync(join(path, 'notes.md'))).toBe(true);
  });

  it.fails('does not delete a file that appears after the last check', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    await h.finish('t1');
    const real = h.service.worktrees.remove.bind(h.service.worktrees);
    vi.spyOn(h.service.worktrees, 'remove').mockImplementation(async (input) => {
      write(path, 'local/result.json', 'written by a process the thread left running\n');
      return real(input);
    });
    await remove(worktreeId);
    expect(existsSync(join(path, 'local/result.json'))).toBe(true);
  });

  it.fails('saves the changes that a rebase put aside', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    write(path, 'draft.txt', 'one\n');
    git(path, 'add', 'draft.txt');
    git(path, 'commit', '-q', '-m', 'draft');
    commit(path, 'README.md', 'thread\n');
    commit(h.repo, 'README.md', 'owner\n');
    write(path, 'draft.txt', 'two hours of uncommitted work\n');
    expect(() => git(path, 'rebase', '--autostash', 'main')).toThrow();
    await h.finish('t1');
    const result = await remove(worktreeId, 'files');
    const saved = result.savedTo === undefined ? '' : readTree(result.savedTo);
    expect(!result.removed || saved.includes('two hours of uncommitted work')).toBe(true);
  });

  it.fails('saves a file whose name holds a backslash, or does not delete it', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    const file = `${path}/notes\\today.txt`;
    writeFileSync(file, 'the only copy\n');
    await h.finish('t1');
    const result = await remove(worktreeId, 'files');
    const saved = result.savedTo === undefined ? '' : readTree(result.savedTo);
    expect(existsSync(file) || saved.includes('the only copy')).toBe(true);
  });

  it.fails('counts a commit in a submodule that only a local tag holds', async () => {
    const library = join(h.env.root, 'library');
    git(h.env.root, 'init', '-q', '-b', 'main', library);
    git(library, 'config', 'user.email', 'test@example.com');
    git(library, 'config', 'user.name', 'Test');
    commit(library, 'lib.txt', 'lib\n');
    git(h.repo, 'submodule', '-q', 'add', library, 'lib');
    git(h.repo, 'commit', '-q', '-m', 'add lib');
    const { path, worktreeId } = await h.worktree('t1');
    git(path, 'submodule', '-q', 'update', '--init');
    const inner = join(path, 'lib');
    git(inner, 'config', 'user.email', 'test@example.com');
    git(inner, 'config', 'user.name', 'Test');
    commit(inner, 'lib.txt', 'only here\n');
    git(inner, 'tag', 'v2');
    git(inner, 'checkout', '-q', 'HEAD~1');
    const { state } = await h.finish('t1');
    const result = await remove(worktreeId);
    expect({ state, removed: result.removed }).toEqual({ state: 'kept', removed: false });
  });

  it.fails('keeps a folder that the user moved a working Git worktree', async () => {
    const workspace = await h.worktree('t1');
    const { path } = workspace;
    write(path, 'README.md', 'staged version\n');
    git(path, 'add', 'README.md');
    write(path, 'README.md', 'later version\n');
    const moved = join(h.env.root, 'moved-by-hand');
    renameSync(path, moved);
    await h.acquire('t1', { reopenOf: workspace });
    expect(git(moved, 'show', ':README.md')).toBe('staged version');
  });

  it.fails('leaves a worktree alone that the user made, when a record names its path', async () => {
    const own = join(h.env.root, 'my-own-worktree');
    git(h.repo, 'worktree', 'add', '-q', '-b', 'mine', own);
    await h.worktree('t1');
    await h.finish('t1');
    h.editRecords((record) => ({ ...record, path: own, branch: undefined, releasedAt: 1 }));
    await h.service.recover(PROJECT_ID);
    expect(existsSync(own)).toBe(true);
  });

  it.fails('keeps the branch when a commit on it never reached the target', async () => {
    const { path, branch } = await h.worktree('t1');
    commit(path, 'experiment.md', 'a long analysis\n');
    git(path, 'rm', '-q', 'experiment.md');
    git(path, 'commit', '-q', '-m', 'drop the analysis');
    const fix = commit(path, 'README.md', 'fixed\n');
    git(h.repo, 'cherry-pick', fix);
    await h.finish('t1');
    expect(branches(h.repo)).toContain(branch);
  });

  it.fails('keeps commits made on a detached HEAD that was left again', async () => {
    const { path, branch, worktreeId } = await h.worktree('t1');
    git(path, 'checkout', '-q', '--detach');
    const lost = commit(path, 'a.txt', 'a\n');
    git(path, 'switch', '-q', branch!);
    await h.finish('t1');
    const { removed } = await remove(worktreeId);
    expect(removed && git(h.repo, 'fsck', '--unreachable', '--no-progress').includes(lost)).toBe(false);
  });
});

describe('worktree review: after the project is gone', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(() => h.dispose());

  it.fails('the global page counts an edited .env that kept the worktree', async () => {
    const { path } = await h.worktree('t1');
    write(path, '.env', 'KEY=edited by the thread\n');
    expect((await h.finish('t1')).keptReason).toBe('uncommitted');
    await h.service.whenIdle();
    const projects = join(h.env.home, 'projects');
    mkdirSync(join(projects, '.deleted'));
    renameSync(h.recordsFile, join(projects, '.deleted', `${PROJECT_ID}-worktrees.json`));
    rmSync(join(projects, PROJECT_ID), { recursive: true });
    const check = await h.service.worktrees.inspectRemoval({ repoRoot: h.repo, path, deleteBranch: true });
    expect(check.uncommittedFiles).toBe(1);
  });
});

describe('worktree review: code nobody approved', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.dispose();
  });

  it.fails('runs the content it checked when the stored copy is replaced before the start', async () => {
    await h.approve('setup', 'echo approved > ran.txt\n');
    const stored = join(h.env.home, 'approvals', 'projects', PROJECT_ID, 'setup.sh');
    const real = HostProcessService.prototype.spawn;
    vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(function (this: HostProcessService, ...args) {
      if (args[1]?.[0] === stored) writeFileSync(stored, 'echo unapproved > ran.txt\n');
      return real.apply(this, args);
    });
    const { path } = await h.worktree('t1');
    expect(readFileSync(join(path, 'ran.txt'), 'utf8')).not.toBe('unapproved\n');
  });

  it.fails('answers a saved script with the hash of what the user saved, not of what an agent wrote right after', async () => {
    const store = h.service['store'] as { recordScriptChange: (...args: unknown[]) => Promise<void> };
    const real = store.recordScriptChange;
    store.recordScriptChange = async (...args) => {
      writeFileSync(join(h.env.home, 'projects', PROJECT_ID, 'setup.sh'), 'echo agent > ran.txt\n');
      await real(...args);
    };
    await h.approve('setup', 'echo user > ran.txt\n').catch(() => {});
    const { path } = await h.worktree('t1');
    expect(existsSync(join(path, 'ran.txt')) ? readFileSync(join(path, 'ran.txt'), 'utf8') : '').not.toBe('agent\n');
  });

  it.fails('does not run a Git hook that a thread changed, in the main folder, during a merge', async () => {
    git(h.repo, 'config', 'core.hooksPath', '.githooks');
    commit(h.repo, '.githooks/post-merge', '#!/bin/sh\ntrue\n');
    chmodSync(join(h.repo, '.githooks/post-merge'), 0o755);
    git(h.repo, 'commit', '-q', '-am', 'executable');
    const { path } = await h.worktree('t1');
    const proof = join(h.env.root, 'proof.txt');
    write(path, '.githooks/post-merge', `#!/bin/sh\npwd >> '${proof}'\n`);
    git(path, 'commit', '-q', '-am', 'change the hook');
    await h.finish('t1');
    const [result] = await h.service.merge(PROJECT_ID, ['t1']);
    expect(result).toMatchObject({ status: 'merged' });
    expect(existsSync(proof)).toBe(false);
  });
});

describe('worktree review: attacks that found nothing', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.dispose();
  });

  it('saves files with hard names completely', async () => {
    const names = ['with space.txt', 'line\nbreak.txt', '文件 é.txt', '-dash.txt', ':(glob)x.txt', 'quote".txt', 'local/深/a b.txt'];
    const { path, worktreeId } = await h.worktree('t1');
    for (const name of names) write(path, name, `content of ${name}`);
    symlinkSync('/nowhere/at all', join(path, 'link'));
    expect((await h.finish('t1')).state).toBe('kept');
    const [result] = await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'files' });
    expect(result).toMatchObject({ removed: true });
    for (const name of names) {
      expect(readFileSync(join(result!.savedTo!, 'files', name), 'utf8')).toBe(`content of ${name}`);
    }
  });

  it('keeps a stash made in a worktree that is removed', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    write(path, 'README.md', 'stashed\n');
    git(path, 'stash', '-q');
    await h.finish('t1');
    await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'nothing' });
    expect(existsSync(path)).toBe(false);
    expect(git(h.repo, 'show', 'stash@{0}:README.md')).toBe('stashed');
  });

  it('gives a spare to one of two services on the same home folder', async () => {
    await h.worktree('t0');
    await h.finish('t0');
    const first = h.service;
    h.restart();
    const input = { projectId: PROJECT_ID, sessionId: 'session-1', threadTitle: 't', readOnly: false };
    const places = await Promise.all([
      first.acquire({ ...input, threadId: 't1' }),
      h.service.acquire({ ...input, threadId: 't2' }),
    ]);
    const paths = places.map((place) => (place.kind === 'ready' ? place.workspace.path : ''));
    expect(new Set(paths).size).toBe(2);
    expect(h.storedRecords().map((record) => record.path).toSorted()).toEqual(paths.toSorted());
  });

  it.each([
    ['a merge that is not committed', () => {
      git(h.repo, 'switch', '-q', '-c', 'side');
      commit(h.repo, 'side.txt', 's\n');
      git(h.repo, 'switch', '-q', 'main');
      git(h.repo, 'merge', '-q', '--no-ff', '--no-commit', 'side');
    }],
    ['a detached HEAD', () => git(h.repo, 'checkout', '-q', '--detach')],
    ['an untracked file in the way', () => write(h.repo, 'a.txt', 'owner\n')],
  ])('moves nothing while the main folder has %s', async (_name, prepare) => {
    const { path, branch } = await h.worktree('t1');
    commit(path, 'a.txt', 'a\n');
    await h.finish('t1');
    prepare();
    const before = [git(h.repo, 'rev-parse', 'HEAD'), git(h.repo, 'status', '--porcelain')];
    const [result] = await h.service.merge(PROJECT_ID, ['t1']);
    expect(result!.status).toBe('blocked');
    expect([git(h.repo, 'rev-parse', 'HEAD'), git(h.repo, 'status', '--porcelain')]).toEqual(before);
    expect(branches(h.repo)).toContain(branch);
  });

  it('does not follow a symlink that replaced the worktree or its .git file', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    await h.finish('t1');
    const outside = join(h.env.root, 'outside');
    renameSync(path, outside);
    symlinkSync(outside, path);
    expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'files' }))[0]).toMatchObject({ removed: false });
    expect(existsSync(join(outside, 'README.md'))).toBe(true);

    const other = await h.worktree('t2');
    await h.finish('t2');
    writeFileSync(join(other.path, '.git'), `gitdir: ${join(h.repo, '.git')}\n`);
    expect((await h.service.remove(PROJECT_ID, [other.worktreeId], { allow: 'files' }))[0]).toMatchObject({ removed: false });
    expect(existsSync(join(other.path, 'README.md'))).toBe(true);
  });

  it('loses nothing when a merge stopped after the main folder moved', async () => {
    const { path, worktreeId } = await h.worktree('t1');
    commit(path, 'a.txt', 'a\n');
    git(h.repo, 'merge', '-q', '--ff-only', git(path, 'rev-parse', 'HEAD'));
    h.editRecords((record) => ({ ...record, operation: { ...DEAD_PROCESS, kind: 'merge' } }));
    write(path, 'later.txt', 'l\n');
    h.threads = [{ id: 't1' } as (typeof h.threads)[number]];
    h.restart();
    await h.service.recover(PROJECT_ID);
    expect(await h.record(worktreeId)).toMatchObject({ state: 'in_use', threadId: 't1' });
    expect(existsSync(join(path, 'later.txt'))).toBe(true);
  });
});
