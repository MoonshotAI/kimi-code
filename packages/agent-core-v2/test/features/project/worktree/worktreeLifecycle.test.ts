import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectThreadRecord } from '#/features/project/projectTypes';
import { agentsInOwnWorktree } from '#/features/project/worktree/threadBinding';

import { branches, commit, git, initRepo, registeredPaths, write } from './gitRepo';
import { DEAD_PROCESS, PROJECT_ID, ServiceHarness, SESSION_ID } from './serviceHarness';

const LOCK = ['--lock', '--reason', 'Kimi Code project worktree'];

describe('thread worktrees', () => {
  let h: ServiceHarness;

  beforeEach(() => {
    h = new ServiceHarness();
  });

  afterEach(() => h.dispose());

  describe('repoInfo', () => {
    it('describes a usable repository', async () => {
      write(h.repo, 'draft.txt', 'x\n');
      const info = await h.service.repoInfo(PROJECT_ID);
      expect(info).toMatchObject({ isRepo: true, repoRoot: h.repo, headBranch: 'main', dirtyFiles: 1 });
      expect(info.unavailableReason).toBeUndefined();
    });

    it('says why worktrees are not possible, and creates a repository without a commit', async () => {
      const reason = async (path: string) => {
        h.mainPath = path;
        return (await h.service.repoInfo(PROJECT_ID)).unavailableReason;
      };
      mkdirSync(join(h.repo, 'inner'));
      expect(await reason(join(h.repo, 'inner'))).toBe('nested_in_repo');
      expect(await reason(join(h.env.root, 'nowhere'))).toBe('folder_missing');
      const plain = join(h.env.root, 'plain');
      mkdirSync(plain);
      write(plain, 'a.txt', 'a\n');
      expect(await reason(plain)).toBe('not_a_repo');
      await h.service.initRepo(PROJECT_ID);
      expect(await reason(plain)).toBe('no_commits');
      expect(git(plain, 'status', '--porcelain')).toBe('?? a.txt');
      await expect(h.service.initRepo(PROJECT_ID)).rejects.toMatchObject({ code: 'fs.git_unavailable' });
    });
  });

  describe('a place for a new thread', () => {
    it.each([
      ['a role that may neither edit nor run commands, even with "always"', 'always', { changesNothing: true }],
      ['mode "never", even when asked for', 'never', { request: true }],
      ['mode "coordinator" without a request', 'coordinator', {}],
    ] as const)('is the main folder: %s', async (_name, mode, input) => {
      h.configure({ mode });
      const { workspace, notes } = await h.acquire('t1', input);
      expect(workspace).toEqual({ kind: 'main', path: h.repo });
      expect(notes).toEqual([]);
    });

    it('is the main folder with a reason when worktrees are not possible', async () => {
      h.mainPath = join(h.env.root, 'plain');
      mkdirSync(h.mainPath);
      const { workspace, notes } = await h.acquire('t1');
      expect(workspace).toEqual({ kind: 'main', path: h.mainPath });
      expect(notes[0]).toContain('not a Git repository');
    });

    it('is a new worktree on its own branch, locked and recorded', async () => {
      h.configure({ mode: 'coordinator' });
      const workspace = await h.worktree('t1', { request: true });
      expect(workspace).toMatchObject({ baseRef: 'main', baseCommit: git(h.repo, 'rev-parse', 'HEAD'), link: 'attached' });
      expect(workspace.branch).toMatch(/^agent\/\d{4}-[a-z0-9]{4}$/);
      expect(git(workspace.path, 'symbolic-ref', '--short', 'HEAD')).toBe(workspace.branch);
      expect(git(h.repo, 'worktree', 'list', '--porcelain')).toContain('locked Kimi Code project worktree');
      const record = await h.record(workspace.worktreeId);
      expect(record).toMatchObject({ state: 'in_use', threadId: 't1', sessionId: SESSION_ID, targetBranch: 'main' });
      expect(record.operation).toBeUndefined();
      expect(await h.service.ownerOf(workspace.path)).toMatchObject({ projectId: PROJECT_ID, record: { id: record.id } });
    });

    it('is recorded before the folder exists', async () => {
      const seen: { state?: string; folder: boolean }[] = [];
      const create = h.service.worktrees.create.bind(h.service.worktrees);
      vi.spyOn(h.service.worktrees, 'create').mockImplementation(async (input, options) => {
        const record = h.storedRecords()[0]!;
        seen.push({ state: record.state, folder: existsSync(record.path) });
        const created = await create(input, options);
        expect(created.worktree.path).toBe(record.path);
        return created;
      });
      await h.worktree('t1');
      expect(seen).toEqual([{ state: 'preparing', folder: false }]);
    });

    it('goes into the folder chosen in the settings', async () => {
      const dir = join(h.env.root, 'my worktrees');
      h.configure({ dir });
      const { path } = await h.worktree('t1');
      expect(path.startsWith(`${dir}/`)).toBe(true);
    });

    it('leaves uncommitted changes out and says how many', async () => {
      write(h.repo, 'README.md', 'draft\n');
      write(h.repo, 'new.txt', 'draft\n');
      const { workspace, notes } = await h.acquire('t1');
      expect(readFileSync(join(workspace.path, 'README.md'), 'utf8')).toBe('hello\n');
      expect(notes).toEqual([expect.stringContaining('2 files with uncommitted changes')]);
    });

    it('carries uncommitted changes over on request, and counts them as work', async () => {
      write(h.repo, 'README.md', 'draft\n');
      write(h.repo, 'dir/new.txt', 'draft\n');
      const workspace = await h.worktree('t1', { includeUncommitted: true });
      expect(readFileSync(join(workspace.path, 'README.md'), 'utf8')).toBe('draft\n');
      expect(readFileSync(join(workspace.path, 'dir/new.txt'), 'utf8')).toBe('draft\n');
      expect(git(h.repo, 'status', '--porcelain')).toContain('README.md');
      expect(await h.finish('t1')).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
    });

    it('starts from another branch or commit, and reports an unknown one', async () => {
      git(h.repo, 'switch', '-q', '-c', 'feature');
      const feature = commit(h.repo, 'feature.txt', 'f\n');
      git(h.repo, 'switch', '-q', 'main');
      expect(await h.worktree('t1', { base: 'feature' })).toMatchObject({ baseRef: 'feature', baseCommit: feature });
      expect(await h.finish('t1')).toMatchObject({ state: 'spare' });
      await expect(h.acquire('t2', { base: 'nope' })).rejects.toMatchObject({ code: 'worktree.base_not_found' });
      expect(h.storedRecords()).toHaveLength(1);
    });

    it('uses a branch name of the coordinator: new, existing, or open elsewhere', async () => {
      expect((await h.worktree('t1', { branch: 'topic' })).branch).toBe('topic');
      git(h.repo, 'branch', 'old');
      const old = await h.worktree('t2', { branch: 'old' });
      expect(git(old.path, 'symbolic-ref', '--short', 'HEAD')).toBe('old');
      const third = await h.acquire('t3', { branch: 'topic' });
      expect(third.workspace).toMatchObject({ branch: expect.stringMatching(/^agent\//) });
      expect(third.notes[0]).toContain('topic');
      await h.finish('t1');
      expect(branches(h.repo)).toContain('topic');
      await expect(h.acquire('t4', { branch: 'a..b' })).rejects.toMatchObject({ code: 'request.invalid' });
    });

    it('gives every thread its own folder when many start at once', async () => {
      const places = await Promise.all(['a', 'b', 'c', 'd'].map((id) => h.worktree(id)));
      expect(new Set(places.map((place) => place.path)).size).toBe(4);
      expect(h.storedRecords().map((record) => record.state)).toEqual(['in_use', 'in_use', 'in_use', 'in_use']);
    });

    it('returns the same folder when asked twice, also at the same time', async () => {
      const [first, second] = await Promise.all([h.worktree('t1'), h.worktree('t1')]);
      expect(second).toEqual(first);
      expect(await h.worktree('t1', { reopenOf: first })).toEqual(first);
      expect(h.storedRecords()).toHaveLength(1);
    });

    it('leaves nothing behind when it is cancelled or fails', async () => {
      const controller = new AbortController();
      controller.abort();
      const input = { projectId: PROJECT_ID, sessionId: SESSION_ID, threadId: 't1', threadTitle: 'x', changesNothing: false };
      await expect(h.service.acquire(input, { signal: controller.signal })).rejects.toMatchObject({
        code: 'worktree.cancelled',
      });
      write(h.repo, '.git/hooks/post-checkout', '#!/bin/sh\nexit 1\n');
      chmodSync(join(h.repo, '.git/hooks/post-checkout'), 0o755);
      await expect(h.service.acquire(input)).rejects.toMatchObject({ code: 'worktree.git_failed' });
      expect(h.storedRecords()).toEqual([]);
      expect(branches(h.repo)).toEqual(['main']);
      expect(registeredPaths(h.repo)).toEqual([h.repo]);
    });
  });

  describe('a branch', () => {
    /** Gives a worktree the branch name that earlier versions chose. */
    async function fromEarlierVersion(threadId: string) {
      const workspace = await h.worktree(threadId);
      const branch = workspace.branch!.replace('agent/', 'kimi/');
      git(workspace.path, 'branch', '-m', branch);
      h.editRecords((record) => (record.id === workspace.worktreeId ? { ...record, branch } : record));
      return { ...workspace, branch };
    }

    it('of an earlier version is merged, deleted and its worktree reused, beside a new one', async () => {
      const old = await fromEarlierVersion('t1');
      const fresh = await h.worktree('t2');
      expect([old.branch, fresh.branch]).toEqual([expect.stringMatching(/^kimi\//), expect.stringMatching(/^agent\//)]);
      commit(old.path, 'old.txt', 'old\n');
      commit(fresh.path, 'fresh.txt', 'fresh\n');
      await h.finish('t1');
      await h.finish('t2');
      expect(await h.service.merge(PROJECT_ID, ['t1', 't2'])).toMatchObject([
        { status: 'merged', branchDeleted: true },
        { status: 'merged', branchDeleted: true },
      ]);
      await h.service.whenIdle();
      expect(branches(h.repo)).toEqual(['main']);
      const reused = [await h.worktree('t3'), await h.worktree('t4')];
      expect(reused.map(({ path }) => path).toSorted()).toEqual([old.path, fresh.path].toSorted());
      for (const { branch } of reused) expect(branch).toMatch(/^agent\//);
    });

    it('of an earlier version is continued by its thread, also when folder and record are gone', async () => {
      const old = await fromEarlierVersion('t1');
      const tip = commit(old.path, 'old.txt', 'old\n');
      await h.finish('t1');
      expect(await h.worktree('t1', { reopenOf: old })).toMatchObject({ path: old.path, branch: old.branch });
      await h.finish('t1');
      expect(await h.service.remove(PROJECT_ID, [old.worktreeId], { allow: 'unmerged' })).toMatchObject([{ removed: true }]);
      const again = await h.worktree('t1', { reopenOf: old });
      expect(again.branch).toBe(old.branch);
      expect(git(again.path, 'rev-parse', 'HEAD')).toBe(tip);
      expect(h.storedRecords()).toMatchObject([{ branch: old.branch, branchCreatedByApp: true }]);
    });

    it('avoids the folder "agent/" in a repository with a branch called "agent"', async () => {
      git(h.repo, 'branch', 'agent');
      const { branch } = await h.worktree('t1');
      expect(branch).toMatch(/^agent-\d{4}-[a-z0-9]{4}$/);
    });
  });

  describe('a finished thread', () => {
    it('without commits leaves a spare and no branch', async () => {
      const { path } = await h.worktree('t1');
      const record = await h.finish('t1');
      expect(record).toMatchObject({ state: 'spare', lastThreadId: 't1', lastThreadTitle: 'Title of t1' });
      expect(record.threadId).toBeUndefined();
      expect(record.sessionId).toBeUndefined();
      expect(record.branch).toBeUndefined();
      expect(branches(h.repo)).toEqual(['main']);
      expect(existsSync(path)).toBe(true);
    });

    it('with unmerged commits keeps folder and branch, and lets the user open the branch', async () => {
      const { path, branch } = await h.worktree('t1');
      commit(path, 'a.txt', 'a\n');
      expect(await h.finish('t1')).toMatchObject({ state: 'kept', keptReason: 'unmerged', branch });
      git(h.repo, 'switch', '-q', branch!);
      expect(existsSync(join(h.repo, 'a.txt'))).toBe(true);
    });

    it('with uncommitted files, or a merge in progress, keeps everything as it is', async () => {
      const first = await h.worktree('t1');
      write(first.path, 'draft.txt', 'mine\n');
      write(first.path, 'README.md', 'staged\n');
      git(first.path, 'add', 'README.md');
      const before = git(first.path, 'status', '--porcelain');
      expect(await h.finish('t1')).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
      expect(git(first.path, 'status', '--porcelain')).toBe(before);

      const second = await h.worktree('t2');
      commit(second.path, 'README.md', 'thread\n');
      commit(h.repo, 'README.md', 'owner\n');
      expect(() => git(second.path, 'merge', 'main')).toThrow();
      expect(await h.finish('t2')).toMatchObject({ state: 'kept', keptReason: 'merge_in_progress' });
      expect(git(second.path, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch);
    });

    it('whose work is merged leaves a spare and no branch', async () => {
      const { path, branch } = await h.worktree('t1');
      commit(path, 'a.txt', 'a\n');
      git(h.repo, 'merge', '-q', branch!);
      expect(await h.finish('t1')).toMatchObject({ state: 'spare' });
      expect(branches(h.repo)).toEqual(['main']);
    });

    it('keeps an edited .env, not an unchanged copy', async () => {
      write(h.repo, '.worktreeinclude', '.env\n');
      write(h.repo, '.env', 'KEY=1\n');
      const first = await h.worktree('t1');
      const second = await h.worktree('t2');
      write(second.path, '.env', 'KEY=2\n');
      write(h.repo, '.env', 'KEY=changed\n');
      expect(await h.finish('t1')).toMatchObject({ state: 'spare' });
      expect(await h.finish('t2')).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
      expect(readFileSync(join(first.path, '.env'), 'utf8')).toBe('KEY=1\n');
    });

    it('puts commits that are on no branch on one', async () => {
      const { path } = await h.worktree('t1');
      git(path, 'checkout', '-q', '--detach');
      const tip = commit(path, 'a.txt', 'a\n');
      const record = await h.finish('t1');
      expect(record).toMatchObject({ state: 'kept', keptReason: 'unmerged' });
      expect(git(h.repo, 'rev-parse', record.branch!)).toBe(tip);
    });

    it('puts loose commits on a branch even when their content is in the target already', async () => {
      const { path } = await h.worktree('t1');
      git(path, 'checkout', '-q', '--detach');
      commit(path, 'a.txt', 'draft\n');
      const tip = commit(path, 'a.txt', 'a\n');
      commit(h.repo, 'a.txt', 'a\n');
      const record = await h.finish('t1');
      expect(record).toMatchObject({ state: 'spare' });
      expect(git(h.repo, 'rev-parse', record.branch!)).toBe(tip);
    });

    it('that switched to a branch of its own keeps that branch', async () => {
      const { path } = await h.worktree('t1');
      git(path, 'switch', '-q', '-c', 'my-branch');
      commit(path, 'a.txt', 'a\n');
      expect(await h.finish('t1')).toMatchObject({
        state: 'kept',
        keptReason: 'unmerged',
        branch: 'my-branch',
        branchCreatedByApp: false,
      });
      expect(branches(h.repo).toSorted()).toEqual(['main', 'my-branch']);
    });

    it('whose folder cannot be checked is kept, and a missing one needs attention', async () => {
      const first = await h.worktree('t1');
      const gitFile = readFileSync(join(first.path, '.git'));
      rmSync(join(first.path, '.git'));
      expect(await h.finish('t1')).toMatchObject({ state: 'attention', attention: 'broken' });
      expect(existsSync(join(first.path, 'README.md'))).toBe(true);
      const refused = await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'files' });
      expect(refused[0]).toMatchObject({ removed: false, error: expect.stringContaining('Could not check') });
      writeFileSync(join(first.path, '.git'), gitFile);
      await h.service.recover(PROJECT_ID);
      expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare' });
    });

    it('is found by session when two sessions have a thread of the same id', async () => {
      await h.worktree('t1');
      await h.worktree('t1', { sessionId: 'fork' });
      await expect(h.service.release('t1', { reason: 'done' })).rejects.toMatchObject({ code: 'request.invalid' });
      await h.finish('t1');
      expect(h.storedRecords().map((record) => record.sessionId)).toEqual([undefined, 'fork']);
      expect(await h.service.release('unknown', { reason: 'deleted' })).toBeUndefined();
    });
  });

  describe('removal', () => {
    async function finished(threadId: string, work: (path: string) => void) {
      const workspace = await h.worktree(threadId);
      work(workspace.path);
      await h.finish(threadId);
      return workspace;
    }

    const remove = async (id: string, allow: 'nothing' | 'unmerged' | 'files', saveCopies?: boolean) =>
      (await h.service.remove(PROJECT_ID, [id], { allow, ...(saveCopies === undefined ? {} : { saveCopies }) }))[0]!;

    it('deletes a spare, its registration and its record', async () => {
      const { worktreeId, path } = await finished('t1', () => {});
      expect(await remove(worktreeId, 'nothing')).toEqual({ worktreeId, removed: true });
      expect(existsSync(path)).toBe(false);
      expect(registeredPaths(h.repo)).toEqual([h.repo]);
      expect(h.storedRecords()).toEqual([]);
    });

    it('needs "unmerged" for commits, and the branch stays', async () => {
      const { worktreeId, branch, path } = await finished('t1', (dir) => commit(dir, 'a.txt', 'a\n'));
      expect(await remove(worktreeId, 'nothing')).toMatchObject({ removed: false, error: expect.stringContaining('not merged') });
      expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'unmerged' });
      expect(existsSync(path)).toBe(true);
      expect(await remove(worktreeId, 'unmerged')).toMatchObject({ removed: true });
      expect(branches(h.repo)).toContain(branch);
    });

    it('needs "files" for files, and saves copies first', async () => {
      const { worktreeId, path } = await finished('t1', (dir) => {
        write(dir, 'README.md', 'changed\n');
        write(dir, '.env', 'KEY=mine\n');
        write(dir, 'deep/notes.md', 'notes\n');
      });
      expect(await remove(worktreeId, 'unmerged')).toMatchObject({ removed: false });
      const removed = await remove(worktreeId, 'files');
      expect(removed).toMatchObject({ removed: true });
      expect(existsSync(path)).toBe(false);
      const saved = removed.savedTo!;
      expect(saved).toContain(join('projects', PROJECT_ID, 'saved'));
      expect(readFileSync(join(saved, 'files/README.md'), 'utf8')).toBe('changed\n');
      expect(readFileSync(join(saved, 'files/.env'), 'utf8')).toBe('KEY=mine\n');
      expect(readFileSync(join(saved, 'files/deep/notes.md'), 'utf8')).toBe('notes\n');
      git(h.repo, 'apply', '--check', join(saved, 'changes.patch'));
      expect(JSON.parse(readFileSync(join(saved, 'manifest.json'), 'utf8'))).toMatchObject({
        commit: git(h.repo, 'rev-parse', 'HEAD'),
      });
    });

    it('leaves the files alone when the copies cannot be saved', async () => {
      const { worktreeId, path } = await finished('t1', (dir) => write(dir, 'notes.md', 'notes\n'));
      writeFileSync(join(h.env.home, 'projects', PROJECT_ID, 'saved'), 'not a folder');
      expect(await remove(worktreeId, 'files')).toMatchObject({ removed: false });
      expect(readFileSync(join(path, 'notes.md'), 'utf8')).toBe('notes\n');
      expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
    });

    it('stops when a file appears or changes between the check and the removal', async () => {
      const { worktreeId, path } = await finished('t1', () => {});
      const report = h.service.report.bind(h.service);
      let checks = 0;
      vi.spyOn(h.service, 'report').mockImplementation(async (record, options) => {
        const result = await report(record, options);
        if (++checks === 1) write(path, '.env', 'just written\n');
        return result;
      });
      expect(await remove(worktreeId, 'nothing')).toMatchObject({ removed: false });
      expect(readFileSync(join(path, '.env'), 'utf8')).toBe('just written\n');
      expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
    });

    it('stops when a file the user agreed to lose changed after the copy', async () => {
      const { worktreeId, path } = await finished('t1', (dir) => write(dir, 'notes.md', 'old\n'));
      let checks = 0;
      vi.spyOn(h.service, 'usedByOthers').mockImplementation(async () => {
        if (++checks === 2) write(path, 'notes.md', 'newer\n');
        return false;
      });
      expect(await remove(worktreeId, 'files')).toMatchObject({ removed: false, error: expect.stringContaining('notes.md') });
      expect(readFileSync(join(path, 'notes.md'), 'utf8')).toBe('newer\n');
    });

    it('refuses a worktree in use: by its thread, an open session, a lock or as a main folder', async () => {
      const used = await h.worktree('t1');
      expect(await remove(used.worktreeId, 'files')).toMatchObject({ removed: false, error: expect.stringContaining('in use') });
      const { worktreeId, path } = await finished('t2', () => {});
      h.openSessions.add('other');
      expect(await remove(worktreeId, 'files')).toMatchObject({ removed: false });
      h.openSessions.clear();
      git(h.repo, 'worktree', 'unlock', path);
      git(h.repo, 'worktree', 'lock', '--reason', 'mine', path);
      expect(await remove(worktreeId, 'files')).toMatchObject({ removed: false, error: expect.stringContaining('locked') });
      expect((await h.service.inspect(PROJECT_ID, [worktreeId]))[0]).toMatchObject({ inUse: true });
      expect(existsSync(path)).toBe(true);
    });

    it('never offers to drop commits that live only in a submodule', async () => {
      const library = join(h.env.root, 'library');
      initRepo(library);
      commit(library, 'lib.txt', 'lib\n');
      const { worktreeId, path } = await finished('t1', (dir) => {
        git(dir, 'submodule', '-q', 'add', library, 'lib');
        git(join(dir, 'lib'), 'config', 'user.email', 'test@example.com');
        git(join(dir, 'lib'), 'config', 'user.name', 'Test');
        commit(join(dir, 'lib'), 'lib.txt', 'inner\n');
        git(dir, 'add', '-A');
        git(dir, 'commit', '-q', '-m', 'bump');
      });
      expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'submodule' });
      expect(await remove(worktreeId, 'files')).toMatchObject({ removed: false, error: expect.stringContaining('submodule') });
      expect(existsSync(join(path, 'lib/lib.txt'))).toBe(true);
    });

    it('deletes a worktree with a clean submodule, but not one that got work at the last moment', async () => {
      const library = join(h.env.root, 'library');
      initRepo(library);
      commit(library, 'lib.txt', 'lib\n');
      git(h.repo, 'submodule', '-q', 'add', library, 'lib');
      git(h.repo, 'commit', '-q', '-m', 'add lib');
      const { worktreeId, path } = await finished('t1', (dir) => {
        git(dir, 'submodule', '-q', 'update', '--init');
      });
      expect(await h.record(worktreeId)).toMatchObject({ state: 'spare' });
      const rename = vi.spyOn(h.service, 'usedByOthers').mockImplementation(async () => {
        if (rename.mock.calls.length === 2) write(path, 'lib/late.txt', 'mine\n');
        return false;
      });
      expect(await remove(worktreeId, 'nothing')).toMatchObject({ removed: false, error: expect.stringContaining('submodule') });
      expect(readFileSync(join(path, 'lib/late.txt'), 'utf8')).toBe('mine\n');
      expect(git(path, 'status', '--porcelain')).toContain('lib');
      rename.mockRestore();
      rmSync(join(path, 'lib/late.txt'));
      expect(await remove(worktreeId, 'nothing')).toMatchObject({ removed: true });
      expect(registeredPaths(h.repo)).toEqual([h.repo]);
    });

    it('forgets a worktree whose folder is gone, and keeps its branch', async () => {
      const { worktreeId, branch, path } = await finished('t1', (dir) => commit(dir, 'a.txt', 'a\n'));
      rmSync(path, { recursive: true });
      expect(await h.record(worktreeId)).toMatchObject({ state: 'attention', attention: 'missing' });
      expect(await remove(worktreeId, 'unmerged')).toMatchObject({ removed: true });
      expect(h.storedRecords()).toEqual([]);
      expect(registeredPaths(h.repo)).toEqual([h.repo, path]);
      expect(branches(h.repo)).toContain(branch);
    });
  });

  describe('reopening', () => {
    it('continues in the same folder on the same branch, files untouched', async () => {
      const first = await h.worktree('t1');
      commit(first.path, 'a.txt', 'a\n');
      write(first.path, 'draft.txt', 'mine\n');
      await h.finish('t1');
      expect(await h.worktree('t1', { reopenOf: first })).toEqual(first);
      expect(git(first.path, 'symbolic-ref', '--short', 'HEAD')).toBe(first.branch);
      expect(readFileSync(join(first.path, 'draft.txt'), 'utf8')).toBe('mine\n');
      const record = await h.record(first.worktreeId);
      expect(record).toMatchObject({ state: 'in_use', threadId: 't1' });
      expect(record.keptReason).toBeUndefined();
      expect(record.releasedAt).toBeUndefined();
    });

    it('gets a new branch when the user opened the old one', async () => {
      const first = await h.worktree('t1');
      const tip = commit(first.path, 'a.txt', 'a\n');
      await h.finish('t1');
      git(h.repo, 'switch', '-q', first.branch!);
      const again = await h.worktree('t1', { reopenOf: first });
      expect(again.path).toBe(first.path);
      expect(again.branch).not.toBe(first.branch);
      expect(git(again.path, 'rev-parse', 'HEAD')).toBe(tip);
      expect(git(h.repo, 'symbolic-ref', '--short', 'HEAD')).toBe(first.branch);
    });

    it('starts from the target after the work was merged', async () => {
      const first = await h.worktree('t1');
      commit(first.path, 'a.txt', 'a\n');
      git(h.repo, 'merge', '-q', first.branch!);
      await h.finish('t1');
      const later = commit(h.repo, 'later.txt', 'later\n');
      const again = await h.worktree('t1', { reopenOf: first });
      expect(again).toMatchObject({ path: first.path, baseRef: 'main', baseCommit: later });
      expect(existsSync(join(again.path, 'later.txt'))).toBe(true);
      expect(git(again.path, 'symbolic-ref', '--short', 'HEAD')).toBe(again.branch);
    });

    it('makes a new folder on the same branch when the old one was removed', async () => {
      const first = await h.worktree('t1');
      const tip = commit(first.path, 'a.txt', 'a\n');
      await h.finish('t1');
      await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'unmerged' });
      const { workspace, notes } = await h.acquire('t1', { reopenOf: { ...first, link: 'released' } });
      expect(workspace).toMatchObject({ branch: first.branch, baseCommit: first.baseCommit });
      expect(git(workspace.path, 'rev-parse', 'HEAD')).toBe(tip);
      expect(git(workspace.path, 'symbolic-ref', '--short', 'HEAD')).toBe(first.branch);
      expect(notes[0]).toContain('only committed work');
    });

    it('makes a new folder on a new branch from the same commit when the old branch is open elsewhere', async () => {
      const first = await h.worktree('t1');
      const tip = commit(first.path, 'a.txt', 'a\n');
      await h.finish('t1');
      await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'unmerged' });
      git(h.repo, 'switch', '-q', first.branch!);
      const again = await h.worktree('t1', { reopenOf: { ...first, link: 'released' } });
      expect(again.branch).not.toBe(first.branch);
      expect(git(again.path, 'rev-parse', 'HEAD')).toBe(tip);
    });

    it('makes a new folder from the target when the old one is gone and the work is merged', async () => {
      const first = await h.worktree('t1');
      commit(first.path, 'a.txt', 'a\n');
      await h.finish('t1');
      await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'unmerged' });
      git(h.repo, 'merge', '-q', first.branch!);
      const { workspace, notes } = await h.acquire('t1', { reopenOf: { ...first, link: 'released' } });
      expect(workspace).toMatchObject({ baseCommit: git(h.repo, 'rev-parse', 'main') });
      expect(notes[0]).toContain('merged');
    });

    it('makes a new folder on the same branch when the old one was deleted by hand', async () => {
      const first = await h.worktree('t1');
      const tip = commit(first.path, 'a.txt', 'a\n');
      rmSync(first.path, { recursive: true });
      const again = await h.worktree('t1', { reopenOf: { ...first, link: 'missing' } });
      expect(again.worktreeId).not.toBe(first.worktreeId);
      expect(again.branch).toBe(first.branch);
      expect(git(again.path, 'rev-parse', 'HEAD')).toBe(tip);
      expect(h.storedRecords()).toMatchObject([
        { id: first.worktreeId, state: 'attention', attention: 'missing' },
        { id: again.worktreeId, state: 'in_use' },
      ]);
    });

    it('does not take a worktree that another thread uses now', async () => {
      const first = await h.worktree('t1');
      await h.finish('t1');
      h.editRecords((record) => ({ ...record, state: 'in_use', threadId: 't2', sessionId: SESSION_ID }));
      const again = await h.worktree('t1', { reopenOf: { ...first, link: 'released' } });
      expect(again.path).not.toBe(first.path);
    });
  });

  describe('after a crash', () => {
    it('undoes a creation at every step', async () => {
      const steps: ((path: string) => void)[] = [
        () => {},
        (path) => mkdirSync(path, { recursive: true }),
        (path) => {
          mkdirSync(path, { recursive: true });
          git(h.repo, 'branch', 'kimi/1224-half');
        },
        (path) => git(h.repo, 'worktree', 'add', '-q', ...LOCK, '-b', 'kimi/1224-half', path),
        (path) => {
          git(h.repo, 'worktree', 'add', '-q', ...LOCK, '-b', 'kimi/1224-half', path);
          write(path, 'node_modules/half/installed.js', 'x\n');
        },
      ];
      const createdBranch = { name: 'kimi/1224-half', commit: git(h.repo, 'rev-parse', 'HEAD') };
      const path = join(h.env.home, 'worktrees', 'x', '1224-half');
      for (const step of steps) {
        writeRecord(path, { state: 'preparing', operation: { ...DEAD_PROCESS, kind: 'create', createdBranch } });
        step(path);
        h.restart();
        await h.service.recover(PROJECT_ID);
        expect(h.storedRecords()).toEqual([]);
        expect(existsSync(path)).toBe(false);
        expect(branches(h.repo)).toEqual(['main']);
        expect(registeredPaths(h.repo)).toEqual([h.repo]);
      }
    });

    it('undoes a creation whose stopped owner wrote to the record while it was being recovered', async () => {
      const createdBranch = { name: 'kimi/1224-half', commit: git(h.repo, 'rev-parse', 'HEAD') };
      const path = join(h.env.home, 'worktrees', 'x', '1224-half');
      git(h.repo, 'worktree', 'add', '-q', ...LOCK, '-b', 'kimi/1224-half', path);
      writeRecord(path, {
        state: 'preparing',
        threadId: 't1',
        sessionId: SESSION_ID,
        operation: { ...DEAD_PROCESS, kind: 'create', createdBranch },
      });
      let lateWrite = true;
      h.threads = Object.assign([], {
        find: () => {
          if (lateWrite) h.editRecords((record) => ({ ...record, updatedAt: record.updatedAt + 1 }));
          lateWrite = false;
          return undefined;
        },
      });
      h.restart();
      await h.service.recover(PROJECT_ID);
      expect(lateWrite).toBe(false);
      expect(h.storedRecords()).toEqual([]);
      expect(existsSync(path)).toBe(false);
      expect(branches(h.repo)).toEqual(['main']);
      expect(registeredPaths(h.repo)).toEqual([h.repo]);
    });

    it("keeps a branch it cannot prove to have made, and files that may be the user's", async () => {
      const path = join(h.env.home, 'worktrees', 'x', '1224-half');
      writeRecord(path, { state: 'preparing', operation: { ...DEAD_PROCESS, kind: 'create' } });
      git(h.repo, 'branch', 'kimi/1224-half');
      await h.service.recover(PROJECT_ID);
      expect(h.storedRecords()).toEqual([]);
      expect(branches(h.repo)).toContain('kimi/1224-half');

      const createdBranch = { name: 'kimi/1224-half', commit: git(h.repo, 'rev-parse', 'HEAD') };
      writeRecord(path, { state: 'preparing', operation: { ...DEAD_PROCESS, kind: 'create', createdBranch } });
      git(h.repo, 'worktree', 'add', '-q', ...LOCK, path, 'kimi/1224-half');
      write(path, 'notes.md', 'mine\n');
      await h.service.recover(PROJECT_ID);
      expect(h.storedRecords()).toMatchObject([{ state: 'kept', keptReason: 'uncommitted' }]);
      const [removed] = await h.service.remove(PROJECT_ID, ['wt-00000001'], { allow: 'files' });
      expect(readFileSync(join(removed!.savedTo!, 'files/notes.md'), 'utf8')).toBe('mine\n');
    });

    it('does not undo a creation that already has commits, or that another process is making', async () => {
      const path = join(h.env.home, 'worktrees', 'x', '1224-half');
      git(h.repo, 'worktree', 'add', '-q', ...LOCK, '-b', 'kimi/1224-half', path);
      writeRecord(path, {
        state: 'preparing',
        operation: { kind: 'create', token: 'other', pid: process.ppid, startedAt: Date.now() },
      });
      await h.service.recover(PROJECT_ID);
      expect(h.storedRecords()[0]).toMatchObject({ state: 'preparing' });

      commit(path, 'a.txt', 'a\n');
      h.editRecords((record) => ({ ...record, operation: { ...DEAD_PROCESS, kind: 'create' } }));
      await h.service.recover(PROJECT_ID);
      expect(existsSync(join(path, 'a.txt'))).toBe(true);
      expect(h.storedRecords()[0]).toMatchObject({ state: 'kept', keptReason: 'unmerged' });
    });

    describe('during a removal', () => {
      async function crashed(discarded: boolean, prepare: (trash: string, path: string) => void = () => {}) {
        const { path, worktreeId } = await h.worktree('t1');
        write(path, 'node_modules/x/index.js', 'x\n');
        await h.finish('t1');
        const trash = `${path}.removing`;
        renameSync(path, trash);
        prepare(trash, path);
        h.editRecords((record) => ({
          ...record,
          state: 'removing',
          operation: { ...DEAD_PROCESS, kind: 'remove', trash, discarded, removal: { allow: 'nothing', files: [] } },
        }));
        await h.service.recover(PROJECT_ID);
        return { path, trash, worktreeId };
      }

      it.each([
        ['before the second check', false, () => {}],
        ['while files were deleted', true, (trash: string) => rmSync(join(trash, 'README.md'))],
        [
          'after the .git file and the ignore rules were deleted',
          true,
          (trash: string) => {
            rmSync(join(trash, '.git'));
            rmSync(join(trash, '.gitignore'));
          },
        ],
        ['after the folder was deleted', true, (trash: string) => rmSync(trash, { recursive: true })],
      ])('finishes it %s', async (_name, discarded, prepare) => {
        const { path, trash } = await crashed(discarded, prepare);
        expect([existsSync(path), existsSync(trash)]).toEqual([false, false]);
        expect(registeredPaths(h.repo)).toEqual([h.repo]);
        expect(h.storedRecords()).toEqual([]);
      });

      it('puts the folder back when a file is in it that nobody agreed to lose', async () => {
        const { path, trash, worktreeId } = await crashed(true, (dir) => write(dir, '.env', 'mine\n'));
        expect(readFileSync(join(path, '.env'), 'utf8')).toBe('mine\n');
        expect(existsSync(trash)).toBe(false);
        expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
      });

      it('touches nothing when something new is in the old place', async () => {
        const { path, trash } = await crashed(true, (dir, old) => {
          write(dir, '.env', 'mine\n');
          write(old, 'new.txt', 'new\n');
        });
        expect(readFileSync(join(trash, '.env'), 'utf8')).toBe('mine\n');
        expect(readFileSync(join(path, 'new.txt'), 'utf8')).toBe('new\n');
      });
    });

    it('finishes a removal whose record was not dropped yet', async () => {
      const gone = await h.worktree('t2');
      await h.finish('t2');
      git(h.repo, 'worktree', 'remove', '--force', '--force', gone.path);
      const removal = { allow: 'nothing', files: [] } as const;
      h.editRecords((record) => ({ ...record, state: 'removing', operation: { ...DEAD_PROCESS, kind: 'remove', removal } }));
      await h.service.recover(PROJECT_ID);
      expect(h.storedRecords()).toEqual([]);
    });

    it('stops a removal when a file is there that nobody agreed to lose', async () => {
      const { path, worktreeId } = await h.worktree('t1');
      await h.finish('t1');
      h.editRecords((record) => ({
        ...record,
        state: 'removing',
        operation: { ...DEAD_PROCESS, kind: 'remove', removal: { allow: 'nothing', files: [] } },
      }));
      write(path, '.env', 'mine\n');
      await h.service.recover(PROJECT_ID);
      expect(readFileSync(join(path, '.env'), 'utf8')).toBe('mine\n');
      expect(await h.record(worktreeId)).toMatchObject({ state: 'kept', keptReason: 'uncommitted' });
    });

    it('finishes a release, and keeps threads that still run attached', async () => {
      const first = await h.worktree('t1');
      const second = await h.worktree('t2');
      h.editRecords((record) =>
        record.id === first.worktreeId ? { ...record, operation: { ...DEAD_PROCESS, kind: 'release' } } : record,
      );
      await h.service.recover(PROJECT_ID);
      expect(await h.record(first.worktreeId)).toMatchObject({ state: 'spare', lastThreadId: 't1' });
      expect(await h.record(second.worktreeId)).toMatchObject({ state: 'in_use', threadId: 't2' });
    });

    it('releases the worktree of a thread that was never saved, but not of one being created', async () => {
      const { worktreeId } = await h.worktree('t1');
      await h.service.recover(PROJECT_ID);
      expect(await h.record(worktreeId)).toMatchObject({ state: 'in_use' });
      h.editRecords((record) => ({ ...record, updatedAt: 1 }));
      await h.service.recover(PROJECT_ID);
      expect(await h.record(worktreeId)).toMatchObject({ state: 'spare' });
    });

    it('marks a folder deleted by hand and removes nothing else', async () => {
      h.threads = [{ id: 't1' }, { id: 't2' }] as ProjectThreadRecord[];
      const first = await h.worktree('t1');
      const second = await h.worktree('t2');
      commit(first.path, 'a.txt', 'a\n');
      rmSync(first.path, { recursive: true });
      await h.service.recover(PROJECT_ID);
      expect(h.storedRecords()).toMatchObject([
        { state: 'attention', attention: 'missing', threadId: 't1' },
        { state: 'in_use', threadId: 't2' },
      ]);
      expect(branches(h.repo)).toContain(first.branch);
      expect(existsSync(second.path)).toBe(true);
    });

    it('sees that kept work was merged in the meantime', async () => {
      const { worktreeId, path, branch } = await h.worktree('t1');
      commit(path, 'a.txt', 'a\n');
      await h.finish('t1');
      git(h.repo, 'merge', '-q', branch!);
      await h.service.recover(PROJECT_ID);
      expect(await h.record(worktreeId)).toMatchObject({ state: 'spare' });
      expect(branches(h.repo)).toEqual(['main']);
    });

    function writeRecord(path: string, extra: Record<string, unknown>): void {
      const record = {
        id: 'wt-00000001',
        projectId: PROJECT_ID,
        path,
        repoRoot: h.repo,
        name: '1224-half',
        branch: 'kimi/1224-half',
        branchCreatedByApp: true,
        baseRef: 'main',
        baseCommit: git(h.repo, 'rev-parse', 'HEAD'),
        targetBranch: 'main',
        createdAt: 1,
        updatedAt: 1,
        ...extra,
      };
      writeFileSync(h.recordsFile, JSON.stringify({ version: 1, worktrees: [record] }));
    }
  });

  it('refuses to work with records it cannot read, and overwrites nothing', async () => {
    await h.worktree('t1');
    writeFileSync(h.recordsFile, '{ broken');
    await expect(h.acquire('t2')).rejects.toMatchObject({ code: 'project.state_invalid' });
    expect(readFileSync(h.recordsFile, 'utf8')).toBe('{ broken');
  });

  it('keeps writing to the leftovers file once the project is deleted', async () => {
    const { worktreeId } = await h.worktree('t1');
    const deleted = join(h.env.home, 'projects', '.deleted');
    mkdirSync(deleted);
    renameSync(h.recordsFile, join(deleted, `${PROJECT_ID}-worktrees.json`));
    rmSync(join(h.env.home, 'projects', PROJECT_ID), { recursive: true });
    await h.service.releaseRecord(PROJECT_ID, worktreeId);
    expect(existsSync(join(h.env.home, 'projects', PROJECT_ID))).toBe(false);
    expect(readFileSync(join(deleted, `${PROJECT_ID}-worktrees.json`), 'utf8')).toContain('"spare"');
  });

  it('answers per item for a worktree it does not know', async () => {
    expect(await h.service.inspect(PROJECT_ID, ['wt-x'])).toMatchObject([{ checked: false, error: expect.any(String) }]);
    expect(await h.service.remove(PROJECT_ID, ['wt-x'], { allow: 'files' })).toMatchObject([{ removed: false }]);
  });

  it('lists the threads that may be changing files in the main folder and counts the others', async () => {
    h.threads = [
      { id: 'a', title: 'A', status: 'working' },
      { id: 'b', title: 'B', status: 'done' },
      { id: 'c', title: 'C', status: 'working', roleLimits: { access: { off: ['edit', 'commands'], servers: {}, newServers: true } } },
      { id: 'd', title: 'D', status: 'idle', workspace: { kind: 'worktree' } },
      { id: 'e', title: 'E', status: 'idle', workspace: { kind: 'main', path: h.repo } },
      { id: 'f', title: 'F', status: 'waiting_on_you' },
      { id: 'g', title: 'G', status: 'stopped' },
      { id: 'h', title: 'H', status: 'queued', waitReason: { kind: 'slot' } },
      { id: 'i', title: 'I', status: 'queued', waitReason: { kind: 'worktree', step: 'setup' } },
    ] as ProjectThreadRecord[];
    expect(await h.service.usersOfMainFolder(SESSION_ID)).toEqual({
      users: [{ threadId: 'a', title: 'A' }, { threadId: 'f', title: 'F' }],
      others: 3,
    });
  });

  it('knows which agents a session move must leave alone', () => {
    const agents = {
      main: {},
      t1: { labels: { project_worktree_id: 'wt-1' } },
      sub: { parentAgentId: 't1' },
      deeper: { parentAgentId: 'sub' },
      t2: { labels: { project_worktree_id: '' } },
      loop: { parentAgentId: 'loop' },
    };
    expect([...agentsInOwnWorktree(agents)]).toEqual(['t1', 'sub', 'deeper']);
  });
});
