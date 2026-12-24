import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

describe('kap-server Projects & Threads REST routes', () => {
  let home: string;
  let workspaceDir: string;
  let server: RunningServer;
  let origin: string;
  let headers: Record<string, string>;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'kimi-kap-projects-home-'));
    workspaceDir = mkdtempSync(join(tmpdir(), 'kimi-kap-projects-ws-'));
    writeFileSync(
      join(home, 'config.toml'),
      [
        'default_model = "x"',
        '',
        '[providers.x]',
        'type = "kimi"',
        'api_key = "sk-test"',
        '',
        '[models.x]',
        'provider = "x"',
        'model = "x"',
        'max_context_size = 128000',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(workspaceDir, 'notes.md'), '# Workspace Notes', 'utf8');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    origin = `http://${server.host}:${server.port}`;
    headers = authHeaders(server);
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  async function api<T>(path: string, init?: RequestInit): Promise<Envelope<T>> {
    const res = await fetch(`${origin}${path}`, {
      ...init,
      headers: {
        ...headers,
        ...(init?.body instanceof FormData || init?.body === undefined
          ? {}
          : { 'Content-Type': 'application/json' }),
      },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Envelope<T>;
  }

  it('supports direct REST CRUD for projects, instructions, memory, roles, files, sessions, and threads', async () => {
    const missingWs = await api<unknown>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Missing Workspace' }),
    });
    expect(missingWs.code).not.toBe(0);

    const created = await api<{
      id: string;
      name: string;
      paths: { outputs_dir: string; roles_dir: string };
    }>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Launch Plan',
        description: 'Q4 product launch',
        workspace_path: workspaceDir,
      }),
    });
    expect(created.code).toBe(0);
    const projectId = created.data.id;

    const updated = await api<{ name: string; description: string }>(
      `/api/v1/projects/${projectId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Launch Plan v2', description: 'Updated scope' }),
      },
    );
    expect(updated.code).toBe(0);
    expect(updated.data.name).toBe('Launch Plan v2');

    const instRes = await api<{ content: string }>(
      `/api/v1/projects/${projectId}/instructions`,
      {
        method: 'PUT',
        body: JSON.stringify({ content: 'Keep all reports concise.' }),
      },
    );
    expect(instRes.code).toBe(0);

    const memPut = await api<{ file: string; is_index: boolean }>(
      `/api/v1/projects/${projectId}/memory/architecture.md`,
      {
        method: 'PUT',
        body: JSON.stringify({ content: '# Architecture\nMicro-kernel layout.' }),
      },
    );
    expect(memPut.code).toBe(0);
    expect(memPut.data.file).toBe('architecture.md');

    const memGet = await api<{ content: string }>(
      `/api/v1/projects/${projectId}/memory/architecture.md`,
    );
    expect(memGet.code).toBe(0);
    expect(memGet.data.content).toContain('Micro-kernel');

    writeFileSync(
      join(created.data.paths.roles_dir, 'market-analyst.md'),
      '---\nname: market-analyst\ndescription: Analyzes competitor landscape\n---\n\nGather primary data.\n',
      'utf8',
    );
    const rolePut = await api<{
      role: { id: string; prompt: string };
      created: boolean;
      changes: Array<{ field: string; before?: string; after?: string }>;
    }>(`/api/v1/projects/${projectId}/roles/market-analyst`, {
      method: 'PUT',
      body: JSON.stringify({
        description: 'Analyzes competitor landscape',
        prompt: 'Gather primary data and summarize objectively.',
      }),
    });
    expect(rolePut.code, JSON.stringify(rolePut)).toBe(0);
    expect(rolePut.data.role.id).toBe('market-analyst');
    expect(rolePut.data.created).toBe(false);
    expect(rolePut.data.changes).toContainEqual({
      field: 'prompt',
      before: 'Gather primary data.',
      after: 'Gather primary data and summarize objectively.',
    });

    const form = new FormData();
    const bigPayload = 'X'.repeat(1_050_000);
    form.append('file', new Blob([bigPayload], { type: 'text/plain' }), 'big-spec.txt');
    form.append('note', 'Large pasted spec');
    const uploaded = await api<{ id: string; name: string }>(
      `/api/v1/projects/${projectId}/files`,
      { method: 'POST', body: form },
    );
    expect(uploaded.code).toBe(0);
    expect(uploaded.data.name).toBe('big-spec.txt');
    const uploadedContent = await fetch(
      `${origin}/api/v1/projects/${projectId}/files/${uploaded.data.id}/content`,
      { headers },
    );
    expect(await uploadedContent.text()).toBe(bigPayload);

    const wsRef = await api<{ id: string; kind: string; path: string }>(
      `/api/v1/projects/${projectId}/files`,
      {
        method: 'POST',
        body: JSON.stringify({ kind: 'file', path: 'notes.md', note: 'Repo notes' }),
      },
    );
    expect(wsRef.code).toBe(0);
    expect(wsRef.data.kind).toBe('file');
    expect(wsRef.data.path).toContain('notes.md');

    const linkRef = await api<{ id: string; kind: string; path: string }>(
      `/api/v1/projects/${projectId}/files`,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: 'link',
          url: 'https://platform.moonshot.cn/docs',
          name: 'Moonshot Docs',
        }),
      },
    );
    expect(linkRef.code).toBe(0);
    expect(linkRef.data.kind).toBe('link');

    const externalDir = mkdtempSync(join(tmpdir(), 'kimi-kap-ext-'));
    const externalFile = join(externalDir, 'external-ref.md');
    writeFileSync(externalFile, '# External Ref', 'utf8');
    try {
      const checkBefore = await api<{
        status: string;
        resolved_path: string;
      }>(`/api/v1/projects/${projectId}/access/check`, {
        method: 'POST',
        body: JSON.stringify({ path: externalFile }),
      });
      expect(checkBefore.code).toBe(0);
      expect(checkBefore.data.status).toBe('outside_workspace');

      const grantRes = await api<{ authorized_paths?: string[] }>(
        `/api/v1/projects/${projectId}/access/grant`,
        {
          method: 'POST',
          body: JSON.stringify({ path: externalFile }),
        },
      );
      expect(grantRes.code).toBe(0);
      expect(grantRes.data.authorized_paths).toContain(externalFile);

      const checkAfter = await api<{ status: string; resolved_path: string }>(
        `/api/v1/projects/${projectId}/access/check`,
        {
          method: 'POST',
          body: JSON.stringify({ path: externalFile }),
        },
      );
      expect(checkAfter.data.status).toBe('granted');
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }

    writeFileSync(join(created.data.paths.outputs_dir, 'deliverable.md'), '# Delivered', 'utf8');
    const outputRes = await fetch(
      `${origin}/api/v1/projects/${projectId}/files/${encodeURIComponent('output:deliverable.md')}/content`,
      { headers },
    );
    expect(outputRes.status).toBe(200);
    expect(await outputRes.text()).toBe('# Delivered');

    const detail = await api<{
      instructions: string;
      memory: Array<{ file: string }>;
      files: Array<{ id: string }>;
      outputs: Array<{ path: string }>;
      roles: Array<{ name: string }>;
    }>(`/api/v1/projects/${projectId}`);
    expect(detail.code).toBe(0);
    expect(detail.data.instructions).toBe('Keep all reports concise.');
    expect(detail.data.files.length).toBe(3);
    expect(detail.data.outputs.map((o) => o.path)).toEqual(['deliverable.md']);
    expect(detail.data.roles.map((r) => r.name)).toContain('market-analyst');

    const sessionRes = await api<{
      project: { coordinator_session_id?: string };
      session: { id: string; project_id?: string };
    }>(`/api/v1/projects/${projectId}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ locale: 'zh-CN' }),
    });
    expect(sessionRes.code).toBe(0);
    expect(sessionRes.data.session.project_id).toBe(projectId);
    expect(sessionRes.data.project.coordinator_session_id).toBe(sessionRes.data.session.id);

    const sessionId = sessionRes.data.session.id;
    const listedSessions = await api<{ items: Array<{ id: string; project_id?: string }> }>(
      '/api/v1/sessions?exclude_empty=true',
    );
    expect(listedSessions.code).toBe(0);
    expect(listedSessions.data.items.some((s) => s.id === sessionId)).toBe(true);

    const conversation = await api<{ turns: Array<{ items: Array<{ type: string; text?: string }> }> }>(
      `/api/v1/sessions/${sessionId}/agents/main/turns`,
    );
    expect(conversation.code).toBe(0);
    expect(conversation.data.turns.length).toBeGreaterThanOrEqual(1);
    expect(
      conversation.data.turns[0]?.items.some(
        (item) => item.type === 'assistant_message' && item.text?.includes('Launch Plan v2'),
      ),
    ).toBe(true);
    const threadCreated = await api<{ id: string; title: string; status: string }>(
      `/api/v1/sessions/${sessionId}/threads`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Competitor Research',
          brief: 'Survey top 3 competitors',
          role: 'market-analyst',
          auto_start: false,
        }),
      },
    );
    expect(threadCreated.code, JSON.stringify(threadCreated)).toBe(0);
    expect(threadCreated.data.title).toBe('Competitor Research');
    expect(threadCreated.data.status).toBe('idle');

    const threadList = await api<{
      threads: Array<{ id: string }>;
      pending_messages?: unknown[];
    }>(
      `/api/v1/sessions/${sessionId}/threads`,
    );
    expect(threadList.code).toBe(0);
    expect(threadList.data.threads.map((t) => t.id)).toEqual([threadCreated.data.id]);
    expect(Array.isArray(threadList.data.pending_messages)).toBe(true);

    const threadPatched = await api<{ title: string; status: string }>(
      `/api/v1/sessions/${sessionId}/threads/${threadCreated.data.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title: 'Competitor Research v2', action: 'stop', mark_done: true }),
      },
    );
    expect(threadPatched.code).toBe(0);
    expect(threadPatched.data.status).toBe('done');

    const delFile = await api<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/files/${uploaded.data.id}`,
      { method: 'DELETE' },
    );
    expect(delFile.code).toBe(0);

    const delProject = await api<{ deleted: boolean }>(`/api/v1/projects/${projectId}`, {
      method: 'DELETE',
    });
    expect(delProject.code).toBe(0);
  });

  it('binds Projects and Coordinator sessions to managed multi-folder workspaces by workspace_id', async () => {
    const extraDir = mkdtempSync(join(tmpdir(), 'kimi-kap-projects-extra-'));
    try {
      const wsRes = await api<{
        id: string;
        root: string;
        additional_dirs: string[];
      }>('/api/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Fullstack Multi',
          root: workspaceDir,
          additional_dirs: [extraDir],
        }),
      });
      expect(wsRes.code, JSON.stringify(wsRes)).toBe(0);
      expect(wsRes.data.additional_dirs).toHaveLength(1);

      const projRes = await api<{
        id: string;
        workspace_id?: string;
        workspace_path?: string;
      }>('/api/v1/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Multi Folder Project',
          workspace_id: wsRes.data.id,
        }),
      });
      expect(projRes.code, JSON.stringify(projRes)).toBe(0);
      expect(projRes.data.workspace_id).toBe(wsRes.data.id);
      expect(projRes.data.workspace_path).toBe(wsRes.data.root);

      const sessionRes = await api<{
        session: { id: string; workspace_id: string; project_id?: string };
      }>(`/api/v1/projects/${projRes.data.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(sessionRes.code, JSON.stringify(sessionRes)).toBe(0);
      expect(sessionRes.data.session.workspace_id).toBe(wsRes.data.id);
      expect(sessionRes.data.session.project_id).toBe(projRes.data.id);

      const directSessionRes = await api<{
        id: string;
        workspace_id: string;
        project_id?: string;
      }>('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({ project_id: projRes.data.id }),
      });
      expect(directSessionRes.code, JSON.stringify(directSessionRes)).toBe(0);
      expect(directSessionRes.data.workspace_id).toBe(wsRes.data.id);
      expect(directSessionRes.data.project_id).toBe(projRes.data.id);

      await api(`/api/v1/projects/${projRes.data.id}`, { method: 'DELETE' });
    } finally {
      rmSync(extraDir, { recursive: true, force: true });
    }
  });
});
