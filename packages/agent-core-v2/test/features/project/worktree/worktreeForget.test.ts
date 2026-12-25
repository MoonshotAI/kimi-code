import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { branches, commit, git, registeredPaths, write } from './gitRepo';
import { PROJECT_ID, ServiceHarness } from './serviceHarness';

describe('forgetting a worktree', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(() => h.dispose());

  const forget = async (id: string) => (await h.service.forget(PROJECT_ID, [id]))[0]!;
  const locked = () => git(h.repo, 'worktree', 'list', '--porcelain').includes('locked');

  async function finished(threadId: string, work: (path: string) => void = () => {}) {
    const workspace = await h.worktree(threadId);
    work(workspace.path);
    await h.finish(threadId);
    return workspace;
  }

  it('drops the record of a broken folder and touches nothing else', async () => {
    const { worktreeId, path, branch } = await finished('t1', (dir) => {
      commit(dir, 'a.txt', 'a\n');
      write(dir, 'notes.md', 'mine\n');
    });
    rmSync(join(path, '.git'));
    expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'files' }))[0]).toMatchObject({ removed: false });
    expect(await forget(worktreeId)).toEqual({ worktreeId, forgotten: true, path });
    expect(h.storedRecords()).toEqual([]);
    expect(readFileSync(join(path, 'notes.md'), 'utf8')).toBe('mine\n');
    expect(branches(h.repo)).toContain(branch);
    expect(registeredPaths(h.repo)).toContain(path);
    expect(locked()).toBe(false);
  });

  it('says where a moved worktree is now', async () => {
    const { worktreeId, path } = await h.worktree('t1');
    const target = join(h.env.root, 'moved');
    git(h.repo, 'worktree', 'move', '--force', '--force', path, target);
    expect(await h.finish('t1')).toMatchObject({ state: 'attention', attention: 'moved' });
    expect(await forget(worktreeId)).toEqual({ worktreeId, forgotten: true, path: target });
    expect(existsSync(join(target, 'README.md'))).toBe(true);
    expect(locked()).toBe(false);
  });

  it('puts commits that are on no branch on one, since git may prune the registration later', async () => {
    const { worktreeId, path } = await finished('t1');
    const tip = commit(path, 'a.txt', 'a\n');
    rmSync(join(path, '.git'));
    expect(await forget(worktreeId)).toMatchObject({ forgotten: true });
    git(h.repo, 'worktree', 'prune', '--expire', 'now');
    expect(git(h.repo, 'branch', '--contains', tip, '--format=%(refname:short)')).toMatch(/^agent\//);
  });

  it('leaves the lock on when only the registration holds staged work', async () => {
    const { worktreeId, path } = await finished('t1', (dir) => {
      write(dir, 'staged.txt', 'only in the index\n');
      git(dir, 'add', 'staged.txt');
      rmSync(join(dir, 'staged.txt'));
    });
    rmSync(join(path, '.git'));
    expect(await forget(worktreeId)).toMatchObject({ forgotten: true });
    git(h.repo, 'worktree', 'prune', '--expire', 'now');
    expect(registeredPaths(h.repo)).toContain(path);
    expect(locked()).toBe(true);
  });

  it('refuses a working or missing folder, one in use, and one it could not check', async () => {
    const used = await h.worktree('t1');
    rmSync(join(used.path, '.git'));
    expect(await forget(used.worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('in use') });

    const { worktreeId, path } = await finished('t2');
    expect(await forget(worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('working worktree') });
    const gitFile = readFileSync(join(path, '.git'), 'utf8');
    rmSync(join(path, '.git'));
    h.openSessions.add('other');
    expect(await forget(worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('in use') });
    h.openSessions.clear();
    write(path, '.git', gitFile);

    const git = vi.spyOn(h.service.git, 'run').mockRejectedValue(new Error('git did not start'));
    expect(await forget(worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('Could not check') });
    git.mockRestore();

    rmSync(path, { recursive: true });
    expect(await forget(worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('gone') });
    expect(await forget('wt-x')).toMatchObject({ forgotten: false });
    expect(h.storedRecords()).toHaveLength(2);
  });

  it('lets go of worktrees whose main repository was deleted, and keeps their files', async () => {
    const { worktreeId, path } = await finished('t1', (dir) => write(dir, 'notes.md', 'mine\n'));
    rmSync(h.repo, { recursive: true });
    expect(await h.record(worktreeId)).toMatchObject({ state: 'attention', attention: 'broken' });
    expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'files' }))[0]).toMatchObject({
      removed: false,
      error: expect.stringContaining('main repository'),
    });
    expect(await forget(worktreeId)).toEqual({ worktreeId, forgotten: true, path });
    expect(readFileSync(join(path, 'notes.md'), 'utf8')).toBe('mine\n');
  });

  it('refuses when the whole place of the main repository is out of reach, like an unplugged drive', async () => {
    const { worktreeId } = await finished('t1');
    h.editRecords((record) => ({ ...record, repoRoot: join(h.env.root, 'drive', 'repo') }));
    expect(await h.record(worktreeId)).toMatchObject({ state: 'attention', attention: 'offline' });
    expect(await forget(worktreeId)).toMatchObject({ forgotten: false, error: expect.stringContaining('not available') });
  });

  it('is offered by the list without a recovery: broken, missing and moved', async () => {
    const [broken, missing, moved] = await Promise.all(['t1', 't2', 't3'].map((id) => h.worktree(id)));
    rmSync(join(broken!.path, '.git'));
    rmSync(missing!.path, { recursive: true });
    git(h.repo, 'worktree', 'move', '--force', '--force', moved!.path, join(h.env.root, 'moved'));
    const listed = new Map((await h.service.list(PROJECT_ID)).map((record) => [record.id, record.attention]));
    expect([broken, missing, moved].map((place) => listed.get(place!.worktreeId))).toEqual(['broken', 'missing', 'moved']);
  });

  it('does not call a folder broken only because git could not answer', async () => {
    const { worktreeId } = await finished('t1', (dir) => commit(dir, 'a.txt', 'a\n'));
    const git = vi.spyOn(h.service.git, 'run').mockRejectedValue(new Error('git did not start'));
    await h.service.recover(PROJECT_ID);
    git.mockRestore();
    expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'unchecked' });
    await h.service.recover(PROJECT_ID);
    expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'unmerged' });
  });
});
