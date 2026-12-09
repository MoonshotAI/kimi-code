import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  IBootstrapService,
  IConfigService,
  ILogService,
  IModelCatalog,
  IModelService,
  IProjectService,
  IProviderService,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { registerSessionImportRoutes } from '../src/routes/sessionImport';
import { type RunningServer, startServer } from '../src/start';
import { authedFetch } from './helpers/auth';
import { fakeModelCatalog } from './helpers/fakeModelCatalog';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { removeTempHome } from './helpers/tempHome';

interface JsonEnvelope<T> {
  readonly code: number;
  readonly msg: string;
  readonly data: T;
}

type CapturedHandler = (
  req: { id: string; body: unknown },
  reply: { send(payload: unknown): unknown },
) => Promise<void> | void;

describe('kap-server TUI parity routes', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let workDir: string | undefined;
  let baseUrl = '';
  let previousTowerEnv: string | undefined;

  beforeAll(async () => {
    previousTowerEnv = process.env['KIMI_CODE_EXPERIMENTAL_TOWER'];
    process.env['KIMI_CODE_EXPERIMENTAL_TOWER'] = '1';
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
    if (previousTowerEnv === undefined) delete process.env['KIMI_CODE_EXPERIMENTAL_TOWER'];
    else process.env['KIMI_CODE_EXPERIMENTAL_TOWER'] = previousTowerEnv;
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
    const initial = await requestJson<{ active: boolean; spec: unknown; run: unknown }>(
      `/api/v1/sessions/${sessionId}/spec`,
    );
    expect(initial.code).toBe(0);
    expect(initial.data.active).toBe(false);
    expect(initial.data.run).toBeNull();

    const refusedResume = await requestJson<unknown>(
      `/api/v1/sessions/${sessionId}/spec::resume`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    expect(refusedResume.code).not.toBe(0);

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

  it('reads the tower status summary without a model turn', async () => {
    const sessionId = await createSession();
    const res = await requestJson<{ status: string }>(`/api/v1/sessions/${sessionId}/tower`);
    expect(res.code).toBe(0);
    expect(res.data.status).toContain('Tower mode');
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

  it('records the task when hello_world_mode carries a task trigger', async () => {
    const sessionId = await createSession();
    const enter = await requestJson<unknown>(`/api/v1/sessions/${sessionId}/profile`, {
      method: 'POST',
      body: JSON.stringify({
        agent_config: {
          hello_world_mode: { enabled: true, trigger: 'task', task: 'ship the fix' },
        },
      }),
    });
    expect(enter.code).toBe(0);

    const status = await requestJson<{
      active: boolean;
      run: { task?: string } | null;
    }>(`/api/v1/sessions/${sessionId}/hello-world`);
    expect(status.code).toBe(0);
    expect(status.data.active).toBe(true);
    expect(status.data.run?.task).toBe('ship the fix');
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

interface ImportBudgetHarness {
  readonly core: Scope;
  readonly warnings: Array<{ message: string; payload: unknown }>;
  readonly catalogLookups: string[];
}

function importBudgetHarness(home: string): ImportBudgetHarness {
  const warnings: Array<{ message: string; payload: unknown }> = [];
  const catalogLookups: string[] = [];
  const catalog = fakeModelCatalog();
  const sourceHomes: Record<string, string> = {
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CODEX_HOME: join(home, 'codex'),
  };
  const core = {
    accessor: {
      get: (token: unknown): unknown => {
        if (token === IBootstrapService) {
          return {
            getEnv: (name: string): string | undefined => sourceHomes[name],
            osHomeDir: home,
            homeDir: home,
          };
        }
        if (token === IModelService) {
          return { ready: Promise.resolve(), getDefaultModel: () => 'ghost-model' };
        }
        if (token === IProviderService) return { ready: Promise.resolve() };
        if (token === IConfigService) return { ready: Promise.resolve() };
        if (token === IProjectService) return {};
        if (token === IModelCatalog) {
          return {
            ...catalog,
            get: (id: string) => {
              catalogLookups.push(id);
              return catalog.get(id);
            },
          };
        }
        if (token === ILogService) {
          return {
            warn: (message: string, payload: unknown): void => {
              warnings.push({ message, payload });
            },
          };
        }
        throw new Error('unexpected service requested by the import route');
      },
    },
  } as unknown as Scope;
  return { core, warnings, catalogLookups };
}

function requiredHandler(handlers: Map<string, CapturedHandler>, key: string): CapturedHandler {
  const handler = handlers.get(key);
  if (handler === undefined) throw new Error(`route ${key} was not registered`);
  return handler;
}

describe('session import budget fallback', () => {
  it('warns with the model id and the fallback window when the default model cannot be resolved', async () => {
    const harness = importBudgetHarness(join(tmpdir(), 'kimi-kap-import-budget-absent'));
    const handlers = new Map<string, CapturedHandler>();
    const host = {
      get: (): void => undefined,
      post: (path: string, _options: unknown, handler: CapturedHandler): void => {
        handlers.set(`POST ${path}`, handler);
      },
    };
    registerSessionImportRoutes(
      host as unknown as Parameters<typeof registerSessionImportRoutes>[0],
      harness.core,
    );

    const sent: unknown[] = [];
    await requiredHandler(handlers, 'POST /sessions::import')(
      { id: 'req-import-1', body: { session_ids: [] } },
      { send: (payload: unknown) => sent.push(payload) },
    );

    expect(harness.catalogLookups).toEqual(['ghost-model']);
    expect(harness.warnings).toHaveLength(1);
    expect(harness.warnings[0]?.message.length).toBeGreaterThan(0);
    const payload = harness.warnings[0]?.payload as {
      error?: unknown;
      model?: string;
      contextWindow?: number;
    };
    expect(payload.model).toBe('ghost-model');
    expect(payload.contextWindow).toBe(131_072);
    expect(payload.error).toBeInstanceOf(Error);
    expect(sent).toHaveLength(1);
    expect((sent[0] as JsonEnvelope<{ imported: string[] }>).code).toBe(0);
  });
});
