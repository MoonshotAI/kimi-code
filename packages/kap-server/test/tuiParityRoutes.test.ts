import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type RunningServer, startServer } from '../src/start';
import { authedFetch } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { removeTempHome } from './helpers/tempHome';

interface JsonEnvelope<T> {
  readonly code: number;
  readonly msg: string;
  readonly data: T;
}

describe('kap-server TUI parity routes', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let workDir: string | undefined;
  let baseUrl = '';

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-kap-tui-parity-'));
    workDir = join(home, 'workspace');
    await mkdir(workDir, { recursive: true });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeTempHome(home);
      home = undefined;
    }
  });

  async function requestJson<T>(
    path: string,
    init?: { readonly method?: string; readonly body?: string },
  ): Promise<JsonEnvelope<T>> {
    const res = await authedFetch(server as RunningServer, baseUrl, path, {
      ...init,
      headers: { 'content-type': 'application/json' },
    });
    return (await res.json()) as JsonEnvelope<T>;
  }

  async function createSession(): Promise<string> {
    const res = await requestJson<{ id: string }>('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ workspace_root: workDir }),
    });
    expect(res.code).toBe(0);
    return res.data.id;
  }

  it('lists experimental feature explanations via GET /api/v1/meta', async () => {
    const res = await requestJson<{
      experimental_features: Array<{ id: string; enabled: boolean; source: string }>;
      experimental_beta: { profile: string; enabled: boolean };
    }>('/api/v1/meta');
    expect(res.code).toBe(0);
    expect(Array.isArray(res.data.experimental_features)).toBe(true);
    expect(res.data.experimental_features.length).toBeGreaterThan(0);
    expect(res.data.experimental_beta.profile).toBe('cli');
  });

  it('lists plugin commands via GET /api/v1/plugins/commands', async () => {
    const res = await requestJson<{
      commands: Array<{ pluginId: string; name: string; description: string }>;
    }>('/api/v1/plugins/commands');
    expect(res.code).toBe(0);
    expect(Array.isArray(res.data.commands)).toBe(true);
  });

  it('lists external import candidates via GET /api/v1/sessions:import-candidates', async () => {
    const res = await requestJson<{
      candidates: unknown[];
      already_imported: number;
      missing_folder: number;
    }>('/api/v1/sessions:import-candidates');
    expect(res.code).toBe(0);
    expect(Array.isArray(res.data.candidates)).toBe(true);
    expect(typeof res.data.already_imported).toBe('number');
  });

  it('toggles spec_mode and reads GET /api/v1/sessions/:id/spec', async () => {
    const sessionId = await createSession();
    const initial = await requestJson<{ active: boolean; spec: unknown }>(
      `/api/v1/sessions/${sessionId}/spec`,
    );
    expect(initial.code).toBe(0);
    expect(initial.data.active).toBe(false);

    const enter = await requestJson<unknown>(`/api/v1/sessions/${sessionId}/profile`, {
      method: 'POST',
      body: JSON.stringify({ agent_config: { spec_mode: true } }),
    });
    expect(enter.code).toBe(0);

    const afterEnter = await requestJson<{ active: boolean; spec: { id: string } | null }>(
      `/api/v1/sessions/${sessionId}/spec`,
    );
    expect(afterEnter.code).toBe(0);
    expect(afterEnter.data.active).toBe(true);
    expect(afterEnter.data.spec?.id).toBeTruthy();

    const exit = await requestJson<unknown>(`/api/v1/sessions/${sessionId}/profile`, {
      method: 'POST',
      body: JSON.stringify({ agent_config: { spec_mode: false } }),
    });
    expect(exit.code).toBe(0);

    const afterExit = await requestJson<{ active: boolean }>(
      `/api/v1/sessions/${sessionId}/spec`,
    );
    expect(afterExit.code).toBe(0);
    expect(afterExit.data.active).toBe(false);
  });

  it('toggles hello_world_mode and advances/waives stages', async () => {
    const sessionId = await createSession();
    const enter = await requestJson<unknown>(`/api/v1/sessions/${sessionId}/profile`, {
      method: 'POST',
      body: JSON.stringify({ agent_config: { hello_world_mode: true } }),
    });
    expect(enter.code).toBe(0);

    const status = await requestJson<{
      active: boolean;
      run: { stage: string; waivers: string[] } | null;
    }>(`/api/v1/sessions/${sessionId}/hello-world`);
    expect(status.code).toBe(0);
    expect(status.data.active).toBe(true);
    expect(status.data.run?.stage).toBe('requirements');

    const advanced = await requestJson<{
      active: boolean;
      run: { stage: string } | null;
    }>(`/api/v1/sessions/${sessionId}/hello-world:stage`, {
      method: 'POST',
      body: JSON.stringify({ stage: 'implement' }),
    });
    expect(advanced.code).toBe(0);
    expect(advanced.data.run?.stage).toBe('implement');

    const waived = await requestJson<{
      active: boolean;
      run: { waivers: string[] } | null;
    }>(`/api/v1/sessions/${sessionId}/hello-world:waive`, {
      method: 'POST',
      body: JSON.stringify({ item: 'tests-green' }),
    });
    expect(waived.code).toBe(0);
    expect(waived.data.run?.waivers).toContain('tests-green');
  });

  it('clears plan, exports markdown, and lists operations for a session', async () => {
    const sessionId = await createSession();
    const clearPlan = await requestJson<{ cleared: boolean }>(
      `/api/v1/sessions/${sessionId}:clear-plan`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    expect(clearPlan.code).toBe(0);
    expect(clearPlan.data.cleared).toBe(true);

    const md = await requestJson<{ markdown: string; filename: string }>(
      `/api/v1/sessions/${sessionId}/export-md`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    expect(md.code).toBe(0);
    expect(md.data.markdown).toContain('# Kimi Session Export');
    expect(md.data.filename).toEndWith('.md');

    const ops = await requestJson<{ operations: unknown[] }>(
      `/api/v1/sessions/${sessionId}/operations`,
    );
    expect(ops.code).toBe(40951);
    expect(ops.msg).toContain('Operation Log is disabled');
  });
});
