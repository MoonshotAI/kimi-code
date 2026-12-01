import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { removeTempHome } from './helpers/tempHome';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

interface SessionWire {
  id: string;
}

interface IdPage {
  items: { id: string; archived: boolean }[];
  total: number;
  has_more: boolean;
}

describe('GET /api/v1/sessions superagent sessions', () => {
  let server: RunningServer;
  let home: string;
  let base: string;
  let plainId: string;
  let routerId: string;
  let workerId: string;

  async function postJson<T>(path: string, body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  async function getJson<T>(path: string): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, { headers: authHeaders(server) } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-superagent-sessions-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;

    const plain = await postJson<SessionWire>('/api/v1/sessions', {
      title: 'a person session',
      workspace_root: home,
    });
    plainId = plain.data.id;
    const router = await postJson<SessionWire>('/api/v1/sessions', {
      title: 'superagent router',
      workspace_root: home,
      metadata: { superagentRole: 'router' },
    });
    routerId = router.data.id;
    const worker = await postJson<SessionWire>('/api/v1/sessions', {
      title: 'superagent worker',
      workspace_root: home,
      metadata: { superagentRole: 'worker' },
    });
    workerId = worker.data.id;
  });

  afterAll(async () => {
    await server.close();
    await removeTempHome(home);
  });

  it('hides router and worker sessions from the default list', async () => {
    const { status, body } = await getJson<IdPage>('/api/v1/sessions?fields=id,archived');
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    const ids = body.data.items.map((item) => item.id);
    expect(ids).toContain(plainId);
    expect(ids).not.toContain(routerId);
    expect(ids).not.toContain(workerId);
  });

  it('lists them when include_superagent=true', async () => {
    const { body } = await getJson<IdPage>(
      '/api/v1/sessions?fields=id,archived&include_superagent=true',
    );
    const ids = body.data.items.map((item) => item.id);
    expect(ids).toContain(plainId);
    expect(ids).toContain(routerId);
    expect(ids).toContain(workerId);
  });

  it('keeps the query strict around the new flag', async () => {
    const invalid = await getJson<null>('/api/v1/sessions?include_superagent=maybe');
    expect(invalid.body.code).toBe(40001);
  });
});
