import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { IAtomicDocumentStore, IProjectInstanceManager } from '@moonshot-ai/agent-core-v2';
import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { setEnv, restoreEnvs } from './helpers/stubs';
import { waitForAssertion, waitUntil } from './helpers/waitFor';
import { slashPathOf } from '@moonshot-ai/testkit/fixtures';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: { path: string; message: string }[];
}

interface WorkspaceWire {
  id: string;
  root: string;
  name: string;
  kind: string;
  additional_dirs: string[];
  created_at: string;
  last_opened_at: string;
  session_count: number;
}

interface ListWire {
  items: WorkspaceWire[];
}

interface AddDirWire {
  project_root: string;
  config_path: string;
  additional_dirs: string[];
  persisted: boolean;
}

describe('server-v2 /api/v1/workspaces', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-'));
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
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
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
    expect(typeof body.data.session_count).toBe('number');
    expect(Number.isNaN(Date.parse(body.data.created_at))).toBe(false);
    expect(Number.isNaN(Date.parse(body.data.last_opened_at))).toBe(false);
  });

  it('creates a managed workspace with source folders and a retry-safe id', async () => {
    const root = home as string;
    const extra = await mkdtemp(join(tmpdir(), 'ws-route-extra-'));
    try {
      const first = await postJson<WorkspaceWire>('/api/v1/workspaces', {
        root,
        name: 'managed-proj',
        additional_dirs: [extra],
        idempotency_key: 'route-key-1',
      });
      expect(first.body.code).toBe(0);
      expect(first.body.data.id).toMatch(/^wm_[0-9a-f-]{36}$/);
      expect(first.body.data.kind).toBe('managed');
      const normalize = (value: string): string => value.replaceAll('\\', '/');
      expect(first.body.data.additional_dirs.map(normalize)).toEqual([normalize(extra)]);

      const retry = await postJson<WorkspaceWire>('/api/v1/workspaces', {
        root,
        additional_dirs: [extra],
        idempotency_key: 'route-key-1',
      });
      expect(retry.body.data.id).toBe(first.body.data.id);
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('rejects a duplicate source folder with 40006 and names the field', async () => {
    const root = home as string;
    const extra = await mkdtemp(join(tmpdir(), 'ws-route-dup-'));
    try {
      const duplicated = await postJson<null>('/api/v1/workspaces', {
        root,
        additional_dirs: [extra, extra],
      });
      expect(duplicated.body.code).toBe(40006);
      expect(duplicated.body.msg).toBe(`Duplicate source folder: ${slashPathOf(extra)}`);
      expect((duplicated.body as { details?: unknown }).details).toEqual([
        { path: 'additional_dirs.1', directory: slashPathOf(extra) },
      ]);

      const sameAsRoot = await postJson<null>('/api/v1/workspaces', {
        root,
        additional_dirs: [root],
      });
      expect(sameAsRoot.body.code).toBe(40006);
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('derives the default name from the root when name is omitted', async () => {
    const root = home as string;
    const { body } = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(body.code).toBe(0);
    expect(body.data.name.length).toBeGreaterThan(0);
  });

  it('creates a fresh id per call and is retry-safe via idempotency_key', async () => {
    const root = home as string;
    const first = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const second = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(first.body.data.id).not.toBe(second.body.data.id);
    const retried = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      idempotency_key: 'route-key-2',
    });
    const again = await postJson<WorkspaceWire>('/api/v1/workspaces', {
      root,
      idempotency_key: 'route-key-2',
    });
    expect(again.body.data.id).toBe(retried.body.data.id);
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
    const root = await mkdtemp(join(tmpdir(), 'ws-route-list-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const { body } = await getJson<ListWire>('/api/v1/workspaces');
      expect(body.code).toBe(0);
      expect(body.data.items.some((w) => w.id === created.body.data.id)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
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

  it('reflects session_count for sessions created in the workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ws-route-count-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      expect(created.body.data.session_count).toBe(0);

      const session = await postJson<{ id: string }>('/api/v1/sessions', {
        workspace_id: created.body.data.id,
      });
      expect(session.body.code).toBe(0);

      const { body } = await getJson<ListWire>('/api/v1/workspaces');
      const ws = body.data.items.find((w) => w.id === created.body.data.id);
      expect(ws?.session_count).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('sums session_count across legacy split buckets of one root', async () => {
    const typedRoot = 'C:\\Users\\Foo\\Proj';
    const lowerRoot = 'c:\\users\\foo\\proj';
    const typedId = encodeWorkDirKey(typedRoot);
    const lowerId = encodeWorkDirKey(lowerRoot);
    await writeFile(
      join(home as string, 'projects.json'),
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
      }),
      'utf8',
    );
    const seedBucket = async (
      wsId: string,
      sid: string,
      meta: Record<string, unknown>,
    ): Promise<void> => {
      const dir = join(home as string, 'sessions', wsId, sid);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'state.json'),
        JSON.stringify({ version: 2, cwd: typedRoot, createdAt: 1, updatedAt: 1, ...meta }),
        'utf8',
      );
    };
    await seedBucket(typedId, 's-typed', {});
    await seedBucket(lowerId, 's-lower', { archived: true, updatedAt: 2 });

    await waitForAssertion(async () => {
      const { body } = await getJson<ListWire>('/api/v1/workspaces');
      expect(body.code).toBe(0);
      const unions = body.data.items.filter((w) => [typedId, lowerId].includes(w.id));
      expect(unions).toHaveLength(1);
      expect(unions[0]?.session_count).toBe(2);
    });
  });

  it('adds an additional directory and persists it by default', async () => {
    const root = home as string;
    const extra = join(root, 'extra');
    await mkdir(extra);
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const { status, body } = await postJson<AddDirWire>(`/api/v1/workspaces/${id}/add-dir`, {
      path: extra,
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.persisted).toBe(true);
    expect(body.data.additional_dirs.map((dir) => dir.split(sep).join('/'))).toContain(
      extra.split(sep).join('/'),
    );
    expect(body.data.project_root.split(sep).join('/')).toBe(root.split(sep).join('/'));
    expect(body.data.config_path.split(sep).join('/')).toBe(
      join(root, '.kimi-code', 'local.toml').split(sep).join('/'),
    );
    const stored = await getJson<ListWire>('/api/v1/workspaces');
    expect(stored.body.code).toBe(0);
    const entry = stored.body.data.items.find((workspace) => workspace.id === id);
    expect(entry?.additional_dirs.map((dir) => dir.split(sep).join('/'))).toContain(
      extra.split(sep).join('/'),
    );
    const projects = JSON.parse(await readFile(join(root, 'projects.json'), 'utf8')) as {
      projects: Record<string, { additional_dirs?: string[] }>;
    };
    expect(
      projects.projects[id]?.additional_dirs?.map((dir) => dir.split(sep).join('/')),
    ).toContain(extra.split(sep).join('/'));
  });

  it('adds a relative directory without persisting when persist is false', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-rel-'));
    const extra = join(root, 'extra-rel');
    await mkdir(extra);
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const { body } = await postJson<AddDirWire>(`/api/v1/workspaces/${id}/add-dir`, {
      path: 'extra-rel',
      persist: false,
    });
    expect(body.code).toBe(0);
    expect(body.data.persisted).toBe(false);
    expect(body.data.additional_dirs.map((dir) => dir.split(sep).join('/'))).toContain(
      extra.split(sep).join('/'),
    );
    await expect(readFile(body.data.config_path, 'utf8')).rejects.toThrow();
    await rm(root, { recursive: true, force: true });
  });

  it('returns 40410 when adding a directory to an unknown workspace', async () => {
    const { body } = await postJson<null>('/api/v1/workspaces/wd_missing_000000000000/add-dir', {
      path: '/tmp',
    });
    expect(body.code).toBe(40410);
  });

  it('returns 40409 when the added path does not exist', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const { body } = await postJson<null>(`/api/v1/workspaces/${id}/add-dir`, {
      path: join(root, 'does-not-exist'),
    });
    expect(body.code).toBe(40409);
  });

  it('returns 40409 when the added path is a file', async () => {
    const root = home as string;
    const file = join(root, 'a-file.txt');
    await writeFile(file, 'x', 'utf8');
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const { body } = await postJson<null>(`/api/v1/workspaces/${id}/add-dir`, { path: file });
    expect(body.code).toBe(40409);
  });

  it('returns 40001 when path is missing', async () => {
    const root = home as string;
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    const id = created.body.data.id;

    const { body } = await postJson<null>(`/api/v1/workspaces/${id}/add-dir`, {});
    expect(body.code).toBe(40001);
  });

  it('reads and writes trust without materializing the workspace runtime', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-no-runtime-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      expect(created.body.code).toBe(0);
      const id = created.body.data.id;
      const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
      const acquire = jest
        .spyOn(manager, 'acquire')
        .mockRejectedValue(new Error('runtime environment unavailable'));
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

  it('returns trust storage errors as internal errors with a request id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-error-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
      const id = created.body.data.id;
      const docs = (server as RunningServer).core.accessor.get(IAtomicDocumentStore);
      const failure = new Error('trust storage unavailable');
      const read = jest.spyOn(docs, 'get').mockRejectedValue(failure);
      try {
        const responses = [
          await getJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`),
          await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`),
          await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`),
        ];
        for (const response of responses) {
          expect(response.body.code).toBe(50001);
          expect(response.body.msg).toBe('internal error');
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
      const write = jest.spyOn(docs, 'set').mockRejectedValueOnce(writeFailure);
      const writeError = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(writeError.body.code).toBe(50001);
      expect(writeError.body.msg).toBe('internal error');
      expect(writeError.body.request_id).not.toBe('');
      write.mockRestore();

      const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
      expect(trusted.body.code).toBe(0);
      expect(trusted.body.data.trusted).toBe(true);

      const deleteFailure = new Error('trust marker delete failed');
      const deletion = jest.spyOn(docs, 'delete').mockRejectedValueOnce(deleteFailure);
      const deleteError = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
      expect(deleteError.body.code).toBe(50001);
      expect(deleteError.body.msg).toBe('internal error');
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
      const get = jest
        .spyOn(docs, 'get')
        .mockImplementation(async <T>(scope: string, key: string) => {
          if (shouldFail && scope === 'workspace-trust') {
            shouldFail = false;
            failed = true;
            throw new Error('temporary trust read failure');
          }
          return read<T>(scope, key);
        });
      let lease: Awaited<ReturnType<typeof manager.acquire>> | undefined;
      try {
        lease = await manager.acquire({ workspaceId: id, root });
        const workspace = lease.instance;
        await waitForAssertion(() => expect(failed).toBe(true));
        expect(workspace.program.mcp.servers()).toEqual({});
        const recovered: boolean[] = [];
        workspace.program.trust.onDidChange((change) => recovered.push(change.trusted));

        const trusted = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/trust`);
        expect(trusted.body.code).toBe(0);
        expect(trusted.body.data.trusted).toBe(true);
        expect(workspace.program.trust.isTrusted()).toBe(true);

        await waitForAssertion(() => {
          expect(workspace.program.mcp.servers()).toHaveProperty('projectOnly');
        });
        expect(recovered).toEqual([true]);
      } finally {
        get.mockRestore();
        lease?.dispose();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reloads project config after a failed initial read under the environment override', async () => {
    setEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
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
      const get = jest
        .spyOn(docs, 'get')
        .mockImplementation(async <T>(scope: string, key: string) => {
          if (shouldFail && scope === 'workspace-trust') {
            shouldFail = false;
            failed = true;
            throw new Error('temporary trust read failure');
          }
          return read<T>(scope, key);
        });
      let lease: Awaited<ReturnType<typeof manager.acquire>> | undefined;
      try {
        lease = await manager.acquire({ workspaceId: id, root });
        const workspace = lease.instance;
        await waitForAssertion(() => expect(failed).toBe(true));
        expect(workspace.program.mcp.servers()).toEqual({});

        const revoked = await postJson<{ trusted: boolean }>(`/api/v1/workspaces/${id}/untrust`);
        expect(revoked.body.code).toBe(0);
        expect(revoked.body.data.trusted).toBe(true);

        await waitForAssertion(() => {
          expect(workspace.program.mcp.servers()).toHaveProperty('projectOnly');
        });
      } finally {
        get.mockRestore();
        lease?.dispose();
      }
    } finally {
      restoreEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shares route trust changes with an already materialized workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-server-v2-workspaces-trust-shared-'));
    const created = await postJson<WorkspaceWire>('/api/v1/workspaces', { root });
    expect(created.body.code).toBe(0);
    const id = created.body.data.id;
    const manager = (server as RunningServer).core.accessor.get(IProjectInstanceManager);
    let lease: Awaited<ReturnType<typeof manager.acquire>> | undefined;
    try {
      lease = await manager.acquire({ workspaceId: id, root });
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
      lease?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports the effective trust state after untrust while KIMI_CODE_TRUST_WORKSPACE is set', async () => {
    setEnv('KIMI_CODE_TRUST_WORKSPACE', '1');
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
      restoreEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('promotes a source folder to primary and keeps the old root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ws-route-primary-'));
    const extra = await mkdtemp(join(tmpdir(), 'ws-route-primary-extra-'));
    try {
      const created = await postJson<WorkspaceWire>('/api/v1/workspaces', {
        root,
        additional_dirs: [extra],
      });
      expect(created.body.code).toBe(0);

      const promoted = await postJson<WorkspaceWire>(
        `/api/v1/workspaces/${created.body.data.id}/primary`,
        { path: extra },
      );
      expect(promoted.body.code).toBe(0);
      const normalize = (value: string): string => value.replaceAll('\\', '/');
      expect(normalize(promoted.body.data.root)).toBe(normalize(extra));
      expect(promoted.body.data.additional_dirs.map(normalize)).toContain(normalize(root));
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('reads project config dirs without mutating the project', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ws-route-project-dirs-'));
    try {
      const { body } = await getJson<{ additional_dirs: string[] }>(
        `/api/v1/workspaces/project-config-dirs?root=${encodeURIComponent(root)}`,
      );
      expect(body.code).toBe(0);
      expect(body.data.additional_dirs).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});


