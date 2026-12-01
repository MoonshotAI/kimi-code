import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bootstrap,
  IProjectService,
  logSeed,
  resolveConfigPath,
  resolveLoggingConfig,
} from '@moonshot-ai/agent-core-v2';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { removeTempHome } from './helpers/tempHome';
import { waitUntil } from './helpers/waitFor';

const CLIENT_IDENTITY = {
  productName: 'test-product',
  version: '0.0.0-test',
  platform: 'test_platform',
};

const REQUEST_FILE = 'request.json';
const REQUEST_TEXT = 'Fix the failing checkout test';
const REQUEST_THREAD = 'inbox:checkout';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

interface TicketWire {
  id: string;
  title: string;
  scope: string;
  stage: 'ended' | 'person' | 'working' | 'idle';
  action?: string;
  created_at: number;
  updated_at: number;
  mandate: {
    id: string;
    policy_version: string;
    scope: string;
    strength: 'explicit' | 'inferred';
    rules: string[];
    actor: { source: string; id: string; name?: string };
    source: string;
    basis: {
      via: string;
      scope?: string;
      row?: string;
      cell?: string;
      sender?: string;
      addressed?: 'mention' | 'direct';
      observation?: { mode: string };
    };
  };
  assignment?: {
    id: string;
    worker_session_id: string;
    state: 'pending' | 'running' | 'ended';
    started_at?: number;
    ended_at?: number;
  };
  latest_report?: { state: string; summary: string; question?: string; at: number };
  attention?: { id: string; question: string; since: number; status: string };
  delivery_error?: string;
  last_human_input_at?: number;
}

interface StatusWire {
  workspace_id: string;
  started: boolean;
  paused: boolean;
  policy_version: string;
  accept_mode: string;
  tickets: {
    open: number;
    ended: number;
    attention: number;
    review: number;
    working: number;
    idle: number;
  };
  evaluations: number;
  effects: number;
  sources: number;
  health: { ok: boolean; errors: number };
  last_event_seq: number;
  updated_at: number;
  last_error?: string;
}

interface HealthWire {
  ok: boolean;
  entries: Array<{ key: string; state: 'ready' | 'error'; detail: string; at: number }>;
}

interface SourceWire {
  id: string;
  kind: string;
  enabled: boolean;
  failures: number;
  last_polled_at?: number;
  last_error?: string;
  cursor?: { seen?: string[] };
}

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly workspace: string;
  readonly inboxRoot: string;
  readonly projectId: string;
}

type GetJson = <T>(path: string) => Promise<Envelope<T>>;

const servers: RunningServer[] = [];
const closing = new WeakMap<RunningServer, Promise<void>>();
const fixtures: Fixture[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await closeServer(server);
  }
  for (const fixture of fixtures.splice(0)) {
    await removeTempHome(fixture.root);
  }
}, 60_000);

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${detail}`);
  }
}

function tomlString(value: string): string {
  return `"${value.replaceAll('\\', '/').replaceAll('"', '\\"')}"`;
}

function configToml(projectId: string, inboxRoot: string): string {
  return [
    '[superagent]',
    `workspace_id = ${tomlString(projectId)}`,
    'accept_mode = "observe"',
    'allowed = ["alice"]',
    'poll_interval_ms = 100',
    'drain_interval_ms = 50',
    `inbox_dir = ${tomlString(inboxRoot)}`,
    '',
  ].join('\n');
}

async function resolveProjectId(home: string, workspace: string): Promise<string> {
  const env = { ...process.env };
  const { app } = bootstrap(
    {
      homeDir: home,
      configPath: resolveConfigPath({ homeDir: home }),
      cwd: workspace,
      env,
      clientIdentity: CLIENT_IDENTITY,
    },
    logSeed(resolveLoggingConfig({ homeDir: home, env })),
  );
  try {
    return (await app.accessor.get(IProjectService).resolveImplicit(workspace)).id;
  } finally {
    app.dispose();
    await app.instantiation.disposeAsync();
  }
}

async function prepareFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'superagent-e2e-'));
  const fixture: Fixture = {
    root,
    home: join(root, 'home'),
    workspace: join(root, 'workspace'),
    inboxRoot: join(root, 'inbox-root'),
    projectId: '',
  };
  fixtures.push(fixture);
  await mkdir(fixture.home, { recursive: true });
  await mkdir(fixture.workspace, { recursive: true });
  await mkdir(join(fixture.inboxRoot, 'inbox'), { recursive: true });
  git(fixture.workspace, ['init', '-b', 'main']);
  await writeFile(join(fixture.workspace, 'README.md'), '# superagent e2e\n', 'utf8');
  git(fixture.workspace, ['add', 'README.md']);
  git(fixture.workspace, [
    '-c',
    'user.name=SuperAgent E2E',
    '-c',
    'user.email=superagent-e2e@example.invalid',
    'commit',
    '-m',
    'init',
  ]);
  const projectId = await resolveProjectId(fixture.home, fixture.workspace);
  await writeFile(
    join(fixture.home, 'config.toml'),
    configToml(projectId, fixture.inboxRoot),
    'utf8',
  );
  return { ...fixture, projectId };
}

function serverEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('KIMI_SUPERAGENT_') || key.startsWith('KIMI_CODE_EXPERIMENTAL')) continue;
    env[key] = value;
  }
  env['KIMI_CODE_EXPERIMENTAL_SUPERAGENT'] = '1';
  return env;
}

async function startE2EServer(home: string): Promise<RunningServer> {
  const server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
    env: serverEnv(),
  });
  servers.push(server);
  return server;
}

async function closeServer(server: RunningServer): Promise<void> {
  const index = servers.indexOf(server);
  if (index >= 0) servers.splice(index, 1);
  let pending = closing.get(server);
  if (pending === undefined) {
    pending = server.close();
    closing.set(server, pending);
  }
  await pending;
}

async function apiClient(server: RunningServer, home: string): Promise<GetJson> {
  const token = (await readFile(join(home, 'server.token'), 'utf8')).trim();
  const base = `http://127.0.0.1:${String(server.port)}`;
  return async function get<T>(path: string): Promise<Envelope<T>> {
    const response = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Envelope<T>;
  };
}

async function dropRequest(fixture: Fixture): Promise<void> {
  const payload = {
    actor: { id: 'alice', name: 'Alice' },
    text: REQUEST_TEXT,
    threadKey: REQUEST_THREAD,
  };
  await writeFile(
    join(fixture.inboxRoot, 'inbox', REQUEST_FILE),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
}

async function listTickets(get: GetJson): Promise<TicketWire[]> {
  const envelope = await get<{ tickets: TicketWire[] }>('/api/v1/superagent/tickets');
  expect(envelope.code).toBe(0);
  return envelope.data.tickets;
}

async function waitForExplicitTicket(get: GetJson): Promise<TicketWire> {
  const ticket = await waitUntil(async () => (await listTickets(get))[0], {
    timeout: 30_000,
    interval: 100,
    until: (candidate) => candidate !== undefined && candidate.mandate.strength === 'explicit',
  });
  if (ticket === undefined) {
    throw new Error('the superagent runtime did not return the accepted ticket');
  }
  return ticket;
}

function waitForStarted(get: GetJson): Promise<StatusWire> {
  return waitUntil(async () => (await get<StatusWire>('/api/v1/superagent/status')).data, {
    timeout: 30_000,
    interval: 100,
    until: (status) => status.started,
  });
}

async function inboxSeen(get: GetJson): Promise<string[] | undefined> {
  const envelope = await get<{ sources: SourceWire[] }>('/api/v1/superagent/sources');
  return envelope.data.sources.find((source) => source.id === 'inbox')?.cursor?.seen;
}

async function waitForInboxDrained(fixture: Fixture): Promise<void> {
  await waitUntil(async () => (await readdir(join(fixture.inboxRoot, 'inbox'))).length, {
    timeout: 20_000,
    interval: 50,
    until: (pending) => pending === 0,
  });
}

function loopbackListenerError(): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      resolve(`${error.code ?? 'listener error'}: ${error.message}`);
    });
    probe.listen(0, '127.0.0.1', () => {
      probe.close(() => {
        resolve(undefined);
      });
    });
  });
}

const listenerError = await loopbackListenerError();
const suiteTitle =
  listenerError === undefined
    ? 'superagent host E2E'
    : `superagent host E2E (skipped: no 127.0.0.1 listener on this platform: ${listenerError})`;

describe.skipIf(listenerError !== undefined)(suiteTitle, () => {
  it('turns a local inbox request into an explicit ticket over the real server', async () => {
    const fixture = await prepareFixture();
    const server = await startE2EServer(fixture.home);
    try {
      const get = await apiClient(server, fixture.home);

      expect(await listTickets(get)).toHaveLength(0);

      await dropRequest(fixture);
      const ticket = await waitForExplicitTicket(get);

      expect(ticket.title).toBe(REQUEST_TEXT);
      expect(ticket.scope).toBe(REQUEST_THREAD);
      expect(ticket.mandate.source).toBe('inbox');
      expect(ticket.mandate.actor).toEqual({ source: 'inbox', id: 'alice', name: 'Alice' });
      expect(ticket.mandate.basis.via).toBe('addressed');
      expect(ticket.mandate.basis.addressed).toBe('direct');
      expect(ticket.mandate.policy_version.startsWith('config@')).toBe(true);
      expect(ticket.assignment).toBeDefined();
      expect(ticket.stage === 'working' || ticket.stage === 'idle').toBe(true);

      await waitForInboxDrained(fixture);
      expect(await readdir(join(fixture.inboxRoot, 'processed'))).toContain(REQUEST_FILE);
      expect(await inboxSeen(get)).toContain(`inbox:${REQUEST_FILE}`);

      const status = await waitForStarted(get);
      expect(status.workspace_id).toBe(fixture.projectId);
      expect(status.accept_mode).toBe('observe');
      expect(status.tickets.open).toBe(1);

      const settled = await waitUntil(
        async () => {
          const current = (await listTickets(get))[0];
          const health = await get<HealthWire>('/api/v1/superagent/health');
          return { current, health: health.data };
        },
        {
          timeout: 60_000,
          interval: 100,
          until: ({ current, health }) =>
            (current?.assignment?.worker_session_id ?? '').length > 0 ||
            current?.attention !== undefined ||
            current?.delivery_error !== undefined ||
            health.entries.some((entry) => entry.state === 'error'),
        },
      );
      const workerSession = settled.current?.assignment?.worker_session_id ?? '';
      const failureEntries = settled.health.entries.filter((entry) => entry.state === 'error');
      if (workerSession.length > 0) {
        expect(workerSession.startsWith('superagent-worker-')).toBe(true);
        expect(settled.current?.stage === 'working' || settled.current?.stage === 'idle').toBe(
          true,
        );
      } else {
        const visibleFailure =
          settled.current?.attention?.question ??
          settled.current?.delivery_error ??
          failureEntries.map((entry) => entry.detail).join('; ');
        expect(visibleFailure.length).toBeGreaterThan(0);
      }

      const after = await waitForStarted(get);
      expect(after.started).toBe(true);
      expect(after.tickets.open).toBe(1);
    } finally {
      await closeServer(server);
    }
  }, 180_000);

  it('keeps the seen inbox trigger across a real server restart', async () => {
    const fixture = await prepareFixture();
    const first = await startE2EServer(fixture.home);
    let ticket: TicketWire;
    try {
      const get = await apiClient(first, fixture.home);
      await dropRequest(fixture);
      ticket = await waitForExplicitTicket(get);
      expect(ticket.assignment?.id.length).toBeGreaterThan(0);
      expect(typeof ticket.last_human_input_at).toBe('number');
      await waitForInboxDrained(fixture);
      expect(await inboxSeen(get)).toContain(`inbox:${REQUEST_FILE}`);
    } finally {
      await closeServer(first);
    }

    const second = await startE2EServer(fixture.home);
    try {
      const get = await apiClient(second, fixture.home);
      await waitForStarted(get);
      expect(await inboxSeen(get)).toContain(`inbox:${REQUEST_FILE}`);

      await dropRequest(fixture);
      await waitForInboxDrained(fixture);

      const tickets = await listTickets(get);
      expect(tickets).toHaveLength(1);
      expect(tickets[0]?.id).toBe(ticket.id);
      expect(tickets[0]?.assignment?.id).toBe(ticket.assignment?.id);
      expect(tickets[0]?.last_human_input_at).toBe(ticket.last_human_input_at);

      const status = await waitForStarted(get);
      expect(status.tickets.open).toBe(1);
      expect(status.evaluations).toBe(0);
    } finally {
      await closeServer(second);
    }
  }, 180_000);
});
