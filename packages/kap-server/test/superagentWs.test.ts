import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  IFlagService,
  ISuperAgentService,
  type SuperAgentHealthReport,
  type SuperAgentServiceStatus,
  type SuperAgentSourceView,
  type SuperAgentTicketView,
} from '@moonshot-ai/agent-core-v2';
import { WebSocket, type RawData } from 'ws';

import {
  superAgentSnapshotPayload,
  SUPERAGENT_SNAPSHOT_INTERVAL_MS,
  SUPERAGENT_SNAPSHOT_TICKET_LIMIT,
} from '../src/routes/superagent';
import { type RunningServer, startServer } from '../src/start';
import { ConnectionRegistry } from '../src/transport/ws/connectionRegistry';
import {
  formatSuperAgentAttentionFrame,
  formatSuperAgentSnapshotFrame,
  formatSuperAgentUnavailableFrame,
  registerWsSuperagent,
  SUPERAGENT_WS_HEARTBEAT_INTERVAL_MS,
  SUPERAGENT_WS_IDLE_TIMEOUT_MS,
  WS_SUPERAGENT_PATH,
} from '../src/transport/ws/superagent/registerWsSuperagent';
import { fixedTokenAuth } from './helpers/fixedAuth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { sharedServer } from './helpers/sharedServer';
import { removeTempHome } from './helpers/tempHome';

const TOKEN = 'superagent-ws-token';

const TRANSPORT_SNAPSHOT_INTERVAL_MS = 100;

const STATUS: SuperAgentServiceStatus = {
  workspaceId: 'ws-superagent',
  started: true,
  paused: false,
  policyVersion: 'p-1',
  acceptMode: 'observe',
  setup: { ready: true, problems: [] },
  tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
  evaluations: 3,
  effects: 2,
  sources: 1,
  health: { ok: true, errors: 0 },
  lastEventSeq: 7,
  updatedAt: 1_764_384_000_000,
};

const TICKETS: readonly SuperAgentTicketView[] = [
  {
    ticket: {
      id: 'ticket_01',
      title: 'Fix the flaky checkout test',
      scope: 'repo',
      mandate: {
        id: 'm1',
        policyVersion: 'p-1',
        scope: 'repo',
        strength: 'explicit',
        rules: ['fix'],
        actor: { source: 'github', id: 'alice', name: 'Alice' },
        source: 'github',
        basis: { via: 'addressed', addressed: 'mention' },
      },
      createdAt: 10,
      updatedAt: 20,
      subscriptions: ['gh:owner/repo#1'],
      assignment: {
        id: 'a1',
        workerSessionId: 'superagent-worker-ticket_01',
        state: 'running',
        startedAt: 11,
      },
      attention: { id: 'at1', question: 'Which major version?', since: 12, status: 'pending' },
    },
    stage: { stage: 'person', action: 'answer' },
  },
];

const SOURCES: readonly SuperAgentSourceView[] = [
  { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
  { id: 'github', kind: 'github', enabled: true, failures: 3, lastError: 'rate limited' },
];

const HEALTH: SuperAgentHealthReport = { ok: true, entries: [] };

function snapshotReader(
  overrides: {
    readonly status?: SuperAgentServiceStatus;
    readonly tickets?: readonly SuperAgentTicketView[];
    readonly sources?: readonly SuperAgentSourceView[];
    readonly health?: SuperAgentHealthReport;
  } = {},
) {
  const status = overrides.status ?? STATUS;
  return {
    status: () => status,
    tickets: () => overrides.tickets ?? TICKETS,
    sources: () => overrides.sources ?? SOURCES,
    health: () => overrides.health ?? HEALTH,
  };
}

function fakeSuperAgent(): ISuperAgentService {
  return {
    ...snapshotReader(),
    start: async () => {},
    stop: async () => {},
  } as unknown as ISuperAgentService;
}

function rawToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function parseFrame(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

interface FrameChannel {
  next(timeoutMs?: number): Promise<unknown>;
}

interface Waiter {
  readonly resolve: (frame: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function frameChannel(socket: WebSocket): FrameChannel {
  const queue: string[] = [];
  const waiters: Waiter[] = [];

  socket.on('message', (data: RawData) => {
    const text = rawToString(data);
    const waiter = waiters.shift();
    if (waiter === undefined) {
      queue.push(text);
      return;
    }
    clearTimeout(waiter.timer);
    waiter.resolve(parseFrame(text));
  });
  socket.on('close', () => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('the socket closed before the next frame'));
    }
  });

  return {
    next(timeoutMs = 3000) {
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(parseFrame(queued));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error('timed out waiting for a WebSocket frame'));
        }, timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
  };
}

interface OpenOptions {
  readonly protocols?: string[];
  readonly headers?: Record<string, string>;
}

interface OpenedSocket {
  readonly socket: WebSocket;
  readonly frames: FrameChannel;
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
}

function openSocket(url: string, opts: OpenOptions = {}): Promise<OpenedSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, opts.protocols, { headers: opts.headers });
    const frames = frameChannel(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolveClosed) => {
      socket.on('close', (code, reason) => {
        resolveClosed({ code, reason: reason.toString() });
      });
    });
    socket.once('open', () => {
      resolve({ socket, frames, closed });
    });
    socket.once('error', reject);
  });
}

function expectRejected(url: string, opts: OpenOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, opts.protocols, { headers: opts.headers });
    const done = (error?: Error): void => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on('error', () => {});
      try {
        socket.terminate();
      } catch {}
      if (error !== undefined) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      done(new Error('the upgrade was not rejected in time'));
    }, 3000);
    socket.once('open', () => {
      done(new Error('the upgrade unexpectedly opened'));
    });
    socket.once('error', () => {
      done();
    });
    socket.once('close', () => {
      done();
    });
  });
}

function frameType(frame: unknown): string | undefined {
  if (typeof frame !== 'object' || frame === null) return undefined;
  const type = (frame as { type?: unknown }).type;
  return typeof type === 'string' ? type : undefined;
}

async function waitForFrame(frames: FrameChannel, type: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`no ${type} frame arrived`);
    const frame = await frames.next(remaining);
    if (frameType(frame) === type && typeof frame === 'object' && frame !== null) {
      return frame as Record<string, unknown>;
    }
  }
}

interface SnapshotData {
  readonly generated_at: number;
  readonly status: { readonly workspace_id: string; readonly started: boolean };
  readonly policy: { readonly version: string; readonly accept_mode: string };
  readonly tickets: readonly { readonly id: string; readonly attention_question?: string }[];
  readonly sources: readonly { readonly id: string; readonly state: string }[];
}

async function waitForSnapshot(frames: FrameChannel): Promise<SnapshotData> {
  const frame = await waitForFrame(frames, 'superagent.snapshot');
  return frame['data'] as SnapshotData;
}

function websocketUrl(base: string, path: string): string {
  return `${base.replace(/^http/, 'ws')}${path}`;
}

describe('superagent WebSocket transport unit', () => {
  it('pins the path, heartbeat timings, and frame formats', () => {
    expect(WS_SUPERAGENT_PATH).toBe('/api/v1/superagent/ws');
    expect(SUPERAGENT_WS_HEARTBEAT_INTERVAL_MS).toBe(10_000);
    expect(SUPERAGENT_WS_IDLE_TIMEOUT_MS).toBe(20_000);
    expect(SUPERAGENT_SNAPSHOT_INTERVAL_MS).toBe(1_000);

    const payload = superAgentSnapshotPayload(snapshotReader(), 1_764_384_000_000);
    expect(JSON.parse(formatSuperAgentSnapshotFrame(payload))).toEqual({
      type: 'superagent.snapshot',
      data: payload,
    });
    expect(JSON.parse(formatSuperAgentUnavailableFrame())).toEqual({
      type: 'superagent.unavailable',
      code: 40423,
    });
  });

  it('pins the attention frame format and carries the attention id in the snapshot', () => {
    const payload = superAgentSnapshotPayload(snapshotReader(), 1_764_384_000_000);
    expect(payload.tickets[0]?.attention_id).toBe('at1');
    expect(
      JSON.parse(
        formatSuperAgentAttentionFrame({
          attention_id: 'at1',
          ticket_id: 'ticket_01',
          title: 'Fix the flaky checkout test',
          question: 'Which major version?',
        }),
      ),
    ).toEqual({
      type: 'superagent.attention',
      data: {
        attention_id: 'at1',
        ticket_id: 'ticket_01',
        title: 'Fix the flaky checkout test',
        question: 'Which major version?',
      },
    });
  });

  it('keeps the snapshot payload bounded to open tickets', () => {
    const tickets: SuperAgentTicketView[] = Array.from(
      { length: SUPERAGENT_SNAPSHOT_TICKET_LIMIT + 5 },
      (_, index) => ({
        ticket: { ...TICKETS[0]!.ticket, id: `open-${String(index)}`, updatedAt: index },
        stage: { stage: 'working' },
      }),
    );
    const ended: SuperAgentTicketView = {
      ticket: { ...TICKETS[0]!.ticket, id: 'ended-1' },
      stage: { stage: 'ended' },
    };

    const payload = superAgentSnapshotPayload(snapshotReader({ tickets: [ended, ...tickets] }), 1);

    expect(payload.tickets).toHaveLength(SUPERAGENT_SNAPSHOT_TICKET_LIMIT);
    expect(payload.tickets.some((ticket) => ticket.id === 'ended-1')).toBe(false);
    expect(JSON.parse(formatSuperAgentSnapshotFrame(payload)).data.tickets).toHaveLength(
      SUPERAGENT_SNAPSHOT_TICKET_LIMIT,
    );
  });
});

describe('superagent WebSocket transport', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base = '';
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-superagent-ws-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: fixedTokenAuth(TOKEN),
      superagentWs: { intervalMs: TRANSPORT_SNAPSHOT_INTERVAL_MS },
    });
    server.core.accessor.get(IFlagService).setConfigOverrides({ superagent: true });
    server.core.instantiation.provide(ISuperAgentService, fakeSuperAgent());
    base = `ws://127.0.0.1:${server.port}`;
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) {
      try {
        socket.close();
      } catch {}
    }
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

  const url = (): string => `${base}${WS_SUPERAGENT_PATH}`;

  it('rejects a connection without a token', async () => {
    await expectRejected(url());
  });

  it('rejects a connection with an invalid token', async () => {
    await expectRejected(url(), { protocols: ['kimi-code.bearer.wrong-token'] });
  });

  it('destroys an upgrade on a path that is not the superagent WebSocket', async () => {
    await expectRejected(`${base}/api/v1/superagent`);
    await expectRejected(`${base}${WS_SUPERAGENT_PATH}/extra`);
  });

  it('sends the first snapshot to a valid bearer subprotocol', async () => {
    const opened = await openSocket(url(), { protocols: [`kimi-code.bearer.${TOKEN}`] });
    sockets.push(opened.socket);

    const data = await waitForSnapshot(opened.frames);
    expect(data.status).toMatchObject({ workspace_id: 'ws-superagent', started: true });
    expect(data.policy).toEqual({ version: 'p-1', accept_mode: 'observe' });
    expect(data.tickets.map((ticket) => ticket.id)).toEqual(['ticket_01']);
    expect(data.tickets[0]?.attention_question).toBe('Which major version?');
    expect(data.sources.map((source) => source.id)).toEqual(['inbox', 'github']);
    expect(opened.socket.protocol).toBe(`kimi-code.bearer.${TOKEN}`);
  });

  it('sends the first snapshot to a valid Authorization header', async () => {
    const opened = await openSocket(url(), { headers: { Authorization: `Bearer ${TOKEN}` } });
    sockets.push(opened.socket);

    const data = await waitForSnapshot(opened.frames);
    expect(data.status.workspace_id).toBe('ws-superagent');
  });

  it('sends a fresh snapshot every interval', async () => {
    const opened = await openSocket(url(), { protocols: [`kimi-code.bearer.${TOKEN}`] });
    sockets.push(opened.socket);

    const first = await waitForSnapshot(opened.frames);
    const second = await waitForSnapshot(opened.frames);
    expect(second.generated_at).toBeGreaterThanOrEqual(first.generated_at);
    expect(second.generated_at - first.generated_at).toBeGreaterThanOrEqual(
      TRANSPORT_SNAPSHOT_INTERVAL_MS,
    );
  });

  it('answers a ping frame and ignores unknown frames', async () => {
    const opened = await openSocket(url(), { protocols: [`kimi-code.bearer.${TOKEN}`] });
    sockets.push(opened.socket);

    await waitForFrame(opened.frames, 'superagent.snapshot');
    opened.socket.send(JSON.stringify({ type: 'subscribe', request_id: 'ignored' }));
    opened.socket.send(JSON.stringify({ type: 'ping' }));

    const pong = await waitForFrame(opened.frames, 'pong');
    expect(pong).toEqual({ type: 'pong' });
    expect(opened.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('reports superagent.unavailable and closes when the experiment is off', async () => {
    const opened = await openSocket(websocketUrl(sharedServer().base, WS_SUPERAGENT_PATH), {
      protocols: [`kimi-code.bearer.${sharedServer().token}`],
    });
    sockets.push(opened.socket);

    const frame = await waitForFrame(opened.frames, 'superagent.unavailable');
    expect(frame).toEqual({ type: 'superagent.unavailable', code: 40423 });
    const closed = await opened.closed;
    expect(closed.code).toBe(1011);
  });

  it('terminates a connection that stays silent past the idle timeout', async () => {
    const running = server;
    if (running === undefined) throw new Error('the server did not start');
    const wss = registerWsSuperagent(running.core, {
      intervalMs: 10_000,
      heartbeatIntervalMs: 25,
      idleTimeoutMs: 50,
      resolveService: () => snapshotReader(),
    });
    const httpServer = createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
    let port = 0;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => {
        const address = httpServer.address();
        if (typeof address === 'object' && address !== null) port = address.port;
        resolve();
      });
    });
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: false });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => {
          resolve();
        });
        socket.once('error', reject);
      });
      const code = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('the server did not terminate the silent connection'));
        }, 3000);
        timer.unref?.();
        socket.once('close', (value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
      expect(code).toBe(1006);
    } finally {
      socket.terminate();
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
    }
  });

  it('emits one attention frame per newly pending attention and re-baselines on reconnect', async () => {
    const running = server;
    if (running === undefined) throw new Error('the server did not start');
    let tickets: readonly SuperAgentTicketView[] = [];
    const reader = {
      status: () => STATUS,
      tickets: () => tickets,
      sources: () => SOURCES,
      health: () => HEALTH,
    };
    const wss = registerWsSuperagent(running.core, {
      intervalMs: 25,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 10_000,
      resolveService: () => reader,
    });
    const httpServer = createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
    let port = 0;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => {
        const address = httpServer.address();
        if (typeof address === 'object' && address !== null) port = address.port;
        resolve();
      });
    });

    const pending: SuperAgentTicketView = {
      ticket: {
        ...TICKETS[0]!.ticket,
        attention: { id: 'at-new', question: 'Which major version?', since: 12, status: 'pending' },
      },
      stage: { stage: 'person', action: 'answer' },
    };

    const collectTypes = async (frames: FrameChannel, ms: number): Promise<string[]> => {
      const types: string[] = [];
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        try {
          types.push(frameType(await frames.next(100)) ?? 'unknown');
        } catch {
          break;
        }
      }
      return types;
    };

    try {
      const first = await openSocket(`ws://127.0.0.1:${port}`);
      sockets.push(first.socket);
      await waitForSnapshot(first.frames);
      tickets = [pending];

      const frame = await waitForFrame(first.frames, 'superagent.attention');
      expect(frame['data']).toEqual({
        attention_id: 'at-new',
        ticket_id: 'ticket_01',
        title: 'Fix the flaky checkout test',
        question: 'Which major version?',
      });
      expect(await collectTypes(first.frames, 200)).not.toContain('superagent.attention');

      first.socket.close();
      const second = await openSocket(`ws://127.0.0.1:${port}`);
      sockets.push(second.socket);
      await waitForSnapshot(second.frames);
      expect(await collectTypes(second.frames, 200)).not.toContain('superagent.attention');
    } finally {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
    }
  });
});

describe('superagent WebSocket backpressure, attention pruning and registry', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-superagent-ws-pressure-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: fixedTokenAuth(TOKEN),
    });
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

  async function startStandalone(
    options: Parameters<typeof registerWsSuperagent>[1],
  ): Promise<{ port: number; close: () => Promise<void> }> {
    const running = server;
    if (running === undefined) throw new Error('the server did not start');
    const wss = registerWsSuperagent(running.core, options);
    const httpServer = createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
    let port = 0;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => {
        const address = httpServer.address();
        if (typeof address === 'object' && address !== null) port = address.port;
        resolve();
      });
    });
    return {
      port,
      close: async () => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        await new Promise<void>((resolve) => {
          httpServer.close(() => {
            resolve();
          });
        });
      },
    };
  }

  const collectTypes = async (frames: FrameChannel, ms: number): Promise<string[]> => {
    const types: string[] = [];
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      try {
        types.push(frameType(await frames.next(100)) ?? 'unknown');
      } catch {
        break;
      }
    }
    return types;
  };

  it('terminates a client that never drains instead of buffering without bound', async () => {
    const standalone = await startStandalone({
      intervalMs: 20,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 10_000,
      maxBufferedBytes: 0,
      resolveService: () => snapshotReader(),
    });
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${standalone.port}`);
      const code = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('the server did not terminate the slow client'));
        }, 3000);
        socket.on('error', () => {});
        socket.on('close', (value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
      expect(code).toBe(1006);
    } finally {
      await standalone.close();
    }
  });

  it('defers frames for a client above the high-water mark', async () => {
    const standalone = await startStandalone({
      intervalMs: 20,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 10_000,
      deferBufferedBytes: 0,
      maxBufferedBytes: 1024 * 1024,
      resolveService: () => snapshotReader(),
    });
    try {
      const opened = await openSocket(`ws://127.0.0.1:${standalone.port}`);
      expect(await collectTypes(opened.frames, 250)).toEqual([]);
      expect(opened.socket.readyState).toBe(WebSocket.OPEN);
      opened.socket.close();
    } finally {
      await standalone.close();
    }
  });

  it('re-emits an attention that becomes pending again after it left the snapshot', async () => {
    let tickets: readonly SuperAgentTicketView[] = [];
    const reader = {
      status: () => STATUS,
      tickets: () => tickets,
      sources: () => SOURCES,
      health: () => HEALTH,
    };
    const standalone = await startStandalone({
      intervalMs: 25,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 10_000,
      resolveService: () => reader,
    });
    const pending: SuperAgentTicketView = {
      ticket: {
        ...TICKETS[0]!.ticket,
        attention: { id: 'at-new', question: 'Which major version?', since: 12, status: 'pending' },
      },
      stage: { stage: 'person', action: 'answer' },
    };
    try {
      const opened = await openSocket(`ws://127.0.0.1:${standalone.port}`);
      await waitForSnapshot(opened.frames);

      tickets = [pending];
      const first = await waitForFrame(opened.frames, 'superagent.attention');
      expect(first['data']).toMatchObject({ attention_id: 'at-new' });

      tickets = [];
      await waitForSnapshot(opened.frames);

      tickets = [pending];
      const second = await waitForFrame(opened.frames, 'superagent.attention');
      expect(second['data']).toMatchObject({ attention_id: 'at-new' });
      opened.socket.close();
    } finally {
      await standalone.close();
    }
  });

  it('counts a superagent connection in the registry until it closes', async () => {
    const registry = new ConnectionRegistry();
    const standalone = await startStandalone({
      intervalMs: 10_000,
      heartbeatIntervalMs: 10_000,
      idleTimeoutMs: 10_000,
      registry,
      resolveService: () => snapshotReader(),
    });
    try {
      expect(registry.size()).toBe(0);
      const opened = await openSocket(`ws://127.0.0.1:${standalone.port}`);
      expect(registry.size()).toBe(1);
      expect([...registry.values()][0]?.id.startsWith('superagent-')).toBe(true);

      opened.socket.close();
      await opened.closed;
      const deadline = Date.now() + 2000;
      while (registry.size() > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(registry.size()).toBe(0);
    } finally {
      await standalone.close();
    }
  });
});
