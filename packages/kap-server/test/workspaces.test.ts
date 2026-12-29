import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { bashPathOf, createGitWorktree, removeDirectory, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  closeSessionById,
  getLiveSessionById,
  IAgentEnvironmentService,
  IAgentLifecycleService,
  IAgentToolRegistryService,
  IAtomicDocumentStore,
  ISessionContext,
  ISessionMcpHandle,
  type ISessionScopeHandle,
  IProjectInstanceManager,
  IProjectService,
  ISessionIndex,
  ISessionManager,
  ISessionMetadata,
  IAgentTaskOutputService,
  resumeSessionById,
} from '@moonshot-ai/agent-core-v2';
import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders } from './helpers/auth';
import { settleSessionIndexReadModel } from './helpers/readModel';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: ({ path: string; message: string } | { path: string; directory: string })[];
}

interface WorkspaceWire {
  id: string;
  root: string;
  name: string;
  kind: 'managed' | 'implicit';
  additional_dirs: string[];
  created_at: string;
  last_opened_at: string;
  session_count: number;
}

interface ListWire {
  items: WorkspaceWire[];
}

describe('server-v2 /api/v1/workspaces', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let userHome: string;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-'));
    userHome = await mkdtemp(join(tmpdir(), 'kimi-server-v2-user-home-'));
    vi.stubEnv('HOME', userHome);
    vi.stubEnv('USERPROFILE', userHome);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await settleSessionIndexReadModel(server);
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeDirectory(home);
      home = undefined;
      await removeDirectory(userHome);
    }
  });

  async function postJson<T>(
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const hasBody = body !== undefined;
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: authHeaders(
        server as RunningServer,
        hasBody ? { 'content-type': 'application/json' } : {},
      ),
      body: hasBody ? JSON.stringify(body) : undefined,
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function patchJson<T>(
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'PATCH',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body ?? {}),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function deleteJson<T>(path: string): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'DELETE',
      headers: authHeaders(server as RunningServer),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function getJson<T>(path: string): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  it('creates a workspace with the full wire shape', async () => {
    const root = home as string;
    const { status, body } = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      name: 'proj',
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.root).toBe(slashPathOf(root));
    expect(body.data.name).toBe('proj');
    expect(body.data.id).toMatch(/^wm_[0-9a-f-]{36}$/);
    expect(body.data.additional_dirs).toEqual([]);
    expect(typeof body.data.session_count).toBe('number');
    expect(Number.isNaN(Date.parse(body.data.created_at))).toBe(false);
    expect(Number.isNaN(Date.parse(body.data.last_opened_at))).toBe(false);
  });

  it('derives the default name from the root when name is omitted', async () => {
    const root = home as string;
    const { body } = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(body.code).toBe(0);
    expect(body.data.name.length).toBeGreaterThan(0);
  });

  it('mints a fresh wm_ id per call and dedupes retries by idempotency_key', async () => {
    const root = home as string;
    const first = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const second = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(first.body.data.id).not.toBe(second.body.data.id);

    const keyed = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      idempotency_key: 'retry-key-1',
    });
    const retried = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      idempotency_key: 'retry-key-1',
    });
    expect(retried.body.data.id).toBe(keyed.body.data.id);
  });

  it('rejects a relative root (40001)', async () => {
    const { body } = await postJson<null>('/api/v1/workspaces', { root: 'relative/path' });
    expect(body.code).toBe(40001);
    expect(body.details?.[0]?.path).toBe('root');
  });

  it('rejects a nonexistent root (40409)', async () => {
    const missing = join(home as string, 'does-not-exist');
    const { body } = await postJson<null>('/api/v1/workspaces', { root: missing });
    expect(body.code).toBe(40409);
  });

  it('lists registered workspaces', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const { body } = await getJson<ListWire>('/api/v1/workspaces');
    expect(body.code).toBe(0);
    expect(body.data.items.some((w) => w.id === created.body.data.id)).toBe(true);
  });

  it('filters workspaces and session_count by an explicit caller client kind header', async () => {
    const cliDir = await mkdtemp(join(tmpdir(), 'kimi-ws-caller-cli-'));
    const webDir = await mkdtemp(join(tmpdir(), 'kimi-ws-caller-web-'));
    try {
      const projects = server!.core.accessor.get(IProjectService);
      const cliProject = await projects.create({ root: cliDir, clientKind: 'cli' });
      const webProject = await projects.create({ root: webDir, clientKind: 'cli/web' });
      const sessions = server!.core.accessor.get(ISessionManager);
      await sessions.create({ workspaceId: cliProject.id, workDir: cliDir, clientKind: 'cli' });
      await sessions.create({ workspaceId: webProject.id, workDir: webDir, clientKind: 'cli' });
      await sessions.create({ workspaceId: webProject.id, workDir: webDir, clientKind: 'cli/web' });

      const res = await fetch(`${base}/api/v1/workspaces`, {
        headers: authHeaders(server as RunningServer, { 'x-kimi-caller-client-kind': 'desktop' }),
      } as never);
      const body = (await res.json()) as Envelope<ListWire>;
      const ids = body.data.items.map((w) => w.id);
      expect(ids).toContain(webProject.id);
      expect(ids).not.toContain(cliProject.id);
      expect(body.data.items.find((w) => w.id === webProject.id)?.session_count).toBe(1);

      const all = await getJson<ListWire>('/api/v1/workspaces');
      expect(all.body.data.items.find((w) => w.id === cliProject.id)?.session_count).toBe(1);
      expect(all.body.data.items.find((w) => w.id === webProject.id)?.session_count).toBe(2);
    } finally {
      await rm(cliDir, { recursive: true, force: true });
      await rm(webDir, { recursive: true, force: true });
    }
  });

  it('lists a Tower Project chat and its folder only for the desktop', async () => {
    const dirs: string[] = [];
    const dirFor = async (name: string) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), `kimi-ws-${name}-`)));
      dirs.push(dir);
      return dir;
    };
    try {
      const sessions = server!.core.accessor.get(ISessionManager);
      const chat = await sessions.create({ workDir: await dirFor('tower'), kimiProjectId: 'atlas-00000000', clientKind: 'desktop' });
      const chatFolder = chat.accessor.get(ISessionContext).workspaceId;
      const kinds = ['desktop', 'desktop/rc', 'cli', 'cli/web', 'vscode', 'acp'] as const;
      const ordinary = new Map<string, { id: string; folder: string }>();
      for (const kind of kinds) {
        const created = await sessions.create({ workDir: await dirFor(kind.replace('/', '-')), clientKind: kind });
        ordinary.set(kind, { id: created.id, folder: created.accessor.get(ISessionContext).workspaceId });
      }
      await settleSessionIndexReadModel(server!);

      for (const kind of kinds) {
        const headers = authHeaders(server as RunningServer, { 'x-kimi-caller-client-kind': kind });
        const listedSessions = (await (await fetch(`${base}/api/v1/sessions?page_size=100`, { headers } as never)).json()) as Envelope<{ items: { id: string }[] }>;
        const listedFolders = (await (await fetch(`${base}/api/v1/workspaces`, { headers } as never)).json()) as Envelope<ListWire>;
        const sessionIds = listedSessions.data.items.map((item) => item.id);
        const folderIds = listedFolders.data.items.map((item) => item.id);
        const desktop = kind === 'desktop';
        expect({ kind, chat: sessionIds.includes(chat.id), folder: folderIds.includes(chatFolder) }).toEqual({
          kind,
          chat: desktop,
          folder: kind === 'desktop' || kind === 'desktop/rc',
        });
        expect(sessionIds).toContain(ordinary.get(kind)!.id);
        expect(folderIds).toContain(ordinary.get(kind)!.folder);
      }
    } finally {
      for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    }
  });

  it('leaves Tower Project chats out of the session list, its total and the ids projection on request', async () => {
    const dirs: string[] = [];
    const dirFor = async (name: string) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), `kimi-ws-${name}-`)));
      dirs.push(dir);
      return dir;
    };
    try {
      const sessions = server!.core.accessor.get(ISessionManager);
      const chat = await sessions.create({ workDir: await dirFor('tower-x'), kimiProjectId: 'atlas-00000001', clientKind: 'desktop' });
      const ordinary = await sessions.create({ workDir: await dirFor('plain-x'), clientKind: 'desktop' });
      await settleSessionIndexReadModel(server!);

      const headers = authHeaders(server as RunningServer, { 'x-kimi-caller-client-kind': 'desktop' });
      const list = async (query: string) =>
        ((await (await fetch(`${base}/api/v1/sessions?${query}`, { headers } as never)).json()) as Envelope<{ items: { id: string }[]; total: number }>).data;
      const all = await list('page_size=100&archived=all');
      expect(all.items.map((item) => item.id)).toEqual(expect.arrayContaining([chat.id, ordinary.id]));
      const ids = await list('fields=id,archived&archived=all&exclude_project_chats=true');
      expect(ids.items.map((item) => item.id)).toContain(ordinary.id);
      expect(ids.items.map((item) => item.id)).not.toContain(chat.id);
      expect(ids.total).toBe(ids.items.length);
      expect(ids.total).toBeLessThan(all.total);
      for (const query of ['page_size=100&archived=all', 'page_size=1&page=1&archived=all']) {
        const page = await list(`${query}&exclude_project_chats=true`);
        expect(page.items.map((item) => item.id)).not.toContain(chat.id);
        expect(page.total).toBe(ids.total);
      }
    } finally {
      for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    }
  });

  it('exposes listed visibility for Tower Project chats without changing stored visibility', async () => {
    const dirs: string[] = [];
    const dirFor = async (name: string) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), `kimi-ws-${name}-`)));
      dirs.push(dir);
      return dir;
    };
    try {
      const sessions = server!.core.accessor.get(ISessionManager);
      const chat = await sessions.create({ workDir: await dirFor('tower-vis'), kimiProjectId: 'atlas-00000002', clientKind: 'desktop' });
      const ordinary = await sessions.create({ workDir: await dirFor('plain-vis'), clientKind: 'desktop' });
      await settleSessionIndexReadModel(server!);

      type WireSession = { id: string; visibility?: string[] };
      const headers = authHeaders(server as RunningServer, { 'x-kimi-caller-client-kind': 'desktop' });
      const detailOf = async (id: string) =>
        ((await (await fetch(`${base}/api/v1/sessions/${id}`, { headers } as never)).json()) as Envelope<WireSession>).data;

      expect((await detailOf(chat.id)).visibility).toEqual(['desktop']);
      const profile = (await (
        await fetch(`${base}/api/v1/sessions/${chat.id}/profile`, {
          method: 'POST',
          headers: authHeaders(server as RunningServer, { 'content-type': 'application/json', 'x-kimi-caller-client-kind': 'desktop' }),
          body: JSON.stringify({ title: 'renamed tower chat' }),
        } as never)
      ).json()) as Envelope<{ session: WireSession }>;
      expect(profile.code).toBe(0);
      expect(profile.data.session.visibility).toEqual(['desktop']);

      const listed = (await (await fetch(`${base}/api/v1/sessions?page_size=100&archived=all`, { headers } as never)).json()) as Envelope<{ items: WireSession[] }>;
      expect(listed.data.items.find((item) => item.id === chat.id)?.visibility).toEqual(['desktop']);

      expect((await chat.accessor.get(ISessionMetadata).read()).visibility).toEqual(['acp']);
      expect((await server!.core.accessor.get(ISessionIndex).get(chat.id))?.visibility).toEqual(['acp']);

      const ordinaryStored = (await ordinary.accessor.get(ISessionMetadata).read()).visibility;
      expect((await detailOf(ordinary.id)).visibility).toEqual(ordinaryStored);
      expect((await detailOf(ordinary.id)).visibility).toEqual(['desktop', 'cli']);
    } finally {
      for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    }
  });

  it('renames a workspace via PATCH', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const updated = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, { name: 'renamed' });
    expect(updated.body.code).toBe(0);
    expect(updated.body.data.name).toBe('renamed');
    expect(updated.body.data.id).toBe(id);
  });

  it('returns 40410 when patching an unknown workspace', async () => {
    const { body } = await patchJson<null>('/api/v1/workspaces/wd_missing_000000000000', {
      name: 'nope',
    });
    expect(body.code).toBe(40410);
  });

  it('deletes a workspace and 40410 on a second delete', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const deleted = await deleteJson<{ deleted: boolean }>(`/api/v1/workspaces/${id}`);
    expect(deleted.body.code).toBe(0);
    expect(deleted.body.data).toEqual({ deleted: true });

    const again = await deleteJson<null>(`/api/v1/workspaces/${id}`);
    expect(again.body.code).toBe(40410);
  });

  it('attributes sessions by channel: explicit workspace_id to its bucket, cwd to the hash bucket', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const wmId = created.body.data.id;
    expect(created.body.data.session_count).toBe(0);

    const explicit = await postJson<{ id: string; workspace_id: string }>('/api/v1/sessions', {
      workspace_id: wmId,
    });
    expect(explicit.body.code).toBe(0);
    expect(explicit.body.data.workspace_id).toBe(wmId);

    const viaCwd = await postJson<{ id: string; workspace_id: string }>('/api/v1/sessions', {
      metadata: { cwd: root },
    });
    expect(viaCwd.body.code).toBe(0);
    expect(viaCwd.body.data.workspace_id).toMatch(/^wd_[a-z0-9._-]+_[0-9a-f]{12}$/);
    const wdId = viaCwd.body.data.workspace_id;
    expect(wdId).not.toBe(wmId);

    const { body } = await getJson<ListWire>('/api/v1/workspaces');
    const wm = body.data.items.find((w) => w.id === wmId);
    const wd = body.data.items.find((w) => w.id === wdId);
    expect(wm?.session_count).toBe(1);
    expect(wd?.session_count).toBe(1);

    const wmSessions = await getJson<{ items: { id: string }[] }>(
      `/api/v1/sessions?workspace_id=${encodeURIComponent(wmId)}`,
    );
    expect(wmSessions.body.data.items.map((s) => s.id)).toEqual([explicit.body.data.id]);
    const wdSessions = await getJson<{ items: { id: string }[] }>(
      `/api/v1/sessions?workspace_id=${encodeURIComponent(wdId)}`,
    );
    expect(wdSessions.body.data.items.map((s) => s.id)).toEqual([viaCwd.body.data.id]);
  });

  it('creates a workspace with additional_dirs and reflects them in GET', async () => {
    const root = home as string;
    const extraA = join(root, 'extra-a');
    const extraB = join(root, 'nested', 'extra-b');
    await mkdir(extraA, { recursive: true });
    await mkdir(extraB, { recursive: true });

    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      additional_dirs: [extraA, 'nested/extra-b'],
    });
    expect(created.body.code).toBe(0);
    expect(created.body.data.additional_dirs).toEqual([slashPathOf(extraA), slashPathOf(extraB)]);

    const { body } = await getJson<ListWire>('/api/v1/workspaces');
    const ws = body.data.items.find((w) => w.id === created.body.data.id);
    expect(ws?.additional_dirs).toEqual([slashPathOf(extraA), slashPathOf(extraB)]);
  });

  it('expands additional_dirs written from the home directory', async () => {
    await mkdir(join(userHome, 'shared'));

    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root: home as string,
      additional_dirs: [`~${sep}shared`, '~'],
    });

    expect(created.body.code).toBe(0);
    expect(created.body.data.additional_dirs).toEqual([
      slashPathOf(join(userHome, 'shared')),
      slashPathOf(userHome),
    ]);
  });

  it('rejects invalid additional_dirs on create (40409 / 40006)', async () => {
    const root = home as string;
    const missing = await postJson<null>('/api/v1/workspaces', {
      root,
      additional_dirs: [join(root, 'does-not-exist')],
    });
    expect(missing.body.code).toBe(40409);

    const dupRoot = await postJson<null>('/api/v1/workspaces', {
      root,
      additional_dirs: [root],
    });
    expect(dupRoot.body.code).toBe(40006);
    expect(dupRoot.body.msg).toBe(`Duplicate source folder: ${slashPathOf(root)}`);
    expect(dupRoot.body.details).toEqual([{ path: 'additional_dirs.0', directory: slashPathOf(root) }]);

    const extra = join(root, 'extra-dup');
    await mkdir(extra, { recursive: true });
    const dup = await postJson<null>('/api/v1/workspaces', {
      root,
      additional_dirs: [extra, `${extra}/`],
    });
    expect(dup.body.code).toBe(40006);
    expect(dup.body.msg).toBe(`Duplicate source folder: ${slashPathOf(extra)}`);
    expect(dup.body.details).toEqual([{ path: 'additional_dirs.1', directory: slashPathOf(extra) }]);
  });

  it('replaces additional_dirs wholesale via PATCH and validates input', async () => {
    const root = home as string;
    const extraA = join(root, 'patch-a');
    const extraB = join(root, 'patch-b');
    await mkdir(extraA, { recursive: true });
    await mkdir(extraB, { recursive: true });
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      additional_dirs: [extraA],
    });
    const id = created.body.data.id;

    const replaced = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, {
      additional_dirs: [extraB],
      name: 'renamed',
    });
    expect(replaced.body.code).toBe(0);
    expect(replaced.body.data.additional_dirs).toEqual([slashPathOf(extraB)]);
    expect(replaced.body.data.name).toBe('renamed');

    const nameOnly = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, { name: 'again' });
    expect(nameOnly.body.data.additional_dirs).toEqual([slashPathOf(extraB)]);

    const cleared = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, {
      additional_dirs: [],
    });
    expect(cleared.body.data.additional_dirs).toEqual([]);

    const empty = await patchJson<null>(`/api/v1/workspaces/${id}`, {});
    expect(empty.body.code).toBe(40001);

    const missing = await patchJson<null>(`/api/v1/workspaces/${id}`, {
      additional_dirs: [join(root, 'does-not-exist')],
    });
    expect(missing.body.code).toBe(40409);

    const dupRoot = await patchJson<null>(`/api/v1/workspaces/${id}`, { additional_dirs: [root] });
    expect(dupRoot.body.code).toBe(40006);
    expect(dupRoot.body.msg).toBe(`Duplicate source folder: ${slashPathOf(root)}`);
    expect(dupRoot.body.details).toEqual([{ path: 'additional_dirs.0', directory: slashPathOf(root) }]);

    const dup = await patchJson<null>(`/api/v1/workspaces/${id}`, {
      additional_dirs: [extraB, `${extraB}/`],
    });
    expect(dup.body.code).toBe(40006);
    expect(dup.body.msg).toBe(`Duplicate source folder: ${slashPathOf(extraB)}`);
    expect(dup.body.details).toEqual([{ path: 'additional_dirs.1', directory: slashPathOf(extraB) }]);

    const unknown = await patchJson<null>(
      '/api/v1/workspaces/wm_00000000-0000-0000-0000-000000000000',
      { name: 'nope' },
    );
    expect(unknown.body.code).toBe(40410);
  });

  it('promotes a source folder to primary (atomic swap, bucket unchanged)', async () => {
    const root = home as string;
    const extra = join(root, 'primary-candidate');
    await mkdir(extra, { recursive: true });
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      additional_dirs: [extra],
    });
    const id = created.body.data.id;

    const promoted = await postJson<WorkspaceWire>(`/api/v1/workspaces/${id}/primary`, {
      path: extra,
    });
    expect(promoted.body.code).toBe(0);
    expect(promoted.body.data.id).toBe(id);
    expect(promoted.body.data.root).toBe(slashPathOf(extra));
    expect(promoted.body.data.additional_dirs).toEqual([slashPathOf(root)]);

    const session = await postJson<{ workspace_id: string; cwd: string }>(
      '/api/v1/sessions',
      { workspace_id: id },
    );
    expect(session.body.code).toBe(0);
    expect(session.body.data.workspace_id).toBe(id);
    expect(session.body.data.cwd).toBe(slashPathOf(extra));
  });

  it('rejects promoting a folder of an implicit workspace with WORKSPACE_PRIMARY_IMMUTABLE (40941)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-implicit-primary-'));
    try {
      const extra = join(root, 'candidate');
      await mkdir(extra);
      const session = await postJson<{ workspace_id: string }>('/api/v1/sessions', { cwd: root });
      const id = session.body.data.workspace_id;
      expect((await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, { additional_dirs: [extra] })).body.code).toBe(0);

      const rejected = await postJson<null>(`/api/v1/workspaces/${id}/primary`, { path: extra });

      expect(rejected.body.code).toBe(40941);
      const listed = await getJson<{ items: WorkspaceWire[] }>('/api/v1/workspaces');
      expect(listed.body.data.items.find((item) => item.id === id)).toMatchObject({
        kind: 'implicit',
        root: slashPathOf(root),
        additional_dirs: [slashPathOf(extra)],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects invalid primary paths and unknown workspaces (40001/40409/40410)', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const outside = join(root, 'outside-dir');
    await mkdir(outside, { recursive: true });
    const notInSet = await postJson<null>(`/api/v1/workspaces/${id}/primary`, { path: outside });
    expect(notInSet.body.code).toBe(40001);
    expect(notInSet.body.details?.[0]?.path).toBe('path');

    const vanished = join(root, 'vanished-dir');
    await mkdir(vanished, { recursive: true });
    const widened = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${id}`, {
      additional_dirs: [vanished],
    });
    expect(widened.body.code).toBe(0);
    await rm(vanished, { recursive: true, force: true });
    const gone = await postJson<null>(`/api/v1/workspaces/${id}/primary`, { path: vanished });
    expect(gone.body.code).toBe(40409);

    const unknown = await postJson<null>(
      '/api/v1/workspaces/wm_00000000-0000-0000-0000-000000000000/primary',
      { path: root },
    );
    expect(unknown.body.code).toBe(40410);
  });

  it('refuses a file wherever a workspace needs a folder and leaves the workspace as it was', async () => {
    const root = join(home as string, 'folders-only');
    const promoted = join(root, 'promoted');
    const file = join(root, 'notes.txt');
    await mkdir(promoted, { recursive: true });
    await writeFile(file, 'x');

    const created = await postJson<null>('/api/v1/workspaces', { root: file });
    expect(created.body).toMatchObject({ code: 40409, msg: `root ${file} is not a directory` });

    const { id } = (await postJson<WorkspaceWire>('/api/v1/workspaces', { root, additional_dirs: [promoted] })).body.data;
    const widened = await patchJson<null>(`/api/v1/workspaces/${id}`, { additional_dirs: [file] });
    expect(widened.body).toMatchObject({ code: 40409, msg: `path ${file} is not a directory` });

    await rm(promoted, { recursive: true, force: true });
    await writeFile(promoted, 'now a file');
    const primary = await postJson<null>(`/api/v1/workspaces/${id}/primary`, { path: promoted });
    expect(primary.body).toMatchObject({ code: 40409, msg: `path ${promoted} is not a directory` });

    const listed = (await getJson<ListWire>('/api/v1/workspaces')).body.data.items;
    expect(listed.find((item) => item.id === id)).toMatchObject({ root: slashPathOf(root), additional_dirs: [slashPathOf(promoted)] });
    expect(listed.map((item) => item.root)).not.toContain(slashPathOf(file));
  });

  it('create ignores the primary local.toml additional_dir and leaves the file untouched', async () => {
    const root = home as string;
    const extra = join(root, 'toml-extra');
    await mkdir(extra, { recursive: true });
    await mkdir(join(root, '.kimi-code'), { recursive: true });
    await writeFile(
      join(root, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = ["${extra}"]\n`,
      'utf8',
    );

    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(created.body.code).toBe(0);
    expect(created.body.data.additional_dirs).toEqual([]);
    expect(created.body.data.kind).toBe('managed');
    const text = await readFile(join(root, '.kimi-code', 'local.toml'), 'utf8');
    expect(text).toContain('toml-extra');
  });

  it('project-config-dirs reads local.toml dirs without mutating anything', async () => {
    const root = home as string;
    const extra = join(root, 'toml-import');
    await mkdir(extra, { recursive: true });
    await mkdir(join(root, '.kimi-code'), { recursive: true });
    await writeFile(
      join(root, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = [${JSON.stringify(extra)}]\n`,
      'utf8',
    );

    const read = await getJson<{ additional_dirs: string[] }>(
      `/api/v1/workspaces/project-config-dirs?root=${encodeURIComponent(root)}`,
    );
    expect(read.body.code).toBe(0);
    expect(read.body.data.additional_dirs).toEqual([slashPathOf(extra)]);

    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(created.body.data.additional_dirs).toEqual([]);
    const text = await readFile(join(root, '.kimi-code', 'local.toml'), 'utf8');
    expect(text).toContain('toml-import');

    const missing = await getJson<{ additional_dirs: string[] }>(
      '/api/v1/workspaces/project-config-dirs?root=',
    );
    expect(missing.body.code).not.toBe(0);
  });

  it('reads and writes trust without materializing the workspace runtime', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-no-runtime-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      expect(created.body.code).toBe(0);
      const id = created.body.data.id;
      const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
      const acquire = vi.spyOn(manager, 'acquire').mockRejectedValue(
        new Error('runtime environment unavailable'),
      );
      try {
        const initial = await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
        expect(initial.body.code).toBe(0);
        expect(initial.body.data.trusted).toBe(false);

        const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
        expect(trusted.body.code).toBe(0);
        expect(trusted.body.data.trusted).toBe(true);

        const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
        expect(revoked.body.code).toBe(0);
        expect(revoked.body.data.trusted).toBe(false);
        expect(acquire).not.toHaveBeenCalled();
      } finally {
        acquire.mockRestore();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports a project trusted only through its primary record and clears every directory record on untrust', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-primary-'));
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-extra-'));
    try {
      const neighbour = await postJson<WorkspaceWire>('/api/v1/workspaces', { root: extra });
      const trustedNeighbour = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${neighbour.body.data.id}/trust`);
      expect(trustedNeighbour.body.data.trusted).toBe(true);
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root, additional_dirs: [extra] });
      const id = created.body.data.id;

      const initial = await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(initial.body.data.trusted).toBe(false);

      await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(revoked.body.data.trusted).toBe(false);
      const neighbourAfter = await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${neighbour.body.data.id}/trust`);
      expect(neighbourAfter.body.data.trusted).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('returns trust storage errors with their original message and request id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-error-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const id = created.body.data.id;
      const docs = (server as RunningServer).core.accessor.get(IAtomicDocumentStore);
      const failure = new Error('trust storage unavailable');
      const read = vi.spyOn(docs, 'get').mockRejectedValue(failure);
      try {
        const responses = [
          await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`),
          await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`),
          await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`),
        ];
        for (const response of responses) {
          expect(response.body.code).toBe(50001);
          expect(response.body.msg).toBe(failure.message);
          expect(response.body.request_id).not.toBe('');
        }
      } finally {
        read.mockRestore();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns trust write and delete failures and allows later mutations to succeed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-mutation-error-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const id = created.body.data.id;
      const docs = (server as RunningServer).core.accessor.get(IAtomicDocumentStore);
      await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);

      const writeFailure = new Error('trust marker write failed');
      const write = vi.spyOn(docs, 'set').mockRejectedValueOnce(writeFailure);
      const writeError = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(writeError.body.code).toBe(50001);
      expect(writeError.body.msg).toBe(writeFailure.message);
      expect(writeError.body.request_id).not.toBe('');
      write.mockRestore();

      const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(trusted.body.code).toBe(0);
      expect(trusted.body.data.trusted).toBe(true);

      const deleteFailure = new Error('trust marker delete failed');
      const deletion = vi.spyOn(docs, 'delete').mockRejectedValueOnce(deleteFailure);
      const deleteError = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(deleteError.body.code).toBe(50001);
      expect(deleteError.body.msg).toBe(deleteFailure.message);
      expect(deleteError.body.request_id).not.toBe('');
      deletion.mockRestore();

      const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(revoked.body.code).toBe(0);
      expect(revoked.body.data.trusted).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reloads project config when trust initialization recovers to an existing marker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-recovery-'));
    try {
      await mkdir(join(root, '.kimi-code'), { recursive: true });
      await writeFile(
        join(root, '.kimi-code', 'mcp.json'),
        JSON.stringify({ mcpServers: { projectOnly: { command: 'project-only' } } }),
        'utf8',
      );
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const id = created.body.data.id;
      const docs = (server as RunningServer).core.accessor.get(IAtomicDocumentStore);
      await docs.set('workspace-trust', encodeWorkDirKey(root), { root, trustedAt: 1 });
      const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
      const read = docs.get.bind(docs);
      let shouldFail = true;
      let failed = false;
      const get = vi.spyOn(docs, 'get').mockImplementation(async <T>(scope: string, key: string) => {
        if (shouldFail && scope === 'workspace-trust') {
          failed = true;
          throw new Error('temporary trust read failure');
        }
        return read<T>(scope, key);
      });
      let release: (() => void) | undefined;
      try {
        const lease = await manager.acquire({ workspaceId: id });
        release = () => lease.dispose();
        const workspace = lease.instance;
        const mcp = (await workspace.program.acquireMcp()).service;
        await mcp.ready;
        expect(failed).toBe(true);
        expect(mcp.connectionManager().list()).toEqual([]);
        const recovered: boolean[] = [];
        workspace.program.trust.onDidChange((change) => recovered.push(change.trusted));
        shouldFail = false;

        const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
        expect(trusted.body.code).toBe(0);
        expect(trusted.body.data.trusted).toBe(true);
        expect(workspace.program.trust.isTrusted()).toBe(true);

        await vi.waitFor(() => {
          expect(mcp.connectionManager().get('projectOnly')).toBeDefined();
        });
        expect(recovered).toEqual([true]);
      } finally {
        get.mockRestore();
        release?.();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reloads project config after a failed initial read under the environment override', async () => {
    vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-env-recovery-'));
    try {
      await mkdir(join(root, '.kimi-code'), { recursive: true });
      await writeFile(
        join(root, '.kimi-code', 'mcp.json'),
        JSON.stringify({ mcpServers: { projectOnly: { command: 'project-only' } } }),
        'utf8',
      );
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const id = created.body.data.id;
      const docs = (server as RunningServer).core.accessor.get(IAtomicDocumentStore);
      const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
      const read = docs.get.bind(docs);
      let shouldFail = true;
      let failed = false;
      const get = vi.spyOn(docs, 'get').mockImplementation(async <T>(scope: string, key: string) => {
        if (shouldFail && scope === 'workspace-trust') {
          failed = true;
          throw new Error('temporary trust read failure');
        }
        return read<T>(scope, key);
      });
      let release: (() => void) | undefined;
      try {
        const lease = await manager.acquire({ workspaceId: id });
        release = () => lease.dispose();
        const workspace = lease.instance;
        const mcp = (await workspace.program.acquireMcp()).service;
        await mcp.ready;
        expect(failed).toBe(true);
        expect(mcp.connectionManager().list()).toEqual([]);
        shouldFail = false;

        const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
        expect(revoked.body.code).toBe(0);
        expect(revoked.body.data.trusted).toBe(true);

        await vi.waitFor(() => {
          expect(mcp.connectionManager().get('projectOnly')).toBeDefined();
        });
      } finally {
        get.mockRestore();
        release?.();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shares route trust changes with an already materialized workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-shared-'));
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(created.body.code).toBe(0);
    const id = created.body.data.id;
    const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
    let release: (() => void) | undefined;
    try {
      const lease = await manager.acquire({ workspaceId: id });
      release = () => lease.dispose();
      const workspace = lease.instance;
      await workspace.program.trust.ready;
      const events: boolean[] = [];
      workspace.program.trust.onDidChange((change) => events.push(change.trusted));

      const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(trusted.body.code).toBe(0);
      expect(workspace.program.trust.isTrusted()).toBe(true);

      const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(revoked.body.code).toBe(0);
      expect(workspace.program.trust.isTrusted()).toBe(false);
      expect(events).toEqual([true, false]);
    } finally {
      release?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports the effective trust state after untrust while KIMI_CODE_TRUST_WORKSPACE is set', async () => {
    vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-env-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      expect(created.body.code).toBe(0);
      const id = created.body.data.id;

      const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(revoked.body.code).toBe(0);
      expect(revoked.body.data.trusted).toBe(true);

      const read = await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(read.body.code).toBe(0);
      expect(read.body.data.trusted).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps tools and effective roots stable through primary changes, reload, resume, and restart', async () => {
    const dirA = await mkdtemp(join(home as string, 'primary-a-'));
    const dirB = await mkdtemp(join(home as string, 'primary-b-'));
    const dirC = await mkdtemp(join(home as string, 'primary-c-'));
    await Promise.all([
      writeFile(join(dirA, 'a.txt'), 'from-a'),
      writeFile(join(dirB, 'b.txt'), 'from-b'),
      writeFile(join(dirC, 'c.txt'), 'from-c'),
    ]);
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root: dirA,
      additional_dirs: [dirB],
    });
    expect(created.body.code).toBe(0);
    const workspaceId = created.body.data.id;
    const createdSession = await postJson<{ id: string }>('/api/v1/sessions', {
      workspace_id: workspaceId,
    });
    expect(createdSession.body.code).toBe(0);
    const sessionId = createdSession.body.data.id;
    const explicitHandle = await (server as RunningServer).core.accessor.get(ISessionManager).create({
      workspaceId,
      workDir: dirA,
      environmentId: 'local',
      environmentCwd: dirA,
    });
    const explicitSessionId = explicitHandle.accessor.get(ISessionContext).sessionId;

    const ensureAgent = async (session: ISessionScopeHandle) => {
      const agents = session.accessor.get(IAgentLifecycleService);
      if (agents.handleOf('main') === undefined) await agents.create({ agentId: 'main' });
      return agents.handleOf('main')!;
    };
    let session = getLiveSessionById((server as RunningServer).core.accessor, sessionId)!;
    let agent = await ensureAgent(session);
    let registry = agent.accessor.get(IAgentToolRegistryService);
    let environment = agent.accessor.get(IAgentEnvironmentService);
    const toolNames = ['Agent', 'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'];
    const identities = () => Object.fromEntries(toolNames.map((name) => [name, registry.resolve(name)]));
    const initialTools = identities();
    for (const name of toolNames) expect(initialTools[name], name).toBeDefined();
    let toolCall = 0;
    const run = async (name: string, input: unknown) => {
      const tool = registry.resolve(name);
      expect(tool, name).toBeDefined();
      if (tool === undefined) throw new Error(`missing tool: ${name}`);
      const executor = new ToolExecutor([tool], {
        outputStore: agent.accessor.get(IAgentTaskOutputService),
      });
      const result = await executor.execute(
        { type: 'function', id: `primary-${String(++toolCall)}`, name, arguments: JSON.stringify(input) },
        { origin: 'loop', turnId: 1 },
      ).wait();
      if (result.outcome.type !== 'success') throw new Error(JSON.stringify(result.outcome));
      const output = result.content.every((part) => part.type === 'text')
        ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
        : result.content;
      return JSON.stringify(output);
    };
    const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
    const lease = await manager.acquire({ workspaceId });
    const instance = lease.instance;
    const program = instance.program;

    const promoted = await postJson<WorkspaceWire>(`/api/v1/workspaces/${workspaceId}/primary`, {
      path: dirB,
    });
    expect(promoted.body.code).toBe(0);
    await vi.waitFor(() => {
      expect(instance.root).toBe(slashPathOf(dirB));
      expect(environment.workspaceRoots().workDir).toBe(slashPathOf(dirB));
    });
    expect(manager.get(workspaceId)).toBe(instance);
    expect(instance.program).toBe(program);
    expect(environment.workspaceRoots().additionalDirs).toEqual([slashPathOf(dirA)]);
    expect(identities()).toEqual(initialTools);
    for (const name of toolNames) expect(registry.resolve(name)).toBe(initialTools[name]);
    expect(await run('Read', { path: 'b.txt' })).toContain('from-b');
    expect(await run('Read', { path: join(dirA, 'a.txt') })).toContain('from-a');
    expect(await run('Bash', { command: 'pwd' })).toBe(JSON.stringify(`${bashPathOf(dirB)}\n`));
    await run('Write', { path: 'new.txt', content: 'from-write' });
    await run('Edit', { path: 'new.txt', old_string: 'from-write', new_string: 'from-edit' });
    expect(await readFile(join(dirB, 'new.txt'), 'utf8')).toBe('from-edit');

    const explicitLive = getLiveSessionById((server as RunningServer).core.accessor, explicitSessionId)!;
    const explicitAgent = await ensureAgent(explicitLive);
    expect(explicitAgent.accessor.get(IAgentEnvironmentService).workspaceRoots().workDir).toBe(slashPathOf(dirA));

    const added = await patchJson<WorkspaceWire>(`/api/v1/workspaces/${workspaceId}`, {
      additional_dirs: [dirA, dirC],
    });
    expect(added.body.code).toBe(0);
    await vi.waitFor(() => {
      expect(environment.workspaceRoots().additionalDirs).toEqual([slashPathOf(dirA), slashPathOf(dirC)]);
    });
    expect(await run('Read', { path: join(dirC, 'c.txt') })).toContain('from-c');
    for (const name of toolNames) expect(registry.resolve(name)).toBe(initialTools[name]);
    lease.dispose();

    await closeSessionById((server as RunningServer).core.accessor, sessionId);
    session = (await resumeSessionById((server as RunningServer).core.accessor, sessionId))!;
    agent = await ensureAgent(session);
    registry = agent.accessor.get(IAgentToolRegistryService);
    environment = agent.accessor.get(IAgentEnvironmentService);
    expect(environment.workspaceRoots()).toMatchObject({ workDir: slashPathOf(dirB), additionalDirs: [slashPathOf(dirA), slashPathOf(dirC)] });
    expect(await run('Read', { path: 'b.txt' })).toContain('from-b');
    expect(await run('Read', { path: join(dirC, 'c.txt') })).toContain('from-c');
    expect(await run('Bash', { command: 'pwd' })).toBe(JSON.stringify(`${bashPathOf(dirB)}\n`));

    const reloaded = await postJson<{ cwd: string }>(`/api/v1/sessions/${sessionId}:reload`);
    expect(reloaded.body.code).toBe(0);
    expect(reloaded.body.data.cwd).toBe(slashPathOf(dirB));
    session = getLiveSessionById((server as RunningServer).core.accessor, sessionId)!;
    agent = await ensureAgent(session);
    registry = agent.accessor.get(IAgentToolRegistryService);
    environment = agent.accessor.get(IAgentEnvironmentService);
    for (const name of toolNames) expect(registry.resolve(name), name).toBeDefined();
    expect(await run('Read', { path: 'b.txt' })).toContain('from-b');
    expect(await run('Read', { path: join(dirC, 'c.txt') })).toContain('from-c');

    await settleSessionIndexReadModel(server as RunningServer);
    await (server as RunningServer).close();
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    session = (await resumeSessionById(server.core.accessor, sessionId))!;
    agent = await ensureAgent(session);
    registry = agent.accessor.get(IAgentToolRegistryService);
    environment = agent.accessor.get(IAgentEnvironmentService);
    expect(environment.workspaceRoots()).toMatchObject({ workDir: slashPathOf(dirB), additionalDirs: [slashPathOf(dirA), slashPathOf(dirC)] });
    for (const name of toolNames) expect(registry.resolve(name), name).toBeDefined();
    expect(await run('Read', { path: 'b.txt' })).toContain('from-b');
    expect(await run('Read', { path: join(dirC, 'c.txt') })).toContain('from-c');
    expect(await run('Bash', { command: 'pwd' })).toBe(JSON.stringify(`${bashPathOf(dirB)}\n`));

    const explicitResumed = (await resumeSessionById(server.core.accessor, explicitSessionId))!;
    const explicitResumedAgent = await ensureAgent(explicitResumed);
    expect(explicitResumedAgent.accessor.get(IAgentEnvironmentService).workspaceRoots().workDir).toBe(slashPathOf(dirA));
  }, 30_000);

  describe('project MCP servers of sessions in several working directories', () => {
    interface McpSession {
      readonly workspaceId: string;
      readonly servers: () => string[];
    }

    async function directoryWith(server: string, dir: string): Promise<string> {
      await mkdir(join(dir, '.kimi-code'), { recursive: true });
      await writeFile(
        join(dir, '.kimi-code', 'mcp.json'),
        JSON.stringify({ mcpServers: { [server]: { command: 'never-runs', enabled: false } } }),
      );
      return dir;
    }

    async function repositoryWithServers(): Promise<Record<'lab' | 'root' | 'src' | 'worktree', string>> {
      const lab = await realpath(await mkdtemp(join(home as string, 'mcp-workdirs-')));
      const { main, worktree } = await createGitWorktree({ main: join(lab, 'app'), worktree: join(lab, 'app-fix') });
      return {
        lab,
        root: await directoryWith('home', main),
        src: await directoryWith('planted', join(main, 'src')),
        worktree: await directoryWith('worktree', worktree),
      };
    }

    async function openSession(request: Record<string, unknown>): Promise<McpSession> {
      const created = await postJson<{ id: string; workspace_id: string }>('/api/v1/sessions', request);
      expect(created.body.code).toBe(0);
      const mcp = getLiveSessionById((server as RunningServer).core.accessor, created.body.data.id)!.accessor.get(ISessionMcpHandle);
      await mcp.ready;
      return {
        workspaceId: created.body.data.workspace_id,
        servers: () =>
          mcp.connectionManager.list().filter((entry) => entry.status !== 'removed').map((entry) => entry.name).toSorted(),
      };
    }

    it.each(['managed', 'implicit'] as const)('switches with the trust of a %s project in every checkout', async (kind) => {
      const { root, src, worktree } = await repositoryWithServers();
      const project = kind === 'managed'
        ? { workspace_id: (await postJson<WorkspaceWire>('/api/v1/workspaces', { root })).body.data.id }
        : {};
      const sessions: McpSession[] = [];
      for (const cwd of [root, src, worktree]) sessions.push(await openSession({ ...project, cwd }));
      const id = sessions[0]!.workspaceId;
      const everywhere = () => sessions.map(({ servers }) => servers());
      expect(sessions.map(({ workspaceId }) => workspaceId)).toEqual([id, id, id]);
      expect(everywhere()).toEqual([[], [], []]);

      expect((await postJson(`/api/v1/workspaces/${id}/trust`)).body.code).toBe(0);
      await vi.waitFor(() => {
        expect(everywhere()).toEqual([['home'], ['home'], ['worktree']]);
      });

      expect((await postJson(`/api/v1/workspaces/${id}/untrust`)).body.code).toBe(0);
      await vi.waitFor(() => {
        expect(everywhere()).toEqual([[], [], []]);
      });

      expect((await postJson(`/api/v1/workspaces/${id}/trust`)).body.code).toBe(0);
      await vi.waitFor(() => {
        expect(everywhere()).toEqual([['home'], ['home'], ['worktree']]);
      });
    });

    it('follows a new primary directory and leaves the worktree of a pinned session alone', async () => {
      vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
      const { lab, root, worktree } = await repositoryWithServers();
      const next = await directoryWith('moved', join(lab, 'next'));
      const id = (await postJson<WorkspaceWire>('/api/v1/workspaces', { root, additional_dirs: [next] })).body.data.id;
      const following = await openSession({ workspace_id: id });
      const pinned = await openSession({ workspace_id: id, workspace_root: worktree });
      expect([following.servers(), pinned.servers()]).toEqual([['home'], ['worktree']]);

      expect((await postJson(`/api/v1/workspaces/${id}/primary`, { path: next })).body.code).toBe(0);

      await vi.waitFor(() => {
        expect(following.servers()).toEqual(['moved']);
      });
      expect(pinned.servers()).toEqual(['worktree']);
    });
  });
});

describe('server-v2 /api/v1/workspaces over legacy split buckets on disk', () => {
  it('sums session_count across legacy split buckets of one root', async () => {
    const typedRoot = 'C:\\Users\\Foo\\Proj';
    const lowerRoot = 'c:\\users\\foo\\proj';
    const typedId = encodeWorkDirKey(typedRoot);
    const lowerId = encodeWorkDirKey(lowerRoot);
    const home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-legacy-'));
    await writeFile(
      join(home, 'projects.json'),
      JSON.stringify({
        schema_version: 2,
        projects: {
          [typedId]: {
            root: typedRoot,
            name: 'proj',
            kind: 'implicit',
            created_at: '2024-01-01T00:00:00.000Z',
            last_opened_at: '2024-01-01T00:00:00.000Z',
          },
          [lowerId]: {
            root: lowerRoot,
            name: 'proj',
            kind: 'implicit',
            created_at: '2024-01-01T00:00:00.000Z',
            last_opened_at: '2024-01-01T00:00:00.000Z',
          },
        },
        deleted_project_ids: [],
      }),
      'utf8',
    );
    const seedBucket = async (
      wsId: string,
      sid: string,
      meta: Record<string, unknown>,
    ): Promise<void> => {
      const dir = join(home, 'sessions', wsId, sid);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'state.json'),
        JSON.stringify({ version: 2, cwd: typedRoot, createdAt: 1, updatedAt: 1, ...meta }),
        'utf8',
      );
    };
    await seedBucket(typedId, 's-typed', {});
    await seedBucket(lowerId, 's-lower', { archived: true, updatedAt: 2 });
    const server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/v1/workspaces`, {
        headers: authHeaders(server),
      } as never);
      const body = (await res.json()) as Envelope<ListWire>;
      expect(body.code).toBe(0);
      const unions = body.data.items.filter((w) => w.id === typedId || w.id === lowerId);
      expect(unions).toHaveLength(1);
      expect(unions[0]?.session_count).toBe(2);
    } finally {
      await settleSessionIndexReadModel(server);
      await server.close();
      await removeDirectory(home);
    }
  });
});
