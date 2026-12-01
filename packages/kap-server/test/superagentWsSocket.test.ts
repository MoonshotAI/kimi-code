import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { createConnection, createServer as createNetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  IFlagService,
  ISuperAgentService,
  type SuperAgentHealthReport,
  type SuperAgentServiceStatus,
  type SuperAgentSourceView,
  type SuperAgentStatus,
  type SuperAgentTicketView,
} from '@moonshot-ai/agent-core-v2';
import { WebSocketServer } from 'ws';

import { type RunningServer, startServer } from '../src/start';
import { selectRpcWsServer, startUnixRpcServer } from '../src/transport/stdioRpc';
import { WS_DEBUG_PATH } from '../src/transport/ws/debug/registerWsDebug';
import { WS_SUPERAGENT_PATH } from '../src/transport/ws/superagent/registerWsSuperagent';
import { WS_PATH as WS_PATH_V1 } from '../src/transport/ws/v1/registerWsV1';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { removeTempHome } from './helpers/tempHome';

const STATUS: SuperAgentServiceStatus = {
  workspaceId: 'ws-superagent-socket',
  started: true,
  paused: false,
  policyVersion: 'p-1',
  acceptMode: 'observe',
  setup: { ready: true, problems: [] },
  tickets: { open: 1, ended: 0, attention: 0, review: 0, working: 1, idle: 0 },
  evaluations: 0,
  effects: 0,
  sources: 1,
  health: { ok: true, errors: 0 },
  lastEventSeq: 0,
  updatedAt: 1_764_384_000_000,
};

const TICKETS: readonly SuperAgentTicketView[] = [
  {
    ticket: {
      id: 'ticket_socket_01',
      title: 'Read the socket contract',
      scope: 'repo',
      mandate: {
        id: 'm1',
        policyVersion: 'p-1',
        scope: 'repo',
        strength: 'explicit',
        rules: ['read'],
        actor: { source: 'inbox', id: 'alice', name: 'Alice' },
        source: 'inbox',
        basis: { via: 'addressed', addressed: 'mention' },
      },
      createdAt: 10,
      updatedAt: 20,
      subscriptions: ['inbox:1'],
      assignment: {
        id: 'a1',
        workerSessionId: 'superagent-worker-ticket_socket_01',
        state: 'running',
        startedAt: 11,
      },
    },
    stage: { stage: 'working' },
  },
];

const SOURCES: readonly SuperAgentSourceView[] = [
  { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
];

const HEALTH: SuperAgentHealthReport = { ok: true, entries: [] };

function fakeSuperAgent(): ISuperAgentService {
  return {
    status: () => STATUS,
    tickets: () => TICKETS,
    sources: () => SOURCES,
    health: () => HEALTH,
    start: async () => {},
    stop: async () => {},
  } as unknown as ISuperAgentService;
}

async function unixSocketProbeReason(): Promise<string | undefined> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-superagent-ws-probe-'));
  const path = join(dir, 'probe.sock');
  try {
    await new Promise<void>((resolve, reject) => {
      const probe = createNetServer();
      probe.once('error', reject);
      probe.listen(path, () => {
        probe.close(() => {
          resolve();
        });
      });
    });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await removeTempHome(dir);
  }
}

const unixSocketSkipReason = await unixSocketProbeReason();
if (unixSocketSkipReason !== undefined) {
  console.warn(`[superagentWsSocket] unix sockets unsupported, skipping: ${unixSocketSkipReason}`);
}

interface RpcClient {
  readonly socket: Socket;
  send(frame: Record<string, unknown>): void;
  next(timeoutMs?: number): Promise<Record<string, unknown>>;
}

function rpcClient(socketPath: string): RpcClient {
  const socket = createConnection(socketPath);
  const frames: Record<string, unknown>[] = [];
  let closed = false;
  createInterface({ input: socket, crlfDelay: Infinity }).on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    frames.push(JSON.parse(trimmed) as Record<string, unknown>);
  });
  socket.on('close', () => {
    closed = true;
  });
  return {
    socket,
    send(frame) {
      socket.write(`${JSON.stringify(frame)}\n`);
    },
    async next(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const frame = frames.shift();
        if (frame !== undefined) return frame;
        if (closed) throw new Error('the rpc stream closed before the next frame');
        if (Date.now() >= deadline) throw new Error('timed out waiting for an rpc frame');
        await sleep(5);
      }
    },
  };
}

async function nextFrame(
  client: RpcClient,
  match: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('no matching rpc frame arrived');
    const frame = await client.next(remaining);
    if (match(frame)) return frame;
  }
}

describe('selectRpcWsServer', () => {
  const wssV1 = new WebSocketServer({ noServer: true });
  const wssSuperagent = new WebSocketServer({ noServer: true });
  const wssDebug = new WebSocketServer({ noServer: true });
  const opts = { wssV1, wssSuperagent, wssDebug };

  afterAll(() => {
    wssV1.close();
    wssSuperagent.close();
    wssDebug.close();
  });

  it('selects the SuperAgent server for the pinned path and its query form', () => {
    expect(WS_SUPERAGENT_PATH).toBe('/api/v1/superagent/ws');
    expect(selectRpcWsServer(WS_SUPERAGENT_PATH, opts)).toBe(wssSuperagent);
    expect(selectRpcWsServer(`${WS_SUPERAGENT_PATH}?token=abc`, opts)).toBe(wssSuperagent);
  });

  it('keeps the v1 and debug selections', () => {
    expect(WS_PATH_V1).toBe('/api/v1/ws');
    expect(WS_DEBUG_PATH).toBe('/api/v1/debug/ws');
    expect(selectRpcWsServer(WS_PATH_V1, opts)).toBe(wssV1);
    expect(selectRpcWsServer(`${WS_PATH_V1}?last_event_seq=3`, opts)).toBe(wssV1);
    expect(selectRpcWsServer(WS_DEBUG_PATH, opts)).toBe(wssDebug);
  });

  it('rejects unknown paths instead of falling back to another server', () => {
    expect(selectRpcWsServer('/api/v1/superagent', opts)).toBeUndefined();
    expect(selectRpcWsServer(`${WS_SUPERAGENT_PATH}/extra`, opts)).toBeUndefined();
    expect(selectRpcWsServer(`${WS_DEBUG_PATH}/extra`, opts)).toBeUndefined();
    expect(selectRpcWsServer('', opts)).toBeUndefined();
  });

  it('yields nothing for the SuperAgent path when the server is not wired', () => {
    expect(selectRpcWsServer(WS_SUPERAGENT_PATH, { wssV1 })).toBeUndefined();
  });
});

describe('superagent WebSocket over the unix socket', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let socketPath = '';

  beforeAll(async () => {
    if (unixSocketSkipReason !== undefined) return;
    home = await mkdtemp(join(tmpdir(), 'kimi-superagent-ws-socket-'));
    socketPath = join(home, 'superagent.sock');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      socketPath,
      logLevel: 'silent',
    });
    server.core.accessor.get(IFlagService).setConfigOverrides({ superagent: true });
    server.core.instantiation.provide(ISuperAgentService, fakeSuperAgent());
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

  it.skipIf(unixSocketSkipReason !== undefined)(
    'streams snapshots and answers ping over ws.open',
    async () => {
      const client = rpcClient(socketPath);
      try {
        client.send({ type: 'ws.open', id: 'sa-1', path: WS_SUPERAGENT_PATH });

        const first = await client.next();
        expect(first['type']).toBe('ws.msg');
        expect(first['id']).toBe('sa-1');
        const payload = JSON.parse(first['data'] as string) as {
          type: string;
          data: {
            status: { workspace_id: string; started: boolean };
            tickets: { id: string; worker_session_id?: string }[];
            sources: { id: string; state: string; failures: number }[];
          };
        };
        expect(payload.type).toBe('superagent.snapshot');
        expect(payload.data.status).toEqual(
          expect.objectContaining({ workspace_id: 'ws-superagent-socket', started: true }),
        );
        expect(payload.data.tickets).toEqual([
          expect.objectContaining({
            id: 'ticket_socket_01',
            worker_session_id: 'superagent-worker-ticket_socket_01',
          }),
        ]);
        expect(payload.data.sources).toEqual([{ id: 'inbox', state: 'ready', failures: 0 }]);

        client.send({ type: 'ws.msg', id: 'sa-1', data: JSON.stringify({ type: 'ping' }) });
        const pong = await nextFrame(
          client,
          (frame) =>
            frame['type'] === 'ws.msg' &&
            frame['id'] === 'sa-1' &&
            (JSON.parse(frame['data'] as string) as { type?: unknown }).type === 'pong',
        );
        expect(JSON.parse(pong['data'] as string)).toEqual({ type: 'pong' });
      } finally {
        client.socket.destroy();
      }
    },
  );

  it.skipIf(unixSocketSkipReason !== undefined)(
    'answers 1008 for a path no WebSocket server owns',
    async () => {
      const client = rpcClient(socketPath);
      try {
        client.send({ type: 'ws.open', id: 'unknown-1', path: `${WS_SUPERAGENT_PATH}/extra` });
        expect(await client.next()).toEqual({
          type: 'ws.close',
          id: 'unknown-1',
          code: 1008,
          reason: 'unknown ws route',
        });
      } finally {
        client.socket.destroy();
      }
    },
  );
});
