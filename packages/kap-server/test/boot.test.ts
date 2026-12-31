import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import {
  createDecorator,
  IBootstrapService,
  IFileSystemStorageService,
  IHostRequestHeaders,
  ILogService,
  ISessionManager,
  InMemoryStorageService,
  IOAuthToolkit,
  ITelemetryService,
  noopTelemetryService,
  Scope,
  SyncDescriptor,
} from '@moonshot-ai/agent-core-v2';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';

import { listLiveServerInstances } from '../src/instanceRegistry';
import {
  listenWithPortRetry,
  type RunningServer,
  startServer,
} from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authedFetch } from './helpers/auth';

describe('server-v2 boot', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  const clients: Socket[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.destroy();
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
    vi.restoreAllMocks();
  });

  it('records a local engine sample with silent HTTP logging and stops sampling at close', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-memory-'));
    vi.stubEnv('KIMI_LOG_LEVEL', 'info');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, port: 0, homeDir: home, logLevel: 'silent' });
      const log = server.core.accessor.get(ILogService);
      const info = vi.spyOn(log, 'info');
      const sessions = server.core.accessor.get(ISessionManager);
      const first = await sessions.create({ workDir: home, ensureMainAgent: true });
      const second = await sessions.create({ workDir: home, ensureMainAgent: true });
      const samples = () => info.mock.calls.filter(([message]) => message === 'engine.memory');
      const sessionInfo = vi.spyOn(first.accessor.get(ILogService), 'info');
      vi.advanceTimersByTime(300_000);
      expect(samples().at(-1)?.[1]).toMatchObject({ sessions: 2, active_scopes: 2, subagent_scopes: 0, wire_bytes: expect.any(Number) });
      expect(sessionInfo.mock.calls.filter(([message]) => message === 'engine.memory.session')).toEqual([[
        'engine.memory.session',
        expect.objectContaining({
          scopes: 1, subagent_scopes: 0,
          agents: [{ agent_id: 'main', state: 'active', wire_records: expect.any(Number), wire_bytes: expect.any(Number) }],
        }),
      ]]);
      await sessions.close(first.id);
      vi.advanceTimersByTime(300_000);
      expect(samples().at(-1)?.[1]).toMatchObject({ sessions: 1, active_scopes: 1 });
      await sessions.close(second.id);
      await log.flush();
      const lines = (await readFile(join(home, 'logs', 'kimi-code.log'), 'utf8')).split('\n').filter(line => line.includes('engine.memory'));
      expect(lines.some(line => line.includes('sessions=2'))).toBe(true);
      expect(Math.max(...lines.map(line => Buffer.byteLength(line)))).toBeLessThan(4096);
      await server.close();
      server = undefined;
      const count = samples().length;
      vi.advanceTimersByTime(600_000);
      expect(samples()).toHaveLength(count);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('boots agent-core-v2 and serves the basic /api/v1 routes', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });

    const base = `http://127.0.0.1:${server.port}`;

    const healthz = await fetch(`${base}/api/v1/healthz`);
    expect(healthz.status).toBe(200);
    const healthBody = await healthz.json() as {
      code: number;
      data: { ok: boolean };
      request_id: string;
    };
    expect(healthBody.code).toBe(0);
    expect(healthBody.data.ok).toBe(true);
    expect(typeof healthBody.request_id).toBe('string');

    const meta = await authedFetch(server, base, '/api/v1/meta');
    expect(meta.status).toBe(200);
    const metaBody = await meta.json() as {
      code: number;
      data: { server_id: string; server_version: string; capabilities: Record<string, boolean> };
    };
    expect(metaBody.code).toBe(0);
    expect(typeof metaBody.data.server_id).toBe('string');
    expect(typeof metaBody.data.server_version).toBe('string');
    expect(metaBody.data.capabilities).toBeDefined();

    const auth = await authedFetch(server, base, '/api/v1/auth');
    expect(auth.status).toBe(200);
    const authBody = await auth.json() as {
      code: number;
      data: { models_ready: boolean; providers_count: number };
    };
    expect(authBody.code).toBe(0);
    expect(typeof authBody.data.models_ready).toBe('boolean');
    expect(authBody.data.providers_count).toBeGreaterThanOrEqual(0);

    const oauthPoll = await authedFetch(server, base, '/api/v1/oauth/login');
    expect(oauthPoll.status).toBe(200);
    const oauthBody = await oauthPoll.json() as { code: number; data: null };
    expect(oauthBody.code).toBe(0);
    expect(oauthBody.data).toBeNull();
  });

  it('reports opts.serverVersion as server_version instead of the package version', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-version-'));
    server = await startServer({
      hostIdentity: {
        productName: 'test-host',
        version: '9.9.9-host',
        platform: 'test_platform',
      },
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      serverVersion: '9.9.9-host',
    });

    const base = `http://127.0.0.1:${server.port}`;
    const meta = await authedFetch(server, base, '/api/v1/meta');
    const metaBody = await meta.json() as {
      code: number;
      data: { server_version: string };
    };
    expect(metaBody.data.server_version).toBe('9.9.9-host');

    const [instance] = await listLiveServerInstances(home);
    expect(instance?.serverVersion).toBe('9.9.9-host');

    const defaults = server.core.accessor.get(IHostRequestHeaders);
    expect(defaults.headers['User-Agent']).toBe('test-host/9.9.9-host');
    expect(server.core.accessor.get(IBootstrapService).clientIdentity).toEqual({
      productName: 'test-host',
      version: '9.9.9-host',
      platform: 'test_platform',
    });
  });

  it('seeds default Kimi identity headers from hostIdentity that opts.seeds can override', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-ua-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    const defaults = server.core.accessor.get(IHostRequestHeaders);
    expect(defaults.headers['User-Agent']).toBe('test-host/0.0.0-test');
    expect(defaults.headers['X-Msh-Version']).toBe('0.0.0-test');
    expect(defaults.headers['X-Msh-Platform']).toBe('test_platform');

    await server.close();
    server = undefined;
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds: [[IHostRequestHeaders, { headers: { 'User-Agent': 'custom-host/9.9' } }]],
    });
    const overridden = server.core.accessor.get(IHostRequestHeaders);
    expect(overridden.headers['User-Agent']).toBe('custom-host/9.9');
  });

  it('rejects invalid idle reclaim config before registering an instance', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-idle-reclaim-'));
    await expect(
      startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
        env: { KIMI_CODE_SESSION_IDLE_RECLAIM_MS: 'nope' },
      }),
    ).rejects.toThrow(/KIMI_CODE_SESSION_IDLE_RECLAIM_MS.*non-negative integer/);
    expect(await listLiveServerInstances(home)).toEqual([]);
  });

  it('seeds explicit skill dirs into the core scope when skillDirs is provided', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-skills-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      skillDirs: ['/skills/explicit'],
    });
    expect(server.core.accessor.get(IBootstrapService).args.skillDirs).toEqual([
      '/skills/explicit',
    ]);

    await server.close();
    server = undefined;
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    expect(server.core.accessor.get(IBootstrapService).args.skillDirs).toBeUndefined();
  });

  it('does not shut down a host-injected telemetry service when server telemetry is disabled', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-host-telemetry-'));
    await writeFile(join(home, 'config.toml'), 'telemetry = false\n', 'utf8');
    const shutdown = vi.fn(async () => {});

    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds: [[ITelemetryService, { ...noopTelemetryService, shutdown }]],
    });

    await server.close();
    server = undefined;

    expect(shutdown).not.toHaveBeenCalled();
  });

  it('resolves close only after the engine has finished disposing its services', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-engine-dispose-'));
    const events: string[] = [];
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    class SlowToDispose {
      declare readonly _serviceBrand: undefined;
      async dispose(): Promise<void> {
        events.push('dispose started');
        await disposeGate;
        events.push('dispose finished');
      }
    }
    const ISlowToDispose = createDecorator<SlowToDispose>('slowToDisposeBootTestService');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds: [[ISlowToDispose, new SyncDescriptor(SlowToDispose)]],
    });
    server.core.accessor.get(ISlowToDispose);

    const closing = server.close().then(() => {
      events.push('close resolved');
    });
    server = undefined;
    try {
      await vi.waitFor(() => expect(events).toContain('dispose started'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(events).toEqual(['dispose started']);
    } finally {
      releaseDispose();
    }
    await closing;
    expect(events).toEqual(['dispose started', 'dispose finished', 'close resolved']);
  });

  it('closes a connection on which the client has sent no request and finishes closing without waiting for the client', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-unused-connection-close-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    const accepted = new Promise<void>((resolve) => {
      server!.app.server.once('connection', () => resolve());
    });
    const client = connect(server.port, '127.0.0.1');
    clients.push(client);
    const disconnected = new Promise<boolean>((resolve) => {
      client.once('close', resolve);
    });
    await accepted;

    await server.close();
    server = undefined;

    expect(await disconnected).toBe(false);
  });

  it('answers a request that was in flight when closing began, closes its connection and finishes closing', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-in-flight-close-'));
    let requestArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });
    let releaseRequest!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    let holdNextRequest = false;
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: {
        _serviceBrand: undefined,
        getToken: () => 'in-flight-token',
        isValid: async (candidate) => {
          if (holdNextRequest) {
            holdNextRequest = false;
            requestArrived();
            await released;
          }
          return candidate === 'in-flight-token';
        },
      },
    });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, {
      headers: { authorization: 'Bearer in-flight-token' },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const closingBegan = new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
    });
    holdNextRequest = true;
    const client = connect(server.port, '127.0.0.1');
    clients.push(client);
    client.setEncoding('utf8');
    let response = '';
    client.on('data', (chunk: string) => {
      response += chunk;
    });
    const disconnected = new Promise<boolean>((resolve) => {
      client.once('close', (hadError) => resolve(hadError));
    });
    client.write(
      `GET /api/v1/meta HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer in-flight-token\r\n\r\n`,
    );
    await arrived;

    const closing = server.close();
    server = undefined;
    await closingBegan;
    releaseRequest();
    await closing;

    expect(await disconnected).toBe(false);
    expect(response).toMatch(/^HTTP\/1\.1 200 /);
  });

  it('answers every request pipelined on a connection before closing began, then closes the connection', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-pipelined-close-'));
    let heldRequests = 0;
    let bothArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    let releaseRequests!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseRequests = resolve;
    });
    let holdRequests = false;
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: {
        _serviceBrand: undefined,
        getToken: () => 'pipelined-token',
        isValid: async (candidate) => {
          if (holdRequests) {
            heldRequests += 1;
            if (heldRequests === 2) bothArrived();
            await released;
          }
          return candidate === 'pipelined-token';
        },
      },
    });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`, {
      headers: { authorization: 'Bearer pipelined-token' },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const closingBegan = new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
    });
    holdRequests = true;
    const client = connect(server.port, '127.0.0.1');
    clients.push(client);
    client.setEncoding('utf8');
    let responses = '';
    client.on('data', (chunk: string) => {
      responses += chunk;
    });
    const disconnected = new Promise<boolean>((resolve) => {
      client.once('close', resolve);
    });
    const request = `GET /api/v1/meta HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer pipelined-token\r\n\r\n`;
    client.write(request + request);
    await arrived;

    const closing = server.close();
    server = undefined;
    await closingBegan;
    releaseRequests();
    await closing;

    expect(await disconnected).toBe(false);
    expect(responses.match(/HTTP\/1\.1 200 /g)).toHaveLength(2);
  });

  it('disconnects open WebSocket clients and finishes closing without waiting for them to leave', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-ws-close-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      disableAuth: true,
    });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const disconnected = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });
    const core = server.core;

    await server.close();
    server = undefined;

    expect(await disconnected).toBe(1001);
    expect(() => core.accessor.get(IBootstrapService)).toThrow();
  });

  it('completes server cleanup when owned telemetry shutdown fails', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-telemetry-failure-'));
    const storage = new InMemoryStorageService();
    const write = storage.write.bind(storage);
    vi.spyOn(storage, 'write').mockImplementation(async (scope, key, data, options) => {
      if (scope === 'telemetry') throw new Error('telemetry storage unavailable');
      await write(scope, key, data, options);
    });
    const auth = {
      _serviceBrand: undefined,
      getCachedAccessToken: async () => {
        throw new Error('telemetry auth unavailable');
      },
    } as unknown as IOAuthToolkit;

    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      telemetry: true,
      seeds: [
        [IFileSystemStorageService, storage],
        [IOAuthToolkit, auth],
      ],
    });
    const core = server.core;
    core.accessor.get(ITelemetryService).track2('session_ended', { reason: 'exit' });

    await server.close();
    server = undefined;

    expect(() => core.accessor.get(IBootstrapService)).toThrow();
    expect(await listLiveServerInstances(home)).toEqual([]);
  });

  it('logs process-level exceptions without exiting and removes the handlers on close', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-'));
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const rejectionBefore = process.listeners('unhandledRejection');
    const exceptionBefore = process.listeners('uncaughtException');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logger: pino({ level: 'error' }, stream),
    });

    expect(process.listenerCount('unhandledRejection')).toBe(rejectionBefore.length + 1);
    expect(process.listenerCount('uncaughtException')).toBe(exceptionBefore.length + 1);

    const onUncaughtException = process
      .listeners('uncaughtException')
      .find((listener) => !exceptionBefore.includes(listener)) as
      | ((error: Error) => void)
      | undefined;
    const onUnhandledRejection = process
      .listeners('unhandledRejection')
      .find((listener) => !rejectionBefore.includes(listener)) as
      | ((reason: unknown) => void)
      | undefined;
    expect(onUncaughtException).toBeDefined();
    expect(onUnhandledRejection).toBeDefined();

    onUncaughtException?.(new Error('synthetic uncaught'));
    onUnhandledRejection?.(new Error('synthetic rejection'));

    const output = lines.join('');
    expect(output).toContain('"msg":"uncaughtException"');
    expect(output).toContain('"msg":"unhandledRejection"');

    const healthz = await fetch(`http://127.0.0.1:${server.port}/api/v1/healthz`);
    expect(healthz.status).toBe(200);

    await server.close();
    server = undefined;

    expect(process.listenerCount('unhandledRejection')).toBe(rejectionBefore.length);
    expect(process.listenerCount('uncaughtException')).toBe(exceptionBefore.length);
  });

  it('rejects missing web assets before writing to the home directory', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-'));
    const emptyAssets = await mkdtemp(join(tmpdir(), 'kimi-server-v2-assets-'));
    try {
      await expect(
        startServer({
          hostIdentity: TEST_HOST_IDENTITY,
          host: '127.0.0.1',
          port: 0,
          homeDir: home,
          logLevel: 'silent',
          webAssetsDir: emptyAssets,
        }),
      ).rejects.toThrow('web assets');
      expect(await readdir(home)).toEqual([]);
    } finally {
      await rm(emptyAssets, { recursive: true, force: true });
    }
  });

  it('releases the instance registration, the core and process handlers when startup fails after boot', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-'));
    const createApp = vi.spyOn(Scope, 'createApp');
    vi.spyOn(RemoteEnvironmentProviderFactory.prototype, 'attach').mockRejectedValue(
      new Error('remote environments unavailable'),
    );
    const rejectionBefore = process.listenerCount('unhandledRejection');
    const exceptionBefore = process.listenerCount('uncaughtException');

    await expect(
      startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
      }),
    ).rejects.toThrow('remote environments unavailable');

    expect(process.listenerCount('unhandledRejection')).toBe(rejectionBefore);
    expect(process.listenerCount('uncaughtException')).toBe(exceptionBefore);
    expect(await listLiveServerInstances(home)).toEqual([]);
    expect(createApp).toHaveBeenCalledTimes(1);
    const core = createApp.mock.results[0]?.value as Scope;
    expect(() => core.accessor.get(IBootstrapService)).toThrow();
  });

  it('closes the server only once across concurrent and repeated calls', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-idempotent-close-'));
    server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, port: 0, homeDir: home, logLevel: 'silent' });

    await Promise.all([server.close(), server.close(), server.close()]);
    await expect(server.close()).resolves.toBeUndefined();
  });

  it.each(['api_shutdown', 'idle_exit'] as const)('delegates %s to the foreground process', async (reason) => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-request-shutdown-'));
    const onRequestShutdown = vi.fn();
    if (reason === 'idle_exit') vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
        managedBy: 'ensure-daemon',
        managedIdleExitMs: 0,
        onRequestShutdown,
      });
      if (reason === 'idle_exit') {
        await vi.advanceTimersByTimeAsync(30_000);
      } else {
        const base = `http://127.0.0.1:${String(server.port)}`;
        const response = await authedFetch(server, base, '/api/v1/shutdown?if_idle=true', { method: 'POST' });
        expect(response.status).toBe(200);
      }
      await vi.waitFor(() => expect(onRequestShutdown).toHaveBeenCalledExactlyOnceWith(reason));
      await server.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

function silentLogger() {
  return pino({ level: 'silent' });
}

function addrInUse(): NodeJS.ErrnoException {
  const err = new Error('listen EADDRINUSE') as NodeJS.ErrnoException;
  err.code = 'EADDRINUSE';
  return err;
}

function listenOnPort(host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ host, port }, () => resolve(server));
  });
}

function closeNetServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function allocateAdjacentFreePair(
  host = '127.0.0.1',
): Promise<{ port: number; next: number }> {
  for (let i = 0; i < 30; i++) {
    const a = await listenOnPort(host, 0);
    const address = a.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    await closeNetServer(a);
    if (port <= 0 || port >= 65535) continue;
    const probe = await listenOnPort(host, port + 1).catch(() => null);
    if (probe === null) continue;
    await closeNetServer(probe);
    return { port, next: port + 1 };
  }
  throw new Error('could not allocate an adjacent free port pair');
}

describe('listenWithPortRetry', () => {
  it('returns the requested port when the first listen succeeds', async () => {
    const attempts: number[] = [];
    const result = await listenWithPortRetry({
      listen: async (_host, port) => {
        attempts.push(port);
        return `http://127.0.0.1:${String(port)}`;
      },
      host: '127.0.0.1',
      port: 5000,
      logger: silentLogger(),
    });

    expect(result.port).toBe(5000);
    expect(attempts).toEqual([5000]);
  });

  it('retries with port+1 on EADDRINUSE until a bind succeeds', async () => {
    const attempts: number[] = [];
    const result = await listenWithPortRetry({
      listen: async (_host, port) => {
        attempts.push(port);
        if (port < 5002) throw addrInUse();
        return `http://127.0.0.1:${String(port)}`;
      },
      host: '127.0.0.1',
      port: 5000,
      logger: silentLogger(),
    });

    expect(result.port).toBe(5002);
    expect(result.address).toBe('http://127.0.0.1:5002');
    expect(attempts).toEqual([5000, 5001, 5002]);
  });

  it('does not retry on non-EADDRINUSE errors', async () => {
    const attempts: number[] = [];
    const boom = Object.assign(new Error('listen EACCES'), { code: 'EACCES' });
    await expect(
      listenWithPortRetry({
        listen: async (_host, port) => {
          attempts.push(port);
          throw boom;
        },
        host: '127.0.0.1',
        port: 5000,
        logger: silentLogger(),
      }),
    ).rejects.toBe(boom);
    expect(attempts).toEqual([5000]);
  });

  it('throws after exhausting maxRetries', async () => {
    const attempts: number[] = [];
    await expect(
      listenWithPortRetry({
        listen: async (_host, port) => {
          attempts.push(port);
          throw addrInUse();
        },
        host: '127.0.0.1',
        port: 5000,
        logger: silentLogger(),
        maxRetries: 3,
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(attempts).toEqual([5000, 5001, 5002, 5003]);
  });

  it('does not walk ports when the requested port is 0 (ephemeral)', async () => {
    const attempts: number[] = [];
    const result = await listenWithPortRetry({
      listen: async (_host, port) => {
        attempts.push(port);
        return 'http://127.0.0.1:54321';
      },
      host: '127.0.0.1',
      port: 0,
      logger: silentLogger(),
    });

    expect(result.port).toBe(0);
    expect(attempts).toEqual([0]);
  });
});

describe('server-v2 boot — port retry', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  it('retries on port+1 and advertises the bound port in the instance registry', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-port-retry-'));
    const { port, next } = await allocateAdjacentFreePair();
    const occupant = await listenOnPort('127.0.0.1', port);
    try {
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port,
        homeDir: home,
        logLevel: 'silent',
      });

      expect(server.port).toBeGreaterThanOrEqual(next);
      const [instance] = await listLiveServerInstances(home);
      expect(instance?.port).toBe(server.port);
    } finally {
      await closeNetServer(occupant);
    }
  });
});
