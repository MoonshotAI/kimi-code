import {
  addProjectFileJsonRequestSchema,
  continueSessionThreadsRequestSchema,
  continueSessionThreadsResponseSchema,
  createProjectRequestSchema,
  createSessionThreadRequestSchema,
  deleteSessionThreadResponseSchema,
  listProjectFileEntriesResponseSchema,
  listProjectToolsResponseSchema,
  listSessionThreadsResponseSchema,
  projectDetailSchema,
  projectUsageSchema,
  putProjectRoleRequestSchema,
  putProjectRoleResponseSchema,
  searchProjectFilesResponseSchema,
  updateProjectFileRequestSchema,
  updateProjectRequestSchema,
  updateSessionThreadRequestSchema,
} from '@moonshot-ai/kap-server/protocol/rest-project';
import {
  inspectProjectWorktreesResponseSchema,
  listProjectScriptsResponseSchema,
  mergeProjectThreadsResponseSchema,
  projectFreeSpacePlanSchema,
  projectMergePreviewSchema,
  projectWorktreesResponseSchema,
  removeProjectWorktreesRequestSchema,
  removeProjectWorktreesResponseSchema,
} from '@moonshot-ai/kap-server/protocol/rest-project-worktree';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import { DaemonApiError, projectUploadLimit } from '../../../src/renderer/core/api/errors';
import { toAppEvent, toWorktreeList } from '../../../src/renderer/core/api/daemon/mappers';
import type { UpdateProjectInput, UpdateProjectThreadInput } from '../../../src/renderer/core/api/types';
import { conversationToTurns } from '../../../src/renderer/core/client/conversationToTurns';

const AT = '2026-12-24T10:00:00.000Z';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

function api(): DaemonKimiWebApi {
  return new DaemonKimiWebApi({
    origin: 'http://daemon.test',
    identity: { clientId: 'web_test', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'test' },
  });
}

function matches<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.parse(value);
  expect(parsed, 'the contract does not know part of this sample').toEqual(value);
  return parsed;
}

function answer<S extends z.ZodType>(schema: S, data: z.input<S>): void {
  matches(schema, data);
  fetchMock.mockImplementation(async () =>
    Response.json({ code: 0, msg: '', data, request_id: 'r1' }),
  );
}

function lastRequest(): { method: string; path: string; body: unknown } {
  const [input, init] = fetchMock.mock.lastCall ?? [];
  const url = new URL(input instanceof Request ? input.url : (input ?? ''));
  return {
    method: init?.method ?? 'GET',
    path: `${url.pathname.replace('/api/v1', '')}${url.search}`,
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
  };
}

const usage = { input: 1, output: 2, cache_read: 3, cache_creation: 4, turns: 5, updated_at: AT };
const appUsage = { input: 1, output: 2, cacheRead: 3, cacheCreation: 4, turns: 5, updatedAt: AT };

const detail: z.input<typeof projectDetailSchema> = {
  id: 'p1',
  name: 'Atlas Reader',
  description: 'Read papers',
  icon: 'file-text',
  color: 'indigo',
  workspace_id: 'ws',
  workspace_path: '/repo',
  coordinator_session_id: 's1',
  coordinator_models: [{ model: 'm1', from: 'low', to: 'high' }, { model: 'm3' }],
  coordinator_model: 'm1',
  coordinator_thinking: 'high',
  default_thread_models: [{ model: 'm2', from: 'low', to: 'low' }],
  default_thread_model: 'm2',
  default_thread_thinking: 'low',
  model_switches: [{ from: 'm3', to: 'm1', reason: 'restored', at: AT }],
  wait_reason: { kind: 'offline', retry_at: AT },
  max_concurrent_threads: 4,
  continue_after_limit_reset: true,
  authorized_paths: ['/other'],
  notifications: { enabled: true, coordinator: false, threads: 'needs_you_or_finished' },
  worktree: { mode: 'always', dir: '/wt', reuse: true, max_spares: 3, spare_ttl_days: 14 },
  archived_at: AT,
  thread_counts: { waiting_on_you: 1, working: 2, queued: 3, idle: 4, done: 5, failed: 6, stopped: 7, interrupted: 8 },
  last_activity_at: AT,
  folder_missing: true,
  recent_finishes: [{ thread_id: 't1', at: AT }],
  files: [
    { id: 'f1', kind: 'folder', name: 'gone', path: '/gone', missing: true, child_count: 0, created_at: AT, updated_at: AT },
  ],
  created_at: AT,
  updated_at: AT,
  instructions: 'Be brief',
  memory: [{ file: 'MEMORY.md', is_index: true, size: 3, updated_at: AT }],
  outputs: [{ id: 'o1', name: 'a.md', path: '/a.md', size: 1, mime_type: 'text/markdown', thread_id: 't1', updated_at: AT }],
  pins: [{ id: 'pin1', name: 'report.md', path: '/wt/1/report.md', kind: 'file', note: 'The answer', thread_id: 't1', pinned_at: AT, size: 2, mime_type: 'text/markdown', child_count: 0, missing: false }],
  roles: [
    { id: 'reviewer', name: 'Reviewer', file: 'reviewer.md', description: '', when_to_use: 'Second look', icon: 'x-eye', color: 'violet', disallowed_tools: ['Write'], models: [{ model: 'm1', from: 'low', to: 'high' }], model: 'm1', thinking: 'high', access: { off: ['web'], servers: { my_server: ['read_it'] }, new_servers: false }, prompt: 'Read', raw: '', updated_at: AT },
  ],
  paths: { root_dir: '/p', files_dir: '/p/f', memory_dir: '/p/m', outputs_dir: '/p/o', roles_dir: '/p/r' },
};

const thread: z.input<typeof listSessionThreadsResponseSchema>['threads'][number] = {
  id: 't1',
  title: 'Fix tests',
  brief: 'Why?',
  role: 'reviewer',
  role_name: 'Reviewer',
  status: 'queued',
  wait_reason: { kind: 'usage_limit', resume_at: AT },
  last_turn: { outcome: 'stopped', by: 'user', reason: 'enough', step_index: 3, step_count: 5, at: AT },
  wrap_up: { recap: 'Half done', updated_at: AT },
  model_switches: [{ from: 'm1', to: 'm2', reason: 'quota', at: AT, resets_at: AT }],
  permission_mode: 'auto',
  effective_permission_mode: 'auto',
  workspace: { kind: 'worktree', worktree_id: 'wt-1', path: '/wt/1', branch: 'kimi/1', base_ref: 'main', base_commit: 'abc', link: 'attached' },
  main_folder_changes: { files: ['a.ts'], at: AT },
  usage,
  browser: { browser_id: 'b1', url: 'http://localhost', activity: 'Clicking', control: 'thread' },
  created_at: AT,
  updated_at: AT,
};

describe('project responses', () => {
  it('reads every project field', async () => {
    answer(projectDetailSchema, detail);
    await expect(api().getProject('p1')).resolves.toEqual({
      id: 'p1',
      name: 'Atlas Reader',
      description: 'Read papers',
      icon: 'file-text',
      color: 'indigo',
      workspaceId: 'ws',
      workspacePath: '/repo',
      coordinatorSessionId: 's1',
      coordinatorModels: [{ model: 'm1', from: 'low', to: 'high' }, { model: 'm3' }],
      coordinatorModel: 'm1',
      coordinatorThinking: 'high',
      defaultThreadModels: [{ model: 'm2', from: 'low', to: 'low' }],
      defaultThreadModel: 'm2',
      defaultThreadThinking: 'low',
      modelSwitches: [{ from: 'm3', to: 'm1', reason: 'restored', at: AT }],
      waitReason: { kind: 'offline', retryAt: AT },
      maxConcurrentThreads: 4,
      continueAfterLimitReset: true,
      authorizedPaths: ['/other'],
      notifications: { enabled: true, coordinator: false, threads: 'needs_you_or_finished' },
      worktree: { mode: 'always', dir: '/wt', reuse: true, maxSpares: 3, spareTtlDays: 14 },
      archivedAt: AT,
      threadCounts: { waitingOnYou: 1, working: 2, queued: 3, idle: 4, done: 5, failed: 6, stopped: 7, interrupted: 8 },
      lastActivityAt: AT,
      folderMissing: true,
      recentFinishes: [{ threadId: 't1', at: AT }],
      files: [
        { id: 'f1', kind: 'folder', name: 'gone', path: '/gone', missing: true, childCount: 0, createdAt: AT, updatedAt: AT },
      ],
      createdAt: AT,
      updatedAt: AT,
      instructions: 'Be brief',
      memory: [{ file: 'MEMORY.md', isIndex: true, size: 3, updatedAt: AT }],
      outputs: [{ id: 'o1', name: 'a.md', path: '/a.md', size: 1, mimeType: 'text/markdown', threadId: 't1', updatedAt: AT }],
      pins: [{ id: 'pin1', name: 'report.md', path: '/wt/1/report.md', kind: 'file', note: 'The answer', threadId: 't1', pinnedAt: AT, size: 2, mimeType: 'text/markdown', childCount: 0, missing: false }],
      roles: [
        { id: 'reviewer', name: 'Reviewer', file: 'reviewer.md', description: '', whenToUse: 'Second look', icon: 'x-eye', color: 'violet', disallowedTools: ['Write'], models: [{ model: 'm1', from: 'low', to: 'high' }], model: 'm1', thinking: 'high', access: { off: ['web'], servers: { my_server: ['read_it'] }, newServers: false }, prompt: 'Read', raw: '', updatedAt: AT },
      ],
      paths: { rootDir: '/p', filesDir: '/p/f', memoryDir: '/p/m', outputsDir: '/p/o', rolesDir: '/p/r' },
    });
  });

  it('reads threads, waiting messages and who shares the main folder', async () => {
    answer(listSessionThreadsResponseSchema, {
      session_id: 's1',
      threads: [thread],
      pending_messages: [
        {
          id: 'm1',
          from: 't1',
          from_label: 'Fix tests',
          to: 'main',
          target_label: 'Coordinator',
          summary: 'Done',
          content: 'Done',
          delivery: 'turn',
          report: { status: 'idle', outcome: 'completed', step_index: 1, step_count: 2, branch: 'kimi/1' },
          recipients: ['t1', 't2'],
          created_at: AT,
        },
      ],
      main_folder_users: [{ thread_id: 't1', title: 'Fix tests' }],
    });
    const snapshot = await api().listSessionThreadsSnapshot('s1');
    expect(snapshot.threads[0]).toMatchObject({
      roleName: 'Reviewer',
      waitReason: { kind: 'usage_limit', resumeAt: AT },
      lastTurn: { outcome: 'stopped', by: 'user', reason: 'enough', stepIndex: 3, stepCount: 5, at: AT },
      wrapUp: { recap: 'Half done', updatedAt: AT },
      modelSwitches: [{ from: 'm1', to: 'm2', reason: 'quota', at: AT, resetsAt: AT }],
      permissionMode: 'auto',
      effectivePermissionMode: 'auto',
      workspace: { kind: 'worktree', worktreeId: 'wt-1', baseRef: 'main', baseCommit: 'abc', link: 'attached' },
      mainFolderChanges: { files: ['a.ts'], at: AT },
      usage: appUsage,
      browser: { browserId: 'b1', url: 'http://localhost', activity: 'Clicking', control: 'thread' },
    });
    expect(snapshot.pendingMessages[0]).toMatchObject({
      fromLabel: 'Fix tests',
      report: { status: 'idle', outcome: 'completed', stepIndex: 1, stepCount: 2, branch: 'kimi/1' },
      recipients: ['t1', 't2'],
    });
    expect(snapshot.mainFolderUsers).toEqual([{ threadId: 't1', title: 'Fix tests' }]);
  });

  it('maps pull_requests with null state through camelKeys into pullRequests', async () => {
    answer(listSessionThreadsResponseSchema, {
      session_id: 's1',
      threads: [{
        ...thread,
        pull_requests: [
          { url: 'https://github.com/o/r/pull/3', kind: 'pr', number: 3, title: 'Fix login', state: 'open' },
          { url: 'https://gitlab.com/g/p/-/merge_requests/4', kind: 'mr', number: 4, state: null },
        ],
      }],
      pending_messages: [],
      main_folder_users: [],
    });
    const snapshot = await api().listSessionThreadsSnapshot('s1');
    expect(snapshot.threads[0]!.pullRequests).toEqual([
      { url: 'https://github.com/o/r/pull/3', kind: 'pr', number: 3, title: 'Fix login', state: 'open' },
      { url: 'https://gitlab.com/g/p/-/merge_requests/4', kind: 'mr', number: 4, state: null },
    ]);
  });

  it('reads what changed in a role', async () => {
    answer(putProjectRoleResponseSchema, {
      role: detail.roles[0]!,
      created: false,
      changes: [{ field: 'when_to_use', before: 'a', after: 'b' }],
    });
    const result = await api().putProjectRole('p1', 'reviewer', { whenToUse: 'b', color: 'rose' });
    expect(result.changes).toEqual([{ field: 'whenToUse', before: 'a', after: 'b' }]);
    const request = lastRequest();
    expect(request).toMatchObject({ method: 'PUT', path: '/projects/p1/roles/reviewer' });
    expect(matches(putProjectRoleRequestSchema, request.body)).toEqual({ when_to_use: 'b', color: 'rose' });
  });

  it('sends the models and tools of a role without touching server names, and reads what can be chosen', async () => {
    answer(putProjectRoleResponseSchema, { role: detail.roles[0]!, created: false, changes: [] });
    const access = { off: ['edit' as const], servers: { 'my_Server': 'all' as const, other: ['getIt'] }, newServers: true };
    const { role } = await api().putProjectRole('p1', 'reviewer', { models: [{ model: 'm1', to: 'high' }], access });
    expect(role.access?.servers).toEqual({ my_server: ['read_it'] });
    expect(matches(putProjectRoleRequestSchema, lastRequest().body)).toEqual({
      models: [{ model: 'm1', to: 'high' }],
      access: { off: ['edit'], servers: { 'my_Server': 'all', other: ['getIt'] }, new_servers: true },
    });
    await api().putProjectRole('p1', 'reviewer', { access: null });
    expect(matches(putProjectRoleRequestSchema, lastRequest().body)).toEqual({ access: null });

    const servers = [{ name: 'my_server', status: 'needs_auth' as const, tools: [{ name: 'read_it', description: 'Reads' }] }];
    answer(listProjectToolsResponseSchema, { servers });
    await expect(api().projectTools('p1')).resolves.toEqual(servers);
    expect(lastRequest().path).toBe('/projects/p1/tools');
  });

  it('reads folder entries, search hits and usage', async () => {
    answer(listProjectFileEntriesResponseSchema, {
      file_id: 'f1',
      path: 'a b',
      entries: [{ name: 'x', path: 'a b/x', is_directory: true, child_count: 2, updated_at: AT }],
    });
    await expect(api().listProjectFileEntries('p1', 'f1', 'a b')).resolves.toEqual([
      { name: 'x', path: 'a b/x', isDirectory: true, childCount: 2, updatedAt: AT },
    ]);
    expect(lastRequest().path).toBe('/projects/p1/files/f1/entries?path=a+b');

    answer(searchProjectFilesResponseSchema, {
      items: [{ file_id: 'f1', path: 'x', name: 'x', is_directory: false, size: 1, updated_at: AT }],
    });
    await expect(api().searchProjectFiles('p1', 'x', { limit: 5 })).resolves.toEqual([
      { fileId: 'f1', path: 'x', name: 'x', isDirectory: false, size: 1, updatedAt: AT },
    ]);
    expect(lastRequest().path).toBe('/projects/p1/files:search?q=x&limit=5');

    answer(projectUsageSchema, {
      threads_done: 1,
      files_made: 2,
      total: usage,
      coordinator: usage,
      threads: [{ session_id: 's1', thread_id: 't1', title: 'Fix', status: 'done', usage }],
      roles: [{ role: null, threads: 1, usage }],
    });
    await expect(api().getProjectUsage('p1')).resolves.toEqual({
      threadsDone: 1,
      filesMade: 2,
      total: appUsage,
      coordinator: appUsage,
      threads: [{ sessionId: 's1', threadId: 't1', title: 'Fix', status: 'done', usage: appUsage }],
      roles: [{ role: null, threads: 1, usage: appUsage }],
    });
  });
});

describe('project worktree responses', () => {
  const loss = {
    worktree_id: 'wt-1',
    checked: true,
    uncommitted_files: ['a.ts'],
    unmerged_commits: 2,
    merge_in_progress: false,
    submodule_work: false,
    in_use: false,
  };
  const appLoss = {
    worktreeId: 'wt-1',
    checked: true,
    uncommittedFiles: ['a.ts'],
    unmergedCommits: 2,
    mergeInProgress: false,
    submoduleWork: false,
    inUse: false,
  };

  it('reads the inventory', async () => {
    answer(projectWorktreesResponseSchema, {
      repo: { is_repo: true, repo_root: '/repo', head_branch: 'main', dirty_files: 1, unavailable_reason: 'no_commits' },
      settings: { mode: 'coordinator', reuse: true, max_spares: 5, spare_ttl_days: 7 },
      items: [
        {
          id: 'wt-1', project_id: 'p1', path: '/wt/1', repo_root: '/repo', name: '1', branch: 'kimi/1',
          branch_created_by_app: true, base_ref: 'main', base_commit: 'abc', target_branch: 'main', state: 'kept',
          last_thread_id: 't1', last_thread_title: 'Fix', kept_reason: 'uncommitted',
          setup: { status: 'failed', script_sha256: 'x', exit_code: 1, output_tail: 'no', at: AT },
          included_files: [{ path: '.env', sha256: 'y' }], size_bytes: 9, loss,
          created_at: AT, released_at: AT, updated_at: AT,
        },
      ],
      free_bytes: 10, low_disk: true, waiting_threads: 1, ready_to_merge: 2, capabilities: ['scripts'],
    });
    await expect(api().getProjectWorktrees('p1')).resolves.toEqual({
      repo: { isRepo: true, repoRoot: '/repo', headBranch: 'main', dirtyFiles: 1, unavailableReason: 'no_commits' },
      settings: { mode: 'coordinator', reuse: true, maxSpares: 5, spareTtlDays: 7 },
      items: [
        {
          id: 'wt-1', projectId: 'p1', path: '/wt/1', repoRoot: '/repo', name: '1', branch: 'kimi/1',
          branchCreatedByApp: true, baseRef: 'main', baseCommit: 'abc', targetBranch: 'main', state: 'kept',
          lastThreadId: 't1', lastThreadTitle: 'Fix', keptReason: 'uncommitted',
          setup: { status: 'failed', scriptSha256: 'x', exitCode: 1, outputTail: 'no', at: AT },
          includedFiles: [{ path: '.env', sha256: 'y' }], sizeBytes: 9, loss: appLoss,
          createdAt: AT, releasedAt: AT, updatedAt: AT,
        },
      ],
      freeBytes: 10, lowDisk: true, waitingThreads: 1, readyToMerge: 2, capabilities: ['scripts'],
    });
  });

  it('reads checks, removals, merges, space and scripts', async () => {
    answer(inspectProjectWorktreesResponseSchema, { items: [loss] });
    await expect(api().inspectProjectWorktrees('p1', ['wt-1'])).resolves.toEqual([appLoss]);
    expect(lastRequest()).toEqual({
      method: 'POST',
      path: '/projects/p1/worktrees:inspect',
      body: { worktree_ids: ['wt-1'] },
    });

    answer(removeProjectWorktreesResponseSchema, {
      results: [{ worktree_id: 'wt-1', removed: true, saved_to: '/saved' }],
    });
    await expect(
      api().removeProjectWorktrees('p1', { worktreeIds: ['wt-1'], allow: 'files', saveCopies: true }),
    ).resolves.toEqual([{ worktreeId: 'wt-1', removed: true, savedTo: '/saved' }]);
    matches(removeProjectWorktreesRequestSchema, lastRequest().body);

    answer(projectMergePreviewSchema, {
      target_branch: 'main',
      main_folder_dirty_files: ['x'],
      items: [
        { thread_id: 't1', title: 'Fix', worktree_id: 'wt-1', branch: 'kimi/1', commits: 2, files_changed: 3, ready: false, blocked_by: 'main_dirty' },
      ],
    });
    await expect(api().getProjectMergePreview('p1', ['t1', 't2'])).resolves.toEqual({
      targetBranch: 'main',
      mainFolderDirtyFiles: ['x'],
      items: [
        { threadId: 't1', title: 'Fix', worktreeId: 'wt-1', branch: 'kimi/1', commits: 2, filesChanged: 3, ready: false, blockedBy: 'main_dirty' },
      ],
    });
    expect(lastRequest().path).toBe('/projects/p1/worktrees:merge_preview?thread_ids=t1%2Ct2');

    answer(mergeProjectThreadsResponseSchema, {
      results: [{ thread_id: 't1', status: 'conflict', conflict_files: ['a'], blocked_by: 'x', branch_deleted: false }],
    });
    await expect(api().mergeProjectThreads('p1', ['t1'])).resolves.toEqual([
      { threadId: 't1', status: 'conflict', conflictFiles: ['a'], blockedBy: 'x', branchDeleted: false },
    ]);

    answer(projectFreeSpacePlanSchema, {
      free_bytes: 1,
      low: true,
      groups: [{ kind: 'nothing', worktree_ids: ['wt-1'], bytes: 5 }],
    });
    await expect(api().getProjectFreeSpacePlan('p1')).resolves.toEqual({
      freeBytes: 1,
      low: true,
      groups: [{ kind: 'nothing', worktreeIds: ['wt-1'], bytes: 5 }],
    });

    answer(listProjectScriptsResponseSchema, {
      scripts: [
        { kind: 'setup', content: 'a', sha256: 'h', approved_sha256: 'g', approved_at: AT, approved_content: 'b', status: 'needs_review', path: '/p/setup.sh', changed_by: { thread_id: 't1', title: 'Fix' } },
      ],
    });
    await expect(api().getProjectScripts('p1')).resolves.toEqual([
      { kind: 'setup', content: 'a', sha256: 'h', approvedSha256: 'g', approvedAt: AT, approvedContent: 'b', status: 'needs_review', path: '/p/setup.sh', changedBy: { threadId: 't1', title: 'Fix' } },
    ]);
  });

  it('stops tracking a worktree', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({
        code: 0,
        msg: '',
        data: { results: [{ worktree_id: 'wt-1', forgotten: true, path: '/wt/1' }] },
      }),
    );
    await expect(api().forgetProjectWorktrees('p1', ['wt-1'])).resolves.toEqual([
      { worktreeId: 'wt-1', forgotten: true, path: '/wt/1' },
    ]);
    expect(lastRequest()).toEqual({
      method: 'POST',
      path: '/projects/p1/worktrees:forget',
      body: { worktree_ids: ['wt-1'] },
    });
  });

  it('names the owning project in the global list', () => {
    const list = toWorktreeList({
      items: [
        {
          path: '/wt/1', name: '1', repo_root: '/repo', workspace_id: 'ws', workspace_name: 'Repo', origin: 'product', sessions: [],
          project: { id: 'p1', name: 'Atlas', archived: false, deleted: false, worktree_id: 'wt-1', state: 'in_use', thread_id: 't1', thread_title: 'Fix' },
        },
      ],
    });
    expect(list.items[0]?.project).toEqual({
      id: 'p1', name: 'Atlas', archived: false, deleted: false, worktreeId: 'wt-1', state: 'in_use', threadId: 't1', threadTitle: 'Fix',
    });
  });
});

describe('project requests', () => {
  it('sends only fields the server knows', async () => {
    answer(projectDetailSchema, detail);
    const update: Required<UpdateProjectInput> = {
      name: 'A', description: 'd', workspaceId: null, workspacePath: '/w', coordinatorSessionId: null,
      defaultThreadModel: null, defaultThreadThinking: null, maxConcurrentThreads: null, icon: null, color: 'rose',
      coordinatorModel: 'm', coordinatorThinking: 'high', continueAfterLimitReset: true,
      coordinatorModels: [{ model: 'm', to: 'high' }], defaultThreadModels: [],
      notifications: { enabled: true, coordinator: true, threads: 'never' }, worktree: { maxSpares: 1 }, archived: true,
    };
    await api().updateProject('p1', update);
    const sent = matches(updateProjectRequestSchema, lastRequest().body);
    expect(Object.keys(sent)).toHaveLength(Object.keys(update).length);
    expect(sent.worktree).toEqual({ max_spares: 1 });
    expect(sent.max_concurrent_threads).toBeNull();

    await api().createProject({ name: 'A', workspacePath: '/w', coordinatorModel: 'm', locale: 'zh-CN' });
    expect(matches(createProjectRequestSchema, lastRequest().body)).toEqual({
      name: 'A', workspace_path: '/w', coordinator_model: 'm', locale: 'zh-CN',
    });

    await api().listProjects({ archived: 'all' }).catch(() => undefined);
    expect(lastRequest().path).toBe('/projects?archived=all');
    await api().retryCoordinator('p1').catch(() => undefined);
    expect(lastRequest()).toEqual({ method: 'POST', path: '/projects/p1/retry', body: {} });
    await api().revokeProjectFileAccess('p1', '/other');
    expect(lastRequest()).toEqual({ method: 'POST', path: '/projects/p1/access/revoke', body: { path: '/other' } });
  });

  it('sends thread changes, with null to clear the browser', async () => {
    answer(continueSessionThreadsResponseSchema, { threads: [thread] });
    await api().continueSessionThreads('s1', ['t1']);
    expect(lastRequest()).toMatchObject({ method: 'POST', path: '/sessions/s1/threads:continue' });
    matches(continueSessionThreadsRequestSchema, lastRequest().body);

    const update: Required<UpdateProjectThreadInput> = {
      title: 'T', model: 'm', thinking: 'low', role: 'writer', rolePrompt: '', disallowedTools: [],
      status: 'done', statusNote: null, action: 'retry', markDone: true, reason: 'r', browser: null,
    };
    await api().updateSessionThread('s1', 't1', update);
    const sent = matches(updateSessionThreadRequestSchema, lastRequest().body);
    expect(Object.keys(sent)).toHaveLength(Object.keys(update).length);
    expect(sent.browser).toBeNull();
    await api().updateSessionThread('s1', 't1', { browser: { browserId: 'b1', control: 'user' } });
    expect(matches(updateSessionThreadRequestSchema, lastRequest().body).browser).toEqual({ browser_id: 'b1', control: 'user' });

    await api().createSessionThread('s1', {
      title: 'T', brief: 'B', worktree: true, base: 'main', branch: 'x', includeUncommitted: true, autoStart: true,
    });
    expect(matches(createSessionThreadRequestSchema, lastRequest().body)).toMatchObject({ include_uncommitted: true });

    answer(deleteSessionThreadResponseSchema, {
      deleted: true, thread_id: 't1', worktree: { id: 'wt-1', state: 'kept', kept_reason: 'unmerged' },
    });
    await expect(api().deleteSessionThread('s1', 't1')).resolves.toEqual({
      deleted: true, threadId: 't1', worktree: { id: 'wt-1', state: 'kept', keptReason: 'unmerged' },
    });
  });

  it('passes on, once, that a stored model is gone', async () => {
    const wire = { setting: 'role_model', requested: 'old', used: 'new', dropped_thinking: 'max' };
    const fallback = { setting: 'role_model', requested: 'old', used: 'new', droppedThinking: 'max' };
    const reply = (data: object) => {
      fetchMock.mockImplementation(async () => Response.json({ code: 0, msg: '', data }));
    };
    reply({ ...thread, model_fallback: wire });
    const created = await api().createSessionThread('s1', { title: 'T', brief: 'B' });
    expect(created).toMatchObject({ id: 't1', modelFallback: fallback });
    const session = { id: 's1', cwd: '/repo', title: 'Atlas', created_at: AT, updated_at: AT, activity: 'idle', archived: false };
    reply({ project: detail, session, model_fallback: { setting: 'coordinator_model', requested: 'old' } });
    const result = await api().createProjectSession('p1');
    expect(result.modelFallback).toEqual({ setting: 'coordinator_model', requested: 'old' });
    reply({ project: detail, session });
    await expect(api().createProjectSession('p1')).resolves.not.toHaveProperty('modelFallback');
  });

  it('says how large an upload may be', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ code: 41301, msg: 'too large', data: null, details: { limit_bytes: 104_857_600 } }),
    );
    const failure: unknown = await api()
      .uploadProjectFile('p1', { file: new Blob(['x']), name: 'x' })
      .catch((error: unknown) => error);
    expect(projectUploadLimit(failure)).toBe(104_857_600);
    expect(projectUploadLimit(new DaemonApiError({ code: 41301, msg: 'no', requestId: 'r' }))).toBeUndefined();
    expect(projectUploadLimit(new Error('Offline'))).toBeUndefined();
  });

  it('sends queued items now and changes files', async () => {
    fetchMock.mockImplementation(async () => Response.json({ code: 0, msg: '', data: { sent: true } }));
    await api().sendQueuedPromptNow('s1', 't 1', 'q1');
    expect(lastRequest().path).toBe('/sessions/s1/agents/t%201/queue/q1:send_now');
    await api().sendPendingProjectMessageNow('s1', 'm1');
    expect(lastRequest().path).toBe('/sessions/s1/messages/m1:send_now');
    await api().updateProjectFile('p1', 'f1', { path: '/new' });
    matches(updateProjectFileRequestSchema, lastRequest().body);
    await api().addProjectFile('p1', { kind: 'folder', path: '/folder' });
    matches(addProjectFileJsonRequestSchema, lastRequest().body);
    await api().approveProjectScript('p1', 'setup', 'hash');
    expect(lastRequest()).toEqual({ method: 'POST', path: '/projects/p1/scripts/setup:approve', body: { sha256: 'hash' } });
  });

  it('addresses content inside a folder and the first bytes of a file', async () => {
    const path = '/api/v1/projects/p1/files/f1/content?path=a%2Fb.md&head=2048';
    fetchMock.mockImplementation(async () => new Response('# B'));
    await api().downloadProjectFile('p1', 'f1', { path: 'a/b.md', head: 2048 });
    expect(fetchMock.mock.lastCall?.[0]).toBe(`http://daemon.test${path}`);
  });
});

describe('project events and messages', () => {
  it('passes the new areas on', () => {
    expect(
      toAppEvent({ type: 'project.updated', project_id: 'p1', areas: ['threads', 'worktrees', 'scripts', 'usage'], event_created_at: AT }),
    ).toEqual({ type: 'projectUpdated', projectId: 'p1', areas: ['threads', 'worktrees', 'scripts', 'usage'] });
  });

  it('keeps the report and the recipients of a project message', () => {
    const [turn] = conversationToTurns(
      [
        {
          turn_id: 1,
          status: 'ended',
          steps: [],
          items: [
            {
              item_id: 'm1',
              prompt_ids: [],
              type: 'user_message',
              placement: 'opener',
              text: 'Done',
              attachments: [],
              skills: [],
              created_at: AT,
              origin: {
                kind: 'project_message',
                from_agent_id: 't1',
                report: { status: 'failed', outcome: 'failed', reason: 'no', step_index: 1, step_count: 2 },
                recipients: ['t1', 't2'],
              },
            },
          ],
        },
      ] as unknown as Parameters<typeof conversationToTurns>[0],
      { sessionId: 's1' },
    );
    expect(turn?.projectMessage).toMatchObject({
      report: { status: 'failed', outcome: 'failed', reason: 'no', stepIndex: 1, stepCount: 2 },
      recipients: ['t1', 't2'],
    });
  });
});
