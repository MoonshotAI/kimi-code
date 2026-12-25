import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectThreadRecord } from '#/features/project/projectTypes';

import { branches, commit, git, write } from './gitRepo';
import { PROJECT_ID, ServiceHarness } from './serviceHarness';

describe('merging the work of threads', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
    commit(h.repo, 'app.txt', 'one\n');
  });

  afterEach(() => h.dispose());

  async function work(threadId: string, file: string, content: string, finish = true) {
    const workspace = await h.worktree(threadId);
    commit(workspace.path, file, content, `${threadId} changes ${file}`);
    if (finish) await h.finish(threadId);
    return workspace;
  }

  const head = () => git(h.repo, 'rev-parse', 'HEAD');

  it('previews finished work with its commits, and says what is in the way', async () => {
    const left = await work('left', 'left.txt', 'l\n');
    commit(h.repo, 'app.txt', 'owner\n');
    write(h.repo, 'right.txt', 'mine\n');
    const right = await h.worktree('right');
    commit(right.path, 'right.txt', 'r\n');
    await h.finish('right');
    const clash = await h.worktree('clash');
    git(clash.path, 'reset', '-q', '--hard', 'HEAD~1');
    commit(clash.path, 'app.txt', 'clash\n');
    await h.finish('clash');
    const draft = await work('draft', 'draft.txt', 'd\n', false);
    write(draft.path, 'open.txt', 'x\n');
    await h.finish('draft');
    await work('busy', 'busy.txt', 'b\n', false);
    h.workingThreads.add('busy');

    write(h.repo, '.git/hooks/post-merge', '#!/bin/sh\n');
    const preview = await h.service.mergePreview(PROJECT_ID);
    expect(preview.skippedHooks).toEqual(['post-merge']);
    expect(preview).toMatchObject({ targetBranch: 'main', mainFolderDirtyFiles: ['right.txt'] });
    const byThread = new Map(preview.items.map((item) => [item.threadId, item]));
    expect([...byThread.keys()].toSorted()).toEqual(['clash', 'draft', 'left', 'right']);
    expect(byThread.get('left')).toMatchObject({
      title: 'Title of left',
      worktreeId: left.worktreeId,
      branch: left.branch,
      commits: 1,
      filesChanged: 1,
      ready: true,
      log: [{ subject: 'left changes left.txt' }],
    });
    expect(byThread.get('right')).toMatchObject({ ready: false, blockedBy: 'main_dirty' });
    expect(byThread.get('clash')).toMatchObject({ ready: false, blockedBy: 'conflict', conflictFiles: ['app.txt'] });
    expect(byThread.get('draft')).toMatchObject({ ready: false, blockedBy: 'uncommitted' });
    expect((await h.service.mergePreview(PROJECT_ID, ['busy'])).items).toMatchObject([
      { threadId: 'busy', ready: false, blockedBy: 'working' },
    ]);
  });

  it('moves the main folder forward in the order of thread creation, and deletes the branches', async () => {
    const second = await work('second', 'b.txt', 'b\n');
    const first = await work('first', 'a.txt', 'a\n');
    h.threads = [
      { id: 'first', title: 'First', createdAt: 1 },
      { id: 'second', title: 'Second', createdAt: 2 },
    ] as ProjectThreadRecord[];
    const before = head();
    const [mergedSecond, mergedFirst] = await h.service.merge(PROJECT_ID, ['second', 'first']);
    expect(mergedFirst).toEqual({ threadId: 'first', status: 'merged', branchDeleted: true, targetBranch: 'main', targetBefore: before });
    expect(mergedSecond).toMatchObject({ threadId: 'second', status: 'merged', targetBefore: git(h.repo, 'rev-parse', 'HEAD^2') });
    expect(readFileSync(join(h.repo, 'a.txt'), 'utf8')).toBe('a\n');
    expect(readFileSync(join(h.repo, 'b.txt'), 'utf8')).toBe('b\n');
    expect(git(h.repo, 'log', '--format=%s').split('\n')[0]).toContain('Merge');
    expect(git(h.repo, 'status', '--porcelain')).toBe('');
    expect(branches(h.repo)).toEqual(['main']);
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare' });
    expect(await h.record(second.worktreeId)).toMatchObject({ state: 'spare' });
  });

  it('merges an idle thread and gives its worktree back, but not a working one', async () => {
    const { worktreeId } = await work('t1', 'a.txt', 'a\n', false);
    h.workingThreads.add('t1');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'blocked', blockedBy: 'working' }]);
    expect(await h.record(worktreeId)).toMatchObject({ state: 'in_use', threadId: 't1' });
    h.workingThreads.clear();
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged', branchDeleted: true }]);
    const released = await h.record(worktreeId);
    expect(released).toMatchObject({ state: 'spare', lastThreadId: 't1' });
    expect(released.threadId).toBeUndefined();
  });

  it('counts a squash merge as merged, takes it off the card, and keeps the branch', async () => {
    const first = await h.worktree('t1');
    commit(first.path, 'app.txt', 'draft\n');
    commit(first.path, 'app.txt', 'final\n');
    await h.finish('t1');
    expect((await h.service.mergePreview(PROJECT_ID)).items).toHaveLength(1);
    git(h.repo, 'merge', '-q', '--squash', first.branch!);
    git(h.repo, 'commit', '-q', '-m', 'squashed');
    expect((await h.service.mergePreview(PROJECT_ID)).items).toEqual([]);
    await h.service.whenIdle();
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare', branch: first.branch });

    commit(h.repo, 'app.txt', 'changed again\n');
    await h.service.recover(PROJECT_ID);
    expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare' });
    const next = await h.worktree('t2');
    expect(next.path).toBe(first.path);
    expect(branches(h.repo)).toContain(first.branch);
    git(h.repo, 'branch', '-q', '-D', first.branch!);
    await h.finish('t2');
    expect(branches(h.repo)).toEqual(['main']);
  });

  it('keeps a branch that the app did not make', async () => {
    const topic = await h.worktree('t1', { branch: 'topic' });
    commit(topic.path, 'a.txt', 'a\n');
    await h.finish('t1');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged', branchDeleted: false }]);
    expect(branches(h.repo)).toEqual(['main', 'topic']);
  });

  it('leaves the main folder alone on a conflict and asks the thread to resolve it', async () => {
    const { path, branch, worktreeId, ...rest } = await work('t1', 'app.txt', 'thread\n');
    const before = commit(h.repo, 'app.txt', 'owner\n');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toEqual([
      { threadId: 't1', status: 'conflict', conflictFiles: ['app.txt'] },
    ]);
    expect(head()).toBe(before);
    expect(git(h.repo, 'status', '--porcelain')).toBe('');
    expect(h.sent).toMatchObject([{ to: 't1', fromAgentId: 'main', delivery: 'turn', isSystemFallback: true }]);
    expect(h.sent[0]!.content).toContain('app.txt');
    expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'merge_in_progress' });

    const again = await h.worktree('t1', { reopenOf: { ...rest, path, branch, worktreeId, link: 'released' } });
    expect(again.path).toBe(path);
    commit(path, 'app.txt', 'both\n', 'resolve');
    await h.finish('t1');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged', branchDeleted: true }]);
    expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('both\n');
  });

  describe('after a conflict', () => {
    const rest = (asks = false) => h.service.finishApprovedMerge(PROJECT_ID, { threadId: 't1', asks });

    /** The user approved the work of t1, and both it and main changed app.txt. */
    async function conflicting() {
      const workspace = await work('t1', 'app.txt', 'thread\n', false);
      commit(h.repo, 'app.txt', 'owner\n');
      expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'conflict', conflictFiles: ['app.txt'] }]);
      return workspace;
    }

    it('the approval stands: solved work is merged once by itself, also after a restart', async () => {
      const { path } = await conflicting();
      const before = head();
      h.workingThreads.add('t1');
      expect(await h.service.merge(PROJECT_ID, ['t1'])).toEqual([{ threadId: 't1', status: 'conflict', conflictFiles: ['app.txt'] }]);
      expect(await rest()).toBeUndefined();
      expect((await h.service.mergePreview(PROJECT_ID)).items).toMatchObject([{ threadId: 't1', ready: false, finishing: true }]);
      expect(h.sent).toHaveLength(1);

      h.restart();
      commit(path, 'app.txt', 'both\n', 'resolve');
      h.workingThreads.clear();
      expect(head()).toBe(before);
      expect(await rest()).toMatch(/added this work to main on this computer.*not pushed.*app\.txt/s);
      expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('both\n');
      expect(git(h.repo, 'status', '--porcelain')).toBe('');
      const after = head();
      expect(await rest()).toBeUndefined();
      expect(head()).toBe(after);
      expect(h.sent).toHaveLength(1);
      expect((await h.service.mergePreview(PROJECT_ID)).items).toEqual([]);
    });

    it('other work besides the solution is not merged, in the merge commit or after it', async () => {
      const { path } = await conflicting();
      const before = head();
      write(path, 'extra.txt', 'x\n');
      git(path, 'add', 'extra.txt');
      commit(path, 'app.txt', 'both\n', 'resolve');
      expect(await rest()).toMatch(/NOT added to main.*extra\.txt.*ask the user again/s);
      expect(head()).toBe(before);
      expect(h.storedRecords()[0]).not.toHaveProperty('approvedMerge');

      git(path, 'reset', '-q', '--hard', 'HEAD^1');
      expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'conflict' }]);
      commit(path, 'app.txt', 'both\n', 'resolve');
      commit(path, 'more.txt', 'm\n', 'more');
      expect(await rest()).toContain('did other work after the user approved');
      expect(head()).toBe(before);
      expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged' }]);
    });

    it('asks a thread that did not solve it once more, and then the approval ends', async () => {
      const { path } = await conflicting();
      const before = head();
      expect(await rest(true)).toBeUndefined();
      expect(h.sent).toHaveLength(1);
      git(path, 'merge', '--abort');
      expect(await rest()).toBeUndefined();
      expect(h.sent).toHaveLength(2);
      expect(await rest()).toMatch(/NOT added to main: the thread was asked twice/);
      expect(h.sent).toHaveLength(2);
      commit(path, 'app.txt', 'both\n', 'resolve');
      expect(await rest()).toBeUndefined();
      expect(head()).toBe(before);
    });

    it('ends when the user takes it back, and waits for the user when their files are in the way', async () => {
      const { path } = await conflicting();
      expect(await h.service.cancelMerge(PROJECT_ID, ['t1', 't2'])).toEqual(['t1']);
      commit(path, 'app.txt', 'both\n', 'resolve');
      const before = head();
      expect(await rest()).toBeUndefined();
      expect(head()).toBe(before);

      commit(h.repo, 'app.txt', 'owner again\n');
      expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'conflict' }]);
      commit(path, 'app.txt', 'all\n', 'resolve again');
      write(h.repo, 'app.txt', 'mine\n');
      expect(await rest()).toMatch(/NOT added to main: The user has uncommitted changes of their own in the same files: app\.txt/);
      expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('mine\n');
      expect(h.storedRecords()[0]).not.toHaveProperty('approvedMerge');
    });
  });

  it("commits the user's own files in the way first when asked, and only those", async () => {
    const { path } = await h.worktree('t1');
    commit(path, 'app.txt', 'thread\n');
    commit(path, 'new.txt', 'new\n');
    write(h.repo, 'app.txt', 'thread\n');
    write(h.repo, 'new.txt', 'new\n');
    write(h.repo, 'other.txt', 'mine\n');
    const before = head();
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([
      { status: 'blocked', blockedBy: 'main_dirty', dirtyFiles: ['app.txt', 'new.txt'] },
    ]);
    const hook = join(h.repo, '.git/hooks/pre-commit');
    write(h.repo, '.git/hooks/pre-commit', '#!/bin/sh\necho not today >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const refused = await h.service.merge(PROJECT_ID, ['t1'], { commitUserFiles: 'My margins' });
    expect(refused).toMatchObject([{ status: 'blocked', error: expect.stringContaining('not today') }]);
    expect(head()).toBe(before);
    expect(git(h.repo, 'status', '--porcelain').split('\n').map((line) => line.trim())).toEqual(['M app.txt', '?? new.txt', '?? other.txt']);
    rmSync(hook);
    expect(await h.service.merge(PROJECT_ID, ['t1'], { commitUserFiles: 'My margins' })).toMatchObject([
      { status: 'merged', committedFiles: ['app.txt', 'new.txt'] },
    ]);
    expect(git(h.repo, 'log', '--format=%s')).toContain('My margins');
    expect(git(h.repo, 'status', '--porcelain')).toBe('?? other.txt');
  });

  it('tells finished work from commits of an idle thread, and names what is not committed', async () => {
    await work('t1', 'a.txt', 'a\n', false);
    await work('t2', 'b.txt', 'b\n', false);
    const { path } = await h.worktree('t3');
    write(path, 'c.txt', 'c\n');
    const thread = (id: string, patch: Partial<ProjectThreadRecord>) =>
      ({ id, title: id, status: 'idle', createdAt: 1, lastTurn: { outcome: 'completed', at: 1 }, ...patch }) as ProjectThreadRecord;
    const wrapUp = { recap: 'Fixed.', updatedAt: 1 };
    h.threads = [thread('t1', { wrapUp }), thread('t2', { wrapUp: { ...wrapUp, ask: 'Which color?' } }), thread('t3', { wrapUp })];
    expect((await h.service.mergePreview(PROJECT_ID)).items).toMatchObject([
      { threadId: 't1', finished: true, ready: true, filesChanged: 1 },
      { threadId: 't3', finished: true, ready: false, blockedBy: 'uncommitted', filesChanged: 1, commits: 0 },
    ]);
  });

  it('knows the pull request of a pushed branch without waiting for it, and keeps that work out of a local merge', async () => {
    const { branch } = await work('t1', 'a.txt', 'a\n', false);
    h.pullRequest = { number: 128, url: 'https://github.com/a/b/pull/128', state: 'draft' };
    const item = async (waitForPullRequests = false) =>
      (await h.service.mergePreview(PROJECT_ID, ['t1'], { waitForPullRequests })).items[0]!;
    expect(await item(true)).toMatchObject({ ready: true });
    expect(h.pullRequestLookups).toBe(0);
    git(h.repo, 'update-ref', `refs/remotes/origin/${branch!}`, branch!);
    expect(await item()).not.toHaveProperty('pullRequest');
    await vi.waitFor(() => expect(h.announced.at(-1)).toBe('worktrees'));
    const pullRequest = { number: 128, url: 'https://github.com/a/b/pull/128', state: 'open' };
    expect(await item()).toMatchObject({ ready: false, blockedBy: 'pull_request', pullRequest });
    const before = head();
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'blocked', blockedBy: 'pull_request', pullRequest }]);
    expect(head()).toBe(before);

    h.pullRequest = undefined;
    h.restart();
    expect(await item(true)).toMatchObject({ ready: true });
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged' }]);
  });

  it("moves nothing while the owner's changes or another branch are in the way", async () => {
    const { branch, path } = await work('t1', 'app.txt', 'thread\n');
    const tip = git(h.repo, 'rev-parse', branch!);
    const before = head();
    write(h.repo, 'app.txt', 'mine\n');
    write(h.repo, 'other.txt', 'mine too\n');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'blocked', blockedBy: 'main_dirty' }]);
    expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('mine\n');
    git(h.repo, 'checkout', '-q', '--', 'app.txt');
    git(h.repo, 'switch', '-q', '-c', 'elsewhere');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'blocked', blockedBy: 'main_dirty' }]);
    expect(head()).toBe(before);
    expect(git(h.repo, 'rev-parse', branch!)).toBe(tip);

    git(h.repo, 'switch', '-q', 'main');
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged' }]);
    expect(readFileSync(join(h.repo, 'other.txt'), 'utf8')).toBe('mine too\n');
    expect(existsSync(path)).toBe(true);
  });

  it("never overwrites an ignored file of the owner, nor stashes the owner's changes", async () => {
    const { path } = await h.worktree('t1');
    write(path, '.env', 'KEY=thread\n');
    git(path, 'add', '-f', '.env');
    git(path, 'commit', '-q', '-m', 'track .env');
    await h.finish('t1');
    write(h.repo, '.env', 'KEY=owner\n');
    write(h.repo, 'app.txt', 'mine\n');
    git(h.repo, 'config', 'merge.autoStash', 'true');
    const before = head();
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'blocked', blockedBy: 'main_dirty' }]);
    expect(readFileSync(join(h.repo, '.env'), 'utf8')).toBe('KEY=owner\n');
    expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('mine\n');
    expect(head()).toBe(before);
    rmSync(join(h.repo, '.env'));
    expect(await h.service.merge(PROJECT_ID, ['t1'])).toMatchObject([{ status: 'merged' }]);
    expect(readFileSync(join(h.repo, 'app.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses unsaved work and threads without a worktree, and goes on with the rest', async () => {
    const { path } = await work('t1', 'a.txt', 'a\n', false);
    write(path, 'draft.txt', 'x\n');
    await h.finish('t1');
    await work('t2', 'b.txt', 'b\n');
    expect(await h.service.merge(PROJECT_ID, ['t1', 'nobody', 't2'])).toMatchObject([
      { threadId: 't1', status: 'blocked', blockedBy: 'uncommitted' },
      { threadId: 'nobody', status: 'failed' },
      { threadId: 't2', status: 'merged' },
    ]);
    expect(readFileSync(join(path, 'draft.txt'), 'utf8')).toBe('x\n');
  });

  it('runs one batch at a time, and none without a repository', async () => {
    await work('t1', 'a.txt', 'a\n');
    await work('t2', 'b.txt', 'b\n');
    const [first, second] = await Promise.allSettled([
      h.service.merge(PROJECT_ID, ['t1']),
      h.service.merge(PROJECT_ID, ['t1']),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'project.merge_blocked' } });
    h.mainPath = h.env.root;
    expect(await h.service.mergePreview(PROJECT_ID)).toEqual({ targetBranch: '', mainFolderDirtyFiles: [], items: [] });
    await expect(h.service.merge(PROJECT_ID, ['t1'])).rejects.toMatchObject({ code: 'project.merge_blocked' });
  });

  it('turns work the user leaves on its branch into a spare, branch kept', async () => {
    const { worktreeId, branch } = await work('t1', 'a.txt', 'a\n');
    await expect(h.service.leaveOnBranch(PROJECT_ID, [worktreeId, 'wt-x'])).rejects.toMatchObject({
      code: 'project.worktree_not_found',
    });
    expect(await h.record(worktreeId)).toMatchObject({ state: 'kept' });
    await h.service.leaveOnBranch(PROJECT_ID, [worktreeId]);
    expect(await h.record(worktreeId)).toMatchObject({ state: 'spare', leftOnBranch: true, branch });
    expect(branches(h.repo)).toContain(branch);
    expect((await h.service.mergePreview(PROJECT_ID)).items).toEqual([]);
    const next = await h.worktree('t2');
    expect(next.worktreeId).toBe(worktreeId);
    expect(branches(h.repo)).toContain(branch);
  });
});
