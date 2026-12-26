import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ISessionThreadsService,
  getLiveSessionById,
  type ProjectThreadRecord,
  type ThreadWorkspace,
} from '@moonshot-ai/agent-core-v2';
import { gitOutput } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type {
  ProjectScriptState,
  ProjectWorktreeRemoval,
  ProjectWorktreesResponse,
  WorktreeLossCheck,
} from '../src/protocol/rest-project-worktree';
import {
  lossCheck,
  sha256Of,
  useFakeProjectWorktrees,
  worktreeRecord,
} from './helpers/fakeProjectWorktreeService';
import { storeProjectWorktrees } from './helpers/projectWorktreeRecords';
import { useWorktreeServer } from './helpers/worktreeServer';

describe('server-v2 project worktrees', () => {
  const fixture = useWorktreeServer('project-worktrees');
  const { post, get, request, createRepo } = fixture;

  async function createProject(name: string): Promise<{ id: string; root: string }> {
    const root = await createRepo(name);
    const created = await post<{ id: string }>('/projects', { name, workspace_path: root });
    expect(created.code).toBe(0);
    return { id: created.data.id, root };
  }

  async function createCoordinator(projectId: string): Promise<string> {
    const created = await post<{ session: { id: string } }>(`/projects/${projectId}/sessions`, {
      set_as_primary: true,
    });
    expect(created.code).toBe(0);
    return created.data.session.id;
  }

  function threadRecord(id: string, patch: Partial<ProjectThreadRecord>): ProjectThreadRecord {
    return { id, title: id, brief: '', status: 'working', createdAt: 1, updatedAt: 1, ...patch };
  }

  function useThreads(sessionId: string, records: readonly ProjectThreadRecord[]): void {
    const threads = getLiveSessionById(fixture.server.core.accessor, sessionId)!.accessor.get(
      ISessionThreadsService,
    );
    const spies = [
      vi.spyOn(threads, 'list').mockResolvedValue(records),
      vi.spyOn(threads, 'get').mockImplementation(async (id) => records.find((record) => record.id === id)),
    ];
    onTestFinished(() => {
      for (const spy of spies) spy.mockRestore();
    });
  }

  describe('routes', () => {
    it('answers 40424 on every route of an unknown project', async () => {
      useFakeProjectWorktrees(fixture.server);
      const base = '/projects/missing';
      const calls: [string, string, unknown?][] = [
        ['GET', '/worktrees'],
        ['POST', '/worktrees:inspect', { worktree_ids: ['wt-1'] }],
        ['POST', '/worktrees:remove', { worktree_ids: ['wt-1'], allow: 'files' }],
        ['POST', '/worktrees:forget', { worktree_ids: ['wt-1'] }],
        ['POST', '/worktrees:leave_on_branch', { worktree_ids: ['wt-1'] }],
        ['GET', '/worktrees:merge_preview'],
        ['POST', '/worktrees:merge', { thread_ids: ['thread-1'] }],
        ['POST', '/worktrees:init_repo', {}],
        ['GET', '/worktrees:free_space'],
        ['GET', '/scripts'],
        ['PUT', '/scripts/setup', { content: 'true' }],
        ['POST', '/scripts/setup:approve', { sha256: 'x' }],
        ['POST', '/scripts/cleanup:approve', { sha256: 'x' }],
      ];
      for (const [method, path, body] of calls) {
        expect((await request(method, `${base}${path}`, body)).code, `${method} ${path}`).toBe(
          ErrorCode.PROJECT_NOT_FOUND,
        );
      }
    });

    it('lists worktrees with thread titles, settings, disk space and counts', async () => {
      const { id } = await createProject('overview');
      const sessionId = await createCoordinator(id);
      useThreads(sessionId, [
        threadRecord('thread-1', { title: 'Renamed' }),
        threadRecord('thread-2', { status: 'queued', waitReason: { kind: 'disk' } }),
        threadRecord('thread-3', { status: 'queued', waitReason: { kind: 'slot' } }),
      ]);
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.records = [
        worktreeRecord(id, {
          id: 'wt-1',
          threadId: 'thread-1',
          sessionId,
          setup: { status: 'failed', exitCode: 2, outputTail: 'boom', at: Date.UTC(2026, 0, 1) },
        }),
        worktreeRecord(id, {
          id: 'wt-2',
          state: 'kept',
          keptReason: 'unmerged',
          cleanup: { status: 'failed', exitCode: 4, outputTail: 'busy', at: Date.UTC(2026, 0, 2) },
          lastThreadId: 'thread-gone',
          lastThreadTitle: 'Old work',
          releasedAt: Date.UTC(2026, 0, 2),
          sizeBytes: 42,
        }),
        worktreeRecord('another-project', { id: 'wt-3' }),
      ];
      fake.preview = {
        targetBranch: 'main',
        mainFolderDirtyFiles: [],
        items: [
          { threadId: 'thread-1', title: 'a', worktreeId: 'wt-1', branch: 'a', commits: 1, filesChanged: 1, ready: false, blockedBy: 'working' },
          { threadId: 'thread-gone', title: 'b', worktreeId: 'wt-2', branch: 'b', commits: 1, filesChanged: 1, ready: true },
        ],
      };
      fake.plan = { freeBytes: 7, low: true, groups: [] };

      const listed = await get<ProjectWorktreesResponse>(`/projects/${id}/worktrees`);

      expect(listed.data).toMatchObject({
        repo: { is_repo: true, repo_root: '/repo', head_branch: 'main', dirty_files: 0 },
        settings: { mode: 'coordinator', reuse: true, max_spares: 5, spare_ttl_days: 7 },
        default_dir: expect.stringContaining(join(fixture.home, 'worktrees')),
        free_bytes: 7,
        low_disk: true,
        waiting_threads: 1,
        ready_to_merge: 1,
        capabilities: ['scripts', 'reuse', 'merge', 'space'],
      });
      expect(listed.data.items).toHaveLength(2);
      expect(listed.data.items[0]).toMatchObject({
        id: 'wt-1',
        project_id: id,
        thread_id: 'thread-1',
        thread_title: 'Renamed',
        session_id: sessionId,
        setup: { status: 'failed', exit_code: 2, output_tail: 'boom', at: '2026-01-01T00:00:00.000Z' },
      });
      expect(listed.data.items[1]).toMatchObject({
        id: 'wt-2',
        state: 'kept',
        kept_reason: 'unmerged',
        cleanup: { status: 'failed', exit_code: 4, output_tail: 'busy', at: '2026-01-02T00:00:00.000Z' },
        thread_title: 'Old work',
        size_bytes: 42,
        released_at: '2026-01-02T00:00:00.000Z',
      });
    });

    it('does not call the parts an engine without them lacks', async () => {
      const { id } = await createProject('no-capabilities');
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.capabilityList = [];
      const unsupported = vi.fn(() => Promise.reject(new Error('not implemented')));
      fake.freeSpacePlan = unsupported;
      fake.mergePreview = unsupported;

      const listed = await get<ProjectWorktreesResponse>(`/projects/${id}/worktrees`);

      expect(listed.code).toBe(0);
      expect(listed.data).toMatchObject({ capabilities: [], ready_to_merge: 0, waiting_threads: 0 });
      expect(listed.data.free_bytes).toBeGreaterThan(0);
      expect(unsupported).not.toHaveBeenCalled();
    });

    it('inspects and removes each worktree on its own and reports ids of other projects', async () => {
      const { id } = await createProject('remove');
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.records = [
        worktreeRecord(id, { id: 'wt-clean' }),
        worktreeRecord(id, { id: 'wt-dirty' }),
        worktreeRecord('another-project', { id: 'wt-foreign' }),
      ];
      fake.losses.set('wt-dirty', lossCheck('wt-dirty', { uncommittedFiles: ['a.txt'], unmergedCommits: 2 }));
      const ids = ['wt-clean', 'wt-dirty', 'wt-foreign', 'wt-clean'];

      const inspected = await post<{ items: WorktreeLossCheck[] }>(`/projects/${id}/worktrees:inspect`, {
        worktree_ids: ids,
      });
      expect(inspected.data.items).toMatchObject([
        { worktree_id: 'wt-clean', checked: true, uncommitted_files: [] },
        { worktree_id: 'wt-dirty', checked: true, uncommitted_files: ['a.txt'], unmerged_commits: 2 },
        { worktree_id: 'wt-foreign', checked: false, error: expect.any(String) },
      ]);

      const careful = await post<{ results: ProjectWorktreeRemoval[] }>(`/projects/${id}/worktrees:remove`, {
        worktree_ids: ids,
        allow: 'nothing',
      });
      expect(careful.data.results).toMatchObject([
        { worktree_id: 'wt-clean', removed: true },
        { worktree_id: 'wt-dirty', removed: false, error: 'uncommitted files' },
        { worktree_id: 'wt-foreign', removed: false, error: expect.any(String) },
      ]);

      const forced = await post<{ results: ProjectWorktreeRemoval[] }>(`/projects/${id}/worktrees:remove`, {
        worktree_ids: ['wt-dirty'],
        allow: 'files',
        save_copies: true,
      });
      expect(forced.data.results).toEqual([{ worktree_id: 'wt-dirty', removed: true, saved_to: '/saved/wt-dirty' }]);
      expect(fake.records.map((record) => record.id)).toEqual(['wt-foreign']);
    });

    it.each([
      ['worktrees:remove', { worktree_ids: ['wt-1'] }],
      ['worktrees:remove', { worktree_ids: ['wt-1'], allow: 'everything' }],
      ['worktrees:inspect', { worktree_ids: [] }],
      ['worktrees:inspect', { worktree_ids: Array.from({ length: 257 }, (_, index) => `wt-${index}`) }],
      ['worktrees:merge', { thread_ids: Array.from({ length: 65 }, (_, index) => `thread-${index}`) }],
    ])('rejects a malformed request to %s', async (action, body) => {
      const { id } = await createProject(`invalid-${Math.random().toString(16).slice(2)}`);
      expect((await post(`/projects/${id}/${action}`, body)).code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('stops tracking only what the engine lets go and says where the folder is', async () => {
      const { id } = await createProject('forget');
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.records = [
        worktreeRecord(id, { id: 'wt-broken', state: 'attention', attention: 'broken' }),
        worktreeRecord(id, { id: 'wt-fine' }),
      ];

      const forgotten = await post(`/projects/${id}/worktrees:forget`, {
        worktree_ids: ['wt-broken', 'wt-fine', 'wt-broken'],
      });

      expect(forgotten.data).toEqual({
        results: [
          { worktree_id: 'wt-broken', forgotten: true, path: '/worktrees/wt-broken' },
          { worktree_id: 'wt-fine', forgotten: false, error: 'not broken' },
        ],
      });
      expect(fake.records.map((record) => record.id)).toEqual(['wt-fine']);
    });

    it('leaves commits on the branch only when every worktree is known', async () => {
      const { id } = await createProject('leave');
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.records = [worktreeRecord(id, { id: 'wt-1' }), worktreeRecord('another-project', { id: 'wt-2' })];

      const unknown = await post(`/projects/${id}/worktrees:leave_on_branch`, { worktree_ids: ['wt-1', 'wt-2'] });
      expect(unknown.code).toBe(ErrorCode.PROJECT_WORKTREE_NOT_FOUND);
      expect(fake.records.some((record) => record.leftOnBranch)).toBe(false);

      const left = await post(`/projects/${id}/worktrees:leave_on_branch`, { worktree_ids: ['wt-1'] });
      expect(left.data).toMatchObject({ items: [{ id: 'wt-1', left_on_branch: true }] });
    });

    it('previews and merges the chosen threads', async () => {
      const { id } = await createProject('merge');
      const fake = useFakeProjectWorktrees(fixture.server);
      const item = { title: 't', worktreeId: 'wt-1', branch: 'b', commits: 3, filesChanged: 2, ready: true };
      fake.preview = {
        targetBranch: 'main',
        mainFolderDirtyFiles: ['x.txt'],
        skippedHooks: ['pre-merge-commit'],
        items: [
          { ...item, threadId: 'thread-1', log: [{ sha: 'abc1234', subject: 'Fix login' }] },
          {
            ...item,
            threadId: 'thread-2',
            ready: false,
            blockedBy: 'pull_request',
            finished: true,
            pullRequest: { number: 128, url: 'https://github.com/a/b/pull/128', state: 'open' },
            targetBranch: 'main',
          },
          { ...item, threadId: 'thread-3', ready: false, blockedBy: 'conflict', conflictFiles: ['a.txt'], finishing: true },
        ],
      };
      fake.mergeResults = [
        { threadId: 'thread-1', status: 'merged', branchDeleted: true },
        { threadId: 'thread-2', status: 'conflict', conflictFiles: ['a.txt'] },
      ];

      const all = await get<{ items: unknown[] }>(`/projects/${id}/worktrees:merge_preview`);
      expect(all.data.items).toHaveLength(3);
      expect(all.data.items[1]).toMatchObject({
        blocked_by: 'pull_request',
        finished: true,
        pull_request: { number: 128, url: 'https://github.com/a/b/pull/128', state: 'open' },
      });
      expect(all.data.items[1]).not.toHaveProperty('target_branch');
      const some = await get(`/projects/${id}/worktrees:merge_preview?thread_ids=thread-1,%20thread-3`);
      expect(some.data).toMatchObject({
        target_branch: 'main',
        main_folder_dirty_files: ['x.txt'],
        skipped_hooks: ['pre-merge-commit'],
        items: [
          {
            thread_id: 'thread-1',
            worktree_id: 'wt-1',
            commits: 3,
            files_changed: 2,
            ready: true,
            log: [{ sha: 'abc1234', subject: 'Fix login' }],
          },
          { thread_id: 'thread-3', ready: false, blocked_by: 'conflict', conflict_files: ['a.txt'], finishing: true },
        ],
      });
      const merged = await post(`/projects/${id}/worktrees:merge`, { thread_ids: ['thread-1', 'thread-2'] });
      expect(merged.data).toEqual({
        results: [
          { thread_id: 'thread-1', status: 'merged', branch_deleted: true },
          { thread_id: 'thread-2', status: 'conflict', conflict_files: ['a.txt'] },
        ],
      });
    });

    it('creates a repository without a commit and plans free space', async () => {
      const { id } = await createProject('init');
      const fake = useFakeProjectWorktrees(fixture.server);
      fake.repo = { isRepo: false, dirtyFiles: 0, unavailableReason: 'not_a_repo' };
      fake.plan = { freeBytes: 5, low: true, groups: [{ kind: 'nothing', worktreeIds: ['wt-1'], bytes: 9 }] };

      expect((await post(`/projects/${id}/worktrees:init_repo`)).data).toMatchObject({
        is_repo: true,
        unavailable_reason: 'no_commits',
      });
      expect((await get(`/projects/${id}/worktrees:free_space`)).data).toEqual({
        free_bytes: 5,
        low: true,
        groups: [{ kind: 'nothing', worktree_ids: ['wt-1'], bytes: 9 }],
      });
    });

    it('approves only the content that was reviewed', async () => {
      const { id } = await createProject('scripts');
      useFakeProjectWorktrees(fixture.server);
      const first = 'pnpm install\n';
      const second = 'pnpm install --offline\n';

      const written = await request<ProjectScriptState>('PUT', `/projects/${id}/scripts/setup`, { content: first });
      expect(written.data).toMatchObject({ kind: 'setup', status: 'needs_review', sha256: sha256Of(first) });
      await request('PUT', `/projects/${id}/scripts/setup`, { content: second });
      const stale = await post(`/projects/${id}/scripts/setup:approve`, { sha256: sha256Of(first) });
      expect(stale.code).toBe(ErrorCode.PROJECT_SCRIPT_CHANGED);
      const approved = await post(`/projects/${id}/scripts/setup:approve`, { sha256: sha256Of(second) });
      expect(approved.data).toMatchObject({
        status: 'approved',
        approved_sha256: sha256Of(second),
        approved_at: '2026-01-03T00:00:00.000Z',
      });
      const scripts = await get<{ scripts: ProjectScriptState[] }>(`/projects/${id}/scripts`);
      expect(scripts.data.scripts.map(({ kind, status }) => [kind, status])).toEqual([
        ['setup', 'approved'],
        ['cleanup', 'none'],
      ]);
      const unknownKind = await request('PUT', `/projects/${id}/scripts/deploy`, { content: '' });
      expect(unknownKind.code).toBe(ErrorCode.VALIDATION_FAILED);
    });
  });

  describe('the worktree of a thread as a filesystem root', () => {
    async function threadInWorktree(name: string) {
      const { id: projectId, root } = await createProject(name);
      const sessionId = await createCoordinator(projectId);
      const path = join(fixture.scratch, `${name}-thread`);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `kimi/${name}`, path);
      await writeFile(join(path, 'README.md'), 'from the thread\n');
      await storeProjectWorktrees(fixture.home, projectId, [
        { id: 'wt-1', path, repoRoot: root, threadId: 'thread-1' },
      ]);
      const workspace: ThreadWorkspace = {
        kind: 'worktree',
        worktreeId: 'wt-1',
        path,
        baseRef: 'main',
        baseCommit: 'a'.repeat(40),
        link: 'attached',
      };
      const useWorkspace = (patch: Partial<Extract<ThreadWorkspace, { kind: 'worktree' }>> = {}) => {
        useThreads(sessionId, [
          threadRecord('thread-1', { workspace: { ...workspace, ...patch } }),
          threadRecord('thread-main', { workspace: { kind: 'main', path: root } }),
        ]);
      };
      useWorkspace();
      const fs = <T = unknown>(action: string, body: object) =>
        post<T>(`/sessions/${sessionId}/fs:${action}`, body);
      const status = (body: object) =>
        fs<{ branch: string; entries: Record<string, string> }>('git_status', {
          include_pull_request: false,
          ...body,
        });
      return { projectId, root, sessionId, path, useWorkspace, fs, status };
    }

    it('reads status and diff there by default, and only with agent_id', async () => {
      const { root, path, fs, status } = await threadInWorktree('fs-read');

      const inThread = await status({ agent_id: 'thread-1' });
      expect(inThread.data.branch).toBe('kimi/fs-read');
      expect(Object.keys(inThread.data.entries)).toEqual(['README.md']);
      for (const body of [{}, { agent_id: 'main' }, { agent_id: 'thread-main' }]) {
        const inMain = await status(body);
        expect(inMain.data, JSON.stringify(body)).toMatchObject({ branch: 'main', entries: {} });
      }
      const diff = await fs<{ diff: string }>('diff', { agent_id: 'thread-1', path: 'README.md' });
      expect(diff.data.diff).toContain('+from the thread');
      const rooted = await fs<{ diff: string }>('diff', { agent_id: 'thread-1', root: path, path: 'README.md' });
      expect(rooted.data.diff).toContain('+from the thread');
      expect((await status({ agent_id: 'thread-1', root })).data.branch).toBe('main');

      expect((await status({ root: path })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await status({ agent_id: 'thread-main', root: path })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await fs('diff', { root: path, path: 'README.md' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await status({ agent_id: 'thread-9' })).code).toBe(ErrorCode.THREAD_NOT_FOUND);
    });

    it('still rejects every other folder', async () => {
      const { path, fs, status } = await threadInWorktree('fs-outside');
      const other = await threadInWorktree('fs-outside-other');
      await symlink(other.path, join(path, 'link'), 'dir');
      const sibling = `${path}-sibling`;
      await mkdir(sibling);
      const outside = [other.path, other.root, fixture.scratch, fixture.home, sibling, '/', `${path}/../fs-outside-other-thread`];

      for (const root of outside) {
        const result = await status({ agent_id: 'thread-1', root });
        expect(result.code, root).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      }
      for (const file of ['../fs-outside-other-thread/README.md', 'link/README.md', join(other.path, 'README.md')]) {
        const result = await fs('diff', { agent_id: 'thread-1', path: file });
        expect(result.code, file).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      }
      const listed = await fs('list', { agent_id: 'thread-1', path });
      expect(listed.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
    });

    it('answers a batch for the thread, the session and outside folders at once', async () => {
      const { root, path, fs } = await threadInWorktree('fs-batch');

      const batch = await fs<{
        results: Record<string, { branch: string }>;
        errors: Record<string, { code: number }>;
      }>('git_status:batch', {
        agent_id: 'thread-1',
        roots: [path, root, fixture.home],
        include_pull_request: false,
      });

      expect(batch.data.results[path]?.branch).toBe('kimi/fs-batch');
      expect(batch.data.results[root]?.branch).toBe('main');
      expect(Object.keys(batch.data.errors)).toEqual([fixture.home]);
    });

    it('refuses a workspace that the project does not record for this thread', async () => {
      const mine = await threadInWorktree('fs-forged');
      const other = await threadInWorktree('fs-forged-other');
      const refused = async (label: string) => {
        const result = await mine.status({ agent_id: 'thread-1' });
        expect(result.code, label).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
      };

      mine.useWorkspace({ path: fixture.home });
      await refused('unrecorded folder');
      mine.useWorkspace({ path: other.path });
      await refused('worktree of another project');
      mine.useWorkspace({ worktreeId: 'wt-2' });
      await refused('another worktree id');
      mine.useWorkspace();
      await storeProjectWorktrees(fixture.home, mine.projectId, [
        { id: 'wt-1', path: mine.path, repoRoot: mine.root, threadId: 'thread-2', lastThreadId: 'thread-1' },
      ]);
      await refused('worktree reused by another thread');
    });

    it('refuses a worktree folder that is gone or was replaced by a link', async () => {
      const { path, root, projectId, status } = await threadInWorktree('fs-replaced');
      await storeProjectWorktrees(fixture.home, projectId, [
        { id: 'wt-1', path, repoRoot: root, state: 'kept', lastThreadId: 'thread-1' },
      ]);
      expect((await status({ agent_id: 'thread-1' })).code).toBe(0);
      const aside = `${path}-aside`;
      await rename(path, aside);
      expect((await status({ agent_id: 'thread-1' })).code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
      await symlink(aside, path, 'dir');
      expect((await status({ agent_id: 'thread-1' })).code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
      await rm(path);
    });
  });
});
