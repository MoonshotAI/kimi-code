import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { branches, commit, git, registeredPaths, write } from './gitRepo';
import { DEAD_PROCESS, PROJECT_ID, ServiceHarness } from './serviceHarness';

const DAY = 24 * 60 * 60_000;

describe('spare worktrees', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(() => h.dispose());

  async function spare(threadId: string, work: (path: string) => void = () => {}) {
    const workspace = await h.worktree(threadId);
    work(workspace.path);
    expect(await h.finish(threadId)).toMatchObject({ state: 'spare' });
    return workspace;
  }

  it('are reused on a new branch at the new start, without leftover files', async () => {
    write(h.repo, '.worktreeinclude', '.env\n');
    write(h.repo, '.env', 'KEY=1\n');
    const first = await spare('t1', (path) => write(path, 'node_modules/x/index.js', 'x\n'));
    write(h.repo, '.env', 'KEY=2\n');
    const head = commit(h.repo, 'later.txt', 'later\n');

    const second = await h.worktree('t2');
    expect(second).toMatchObject({ worktreeId: first.worktreeId, path: first.path, baseCommit: head });
    expect(second.branch).not.toBe(first.branch);
    expect(git(second.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(second.path, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch);
    expect(readFileSync(join(second.path, '.env'), 'utf8')).toBe('KEY=2\n');
    expect(existsSync(join(second.path, 'node_modules/x/index.js'))).toBe(true);
    expect(await h.record(second.worktreeId)).toMatchObject({ state: 'in_use', threadId: 't2' });
    expect(await h.finish('t2')).toMatchObject({ state: 'spare' });
  });

  it('are not mistaken for the worktree or branch of the thread before', async () => {
    const first = await spare('t1');
    const second = await h.worktree('t2');
    commit(second.path, 'two.txt', 'two\n');
    const { workspace } = await h.acquire('t1', { reopenOf: { ...first, link: 'released' } });
    expect(workspace.path).not.toBe(second.path);
    expect(existsSync(join(workspace.path, 'two.txt'))).toBe(false);
  });

  it('are taken oldest first, and only one thread gets each', async () => {
    let now = 1_000;
    vi.spyOn(h.service, 'now').mockImplementation(() => now);
    const [a, b] = [await h.worktree('a'), await h.worktree('b')];
    now = 2_000;
    await h.finish('b');
    now = 3_000;
    await h.finish('a');
    expect((await h.worktree('c')).path).toBe(b.path);
    await h.finish('c');
    const both = await Promise.all([h.worktree('d'), h.worktree('e')]);
    expect(both.map((place) => place.path).toSorted()).toEqual([a.path, b.path].toSorted());
  });

  it('are left alone when somebody put something into them', async () => {
    const first = await spare('t1');
    write(first.path, 'local/found.txt', 'mine\n');
    const second = await h.worktree('t2');
    expect(second.path).not.toBe(first.path);
    expect(readFileSync(join(first.path, 'local/found.txt'), 'utf8')).toBe('mine\n');
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
  });

  it('are not reused with reuse off, while a session is open there, or for an existing branch', async () => {
    const first = await spare('t1');
    h.configure({ reuse: false });
    expect((await h.worktree('t2')).path).not.toBe(first.path);
    h.configure({ reuse: true });
    h.openSessions.add('other');
    expect((await h.worktree('t3')).path).not.toBe(first.path);
    h.openSessions.clear();
    git(h.repo, 'branch', 'old');
    expect((await h.worktree('t4', { branch: 'old' })).path).not.toBe(first.path);
    expect((await h.worktree('t5', { branch: 'fresh' })).path).toBe(first.path);
  });

  it.skipIf(process.platform === 'win32')('are cleaned first, and kept when the cleanup fails', async () => {
    await h.approve('cleanup', 'rm -rf dist\n');
    const first = await spare('t1', (path) => write(path, 'dist/out.js', 'x\n'));
    expect((await h.worktree('t2')).path).toBe(first.path);
    expect(existsSync(join(first.path, 'dist'))).toBe(false);
    await h.finish('t2');

    await h.approve('cleanup', 'exit 1\n');
    expect((await h.worktree('t3')).path).not.toBe(first.path);
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'kept', cleanup: { status: 'failed' } });
  });

  it.skipIf(process.platform === 'win32')('wait for the review of a cleanup script that was never approved', async () => {
    const first = await spare('t1');
    writeFileSync(join(h.env.home, 'projects', PROJECT_ID, 'cleanup.sh'), 'rm -rf dist\n');
    expect((await h.worktree('t2')).path).not.toBe(first.path);
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare' });
  });

  it('never overwrite an ignored file that the new start tracks', async () => {
    const first = await spare('t1', (path) => write(path, 'dist/out.js', 'built\n'));
    write(h.repo, 'dist/out.js', 'tracked\n');
    git(h.repo, 'add', '-f', 'dist/out.js');
    git(h.repo, 'commit', '-q', '-m', 'track output');
    const second = await h.worktree('t2');
    expect(second.path).not.toBe(first.path);
    expect(readFileSync(join(second.path, 'dist/out.js'), 'utf8')).toBe('tracked\n');
  });

  it('are limited in number, oldest removed first', async () => {
    h.configure({ maxSpares: 2 });
    let now = 1_000;
    vi.spyOn(h.service, 'now').mockImplementation(() => (now += 1_000));
    const places = [await h.worktree('a'), await h.worktree('b'), await h.worktree('c')];
    for (const threadId of ['b', 'a', 'c']) await h.finish(threadId);
    await h.service.whenIdle();
    expect(places.map((place) => existsSync(place.path))).toEqual([true, false, true]);
    expect(h.storedRecords()).toHaveLength(2);
  });

  it('are removed after their time, but kept work is not', async () => {
    const kept = await h.worktree('t2');
    const old = await spare('t1');
    commit(kept.path, 'a.txt', 'a\n');
    await h.finish('t2');
    h.editRecords((record) => ({ ...record, releasedAt: Date.now() }));
    vi.spyOn(h.service, 'now').mockReturnValue(Date.now() + 6 * DAY);
    await h.service.recover(PROJECT_ID);
    expect(existsSync(old.path)).toBe(true);
    vi.spyOn(h.service, 'now').mockReturnValue(Date.now() + 8 * DAY);
    await h.service.recover(PROJECT_ID);
    expect(existsSync(kept.path)).toBe(true);
    expect(h.storedRecords().map((record) => record.state)).toEqual(['kept']);
    expect(existsSync(old.path)).toBe(false);
  });

  it('are given up when a crash interrupted the reuse', async () => {
    const first = await spare('t1');
    const previous = git(first.path, 'rev-parse', 'HEAD');
    const head = commit(h.repo, 'later.txt', 'later\n');
    git(first.path, 'switch', '-q', '-c', 'kimi/1224-next', head);
    write(first.path, 'node_modules/half.js', 'from setup\n');
    h.editRecords((record) => ({
      ...record,
      state: 'preparing',
      branch: 'kimi/1224-next',
      branchCreatedByApp: true,
      baseCommit: head,
      operation: {
        ...DEAD_PROCESS,
        kind: 'attach',
        startCommits: [head, previous],
        createdBranch: { name: 'kimi/1224-next', commit: head },
      },
    }));
    await h.service.recover(PROJECT_ID);
    expect(h.storedRecords()).toEqual([]);
    expect(existsSync(first.path)).toBe(false);
    expect(registeredPaths(h.repo)).toEqual([h.repo]);
    expect(branches(h.repo)).toEqual(['main']);
  });
});
