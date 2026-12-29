import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  Error2,
  ErrorCodes,
  IAgentLifecycleService,
  IAgentLoopService,
  IProjectWorktreeService,
  MAIN_AGENT_ID,
  getLiveSessionById,
  type PendingProjectMessage,
  type ProjectThreadRecord,
  type ThreadUsage as CoreThreadUsage,
} from '@moonshot-ai/agent-core-v2';
import { fakeMcpServer } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import {
  createSessionThreadRequestSchema,
  listSessionThreadsResponseSchema,
  pendingProjectMessageSchema,
  projectFileSchema,
  projectSummarySchema,
  projectThreadSchema,
  putProjectRoleRequestSchema,
  updateProjectRequestSchema,
  updateSessionThreadRequestSchema,
} from '../src/protocol/rest-project';
import { PROJECT_UPLOAD_MAX_BYTES } from '../src/routes/projects';
import { userMessageOriginOf } from '../src/services/conversation/conversationItems';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import {
  NO_COUNTS,
  projectFile,
  projectMeta,
  projectRole,
  projectThread,
  useFakeProjectStore,
  useFakeSessionMessaging,
  useFakeSessionThreads,
  useFileContent,
} from './helpers/fakeProjectServices';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

const AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const AT_ISO = '2026-01-02T03:04:05.000Z';
const USAGE: CoreThreadUsage = { input: 10, output: 20, cacheRead: 30, cacheCreation: 40, turns: 2, updatedAt: AT };
const WIRE_USAGE = { input: 10, output: 20, cache_read: 30, cache_creation: 40, turns: 2, updated_at: AT_ISO };

const model = (id: string) => [`[models.${id}]`, 'provider = "x"', `model = "${id}"`, 'max_context_size = 128000', 'capabilities = ["thinking"]', 'support_efforts = ["low", "high"]', ''];

describe('project routes', () => {
  let home: string;
  let folder: string;
  let server: RunningServer;
  let headers: Record<string, string>;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'kimi-kap-project-routes-'));
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'kimi-kap-project-folder-')));
    writeFileSync(
      join(home, 'config.toml'),
      ['default_model = "x"', '', '[providers.x]', 'type = "kimi"', 'api_key = "sk-test"', '', ...model('x'), ...model('planner')].join('\n'),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    headers = authHeaders(server);
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(folder, { recursive: true, force: true });
    }
  });

  function raw(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
    const form = body instanceof FormData;
    return fetch(`http://${server.host}:${server.port}/api/v1${path}`, {
      method,
      headers: { ...headers, ...(body === undefined || form ? {} : { 'content-type': 'application/json' }), ...extra },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
  }

  async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<Envelope<T>> {
    return (await (await raw(method, path, body)).json()) as Envelope<T>;
  }

  async function createSession(): Promise<string> {
    const project = await call<{ id: string }>('POST', '/projects', { name: 'Threads', workspace_path: folder });
    const created = await call<{ session: { id: string } }>('POST', `/projects/${project.data.id}/sessions`, {});
    expect(created.code, JSON.stringify(created)).toBe(0);
    return created.data.session.id;
  }

  describe('errors', () => {
    it('answers 40424 on every route of an unknown project', async () => {
      const calls: [string, string, unknown?][] = [
        ['GET', ''],
        ['PATCH', '', { name: 'x' }],
        ['DELETE', ''],
        ['GET', '/usage'],
        ['PUT', '/instructions', { content: 'x' }],
        ['GET', '/memory'],
        ['GET', '/memory/a.md'],
        ['PUT', '/memory/a.md', { content: 'x' }],
        ['DELETE', '/memory/a.md'],
        ['GET', '/roles/reviewer'],
        ['PUT', '/roles/new', { name: 'x' }],
        ['PUT', '/roles/reviewer', { name: 'x' }],
        ['DELETE', '/roles/reviewer'],
        ['GET', '/tools'],
        ['POST', '/files', { kind: 'text', content: 'x' }],
        ['GET', '/files:search?q=a'],
        ['PATCH', '/files/f', { name: 'x' }],
        ['GET', '/files/f/entries'],
        ['GET', '/files/f/content'],
        ['DELETE', '/files/f'],
        ['POST', '/access/check', { path: '/x' }],
        ['POST', '/access/grant', { path: '/x' }],
        ['POST', '/access/revoke', { path: '/x' }],
        ['POST', '/sessions', {}],
        ['POST', '/sessions:attach', { session_id: 's' }],
      ];
      for (const id of ['missing', 'Not%20An%20Id']) {
        for (const [method, path, body] of calls) {
          const answer = await call(method, `/projects/${id}${path}`, body);
          expect(answer.code, `${method} ${path} ${answer.msg}`).toBe(ErrorCode.PROJECT_NOT_FOUND);
        }
      }
    });

    it('answers 40401 for an unknown session and 40425 for an unknown thread', async () => {
      const calls: [string, string, unknown?][] = [
        ['PATCH', '/threads/nope', { title: 'x' }],
        ['PATCH', '/threads/nope', { action: 'stop' }],
        ['PATCH', '/threads/nope', { action: 'retry' }],
        ['PATCH', '/threads/nope', { browser: null }],
        ['DELETE', '/threads/nope'],
        ['POST', '/threads:continue', { thread_ids: ['nope'] }],
      ];
      const sessionOnly: typeof calls = [
        ['GET', '/threads'],
        ['POST', '/threads', { title: 'x', brief: 'y' }],
        ['POST', '/messages/m1:send_now'],
      ];
      for (const [method, path, body] of [...calls, ...sessionOnly]) {
        expect((await call(method, `/sessions/missing${path}`, body)).code, `${method} ${path}`).toBe(ErrorCode.SESSION_NOT_FOUND);
      }
      const sessionId = await createSession();
      for (const [method, path, body] of calls) {
        expect((await call(method, `/sessions/${sessionId}${path}`, body)).code, `${method} ${path}`).toBe(ErrorCode.THREAD_NOT_FOUND);
      }
    });

    it('answers 40948 for a project this version cannot read', async () => {
      const store = useFakeProjectStore(server);
      store.get = () => Promise.reject(new Error2(ErrorCodes.PROJECT_STATE_INVALID, 'version 3'));
      expect((await call('GET', '/projects/p/usage')).code).toBe(ErrorCode.PROJECT_STATE_INVALID);
    });
  });

  describe('projects', () => {
    it('hides archived projects unless asked for them and counts threads', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'active' }), projectMeta({ id: 'old', archivedAt: AT })];
      store.counts = { waitingOnYou: 1, working: 2, queued: 3, idle: 4, done: 5, failed: 6, stopped: 7, interrupted: 8 };
      const ids = async (query: string) =>
        (await call<{ projects: { id: string }[] }>('GET', `/projects${query}`)).data.projects.map((project) => project.id);
      expect(await ids('')).toEqual(['active']);
      expect(await ids('?archived=false')).toEqual(['active']);
      expect(await ids('?archived=true')).toEqual(['old']);
      expect(await ids('?archived=all')).toEqual(['active', 'old']);
      expect((await call('GET', '/projects?archived=maybe')).code).toBe(ErrorCode.VALIDATION_FAILED);
      const listed = await call<{ projects: unknown[] }>('GET', '/projects');
      expect(listed.data.projects[0]).toMatchObject({
        thread_counts: { waiting_on_you: 1, working: 2, queued: 3, idle: 4, done: 5, failed: 6, stopped: 7, interrupted: 8 },
      });
    });

    it('still lists projects when the threads of one cannot be counted', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'broken' }), projectMeta({ id: 'fine' })];
      store.activity = (id) =>
        id === 'broken' ? Promise.reject(new Error('unreadable')) : Promise.resolve({ counts: NO_COUNTS, recentFinishes: [] });
      const listed = await call<{ projects: { id: string; thread_counts?: unknown }[] }>('GET', '/projects');
      expect(listed.data.projects.map(({ id, thread_counts }) => [id, thread_counts !== undefined])).toEqual([
        ['broken', false],
        ['fine', true],
      ]);
    });

    it('tells when something last happened, what finished and whether the folder is gone, without opening the chat', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [
        projectMeta({ id: 'busy', workspacePath: folder }),
        projectMeta({ id: 'quiet', workspacePath: join(folder, 'gone') }),
      ];
      store.activity = async (id) => ({
        counts: NO_COUNTS,
        ...(id === 'busy' ? { lastActivityAt: AT + 5_000 } : {}),
        recentFinishes: id === 'busy' ? [{ threadId: 't1', at: AT + 4_000 }] : [],
      });
      const { projects } = (await call<{ projects: Record<string, unknown>[] }>('GET', '/projects')).data;
      expect(projects[0]).toMatchObject({
        last_activity_at: new Date(AT + 5_000).toISOString(),
        recent_finishes: [{ thread_id: 't1', at: new Date(AT + 4_000).toISOString() }],
      });
      expect(projects[0]).not.toHaveProperty('folder_missing');
      expect(projects[1]).toMatchObject({
        last_activity_at: projects[1]!['updated_at'],
        folder_missing: true,
        recent_finishes: [],
      });
    });

    it('returns every field of a project', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [
        projectMeta({
          id: 'full',
          icon: 'rocket',
          color: 'teal',
          workspaceId: 'ws',
          workspacePath: '/repo',
          coordinatorSessionId: 's',
          coordinatorModel: 'planner',
          coordinatorThinking: 'high',
          defaultThreadModel: 'x',
          defaultThreadThinking: 'low',
          maxConcurrentThreads: 3,
          continueAfterLimitReset: true,
          authorizedPaths: ['/extra'],
          notifications: { enabled: true, coordinator: false, threads: 'never' },
          worktree: { mode: 'always', dir: '/trees', reuse: false, maxSpares: 1, spareTtlDays: 14 },
          archivedAt: AT,
          files: [projectFile({ id: 'f', kind: 'folder', missing: true, childCount: 7, size: 1, mimeType: 'a/b', note: 'n', content: 'c' })],
        }),
      ];
      store.activity = async () => ({
        counts: NO_COUNTS,
        recentFinishes: [],
        coordinator: {
          modelSwitches: [
            { from: 'planner', to: 'x', reason: 'quota', at: AT, resetsAt: AT },
            { from: 'x', to: 'planner', reason: 'restored', at: AT },
          ],
          waitReason: { kind: 'offline', retryAt: AT },
        },
      });
      const listed = await call<{ projects: Record<string, unknown>[] }>('GET', '/projects?archived=all');
      const project = listed.data.projects[0]!;
      expect(Object.keys(project).toSorted()).toEqual(Object.keys(projectSummarySchema.shape).toSorted());
      expect(projectSummarySchema.strict().safeParse(project).error).toBeUndefined();
      expect(Object.keys((project['files'] as object[])[0]!).toSorted()).toEqual(Object.keys(projectFileSchema.shape).toSorted());
      expect(project).toMatchObject({
        worktree: { mode: 'always', dir: '/trees', reuse: false, max_spares: 1, spare_ttl_days: 14 },
        archived_at: AT_ISO,
        files: [{ missing: true, child_count: 7 }],
        coordinator_models: [{ model: 'planner' }],
        default_thread_models: [{ model: 'x' }],
        model_switches: [
          { from: 'planner', to: 'x', reason: 'quota', at: AT_ISO, resets_at: AT_ISO },
          { from: 'x', to: 'planner', reason: 'restored', at: AT_ISO },
        ],
        wait_reason: { kind: 'offline', retry_at: AT_ISO },
      });
    });

    it('passes every setting on to the store', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      const cases: Record<string, { sent: unknown; stored: Record<string, unknown> }> = {
        name: { sent: 'New', stored: { name: 'New' } },
        description: { sent: '', stored: { description: '' } },
        workspace_id: { sent: null, stored: { workspaceId: null } },
        workspace_path: { sent: '/repo', stored: { workspacePath: '/repo' } },
        coordinator_session_id: { sent: null, stored: { coordinatorSessionId: null } },
        default_thread_models: { sent: [], stored: { defaultThreadModels: [] } },
        default_thread_model: { sent: null, stored: { defaultThreadModel: null } },
        default_thread_thinking: { sent: 'low', stored: { defaultThreadThinking: 'low' } },
        max_concurrent_threads: { sent: null, stored: { maxConcurrentThreads: null } },
        icon: { sent: 'rocket', stored: { icon: 'rocket' } },
        color: { sent: null, stored: { color: null } },
        coordinator_models: {
          sent: [{ model: 'planner', from: 'low', to: 'high' }, { model: 'x' }],
          stored: { coordinatorModels: [{ model: 'planner', from: 'low', to: 'high' }, { model: 'x' }] },
        },
        coordinator_model: { sent: 'planner', stored: { coordinatorModel: 'planner' } },
        coordinator_thinking: { sent: null, stored: { coordinatorThinking: null } },
        continue_after_limit_reset: { sent: false, stored: { continueAfterLimitReset: false } },
        notifications: {
          sent: { enabled: false, coordinator: true, threads: 'needs_you' },
          stored: { notifications: { enabled: false, coordinator: true, threads: 'needs_you' } },
        },
        worktree: { sent: { dir: '', max_spares: 0, spare_ttl_days: 30 }, stored: { worktree: { dir: '', maxSpares: 0, spareTtlDays: 30 } } },
        archived: { sent: false, stored: { archived: false } },
      };
      expect(Object.keys(cases).toSorted()).toEqual(Object.keys(updateProjectRequestSchema.shape).toSorted());
      for (const [field, { sent, stored }] of Object.entries(cases)) {
        const answer = await call('PATCH', '/projects/p', { [field]: sent });
        expect(answer.code, `${field} ${answer.msg}`).toBe(0);
        expect(JSON.parse(JSON.stringify(store.updates.at(-1))), field).toEqual(stored);
      }
    });

    it('keeps the main folder while a thread is working', async () => {
      const sessionId = await createSession();
      const { project_id: projectId } = (await call<{ project_id: string }>('GET', `/sessions/${sessionId}`)).data;
      const other = realpathSync(mkdtempSync(join(tmpdir(), 'kimi-kap-other-')));
      onTestFinished(() => rmSync(other, { recursive: true, force: true }));
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [projectThread({ id: 't', status: 'working' })];
      const move = () => call<{ workspace_path: string }>('PATCH', `/projects/${projectId}`, { workspace_path: other });
      expect((await move()).code).toBe(ErrorCode.SESSION_BUSY);
      expect((await call('PATCH', `/projects/${projectId}`, { workspace_path: folder, name: 'Same folder' })).code).toBe(0);
      threads.records = [projectThread({ id: 't', status: 'idle' })];
      expect((await move()).data.workspace_path).toBe(other);
    });

    it('accepts only "keep" for the worktrees of a deleted project', async () => {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Gone', workspace_path: folder });
      expect((await call('DELETE', `/projects/${data.id}?worktrees=remove`)).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await call('DELETE', `/projects/${data.id}`, { worktrees: 'remove' })).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await call('GET', `/projects/${data.id}`)).code).toBe(0);
      expect((await call('DELETE', `/projects/${data.id}`, { worktrees: 'keep' })).code).toBe(0);
      expect((await call('GET', `/projects/${data.id}`)).code).toBe(ErrorCode.PROJECT_NOT_FOUND);
    });

    it('reports usage in total, by thread and by role', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      store.usageReport = {
        threadsDone: 1,
        filesMade: 2,
        total: USAGE,
        coordinator: USAGE,
        threads: [{ sessionId: 's', threadId: 't', title: 'T', role: 'writer', roleName: 'Writer', status: 'done', usage: USAGE }],
        roles: [{ role: null, threads: 1, usage: USAGE }],
      };
      expect((await call('GET', '/projects/p/usage')).data).toEqual({
        threads_done: 1,
        files_made: 2,
        total: WIRE_USAGE,
        coordinator: WIRE_USAGE,
        threads: [{ session_id: 's', thread_id: 't', title: 'T', role: 'writer', role_name: 'Writer', status: 'done', usage: WIRE_USAGE }],
        roles: [{ role: null, threads: 1, usage: WIRE_USAGE }],
      });
    });

    it('lets a waiting coordinator try again', async () => {
      const sessionId = await createSession();
      const { project_id: projectId } = (await call<{ project_id: string }>('GET', `/sessions/${sessionId}`)).data;
      const retry = () => call('POST', `/projects/${projectId}/retry`, {});
      expect((await retry()).data).toEqual({ retried: false });
      const threads = useFakeSessionThreads(server, sessionId);
      threads.coordinatorWaits = true;
      expect((await retry()).data).toEqual({ retried: true });
      expect((await retry()).data).toEqual({ retried: false });
      expect((await call('POST', '/projects/nope/retry', {})).code).toBe(ErrorCode.PROJECT_NOT_FOUND);
    });

    it('lists memory files', async () => {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Memory', workspace_path: folder });
      await call('PUT', `/projects/${data.id}/memory/api.md`, { content: 'Notes' });
      const listed = await call<{ entries: { file: string }[] }>('GET', `/projects/${data.id}/memory`);
      expect(listed.data.entries.map((entry) => entry.file)).toContain('api.md');
    });

    it('takes back access to a path', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p', authorizedPaths: ['/a', '/b'] })];
      expect((await call('POST', '/projects/p/access/revoke', { path: '/a' })).data).toMatchObject({ authorized_paths: ['/b'] });
    });

    it("starts the coordinator with the project's model and thinking level", async () => {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Planned', workspace_path: folder });
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: data.id, workspacePath: folder, coordinatorModel: 'planner', coordinatorThinking: 'high' })];
      const created = await call<{ session: { id: string } }>('POST', `/projects/${data.id}/sessions`, {});
      expect(created.code, created.msg).toBe(0);
      const session = getLiveSessionById(server.core.accessor, created.data.session.id)!;
      const agent = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
      expect(agent.accessor.get(IAgentLoopService).data()).toMatchObject({ modelAlias: 'planner', thinkingLevel: 'high' });
    });
  });

  describe('stored models that are gone', () => {
    async function projectWith(settings: Record<string, unknown>): Promise<string> {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Old models', workspace_path: folder });
      expect((await call('PATCH', `/projects/${data.id}`, settings)).code).toBe(0);
      return data.id;
    }

    interface Opened {
      session: { id: string };
      project: Record<string, unknown>;
      model_fallback?: unknown;
    }

    it.each([
      ['a retired model', { coordinator_model: 'retired' }, { requested: 'retired', used: 'x' }, { modelAlias: 'x' }],
      [
        'a retired model with its level',
        { coordinator_model: 'retired', coordinator_thinking: 'extreme' },
        { requested: 'retired', used: 'x', dropped_thinking: 'extreme' },
        { modelAlias: 'x' },
      ],
      [
        'a level its model no longer has',
        { coordinator_model: 'planner', coordinator_thinking: 'extreme' },
        { requested: 'planner', used: 'planner', dropped_thinking: 'extreme' },
        { modelAlias: 'planner' },
      ],
      ['a model that still exists', { coordinator_model: 'planner', coordinator_thinking: 'low' }, undefined, { modelAlias: 'planner', thinkingLevel: 'low' }],
      [
        'a list whose first model is gone, with a range for the next',
        { coordinator_models: [{ model: 'retired' }, { model: 'planner', to: 'low' }] },
        undefined,
        { modelAlias: 'planner', thinkingLevel: 'low' },
      ],
      ['thinking switched off', { coordinator_thinking: 'off' }, undefined, { modelAlias: 'x', thinkingLevel: 'off' }],
    ])('opens a project with %s and keeps the setting', async (_name, settings, fallback, bound) => {
      const id = await projectWith(settings);
      const opened = await call<Opened>('POST', `/projects/${id}/sessions`, {});
      expect(opened.code, opened.msg).toBe(0);
      expect(opened.data.model_fallback).toEqual(fallback === undefined ? undefined : { setting: 'coordinator_model', ...fallback });
      expect(opened.data.project).toMatchObject(settings);
      const session = getLiveSessionById(server.core.accessor, opened.data.session.id)!;
      const agent = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
      expect(agent.accessor.get(IAgentLoopService).data()).toMatchObject(bound);
    });

    it('creates threads with the default model, and still refuses an unknown model in the request', async () => {
      const id = await projectWith({ default_thread_model: 'retired', default_thread_thinking: 'extreme' });
      expect((await call('PUT', `/projects/${id}/roles/reviewer`, { model: 'gone' })).code).toBe(0);
      const opened = await call<Opened>('POST', `/projects/${id}/sessions`, {});
      const path = `/sessions/${opened.data.session.id}/threads`;
      const create = (body: object) =>
        call<{ model?: string; model_fallback?: unknown }>('POST', path, { title: 'T', brief: 'B', auto_start: false, ...body });
      expect((await create({})).data).toMatchObject({
        model: 'x',
        model_fallback: { setting: 'default_thread_model', requested: 'retired', used: 'x', dropped_thinking: 'extreme' },
      });
      expect((await create({ role: 'reviewer' })).data).toMatchObject({
        model: 'x',
        model_fallback: { setting: 'role_model', requested: 'gone', used: 'x' },
      });
      const chosen = await create({ model: 'planner', thinking: 'low' });
      expect(chosen.data).toMatchObject({ model: 'planner' });
      expect(chosen.data).not.toHaveProperty('model_fallback');
      expect((await create({ model: 'retired' })).code).toBe(ErrorCode.VALIDATION_FAILED);
      const listed = await call<{ threads: object[] }>('GET', path);
      for (const thread of listed.data.threads) expect(thread).not.toHaveProperty('model_fallback');
      expect((await call('GET', `/projects/${id}`)).data).toMatchObject({ default_thread_model: 'retired', default_thread_thinking: 'extreme' });
      expect((await call('GET', `/projects/${id}/roles/reviewer`)).data).toMatchObject({ model: 'gone' });
    });
  });

  describe('roles', () => {
    it('creates with "new", changes by id and reports the differences', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      store.roles = [projectRole({ id: 'reviewer', whenToUse: 'At the end', icon: 'eye', color: 'rose' })];
      expect((await call('PUT', '/projects/p/roles/new', { name: 'Tester', prompt: 'Test.' })).data).toMatchObject({
        created: true,
        role: { name: 'Tester' },
      });
      expect(store.roleWrites.at(-1)).toMatchObject({ roleId: undefined, input: { name: 'Tester', prompt: 'Test.' } });

      store.roleChanges = [{ field: 'whenToUse', before: 'At the end', after: 'Often' }, { field: 'icon', after: 'eye' }];
      expect((await call('PUT', '/projects/p/roles/reviewer', { when_to_use: 'Often' })).data).toMatchObject({
        created: false,
        role: { id: 'reviewer', when_to_use: 'At the end', icon: 'eye', color: 'rose' },
        changes: [{ field: 'when_to_use', before: 'At the end', after: 'Often' }, { field: 'icon', after: 'eye' }],
      });
      expect(store.roleWrites.at(-1)?.roleId).toBe('reviewer');
    });

    it('passes every field of a role on, an empty string included', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      const body = {
        name: 'N', icon: 'eye', color: 'blue', description: '', when_to_use: '', tools: ['Read'],
        disallowed_tools: ['Bash'], models: [{ model: 'planner', from: 'low', to: 'high' }], model: '', thinking: '',
        access: { off: ['edit'], servers: { my_server: ['read_it'], other: 'none' }, new_servers: true }, prompt: '', raw: 'R',
      };
      expect(Object.keys(body).toSorted()).toEqual(Object.keys(putProjectRoleRequestSchema.shape).toSorted());
      expect((await call('PUT', '/projects/p/roles/new', body)).code).toBe(0);
      expect(store.roleWrites.at(-1)?.input).toEqual({
        name: 'N', icon: 'eye', color: 'blue', description: '', whenToUse: '', tools: ['Read'],
        disallowedTools: ['Bash'], models: [{ model: 'planner', from: 'low', to: 'high' }], model: '', thinking: '',
        access: { off: ['edit'], servers: { my_server: ['read_it'], other: 'none' }, newServers: true }, prompt: '', raw: 'R',
      });
      expect((await call('PUT', '/projects/p/roles/new', { access: null })).code).toBe(0);
      expect(store.roleWrites.at(-1)?.input.access).toBeNull();
    });

    it('stores a list of models and what the role may use, and reads both back', async () => {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Lists', workspace_path: folder });
      const role = `/projects/${data.id}/roles/writer`;
      const models = [{ model: 'planner', from: 'low', to: 'high' }, { model: 'x' }];
      const access = { off: ['commands', 'web'], servers: { my_server: ['read_it'] }, new_servers: false };
      expect((await call('PUT', role, { models, access })).data).toMatchObject({
        role: { models, model: 'planner', thinking: 'high', access },
        changes: [
          { field: 'models', after: 'planner · low–high\nx' },
          { field: 'tools', after: 'off: commands, web\nmy_server: read_it\nnew servers: none' },
        ],
      });
      expect((await call('GET', role)).data).toMatchObject({ models, access });
      expect((await call('PUT', role, { model: 'x' })).data).toMatchObject({ role: { models: [{ model: 'x', from: 'high', to: 'high' }] } });
      expect((await call<{ role: object }>('PUT', role, { access: null, models: [] })).data.role).not.toHaveProperty('access');
    });

    it.each([
      ['model', 'planner', undefined],
      ['thinking', 'high', undefined],
      ['prompt', 'Check every claim.', ''],
    ] as const)('clears the %s of a role with an empty string', async (field, value, cleared) => {
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Clear', workspace_path: folder });
      const role = `/projects/${data.id}/roles/reviewer`;
      const read = async () => (await call('GET', role)).data[field];
      expect((await call('PUT', role, { [field]: value })).code).toBe(0);
      expect(await read()).toBe(value);
      const saved = await call<{ changes: unknown[] }>('PUT', role, { [field]: '' });
      expect(saved.code, saved.msg).toBe(0);
      expect(saved.data.changes).toMatchObject([{ field, before: value }]);
      expect(await read()).toBe(cleared);
    });

    it('lists the configured MCP servers while the chat is closed', async () => {
      writeFileSync(
        join(home, 'mcp.json'),
        JSON.stringify({ mcpServers: { my_server: { command: 'none' }, off: { command: 'none', enabled: false } } }),
      );
      onTestFinished(() => rmSync(join(home, 'mcp.json')));
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Tools', workspace_path: folder });
      expect((await call('GET', `/projects/${data.id}/tools`)).data).toEqual({
        servers: [{ name: 'my_server', status: 'disconnected', tools: [] }],
      });
    });

    it('lists the servers and tools of the open chat', async () => {
      const tools = [{ name: 'read_it', description: 'Reads it' }, { name: 'dropIt', description: 'Drops it' }];
      writeFileSync(
        join(home, 'mcp.json'),
        JSON.stringify({ mcpServers: { my_server: fakeMcpServer('my_server', { tools }), dead: { command: join(folder, 'no-such-program') } } }),
      );
      onTestFinished(() => rmSync(join(home, 'mcp.json')));
      const other = realpathSync(mkdtempSync(join(tmpdir(), 'kimi-kap-project-tools-')));
      onTestFinished(() => rmSync(other, { recursive: true, force: true }));
      const { data } = await call<{ id: string }>('POST', '/projects', { name: 'Tools', workspace_path: other });
      expect((await call('POST', `/projects/${data.id}/sessions`, {})).code).toBe(0);
      await vi.waitFor(async () => {
        expect((await call('GET', `/projects/${data.id}/tools`)).data).toEqual({
          servers: [{ name: 'dead', status: 'failed', tools: [] }, { name: 'my_server', status: 'connected', tools }],
        });
      }, { timeout: 10_000, interval: 100 });
    });

    it('answers 40427 for an unknown role and changes nothing', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      expect((await call('GET', '/projects/p/roles/nobody')).code).toBe(ErrorCode.PROJECT_ROLE_NOT_FOUND);
      expect((await call('PUT', '/projects/p/roles/nobody', { prompt: 'x' })).code).toBe(ErrorCode.PROJECT_ROLE_NOT_FOUND);
      expect((await call('DELETE', '/projects/p/roles/nobody')).code).toBe(ErrorCode.PROJECT_ROLE_NOT_FOUND);
      expect(store.roleWrites).toEqual([]);
      expect(store.deletedRoles).toEqual([]);
    });
  });

  describe('files', () => {
    function tree(name: string): string {
      const root = join(folder, name);
      mkdirSync(join(root, 'sub', 'deep'), { recursive: true });
      writeFileSync(join(root, 'b10.txt'), 'ten');
      writeFileSync(join(root, 'b2.txt'), 'two');
      writeFileSync(join(root, 'sub', 'page.html'), '<script>1</script>');
      writeFileSync(join(root, 'sub', 'deep', 'Report.md'), '# Report');
      writeFileSync(join(folder, `${name}-secret.txt`), 'secret');
      symlinkSync(join(folder, `${name}-secret.txt`), join(root, 'leak.txt'));
      symlinkSync(folder, join(root, 'up'));
      return root;
    }

    function useFolder(name: string) {
      const root = tree(name);
      const store = useFakeProjectStore(server);
      store.metas = [
        projectMeta({
          id: 'p',
          files: [
            projectFile({ id: 'dir', kind: 'folder', name, path: root }),
            projectFile({ id: 'link', kind: 'link', name: 'Site', path: 'https://example.com' }),
          ],
        }),
      ];
      return { root, store };
    }

    it('adds references by path, links and text, and no longer the old kinds', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      const add = (body: unknown) => call('POST', '/projects/p/files', body);
      expect((await add({ kind: 'file', path: '/a' })).data).toMatchObject({ kind: 'file', path: '/a' });
      expect((await add({ kind: 'folder', path: '/b', name: 'B', note: 'n' })).data).toMatchObject({ kind: 'folder', path: '/b', name: 'B', note: 'n' });
      expect((await add({ kind: 'link', url: 'https://x' })).data).toMatchObject({ kind: 'link', path: 'https://x' });
      expect((await add({ kind: 'text', content: 'hi' })).data).toMatchObject({ kind: 'text' });
      for (const body of [{ kind: 'uploaded', name: 'a', content: 'b' }, { kind: 'workspace', path: '/a' }, { kind: 'folder' }, {}]) {
        expect((await add(body)).code, JSON.stringify(body)).toBe(ErrorCode.VALIDATION_FAILED);
      }
    });

    it('stores an upload byte for byte', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => (index * 7 + (index >> 8)) % 256);
      const form = new FormData();
      form.append('name', '../../evil.png');
      form.append('file', new Blob([bytes], { type: 'image/png' }), 'photo.png');
      form.append('note', 'After the file');
      const answer = await call('POST', '/projects/p/files', form);
      expect(answer.data).toMatchObject({ kind: 'file', name: 'evil.png', size: bytes.length });
      expect(Buffer.from(store.uploads[0]!.bytes).equals(Buffer.from(bytes))).toBe(true);
      expect(store.uploads[0]).toMatchObject({ name: 'evil.png', mimeType: 'image/png', note: 'After the file' });
      expect((await call('POST', '/projects/p/files', new FormData())).code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('refuses an upload above 100 MB, stores nothing and says what to do instead', async () => {
      const store = useFakeProjectStore(server);
      store.metas = [projectMeta({ id: 'p' })];
      const upload = async (size: number) => {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(size)]), 'video.mov');
        return (await (await raw('POST', '/projects/p/files', form)).json()) as Envelope<unknown> & { details?: unknown };
      };
      const refused = await upload(PROJECT_UPLOAD_MAX_BYTES + 5_000_000);
      expect(refused).toMatchObject({ code: ErrorCode.FILE_TOO_LARGE, details: { limit_bytes: 100 * 1024 * 1024 } });
      expect(refused.msg).toContain('by its path');
      expect(store.uploads).toEqual([]);
      expect((await upload(PROJECT_UPLOAD_MAX_BYTES + 1)).code).toBe(ErrorCode.FILE_TOO_LARGE);
      expect((await upload(PROJECT_UPLOAD_MAX_BYTES)).code).toBe(0);
      expect(store.uploads.map((item) => item.bytes.byteLength)).toEqual([PROJECT_UPLOAD_MAX_BYTES]);
    });

    it('relocates, renames and annotates a file', async () => {
      const { store } = useFolder('patch');
      expect((await call('PATCH', '/projects/p/files/dir', { path: '/new', name: 'N', note: '' })).data).toMatchObject({
        id: 'dir', path: '/new', name: 'N', note: '',
      });
      expect(store.fileUpdates).toEqual([{ path: '/new' }, { name: 'N', note: '' }]);
      expect((await call('PATCH', '/projects/p/files/none', { name: 'N' })).code).toBe(ErrorCode.FILE_NOT_FOUND);
      expect((await call('DELETE', '/projects/p/files/none')).code).toBe(ErrorCode.FILE_NOT_FOUND);
    });

    it('lists a folder with folders first and numbers in order', async () => {
      useFolder('entries');
      const list = (query = '') => call<{ path: string; entries: { name: string; is_directory: boolean }[] }>('GET', `/projects/p/files/dir/entries${query}`);
      const top = await list();
      expect(top.data).toMatchObject({ file_id: 'dir', path: '' });
      expect(top.data.entries.map((entry) => entry.name)).toEqual(['sub', 'up', 'b2.txt', 'b10.txt', 'leak.txt']);
      expect((await list('?path=sub')).data).toMatchObject({ path: 'sub', entries: [{ name: 'deep', is_directory: true }, { name: 'page.html', mime_type: 'text/html; charset=utf-8' }] });
      expect((await call('GET', '/projects/p/files/none/entries')).code).toBe(ErrorCode.FILE_NOT_FOUND);
      expect((await call('GET', '/projects/p/files/link/entries')).code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('never leaves the folder, whatever the path says', async () => {
      const { root } = useFolder('escape');
      const outside = ['..', '../escape-secret.txt', 'sub/../../escape-secret.txt', '..\\escape-secret.txt', '/etc/hosts', join(folder, 'escape-secret.txt'), 'C:\\x', 'a\0b'];
      for (const path of outside) {
        const query = `?path=${encodeURIComponent(path)}`;
        expect((await call('GET', `/projects/p/files/dir/entries${query}`)).code, path).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
        expect((await call('GET', `/projects/p/files/dir/content${query}`)).code, path).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      }
      for (const path of ['leak.txt', 'up/escape-secret.txt']) {
        const answer = await raw('GET', `/projects/p/files/dir/content?path=${encodeURIComponent(path)}`);
        const text = await answer.text();
        expect(answer.status, path).toBe(413);
        expect(text, path).not.toBe('secret');
        expect((JSON.parse(text) as Envelope<null>).code, path).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      }
      symlinkSync(join(root, 'b2.txt'), join(root, 'inside.txt'));
      expect(await (await raw('GET', '/projects/p/files/dir/content?path=inside.txt')).text()).toBe('two');
    });

    it('does not follow an output that points outside the outputs folder', async () => {
      const { data } = await call<{ id: string; paths: { outputs_dir: string } }>('POST', '/projects', { name: 'Outputs', workspace_path: folder });
      writeFileSync(join(folder, 'output-secret.txt'), 'secret');
      symlinkSync(join(folder, 'output-secret.txt'), join(data.paths.outputs_dir, 'result.txt'));
      writeFileSync(join(data.paths.outputs_dir, '100%25 done.txt'), 'percent');
      const read = (name: string) => raw('GET', `/projects/${data.id}/files/${encodeURIComponent(`output:${name}`)}/content`);
      expect(((await (await read('result.txt')).json()) as Envelope<null>).code).toBe(ErrorCode.FILE_NOT_FOUND);
      expect(((await (await read('../project.json')).json()) as Envelope<null>).code).toBe(ErrorCode.FILE_NOT_FOUND);
      expect(await (await read('100%25 done.txt')).text()).toBe('percent');
    });

    it('serves content with its type and an ETag that follows the content', async () => {
      const { root } = useFolder('content');
      const read = (query: string, extra?: Record<string, string>) => raw('GET', `/projects/p/files/dir/content${query}`, undefined, extra);
      const first = await read('?path=b10.txt');
      const etag = first.headers.get('etag')!;
      expect(first.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      expect(first.headers.get('content-length')).toBe('3');
      expect(etag).toMatch(/^"[0-9a-f]+"$/);
      expect(await first.text()).toBe('ten');

      const unchanged = await read('?path=b10.txt', { 'if-none-match': `"other", W/${etag}` });
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe('');

      const head = await read('?path=b10.txt&head=2');
      expect(head.headers.get('etag')).not.toBe(etag);
      expect(head.headers.get('content-length')).toBe('2');
      expect(await head.text()).toBe('te');
      expect(await (await read('?path=b10.txt&head=65536')).text()).toBe('ten');
      for (const value of ['0', '65537', 'x']) {
        expect(((await (await read(`?path=b10.txt&head=${value}`)).json()) as Envelope<null>).code, value).toBe(ErrorCode.VALIDATION_FAILED);
      }

      writeFileSync(join(root, 'b10.txt'), 'TEN');
      const changed = await read('?path=b10.txt', { 'if-none-match': etag });
      expect(changed.status).toBe(200);
      expect(await changed.text()).toBe('TEN');

      writeFileSync(join(root, 'empty.txt'), '');
      expect(await (await read('?path=empty.txt')).text()).toBe('');
      expect((await read('?path=sub/page.html')).headers.get('content-security-policy')).toContain('sandbox');
      expect(((await (await read('?path=sub')).json()) as Envelope<null>).code).toBe(ErrorCode.FS_IS_DIRECTORY);
      expect(((await (await read('')).json()) as Envelope<null>).code).toBe(ErrorCode.FS_IS_DIRECTORY);
      const gone = await read('?path=gone.txt');
      expect(gone.status).toBe(404);
      expect(((await gone.json()) as Envelope<null>).code).toBe(ErrorCode.FILE_NOT_FOUND);
    });

    it('serves an uploaded binary unchanged and a text entry with head and ETag', async () => {
      const store = useFakeProjectStore(server);
      const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
      const path = join(folder, 'upload.bin');
      writeFileSync(path, bytes);
      store.metas = [projectMeta({ id: 'p', files: [projectFile({ id: 'f', name: 'photo.png', path })] })];
      useFileContent(server, { id: 'f', name: 'photo.png', absolutePath: path, mimeType: 'image/png', size: 256, source: 'file' });
      const binary = await raw('GET', '/projects/p/files/f/content');
      expect(binary.headers.get('content-type')).toBe('image/png');
      expect(binary.headers.get('content-disposition')).toBe('inline; filename="photo.png"');
      expect(Buffer.from(await binary.arrayBuffer()).equals(bytes)).toBe(true);

      useFileContent(server, { id: 'f', name: 'Note', textContent: 'héllo', mimeType: 'text/plain; charset=utf-8', size: 6, source: 'text' });
      const text = await raw('GET', '/projects/p/files/f/content?head=1');
      expect(await text.text()).toBe('h');
      expect(text.headers.get('etag')).toMatch(/^"/);
    });

    it('finds files by name, inside folders too', async () => {
      const { root } = useFolder('search');
      let deep = root;
      for (let level = 1; level <= 6; level += 1) deep = join(deep, `l${level}`);
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'too-deep.txt'), '');
      writeFileSync(join(deep, '..', 'just-deep.txt'), '');
      mkdirSync(join(root, 'node_modules'));
      writeFileSync(join(root, 'node_modules', 'report.js'), '');
      rmSync(join(root, 'up'));
      const find = async (query: string) =>
        (await call<{ items: { file_id: string; path?: string; name: string; is_directory: boolean }[] }>('GET', `/projects/p/files:search?${query}`)).data.items;
      expect(await find('q=REPORT')).toMatchObject([{ file_id: 'dir', path: join('sub', 'deep', 'Report.md'), name: 'Report.md', is_directory: false }]);
      const top = await find('q=site');
      expect(top).toMatchObject([{ file_id: 'link', name: 'Site' }]);
      expect(top[0]).not.toHaveProperty('path');
      expect((await find('q=-deep')).map((item) => item.name)).toEqual(['just-deep.txt']);
      expect(await find('q=.txt&limit=2')).toHaveLength(2);
      expect(await find('q=%20')).toEqual([]);
      expect((await call('GET', '/projects/p/files:search')).code).toBe(ErrorCode.VALIDATION_FAILED);
    });
  });

  describe('threads', () => {
    const FULL_THREAD: ProjectThreadRecord = {
      id: 'full', title: 'Full', brief: 'B', role: 'writer', roleName: 'Writer', rolePrompt: 'P',
      disallowedTools: ['Bash'], status: 'queued', statusNote: 'note', lastSummary: 'sum',
      waitReason: { kind: 'usage_limit', resumeAt: AT },
      lastTurn: { outcome: 'stopped', reason: 'R', by: 'user', stepIndex: 3, stepCount: 5, at: AT },
      turnProgress: [{ content: 'one', status: 'completed' }],
      turnIntro: 'First the tests.',
      wrapUp: { recap: 'done', ask: 'ok?', updatedAt: AT },
      model: 'x', thinking: 'low',
      modelSwitches: [{ from: 'w', to: 'x', reason: 'quota', at: AT, resetsAt: AT }],
      permissionMode: 'auto',
      workspace: { kind: 'worktree', worktreeId: 'wt-1', path: '/w', branch: 'kimi/a', baseRef: 'main', baseCommit: 'abc', link: 'attached' },
      mainFolderChanges: { files: ['a.ts'], at: AT },
      usage: USAGE,
      compactions: [{ id: 'c', state: 'failed', reason: 'R', at: AT }],
      browser: { browserId: 'b', url: 'https://x', activity: 'Clicking', control: 'user' },
      linkedPullRequests: [{ url: 'https://github.com/o/r/pull/12', kind: 'pr', number: 12 }],
      createdAt: AT, updatedAt: AT,
    };

    it('lists threads with every field, queued messages and who uses the main folder', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [
        FULL_THREAD,
        projectThread({ id: 'slot', waitReason: { kind: 'slot' }, workspace: { kind: 'main', path: '/repo' } }),
        projectThread({ id: 'disk', waitReason: { kind: 'disk', neededBytes: 5 } }),
        projectThread({ id: 'tree', waitReason: { kind: 'worktree', step: 'setup' } }),
      ];
      const message: PendingProjectMessage = {
        id: 'm', from: 'main', fromLabel: 'Coordinator', to: 'full', targetLabel: 'Full', summary: 's', content: 'c', delivery: 'turn',
        forwarded: true, note: 'n', recipients: ['full', 'slot'], createdAt: AT,
        report: { status: 'failed', outcome: 'failed', reason: 'R', stepIndex: 1, stepCount: 2, branch: 'kimi/a' },
      };
      useFakeSessionMessaging(server, sessionId).pending = [message];
      const users = vi.spyOn(server.core.accessor.get(IProjectWorktreeService), 'usersOfMainFolder').mockResolvedValue({ users: [{ threadId: 'slot', title: 'slot' }], others: 2 });
      onTestFinished(() => users.mockRestore());

      const { data } = await call<{ threads: Record<string, unknown>[]; pending_messages: Record<string, unknown>[]; main_folder_users: unknown; main_folder_others: unknown }>('GET', `/sessions/${sessionId}/threads`);
      expect(listSessionThreadsResponseSchema.strict().safeParse(data).error).toBeUndefined();
      expect(Object.keys(data.threads[0]!).toSorted()).toEqual(Object.keys(projectThreadSchema.shape).toSorted());
      expect(data.threads[0]).toMatchObject({
        role_name: 'Writer',
        wait_reason: { kind: 'usage_limit', resume_at: AT_ISO },
        last_turn: { outcome: 'stopped', reason: 'R', by: 'user', step_index: 3, step_count: 5, at: AT_ISO },
        workspace: { kind: 'worktree', worktree_id: 'wt-1', path: '/w', branch: 'kimi/a', base_ref: 'main', base_commit: 'abc', link: 'attached' },
        main_folder_changes: { files: ['a.ts'], at: AT_ISO },
        usage: WIRE_USAGE,
        browser: { browser_id: 'b', url: 'https://x', activity: 'Clicking', control: 'user' },
        pull_requests: [{ url: 'https://github.com/o/r/pull/12', kind: 'pr', number: 12, state: null }],
        compactions: [{ id: 'c', state: 'failed', reason: 'R', at: AT_ISO }],
      });
      expect(data.threads.slice(1).map((thread) => thread['wait_reason'])).toEqual([
        { kind: 'slot' }, { kind: 'disk', needed_bytes: 5 }, { kind: 'worktree', step: 'setup' },
      ]);
      expect(data.threads[1]!['workspace']).toEqual({ kind: 'main', path: '/repo' });
      expect(Object.keys(data.pending_messages[0]!).toSorted()).toEqual(Object.keys(pendingProjectMessageSchema.shape).toSorted());
      expect(data.pending_messages[0]).toMatchObject({ report: { step_index: 1, step_count: 2, branch: 'kimi/a' }, recipients: ['full', 'slot'] });
      expect(data.main_folder_users).toEqual([{ thread_id: 'slot', title: 'slot' }]);
      expect(data.main_folder_others).toBe(2);
    });

    it('passes every field of a new thread on', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      const body = {
        title: 'T', brief: 'B', model: 'x', thinking: 'low', role: 'writer', role_prompt: 'P', disallowed_tools: ['Bash'],
        auto_start: false, worktree: true, base: 'main', branch: 'feat/x', include_uncommitted: true,
      };
      expect(Object.keys(body).toSorted()).toEqual(Object.keys(createSessionThreadRequestSchema.shape).toSorted());
      expect((await call('POST', `/sessions/${sessionId}/threads`, body)).code).toBe(0);
      expect(threads.calls[0]?.args[0]).toEqual({
        title: 'T', brief: 'B', model: 'x', thinking: 'low', role: 'writer', rolePrompt: 'P', disallowedTools: ['Bash'],
        autoStart: false, worktree: true, base: 'main', branch: 'feat/x', includeUncommitted: true,
      });
    });

    it('configures, reports the browser and then stops, dropping nothing', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [projectThread({ id: 't' })];
      const body = {
        title: 'T', model: 'x', thinking: 'low', role: 'writer', role_prompt: '', disallowed_tools: [], status: 'done', status_note: null, permission_mode: null,
        action: 'stop', mark_done: true, reason: 'Enough', browser: { browser_id: 'b', control: 'thread' },
      };
      expect(Object.keys(body).toSorted()).toEqual(Object.keys(updateSessionThreadRequestSchema.shape).toSorted());
      expect((await call('PATCH', `/sessions/${sessionId}/threads/t`, body)).code).toBe(0);
      expect(threads.calls).toEqual([
        { method: 'configure', args: ['t', { title: 'T', model: 'x', thinking: 'low', role: 'writer', rolePrompt: '', disallowedTools: [], status: 'done', statusNote: null, permissionMode: null }] },
        { method: 'setBrowserState', args: ['t', { browserId: 'b', url: undefined, activity: undefined, control: 'thread' }] },
        { method: 'stop', args: ['t', { reason: 'Enough', markDone: true, by: 'user' }] },
      ]);
    });

    it('does only what the request names', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [projectThread({ id: 't' })];
      const patch = (body: unknown) => call('PATCH', `/sessions/${sessionId}/threads/t`, body);
      expect((await patch({ browser: null })).data).toMatchObject({ id: 't' });
      expect((await patch({ action: 'retry' })).data).toMatchObject({ id: 't' });
      expect(threads.calls).toEqual([
        { method: 'setBrowserState', args: ['t', undefined] },
        { method: 'retry', args: ['t'] },
      ]);
      expect((await patch({ action: 'explode' })).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await patch({ browser: { control: 'thread' } })).code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('continues all interrupted threads or the named ones', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [projectThread({ id: 'a', status: 'interrupted' }), projectThread({ id: 'b', status: 'interrupted' })];
      const resume = async (body: unknown) =>
        (await call<{ threads: { id: string }[] }>('POST', `/sessions/${sessionId}/threads:continue`, body)).data.threads.map((thread) => thread.id);
      expect(await resume({})).toEqual(['a', 'b']);
      expect(await resume({ thread_ids: ['b'] })).toEqual(['b']);
    });

    it('says what became of the worktree of a deleted thread', async () => {
      const sessionId = await createSession();
      const threads = useFakeSessionThreads(server, sessionId);
      threads.records = [FULL_THREAD, projectThread({ id: 'plain' })];
      const list = vi.spyOn(server.core.accessor.get(IProjectWorktreeService), 'list').mockResolvedValue([
        {
          id: 'wt-1', projectId: 'p', path: '/w', repoRoot: '/r', name: 'w', branchCreatedByApp: true, baseRef: 'main', baseCommit: 'abc',
          targetBranch: 'main', state: 'kept', keptReason: 'unmerged', createdAt: AT, updatedAt: AT,
        },
      ]);
      onTestFinished(() => list.mockRestore());
      expect((await call('DELETE', `/sessions/${sessionId}/threads/full`)).data).toEqual({
        deleted: true, thread_id: 'full', worktree: { id: 'wt-1', state: 'kept', kept_reason: 'unmerged' },
      });
      expect((await call('DELETE', `/sessions/${sessionId}/threads/plain`)).data).toEqual({ deleted: true, thread_id: 'plain' });
    });
  });

  describe('send now', () => {
    it('hands a waiting message to its receiver, or keeps it when no turn runs', async () => {
      const sessionId = await createSession();
      const messaging = useFakeSessionMessaging(server, sessionId);
      const send = (tail: string) => call('POST', `/sessions/${sessionId}/messages/${tail}`);
      messaging.pending = [{ id: 'm', from: 'main', fromLabel: 'C', to: 't', targetLabel: 'T', summary: 's', content: 'c', delivery: 'turn', createdAt: AT }];
      expect((await send('m:send_now')).data).toEqual({ sent: true });
      expect(messaging.sentNow).toEqual(['m']);
      expect((await send('other:send_now')).code).toBe(ErrorCode.PROMPT_NOT_FOUND);
      expect((await send('m:explode')).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await send('m')).code).toBe(ErrorCode.VALIDATION_FAILED);
      messaging.sendNowError = new Error2(ErrorCodes.TURN_NOT_FOUND, 'no turn');
      expect((await send('m:send_now')).code).toBe(ErrorCode.SESSION_BUSY);
    });

    it('answers 40402 for a prompt that is not queued', async () => {
      const sessionId = await createSession();
      expect((await call('POST', `/sessions/${sessionId}/agents/main/queue/nope:send_now`)).code).toBe(ErrorCode.PROMPT_NOT_FOUND);
    });
  });

  it('shows the report and the receivers of a project message in the conversation', () => {
    const origin = {
      kind: 'project_message' as const, messageId: 'm', fromAgentId: 't', fromLabel: 'T', summary: 's', delivery: 'turn' as const,
      report: { status: 'failed' as const, outcome: 'failed' as const, stepIndex: 1, stepCount: 2 }, recipients: ['a', 'b'],
    };
    expect(userMessageOriginOf(origin)).toEqual({
      kind: 'project_message', message_id: 'm', from_agent_id: 't', from_label: 'T', summary: 's', delivery: 'turn',
      report: { status: 'failed', outcome: 'failed', reason: undefined, step_index: 1, step_count: 2, branch: undefined }, recipients: ['a', 'b'],
    });
  });
});
