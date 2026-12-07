import { existsSync, mkdtempSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  closeSessionById,
  ISessionIndex,
  IProjectInstanceManager,
} from '@moonshot-ai/agent-core-v2';
import { fakeMcpServer, slashPathOf, until } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders } from './helpers/auth';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const require = createRequire(import.meta.url);
const environmentCwd = process.platform === 'win32' ? tmpdir() : '/tmp';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

interface EnvironmentBindingWire {
  workspace_id: string;
  environment_id: string;
  environment_cwd?: string;
  cwd?: string;
}

interface EnvironmentEntryWire {
  environment_id: string;
  type: 'local' | 'ssh' | 'docker' | 'command';
  status: string;
  connect_error?: string;
}

interface EnvironmentsWire {
  environments: EnvironmentEntryWire[];
}

interface SessionWire {
  id: string;
  workspace_id: string;
  workspace_root?: string;
  environment_id: string;
  environment_cwd?: string;
}

function resolveTsxCli(): string {
  const packageJson = require.resolve('tsx/package.json');
  return join(dirname(packageJson), 'dist', 'cli.mjs');
}

function resolveExecServerFixture(): string {
  const packageJson = require.resolve('@moonshot-ai/agent-core-v2/package.json');
  return join(dirname(packageJson), 'test', 'remote', 'fixtures', 'exec-server-child.ts');
}


function configToml(): string {
  const node = process.execPath;
  const tsx = resolveTsxCli();
  const fixture = resolveExecServerFixture();
  return [
    '[environments.loop]',
    `command = ${JSON.stringify(node)}`,
    `args = ${JSON.stringify([tsx, fixture])}`,
    'env = { EXEC_SERVER_VERSION = "9.9.9-test" }',
    `defaultCwd = ${JSON.stringify(environmentCwd)}`,
    '',
  ].join('\n');
}

describe('server-v2 /api/v1 environment routes', () => {
  describe('with a loopback command environment', () => {
    let server: RunningServer | undefined;
    let home: string | undefined;
    let base: string;

    beforeAll(async () => {
      home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-environment-on-'));
      await writeFile(join(home, 'config.toml'), configToml(), 'utf-8');
      vi.stubEnv('KIMI_CODE_WATCH', '1');
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
      });
      base = `http://127.0.0.1:${server.port}`;
    });

    beforeEach(() => {
      vi.stubEnv('KIMI_CODE_WATCH', '1');
    });

    afterAll(async () => {
      if (server !== undefined) {
        await server.close();
        server = undefined;
      }
      if (home !== undefined) {
        await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        home = undefined;
      }
    });

    async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: Envelope<T> }> {
      const hasBody = body !== undefined;
      const res = await fetch(`${base}${path}`, {
        method,
        headers: authHeaders(server as RunningServer, hasBody ? { 'content-type': 'application/json' } : {}),
        body: hasBody ? JSON.stringify(body) : undefined,
      } as never);
      return { status: res.status, body: (await res.json()) as Envelope<T> };
    }

    async function createSession(): Promise<string> {
      const created = await call<SessionWire>('POST', '/api/v1/sessions', { metadata: { cwd: home as string } });
      expect(created.body.code).toBe(0);
      return created.body.data.id;
    }

    it('serves the local binding surface by default', async () => {
      const id = await createSession();

      const binding = await call<EnvironmentBindingWire>('GET', `/api/v1/sessions/${id}/environment`);
      expect(binding.body.code).toBe(0);
      expect(binding.body.data.environment_id).toBe('local');
      expect(binding.body.data.environment_cwd).toBeUndefined();
      expect(binding.body.data.cwd).toBeUndefined();

      const summary = await server!.core.accessor.get(ISessionIndex).get(id);
      await closeSessionById(server!.core.accessor, id);
      const wirePath = join(home as string, 'sessions', summary!.workspaceId, id, 'agents', 'main', 'wire.jsonl');
      const sourceWire = await readFile(wirePath, 'utf-8');
      expect(sourceWire).toContain('"min_protocol_version":"1.5"');
      await writeFile(
        wirePath,
        sourceWire
          .replace('"protocol_version":"1.5"', '"protocol_version":"9.9"')
          .replace('"min_protocol_version":"1.5"', '"min_protocol_version":"9.9"'),
        'utf-8',
      );
      const incompatible = await call<null>('GET', `/api/v1/sessions/${id}/environment`);
      expect(incompatible.body.code).toBe(40930);
      expect(incompatible.body.msg).toContain('Upgrade Kimi Code');
      const incompatibleList = await call<null>('GET', `/api/v1/sessions/${id}/environments`);
      expect(incompatibleList.body.code).toBe(40930);
      expect(incompatibleList.body.msg).toContain('Upgrade Kimi Code');
    });

    it('creates a session bound to a declared environment via POST /sessions', async () => {
      const created = await call<SessionWire>('POST', '/api/v1/sessions', {
        metadata: { cwd: home as string },
        environment_id: 'loop',
      });
      expect(created.body.code).toBe(0);
      expect(created.body.data).toMatchObject({
        workspace_root: slashPathOf(home!),
        environment_id: 'loop',
        environment_cwd: environmentCwd,
      });
      const id = created.body.data.id;

      const binding = await call<EnvironmentBindingWire>('GET', `/api/v1/sessions/${id}/environment`);
      expect(binding.body.code).toBe(0);
      expect(binding.body.data).toMatchObject({ environment_id: 'loop', environment_cwd: environmentCwd, cwd: environmentCwd });

      const withCwd = await call<SessionWire>('POST', '/api/v1/sessions', {
        metadata: { cwd: home as string },
        environment_id: 'loop',
        environment_cwd: environmentCwd,
      });
      expect(withCwd.body.code).toBe(0);
      const withCwdBinding = await call<EnvironmentBindingWire>(
        'GET',
        `/api/v1/sessions/${withCwd.body.data.id}/environment`,
      );
      expect(withCwdBinding.body.data).toMatchObject({ environment_id: 'loop', cwd: environmentCwd });
    }, 90_000);

    it('rejects session creation with an undeclared environment or a lone environment_cwd', async () => {
      const ghost = await call<null>('POST', '/api/v1/sessions', {
        metadata: { cwd: home as string },
        environment_id: 'ghost',
      });
      expect(ghost.body.code).toBe(40001);
      expect(ghost.body.msg).toContain('ghost');

      const cwdOnly = await call<null>('POST', '/api/v1/sessions', {
        metadata: { cwd: home as string },
        environment_cwd: '/tmp',
      });
      expect(cwdOnly.body.code).toBe(40001);
      expect(cwdOnly.body.msg).toContain('environment_cwd');
    });
  });
});

const gateDir = mkdtempSync(join(tmpdir(), 'kimi-environment-gate-'));
const environmentLaunched = join(gateDir, 'launched');
const environmentReleased = join(gateDir, 'released');
const holdEnvironmentUntilReleased = `data:text/javascript,${encodeURIComponent(`
  import { existsSync, watch, writeFileSync } from 'node:fs';
  writeFileSync(${JSON.stringify(environmentLaunched)}, '');
  await new Promise((resolve) => {
    const watcher = watch(${JSON.stringify(gateDir)}, check);
    function check() {
      if (!existsSync(${JSON.stringify(environmentReleased)})) return;
      watcher.close();
      resolve();
    }
    check();
  });
`)}`;

afterAll(async () => {
  await rm(gateDir, { recursive: true, force: true });
});

const kapTest = base.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: PRODUCT_DEFAULT_READ_MODEL,
  config: {
    extra: {
      environments: {
        slow: {
          command: process.execPath,
          args: ['--import', holdEnvironmentUntilReleased, resolveTsxCli(), resolveExecServerFixture()],
          env: { EXEC_SERVER_VERSION: '9.9.9-test' },
        },
      },
    },
  },
}));

kapTest('offers the MCP tools of the project in the first request of a session whose environment connects slower than the servers start', { timeout: 60_000 }, async ({ kap, model }) => {
  await writeFile(join(kap.home.dataDir, 'mcp.json'), JSON.stringify({
    mcpServers: { slow: fakeMcpServer('slow', { tools: [{ name: 'echo', description: 'Echoes input text', inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] }, reply: { text: { argument: 'text' } } }], startDelayMs: 300 }) },
  }));
  model.script(say('done'));
  const creating = kap.rest.post<SessionWire>('/api/v1/sessions', {
    cwd: kap.home.workspace,
    environment_id: 'slow',
    environment_cwd: kap.home.workspace,
  });
  await until('the slow environment to launch', () => existsSync(environmentLaunched));
  await writeFile(environmentReleased, '');
  const session = await creating;
  await kap.prompt(session.id, 'hi');
  await kap.waitIdle(session.id);

  expect(model.requests()[0]!.tools).toContain('mcp__slow__echo');
});
