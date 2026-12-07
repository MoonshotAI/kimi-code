import { createHash } from 'node:crypto';
import { getEventListeners, once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSessionById, IOAuthService, ISessionExportService, ITelemetryService, MAIN_AGENT_ID, sessionDirOf } from '@moonshot-ai/agent-core-v2';
import { createPacProxyDispatcher } from '@moonshot-ai/agent-core-v2/_base/utils/proxy';
import {
  FEEDBACK_COMPLETE_TIMEOUT_MS,
  FEEDBACK_PRESIGN_TIMEOUT_MS,
  FEEDBACK_REQUEST_TIMEOUT_MS,
  fetchSubmitFeedback,
  FileTokenStorage,
  OAuthUnauthorizedError,
  resolveKimiCodeOAuthRef,
  resolveKimiTokenStorageName,
} from '@moonshot-ai/kimi-code-oauth';
import { deferred, until } from '@moonshot-ai/testkit/fixtures';
import { agent, createFakeModel, held, say, type ReplyStep } from '@moonshot-ai/testkit/model';
import { createKimiServices, startKimiServices } from '@moonshot-ai/testkit/services';
import { afterAll, afterEach, beforeAll, describe, expect, it, jest, mock, spyOn } from 'bun:test';

import { ErrorCode } from '../src/protocol/error-codes';
import type { ConversationService } from '../src/services/conversation/conversationService';
import { classifyFeedbackUploadError, FEEDBACK_PART_TIMEOUT_MS, FeedbackGateway, readFeedbackFile } from '../src/services/feedback/feedbackService';
import type { HostSession } from '../src/services/hosts/hostSession';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { advanceTimersByTimeAsync } from './helpers/waitFor';

const token = 'test-feedback-access-token';

type Cleanup = () => void | Promise<void>;

function stubEnv(name: string, value: string | undefined): Cleanup {
  const had = Object.hasOwn(process.env, name);
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return () => {
    if (had && previous !== undefined) process.env[name] = previous;
    else delete process.env[name];
  };
}

async function waitFor<T>(probe: () => Promise<T>, timeoutMs = 5_000): Promise<T> {
  return until('the expected feedback state', async () => {
    try {
      return await probe();
    } catch (error) {
      throw Object.assign(new Error('not ready', { cause: error }));
    }
  }, { timeoutMs });
}

it('sends feedback to the configured managed deployment with its scoped OAuth credentials', async () => {
  const baseUrl = 'https://api.example.test/coding/v1';
  const oauthHost = 'https://auth.example.test';
  const ref = resolveKimiCodeOAuthRef({ baseUrl, oauthHost });
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-deployment-'));
  const cleanups: Cleanup[] = [];
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'config.toml'), `[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
oauth = { storage = "file", key = "${ref.key}", oauth_host = "${oauthHost}" }
`);
  await new FileTokenStorage(join(home, 'credentials')).save(resolveKimiTokenStorageName({ oauthKey: ref.key }), {
    accessToken: token, refreshToken: 'test-refresh', expiresAt: Math.floor(Date.now() / 1_000) + 3_600,
    expiresIn: 3_600, scope: '', tokenType: 'Bearer',
  });
  cleanups.push(stubEnv('KIMI_CODE_BASE_URL', undefined));
  cleanups.push(stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', undefined));
  cleanups.push(stubEnv('KIMI_OAUTH_HOST', undefined));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (url !== `${baseUrl}/feedback`) throw new Error('Unexpected outbound request');
    if (headers.get('authorization') !== `Bearer ${token}`) return new Response(null, { status: 401 });
    return Response.json({ feedback_id: 17 });
  }) as typeof fetch;
  cleanups.push(() => {
    globalThis.fetch = originalFetch;
  });
  const server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent', skipInstanceRegistry: true });
  cleanups.push(() => server.close());
  try {
    const result = await server.app.inject({
      method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
      payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Deployment feedback' },
    });
    expect(result.json()).toMatchObject({ code: 0, data: { feedback_id: 17 } });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});

function createTestOAuthService(accessToken: string): IOAuthService {
  return {
    _serviceBrand: undefined,
    startLogin: () => Promise.reject(new Error('Unexpected OAuth login.')),
    getFlow: () => undefined,
    cancelLogin: () => Promise.reject(new Error('Unexpected OAuth cancellation.')),
    logout: () => Promise.reject(new Error('Unexpected OAuth logout.')),
    status: () => Promise.resolve({ loggedIn: true }),
    refreshOAuthProviderModels: () => Promise.resolve({ changed: [], unchanged: [], failed: [] }),
    getManagedUsage: () => Promise.resolve({ kind: 'error', message: 'Unavailable in this test.' }),
    getManagedUserInfo: () => Promise.resolve({ kind: 'error', message: 'Unavailable in this test.' }),
    listManagedWorkspaces: () => Promise.resolve({ kind: 'ok', workspaces: [] }),
    switchManagedWorkspace: () => Promise.resolve({ kind: 'error', message: 'Unavailable in this test.' }),
    resolveTokenProvider: () => ({ getAccessToken: () => Promise.resolve(accessToken) }),
    getCachedAccessToken: () => Promise.resolve(accessToken),
    getRegion: () => 'mainland-cn',
    getRegionAsync: () => Promise.resolve('mainland-cn'),
  };
}

function trackFeedbackUploadEvents(server: RunningServer): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  server.core.accessor.get(ITelemetryService).addAppender({
    track: (record) => {
      if (record.event === 'feedback_attachment_upload') events.push({ ...record.properties });
    },
  });
  return events;
}

function assertSubmittedFeedbackId(
  submitted: Awaited<ReturnType<typeof fetchSubmitFeedback>>,
): number {
  if (submitted.kind !== 'ok') throw new Error(`Expected submitted feedback, got ${submitted.kind}`);
  return submitted.feedbackId;
}

function requestUrlOf(input: Parameters<typeof fetch>[0]): string {
  return String(input instanceof Request ? input.url : input);
}

function dispatcherOf(init?: RequestInit): unknown {
  return (init as (RequestInit & { dispatcher?: unknown }) | undefined)?.dispatcher;
}

function stripDispatcher(init?: RequestInit): { dispatcher: unknown; rest: RequestInit } {
  const { dispatcher, ...rest } = (init ?? {}) as RequestInit & { dispatcher?: unknown };
  return { dispatcher, rest };
}

async function advanceFakeTimers(ms: number): Promise<void> {
  await advanceTimersByTimeAsync((step) => {
    jest.advanceTimersByTime(step);
  }, ms);
}

async function driveFakeTimersUntil<T>(
  promise: Promise<T>,
  stepMs = 1_000,
  maxSteps = 120,
): Promise<T> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
      return null;
    },
    () => {
      settled = true;
      return null;
    },
  );
  for (let step = 0; step < maxSteps; step += 1) {
    if (settled) break;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    if (settled) break;
    await advanceFakeTimers(stepMs);
  }
  return promise;
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject.');
}

function createStageTransientProxy(hangOnFirstComplete: boolean) {
  let stage = 'presign';
  let attempts = 0;
  let notify!: () => void;
  const reached = new Promise<void>((resolve) => { notify = resolve; });
  const resolver = mock(() => {
    if (stage !== 'complete') return Promise.resolve(undefined);
    attempts += 1;
    if (attempts > 1) return Promise.resolve(undefined);
    notify();
    if (hangOnFirstComplete) return new Promise<undefined>(() => {});
    return Promise.reject(Object.assign(new Error('transient PAC failure'), { code: 'ERR_FEEDBACK_PROXY_RESOLUTION' }));
  });
  return {
    resolver,
    reached,
    attempts: () => attempts,
    onStage: (nextStage: string) => { stage = nextStage; },
  };
}

function createPersistentRejectStageProxy(error: Error, trackAbort = false) {
  let stage = 'presign';
  let attempts = 0;
  const reaches = [0, 1].map(() => deferred());
  let notifyAbort!: () => void;
  const firstReached = new Promise<void>((resolve) => { notifyAbort = resolve; });
  const resolver = mock(() => {
    if (stage !== 'complete') return Promise.resolve(undefined);
    reaches[attempts]?.resolve();
    attempts += 1;
    if (trackAbort) notifyAbort();
    return Promise.reject(error);
  });
  return {
    resolver,
    reaches,
    firstReached,
    attempts: () => attempts,
    onStage: (nextStage: string) => { stage = nextStage; },
  };
}

function createExactStageProxy(endpointHref: string, stageDispatcher: unknown) {
  return mock((url: string) =>
    Promise.resolve(url === endpointHref ? undefined : (stageDispatcher as never)),
  );
}

function createStorageOnlyProxy(proxyValue: string) {
  return mock((url: string) =>
    Promise.resolve(url.includes('/storage/') ? proxyValue : undefined),
  );
}

function createHangingCompleteSequenceProxy(
  notifiers: ReadonlyArray<() => void>,
  never: () => Promise<undefined>,
) {
  let stage = 'presign';
  let resolutions = 0;
  const resolver = () => {
    if (stage !== 'complete') return Promise.resolve(undefined);
    const notify = notifiers[resolutions];
    resolutions += 1;
    notify?.();
    return never();
  };
  return {
    resolver,
    resolutions: () => resolutions,
    onStage: (nextStage: string) => { stage = nextStage; },
  };
}

function createHangingStorageProxy(notifyPartResolving: () => void) {
  return mock((url: string) => {
    if (!url.includes('/storage/')) return Promise.resolve(undefined);
    notifyPartResolving();
    return new Promise<undefined>(() => {});
  });
}

function createHangingStorageResolver(notifyPartResolving: () => void) {
  return (url: string) =>
    url.includes('/storage/')
      ? new Promise<undefined>(() => { notifyPartResolving(); })
      : Promise.resolve(undefined);
}

async function bindUnusedPort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, '127.0.0.1', () => { resolve(); });
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => {
    probe.close(() => { resolve(); });
  });
  return port;
}

async function startConnectProxy() {
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
    });
  };
  const authorities: string[] = [];
  const proxy = createServer();
  proxy.on('connection', track);
  proxy.on('connect', (req, clientSocket, head) => {
    const authority = req.url ?? '';
    authorities.push(authority);
    const split = authority.lastIndexOf(':');
    const upstream = connect(Number(authority.slice(split + 1)), '127.0.0.1', () => {
      track(upstream);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    upstream.on('error', () => {
      clientSocket.destroy();
    });
    clientSocket.on('error', () => {
      upstream.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    proxy.listen(0, '127.0.0.1', () => { resolve(); });
  });
  const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  let closed = false;
  return {
    proxyUrl,
    authorities,
    closeConnections: async () => {
      for (const socket of sockets) socket.end();
      if (!closed) {
        closed = true;
        await new Promise<void>((resolve) => {
          proxy.close(() => { resolve(); });
        });
      }
    },
    dispose: async () => {
      for (const socket of sockets) socket.destroy();
      if (!closed) {
        closed = true;
        await new Promise<void>((resolve) => {
          proxy.close(() => { resolve(); });
        });
      }
    },
  };
}

function createRetryStorageFetch(realFetch: typeof fetch, seenDispatchers: unknown[]): typeof fetch {
  let storageAttempts = 0;
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = requestUrlOf(input);
    const { dispatcher, rest } = stripDispatcher(init);
    seenDispatchers.push(dispatcher);
    if (url.includes('/storage/')) {
      storageAttempts += 1;
      if (storageAttempts === 1) return Promise.resolve(new Response('busy', { status: 503 }));
    }
    return realFetch(input, rest);
  }) as typeof fetch;
}

function createUnreadableArchiveProxy(pacScriptPath: string, asDirectory: boolean) {
  let exportedPath: string | undefined;
  const spy = mock(async (url: string) => {
    if (!url.includes('/storage/')) {
      if (exportedPath !== undefined) {
        const target = exportedPath;
        exportedPath = undefined;
        await rm(target, { force: true });
        if (asDirectory) await mkdir(target);
      }
      return undefined;
    }
    await readFile(pacScriptPath, 'utf8');
    return undefined;
  });
  return {
    proxy: spy,
    setExportedPath: (path: string | undefined) => {
      exportedPath = path;
    },
  };
}

function clampAbortTimeoutSpy(targetMs: number, replacementMs: number) {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  return spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    realTimeout(ms === targetMs ? replacementMs : ms),
  );
}

const UNREADABLE_ARCHIVE_CASES = [
  { unreadable: 'deleted archive', code: 'ENOENT', asDirectory: false },
  { unreadable: 'archive replaced by a directory', code: 'EISDIR', asDirectory: true },
] as const;

it('wires feedbackProxy and export lock counters through upload telemetry, keeps loopback bypass unproxied, and classifies presign timeouts', async () => {
  const kimi = await startKimiServices({ accessToken: token });
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-proxy-'));
  const server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
    skipInstanceRegistry: true,
    env: {
      ...process.env,
      KIMI_CODE_FEEDBACK_BASE_URL: `${kimi.baseUrl}/`,
      KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
      KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
    },
    seeds: [[IOAuthService, createTestOAuthService(token)]],
    feedbackProxy: () => Promise.resolve('http://127.0.0.1:3128'),
  });
  const events = trackFeedbackUploadEvents(server);
  const exportService = server.core.accessor.get(ISessionExportService);
  const realExport = exportService.export.bind(exportService);
  const exportSpy = spyOn(exportService, 'export').mockImplementationOnce(async (input, options) => ({
    ...(await realExport(input, options)),
    skippedFiles: 2,
    lockRetries: 3,
  }));
  const realFetch = globalThis.fetch;
  let timeoutSpy: ReturnType<typeof spyOn> | undefined;
  const seenDispatchers: unknown[] = [];

  try {
    const createdSession = await server.app.inject({
      method: 'POST', url: '/api/v1/sessions', headers: authHeaders(server), payload: { metadata: { cwd: home } },
    });
    const { id: sessionId } = createdSession.json<{ data: { id: string } }>().data;
    const createdFeedback = await server.app.inject({
      method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
      payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Proxy telemetry', upload_session: true },
    });
    const { feedback_id: feedbackId } = createdFeedback.json<{ data: { feedback_id: number } }>().data;

    globalThis.fetch = createRetryStorageFetch(realFetch, seenDispatchers);
    const attached = server.app.inject({
      method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
      payload: { session_id: sessionId },
    });
    const succeeded = await attached;

    expect(succeeded.json()).toMatchObject({ code: 0, data: { upload_id: 1 } });
    expect(seenDispatchers.length).toBeGreaterThanOrEqual(4);
    for (const dispatcher of seenDispatchers) expect(dispatcher).toBeDefined();
    expect(events.at(-1)).toMatchObject({
      emitter: 'server', attachment_kind: 'session', stage: 'complete', outcome: 'succeeded',
      proxy_used: false, part_retries: 1, skipped_files: 2, lock_retries: 3,
    });

    seenDispatchers.length = 0;
    timeoutSpy = clampAbortTimeoutSpy(30_000, 10);
    const presignHold = kimi.holdNext('upload-url');
    const failed = await server.app.inject({
      method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
      payload: { session_id: sessionId },
    });
    expect(presignHold.isReached).toBe(true);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    expect(failed.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    expect(seenDispatchers[0]).toBeDefined();
    expect(events.at(-1)).toMatchObject({
      emitter: 'server', attachment_kind: 'session', stage: 'presign', outcome: 'failed',
      proxy_used: false, error_class: 'timeout', error_code: String(ErrorCode.INTERNAL_ERROR),
    });
    expect(JSON.stringify(events)).not.toContain('3128');
    kimi.verify();
  } finally {
    timeoutSpy?.mockRestore();
    exportSpy.mockRestore();
    globalThis.fetch = realFetch;
    await server.close();
    await kimi.close();
    await rm(home, { recursive: true, force: true });
  }
}, 15_000);

it('fails closed without direct requests when system proxy resolution rejects', async () => {
  const kimi = await startKimiServices({ accessToken: token });
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-proxy-fail-closed-'));
  const proxyError = Object.assign(new Error('PAC script failed'), { code: 'ERR_FEEDBACK_PROXY_RESOLUTION' });
  const server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
    skipInstanceRegistry: true,
    env: {
      ...process.env,
      KIMI_CODE_FEEDBACK_BASE_URL: `${kimi.baseUrl}/`,
      KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
      KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
    },
    seeds: [[IOAuthService, createTestOAuthService(token)]],
    feedbackProxy: () => Promise.reject(proxyError),
  });
  const events = trackFeedbackUploadEvents(server);
  const realFetch = globalThis.fetch;
  const fetchSpy = mock((input: Parameters<typeof fetch>[0], init?: RequestInit) => realFetch(input, init));
  globalThis.fetch = fetchSpy as unknown as typeof fetch;

  try {
    const createdSession = await server.app.inject({
      method: 'POST', url: '/api/v1/sessions', headers: authHeaders(server), payload: { metadata: { cwd: home } },
    });
    const { id: sessionId } = createdSession.json<{ data: { id: string } }>().data;
    fetchSpy.mockClear();

    const submitted = await server.app.inject({
      method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
      payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Must not bypass PAC' },
    });
    expect(submitted.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    const attached = await server.app.inject({
      method: 'POST', url: '/api/v1/feedback/1/attachments/session', headers: authHeaders(server),
      payload: { session_id: sessionId },
    });
    expect(attached.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(kimi.requests()).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      emitter: 'server', attachment_kind: 'session', stage: 'presign', outcome: 'failed',
      proxy_used: false, error_class: 'network', error_code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
    });
    kimi.verify();
  } finally {
    globalThis.fetch = realFetch;
    await server.close();
    await kimi.close();
    await rm(home, { recursive: true, force: true });
  }
});

for (const { unreadable, code, asDirectory } of UNREADABLE_ARCHIVE_CASES) {
  it(`keeps a ${unreadable} failure during delayed storage proxy resolution inside part retries and fs telemetry`, async () => {
    const kimi = await startKimiServices({ accessToken: token });
    const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-unreadable-'));
    const pacScriptPath = join(home, 'proxy.pac');
    await writeFile(pacScriptPath, 'function FindProxyForURL() { return "DIRECT"; }');
    const unreadableProxy = createUnreadableArchiveProxy(pacScriptPath, asDirectory);
    let server: RunningServer | undefined;
    let exportSpy: ReturnType<typeof spyOn> | undefined;

    try {
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
        skipInstanceRegistry: true,
        env: {
          ...process.env,
          KIMI_CODE_FEEDBACK_BASE_URL: `${kimi.baseUrl}/`,
          KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
          KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
        },
        seeds: [[IOAuthService, createTestOAuthService(token)]],
        feedbackProxy: unreadableProxy.proxy,
      });
      const events = trackFeedbackUploadEvents(server);
      const exportService = server.core.accessor.get(ISessionExportService);
      const realExport = exportService.export.bind(exportService);
      exportSpy = spyOn(exportService, 'export').mockImplementation((input, options) => {
        unreadableProxy.setExportedPath(input.outputPath);
        return realExport(input, options);
      });

      const createdSession = await server.app.inject({
        method: 'POST', url: '/api/v1/sessions', headers: authHeaders(server), payload: { metadata: { cwd: home } },
      });
      const { id: sessionId } = createdSession.json<{ data: { id: string } }>().data;
      const createdFeedback = await server.app.inject({
        method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
        payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Unreadable archive', upload_session: true },
      });
      const { feedback_id: feedbackId } = createdFeedback.json<{ data: { feedback_id: number } }>().data;

      const failed = await server.app.inject({
        method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
        payload: { session_id: sessionId },
      });
      expect(failed.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
      expect(unreadableProxy.proxy.mock.calls.filter(([target]) => target.includes('/storage/'))).toHaveLength(4);
      expect(events.at(-1)).toMatchObject({
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'upload', outcome: 'failed',
        feedback_id: feedbackId, error_class: 'fs', error_code: code, part_count: 1, part_retries: 3, size_bucket: '<1mb',
      });
      expect(JSON.stringify(events)).not.toContain('session.zip');
      expect(JSON.stringify(events)).not.toContain('kimi-feedback-');
      expect(kimi.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
      kimi.verify();
    } finally {
      exportSpy?.mockRestore();
      await server?.close();
      await kimi.close();
      await rm(home, { recursive: true, force: true });
    }
  }, 15_000);
}




function withRequestId(id: string, step: ReplyStep): ReplyStep {
  return { ...step, headers: { 'x-request-id': id } };
}

describe('desktop feedback', () => {
  let server: RunningServer;
  let home: string;
  let gatewayOrigin: string;
  let signedIn = true;
  let lastFeedbackId = 0;
  let lastUploadId = 0;
  const ownedFeedback = new Set<number>();
  const uploads = new Map<number, Record<string, unknown>>();
  const signedMethods = new Map<number, string>();
  const receivedParts = new Map<number, { method: string; bytes: Buffer }>();
  const created: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const completed: Record<string, unknown>[] = [];
  const model = createFakeModel();
  const managed = model.route('managed', (req) => req.path.startsWith('/managed/'));
  const gateway = createServer((req, res) => {
    void handleGateway(req, res).catch(() => {
      res.writeHead(500).end();
    });
  });
  const cleanups: Cleanup[] = [];
  const suiteCleanups: Cleanup[] = [];

  async function handleGateway(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const path = req.url ?? '';
    if (path.startsWith('/storage/') && (req.method === 'PUT' || req.method === 'POST')) {
      if (req.headers.authorization !== undefined) {
        res.writeHead(403).end();
        return;
      }
      receivedParts.set(Number(path.split('/').at(-1)), { method: req.method, bytes: data });
      res.writeHead(200, { etag: '"test-etag"' }).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }

    const body = JSON.parse(data.toString()) as Record<string, unknown>;
    res.setHeader('content-type', 'application/json');
    if (path === '/coding/v1/feedback') {
      created.push(body);
      ownedFeedback.add(++lastFeedbackId);
      res.end(JSON.stringify({ feedback_id: lastFeedbackId }));
    } else if (path === '/coding/v1/feedback/update') {
      if (!ownedFeedback.has(Number(body['feedback_id']))) {
        res.writeHead(409).end(JSON.stringify({ message: 'not owned or expired' }));
        return;
      }
      updates.push(body);
      res.end('{}');
    } else if (path === '/coding/v1/feedback/upload_url') {
      if (!ownedFeedback.has(Number(body['feedback_id']))) {
        res.writeHead(409).end(JSON.stringify({ message: 'not owned or expired' }));
        return;
      }
      const id = ++lastUploadId;
      uploads.set(id, body);
      res.end(JSON.stringify({
        upload: {
          id,
          parts: [{ part_number: 1, url: `${gatewayOrigin}/storage/${id}`, size: body['file_size'], method: signedMethods.get(Number(body['feedback_id'])) }],
        },
      }));
    } else if (path === '/coding/v1/feedback/upload_complete') {
      completed.push(body);
      res.end('{}');
    } else {
      res.writeHead(404).end();
    }
  }

  beforeAll(async () => {
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    const address = gateway.address();
    if (address === null || typeof address === 'string') throw new Error('No test gateway port.');
    gatewayOrigin = `http://127.0.0.1:${address.port}`;
    await model.listen();
    const managedBaseUrl = `${model.origin}/managed/v1`;
    suiteCleanups.push(stubEnv('KIMI_CODE_BASE_URL', managedBaseUrl));
    suiteCleanups.push(stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', `${gatewayOrigin}/coding/v1/`));
    suiteCleanups.push(stubEnv('KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START', '0'));
    suiteCleanups.push(stubEnv('KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS', '0'));
    home = await mkdtemp(join(tmpdir(), 'kimi-feedback-test-'));
    await writeFile(join(home, 'config.toml'), `default_model = "stub"

[providers.stub]
type = "openai"
base_url = "${model.baseUrl}"
api_key = "test-model-key"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 100000

[models.alternate]
provider = "alternate-provider"
model = "different-model"
max_context_size = 100000

[providers.alternate-provider]
type = "openai"
base_url = "${managedBaseUrl}"
api_key = "test-model-key"

[secondary_model]
default_model = "alternate"
`);
    const oauth: IOAuthService = {
      _serviceBrand: undefined,
      startLogin: async () => { throw new Error('Unexpected OAuth login.'); },
      getFlow: () => undefined,
      cancelLogin: async () => { throw new Error('Unexpected OAuth cancellation.'); },
      logout: async () => { throw new Error('Unexpected OAuth logout.'); },
      status: async () => ({ loggedIn: signedIn }),
      refreshOAuthProviderModels: async () => ({ changed: [], unchanged: [], failed: [] }),
      getManagedUsage: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      getManagedUserInfo: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      listManagedWorkspaces: () => Promise.resolve({ kind: 'ok' as const, workspaces: [] }),
      switchManagedWorkspace: () => Promise.resolve({ kind: 'error' as const, message: 'Unavailable in this test.' }),
      resolveTokenProvider: () => ({
        getAccessToken: async () => {
          if (!signedIn) throw new OAuthUnauthorizedError('Not signed in.');
          return token;
        },
      }),
      getCachedAccessToken: async () => signedIn ? token : undefined,
      getRegion: () => 'mainland-cn',
      getRegionAsync: async () => 'mainland-cn',
    };
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds: [[IOAuthService, oauth]],
    });
  });

  afterEach(async () => {
    model.verify();
    for (const cleanup of cleanups.reverse()) await cleanup();
    cleanups.length = 0;
  });

  afterAll(async () => {
    await server?.close();
    await model.close();
    await new Promise<void>((resolve, reject) => {
      gateway.close((error) => {
        if (error === undefined) resolve();
        else reject(error);
      });
    });
    if (home !== undefined) await rm(home, { recursive: true, force: true });
    for (const cleanup of suiteCleanups.reverse()) await cleanup();
    suiteCleanups.length = 0;
    for (const cleanup of cleanups.reverse()) await cleanup();
    cleanups.length = 0;
  });

  async function request<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ code: number; data: T }> {
    const multipart = body instanceof FormData;
    const response = await fetch(`http://127.0.0.1:${server.port}/api/v1${path}`, {
      method,
      headers: authHeaders(server, { ...headers, ...(multipart || body === undefined ? {} : { 'content-type': 'application/json' }) }),
      body: multipart ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return await response.json() as { code: number; data: T };
  }

  it('creates global feedback without a session and requires Kimi login', async () => {
    const input = { kind: 'global', source: 'sidebar', category: 'bug', content: 'App issue' };
    signedIn = false;
    try {
      expect((await request('POST', '/feedback', input)).code).toBe(ErrorCode.AUTH_TOKEN_MISSING);
      expect(created).toEqual([]);
    } finally {
      signedIn = true;
    }

    const result = await request('POST', '/feedback', input);
    expect(result).toMatchObject({ code: 0, data: { feedback_id: 1 } });
    expect(created.at(-1)).toMatchObject({
      session_id: 'global',
      content: 'App issue',
      version: TEST_HOST_IDENTITY.version,
      info: { kind: 'global', source: 'sidebar', category: 'bug', client: 'desktop' },
    });
  });

  it('records the client and each upload choice without starting an upload', async () => {
    const previousUploads = uploads.size;
    const { code } = await request('POST', '/feedback', {
      kind: 'global', source: 'command', category: 'other', content: 'Feedback from a browser',
      session_id: 'example-session', upload_session: true, upload_logs: false,
    }, { 'x-kimi-client-ui-mode': 'web', 'x-kimi-client-version': '2.3.4', 'sec-ch-ua-platform': '"Windows"' });
    expect(code).toBe(0);
    expect(created.at(-1)).toMatchObject({ session_id: 'example-session', version: '2.3.4', os: 'Windows', info: { client: 'web', upload_session: true, upload_logs: false } });
    expect(uploads.size).toBe(previousUploads);
  });

  it('records menu as a global feedback source', async () => {
    const result = await request('POST', '/feedback', {
      kind: 'global', source: 'menu', category: 'suggestion', content: 'Feedback from Help menu',
    });
    expect(result.code).toBe(0);
    expect(created.at(-1)).toMatchObject({
      session_id: 'global',
      content: 'Feedback from Help menu',
      info: { kind: 'global', source: 'menu', category: 'suggestion', client: 'desktop' },
    });
  });

  it('attaches a chosen file and finalizes it using the same upload id', async () => {
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'command', category: 'suggestion', content: 'Improve contrast',
    });
    const form = new FormData();
    form.append('file', new Blob(['chosen image'], { type: 'image/png' }), 'image.png');
    const path = `/feedback/${data.feedback_id}/attachments?kind=media`;
    const result = await request<{ upload_id: number }>('POST', path, form);
    expect(result.code).toBe(0);
    expect(uploads.get(result.data.upload_id)).toEqual({
      feedback_id: data.feedback_id,
      file_name: 'image.png',
      file_size: Buffer.byteLength('chosen image'),
      file_hash: createHash('sha256').update('chosen image').digest('hex'),
    });
    expect(receivedParts.get(result.data.upload_id)).toEqual({ method: 'PUT', bytes: Buffer.from('chosen image') });
    expect(completed.at(-1)).toEqual({ upload_id: result.data.upload_id, parts: [{ part_number: 1, etag: '"test-etag"' }] });
    const invalid = new FormData();
    invalid.append('file', new Blob(['unexpected file type'], { type: 'text/plain' }), 'text.txt');
    expect((await request('POST', path, invalid)).code).toBe(ErrorCode.VALIDATION_FAILED);
    const oversized = new FormData();
    oversized.append('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/png' }), 'image.png');
    expect((await request('POST', path, oversized)).code).toBe(ErrorCode.FILE_TOO_LARGE);
    expect((await request('POST', '/feedback/999/attachments?kind=media', form)).code).toBe(ErrorCode.FEEDBACK_REJECTED);
  });

  it('uses the signed POST method for a feedback attachment', async () => {
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'other', content: 'Example attachment',
    });
    signedMethods.set(data.feedback_id, 'POST');
    const form = new FormData();
    form.append('file', new Blob(['chosen image'], { type: 'image/png' }), 'image.png');
    const result = await request<{ upload_id: number }>('POST', `/feedback/${data.feedback_id}/attachments?kind=media`, form);
    expect(result.code).toBe(0);
    expect(receivedParts.get(result.data.upload_id)).toEqual({ method: 'POST', bytes: Buffer.from('chosen image') });
    expect(completed.at(-1)).toEqual({ upload_id: result.data.upload_id, parts: [{ part_number: 1, etag: '"test-etag"' }] });
  });

  it('keeps a signed upload part active past one minute', async () => {
    const path = join(home, 'slow-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const feedback = new FeedbackGateway(new URL('https://example.test/coding/v1/feedback'), token);
    const storageUrl = 'https://example.test/storage/1';
    const caller = new AbortController();
    const partStarted = deferred<AbortSignal>();
    const stored = deferred();
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async (url, init) => {
      calls += 1;
      if (calls === 1) {
        return Response.json({ upload: { id: 5, parts: [
          { part_number: 1, method: 'PUT', url: storageUrl, size: file.size },
        ] } });
      }
      if (calls === 2) {
        expect(url).toBe(storageUrl);
        expect(await new Response(init?.body).text()).toBe('session');
        const signal = init?.signal;
        expect(signal).toBeDefined();
        partStarted.resolve(signal!);
        await stored.promise;
        signal!.throwIfAborted();
        return new Response(null, { headers: { etag: 'part-etag' } });
      }
      return Response.json({});
    }) as typeof fetch;
    const timeouts: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((callback: () => void, ms?: number, ...args: unknown[]) => {
      if (ms !== undefined) timeouts.push(ms);
      return realSetTimeout(callback, ms, ...args);
    }) as typeof setTimeout;
    try {
      const upload = feedback.upload(3, file, caller.signal);
      try {
        const signal = await partStarted.promise;
        expect(timeouts).not.toContain(60_000);
        expect(signal.aborted).toBe(false);
        stored.resolve();
        await expect(upload).resolves.toBe(5);
      } finally {
        caller.abort();
        stored.resolve();
        await upload.catch(() => {});
      }
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.setTimeout = realSetTimeout;
    }
    expect(calls).toBe(3);
  });

  it('times out a half-dead storage part after five minutes and recovers on retry', async () => {
    const path = join(home, 'half-dead-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const slow = createKimiServices({ accessToken: token });
    const realFetch = globalThis.fetch;
    globalThis.fetch = slow.fetch;
    const caller = new AbortController();
    const stalled = slow.holdNext('storage');
    jest.useFakeTimers();

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${slow.baseUrl}/feedback`, token, {
        content: 'stalled upload', version: '1.0.0', os: 'win32', model: null,
      }));
      const feedback = new FeedbackGateway(new URL(`${slow.baseUrl}/feedback`), token);
      const upload = feedback.upload(feedbackId, file, caller.signal);
      try {
        await stalled.reached();
        await advanceFakeTimers(FEEDBACK_PART_TIMEOUT_MS - 1_000);
        expect(feedback.partRetries).toBe(0);
        await advanceFakeTimers(1_001);
        expect(feedback.partRetries).toBe(1);
        await advanceFakeTimers(1_000);
        expect(await upload).toBe(1);
      } finally {
        caller.abort();
        stalled.release();
        await upload.catch(() => {});
      }
      expect(slow.requests('storage')).toHaveLength(2);
      expect(slow.feedback()[0]?.uploads[0]?.completion).toEqual({
        upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }],
      });
      slow.verify();
    } finally {
      jest.useRealTimers();
      globalThis.fetch = realFetch;
      await slow.close();
    }
  });

  it('retries a timed-out upload completion and finishes without re-uploading storage parts', async () => {
    const path = join(home, 'complete-retry-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const slow = createKimiServices({ accessToken: token });
    const realFetch = globalThis.fetch;
    globalThis.fetch = slow.fetch;
    const timeoutSpy = clampAbortTimeoutSpy(60_000, 10);

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${slow.baseUrl}/feedback`, token, {
        content: 'complete retry', version: '1.0.0', os: 'win32', model: null,
      }));
      const feedback = new FeedbackGateway(new URL(`${slow.baseUrl}/feedback`), token);
      const firstComplete = slow.holdNext('upload-complete');
      const upload = feedback.upload(feedbackId, file);
      await firstComplete.reached();
      expect(await upload).toBe(1);

      expect(timeoutSpy).toHaveBeenCalledWith(60_000);
      expect(slow.requests('upload-complete')).toHaveLength(2);
      expect(slow.requests('storage')).toHaveLength(1);
      expect(slow.feedback()[0]?.uploads[0]?.completion).toEqual({
        upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }],
      });
      slow.verify();
    } finally {
      timeoutSpy.mockRestore();
      globalThis.fetch = realFetch;
      await slow.close();
    }
  });

  it('retries transient proxy resolution failures during upload completion without re-uploading parts', async () => {
    const path = join(home, 'complete-proxy-retry-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = createKimiServices({ accessToken: token });
    const realFetch = globalThis.fetch;
    globalThis.fetch = backend.fetch;

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'complete proxy retry', version: '1.0.0', os: 'darwin', model: null,
      }));
      jest.useFakeTimers();
      const endpoint = new URL(`${backend.baseUrl}/feedback`);

      const rejectCase = createStageTransientProxy(false);
      const rejectBeforeCompletes = backend.requests('upload-complete').length;
      const rejectBeforeParts = backend.requests('storage').length;
      const rejectUpload = new FeedbackGateway(endpoint, token, rejectCase.resolver).upload(
        feedbackId,
        file,
        undefined,
        rejectCase.onStage,
      );
      await rejectCase.reached;
      expect(rejectCase.attempts()).toBe(1);
      expect(await driveFakeTimersUntil(rejectUpload, 1_000, 5)).toBeGreaterThan(0);
      expect(rejectCase.attempts()).toBe(2);
      expect(backend.requests('upload-complete')).toHaveLength(rejectBeforeCompletes + 1);
      expect(backend.requests('storage')).toHaveLength(rejectBeforeParts + 1);

      const timeoutCase = createStageTransientProxy(true);
      const timeoutBeforeCompletes = backend.requests('upload-complete').length;
      const timeoutBeforeParts = backend.requests('storage').length;
      const timeoutUpload = new FeedbackGateway(endpoint, token, timeoutCase.resolver).upload(
        feedbackId,
        file,
        undefined,
        timeoutCase.onStage,
      );
      await timeoutCase.reached;
      expect(timeoutCase.attempts()).toBe(1);
      await advanceFakeTimers(FEEDBACK_COMPLETE_TIMEOUT_MS);
      expect(await driveFakeTimersUntil(timeoutUpload, 1_000, 5)).toBeGreaterThan(0);
      expect(timeoutCase.attempts()).toBe(2);
      expect(backend.requests('upload-complete')).toHaveLength(timeoutBeforeCompletes + 1);
      expect(backend.requests('storage')).toHaveLength(timeoutBeforeParts + 1);

      const persistentError = Object.assign(new Error('mandatory PAC unavailable'), { code: 'ERR_FEEDBACK_PROXY_RESOLUTION' });
      const persistentCase = createPersistentRejectStageProxy(persistentError);
      const persistentBeforeCompletes = backend.requests('upload-complete').length;
      const persistentBeforeParts = backend.requests('storage').length;
      const failed = new FeedbackGateway(endpoint, token, persistentCase.resolver).upload(
        feedbackId,
        file,
        undefined,
        persistentCase.onStage,
      );
      void failed.catch(() => {});
      await persistentCase.reaches[0]?.promise;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      await advanceFakeTimers(1_000);
      await persistentCase.reaches[1]?.promise;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      await advanceFakeTimers(2_000);
      expect(await captureRejection(failed)).toBe(persistentError);
      expect(classifyFeedbackUploadError(persistentError)).toEqual({
        error_class: 'network', error_code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
      });
      expect(persistentCase.attempts()).toBe(3);
      expect(backend.requests('upload-complete')).toHaveLength(persistentBeforeCompletes);
      expect(backend.requests('storage')).toHaveLength(persistentBeforeParts + 1);

      const caller = new AbortController();
      const abortCase = createPersistentRejectStageProxy(persistentError, true);
      const aborted = new FeedbackGateway(endpoint, token, abortCase.resolver).upload(
        feedbackId,
        file,
        caller.signal,
        abortCase.onStage,
      );
      void aborted.catch(() => {});
      await abortCase.firstReached;
      expect(abortCase.attempts()).toBe(1);
      caller.abort();
      expect(await captureRejection(aborted)).toMatchObject({ name: 'AbortError' });
      await advanceFakeTimers(5_000);
      expect(abortCase.attempts()).toBe(1);
      backend.verify();
    } finally {
      jest.useRealTimers();
      globalThis.fetch = realFetch;
      await backend.close();
    }
  });

  it('resolves the proxy with the exact stage URL requested for submit, update, presign, storage, and completion', async () => {
    const path = join(home, 'stage-url-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    const seen: Array<{ url: string; dispatcher?: unknown }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = requestUrlOf(input);
      const { dispatcher, rest } = stripDispatcher(init);
      seen.push({ url, dispatcher });
      return realFetch(input, rest);
    }) as typeof fetch;

    try {
      const endpoint = new URL(`${backend.baseUrl}/feedback`);
      const stageDispatcher = { dispatch: mock(() => {}), close: () => Promise.resolve() };
      const resolveProxy = createExactStageProxy(endpoint.href, stageDispatcher);
      const gateway = new FeedbackGateway(endpoint, token, resolveProxy);
      const conversations = {
        feed: () => { throw new Error('Global feedback does not read conversations.'); },
      } as unknown as ConversationService;

      const feedbackId = await gateway.create(
        { kind: 'global', source: 'sidebar', category: 'bug', content: 'stage URLs' },
        { kind: 'desktop', version: '1.0.0', os: 'darwin' },
        conversations,
      );
      await gateway.update(feedbackId, { kind: 'details', content: 'more detail', reasons: ['other'] });
      expect(await gateway.upload(feedbackId, file)).toBe(1);

      expect(resolveProxy.mock.calls.map(([url]) => url)).toEqual(seen.map((entry) => entry.url));
      expect(seen[0]?.dispatcher).toBeUndefined();
      for (const entry of seen.slice(1)) expect(entry.dispatcher).toBe(stageDispatcher);
      const presignSuffix = ['upload', 'url'].join('_');
      const completeSuffix = ['upload', 'complete'].join('_');
      const basePath = endpoint.pathname;
      expect(seen.map((entry) => new URL(entry.url).pathname)).toEqual([
        basePath,
        `${basePath}/update`,
        `${basePath}/${presignSuffix}`,
        '/storage/1',
        `${basePath}/${completeSuffix}`,
      ]);
      backend.verify();
    } finally {
      globalThis.fetch = realFetch;
      await backend.close();
    }
  });

  it('resolves a per-url proxy dispatcher for storage parts and caches it across uploads', async () => {
    const path = join(home, 'proxied-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = createKimiServices({ accessToken: token });
    const seen: Array<{ url: string; dispatcher?: unknown }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seen.push({ url: requestUrlOf(input), dispatcher: dispatcherOf(init) });
      return backend.fetch(input, init);
    }) as typeof fetch;

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'proxied upload', version: '1.0.0', os: 'win32', model: null,
      }));
      const resolveProxy = createStorageOnlyProxy('http://127.0.0.1:3128');
      const feedback = new FeedbackGateway(new URL(`${backend.baseUrl}/feedback`), token, resolveProxy);
      expect(feedback.proxyUsed).toBe(false);

      await feedback.upload(feedbackId, file);
      await feedback.upload(feedbackId, file);

      expect(feedback.proxyUsed).toBe(false);
      const storageDispatchers = seen.filter((entry) => entry.url.includes('/storage/')).map((entry) => entry.dispatcher);
      expect(storageDispatchers).toHaveLength(2);
      expect(storageDispatchers[0]).toBeDefined();
      expect(storageDispatchers[1]).toBe(storageDispatchers[0]);
      for (const entry of seen.filter((item) => !item.url.includes('/storage/'))) {
        expect(entry.dispatcher).toBeUndefined();
      }
      backend.verify();
    } finally {
      globalThis.fetch = realFetch;
      await backend.close();
    }
  });

  it('passes through a dispatcher returned directly by the feedback proxy resolver', async () => {
    const path = join(home, 'pac-failover-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = createKimiServices({ accessToken: token });
    const seenDispatchers: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seenDispatchers.push(dispatcherOf(init));
      return backend.fetch(input, init);
    }) as typeof fetch;

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'pac failover upload', version: '1.0.0', os: 'win32', model: null,
      }));
      const pacDispatcher = { dispatch: mock(() => {}), close: () => Promise.resolve() };
      const feedback = new FeedbackGateway(
        new URL(`${backend.baseUrl}/feedback`),
        token,
        () => Promise.resolve(pacDispatcher as never),
      );
      expect(feedback.proxyUsed).toBe(false);
      seenDispatchers.length = 0;

      await feedback.upload(feedbackId, file);

      expect(feedback.proxyUsed).toBe(false);
      expect(seenDispatchers.length).toBeGreaterThanOrEqual(3);
      for (const dispatcher of seenDispatchers) {
        expect(dispatcher).toBe(pacDispatcher);
      }
      backend.verify();
    } finally {
      globalThis.fetch = realFetch;
      await backend.close();
    }
  });

  it('bounds hanging proxy resolution by submit, presign, and completion timeouts', async () => {
    const path = join(home, 'hanging-proxy-timeouts-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'proxy timeouts', version: '1.0.0', os: 'darwin', model: null,
      }));
      jest.useFakeTimers();
      const endpoint = new URL(`${backend.baseUrl}/feedback`);
      const never = () => new Promise<undefined>(() => {});

      const submitGateway = new FeedbackGateway(endpoint, token, never);
      const submit = submitGateway.update(feedbackId, { kind: 'cancel' });
      void submit.catch(() => {});
      await advanceFakeTimers(FEEDBACK_REQUEST_TIMEOUT_MS - 1);
      await advanceFakeTimers(1);
      expect(await captureRejection(submit)).toMatchObject({ name: 'TimeoutError' });
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

      const presignStages: string[] = [];
      const presignGateway = new FeedbackGateway(endpoint, token, never);
      const presign = presignGateway.upload(feedbackId, file, undefined, (stage) => { presignStages.push(stage); });
      void presign.catch(() => {});
      expect(presignStages).toEqual(['presign']);
      await advanceFakeTimers(FEEDBACK_PRESIGN_TIMEOUT_MS - 1);
      await advanceFakeTimers(1);
      expect(await captureRejection(presign)).toMatchObject({ name: 'TimeoutError' });
      const presignError = await presign.catch((error: unknown) => error);
      expect(classifyFeedbackUploadError(presignError)).toEqual({ error_class: 'timeout' });
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

      const notifiers: Array<() => void> = [];
      const completePromises = [0, 1, 2].map(() => new Promise<void>((resolve) => {
        notifiers.push(resolve);
      }));
      const completeCase = createHangingCompleteSequenceProxy(notifiers, never);
      const completeGateway = new FeedbackGateway(endpoint, token, completeCase.resolver);
      const complete = completeGateway.upload(feedbackId, file, undefined, completeCase.onStage);
      void complete.catch(() => {});
      await completePromises[0];
      await advanceFakeTimers(FEEDBACK_COMPLETE_TIMEOUT_MS);
      expect(completeCase.resolutions()).toBe(1);
      await advanceFakeTimers(1_000);
      await completePromises[1];
      await advanceFakeTimers(FEEDBACK_COMPLETE_TIMEOUT_MS);
      expect(completeCase.resolutions()).toBe(2);
      await advanceFakeTimers(2_000);
      await completePromises[2];
      await advanceFakeTimers(FEEDBACK_COMPLETE_TIMEOUT_MS);
      expect(await captureRejection(complete)).toMatchObject({ name: 'TimeoutError' });
      const completeError = await complete.catch((error: unknown) => error);
      expect(classifyFeedbackUploadError(completeError)).toEqual({ error_class: 'timeout' });
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url', 'storage']);
      backend.verify();
    } finally {
      jest.useRealTimers();
      await backend.close();
    }
  });

  it('times out hanging storage-part proxy resolution with the part budget', async () => {
    const path = join(home, 'hanging-part-proxy-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'part proxy timeout', version: '1.0.0', os: 'darwin', model: null,
      }));
      jest.useFakeTimers();
      let notifyPartResolving!: () => void;
      const partResolving = new Promise<void>((resolve) => { notifyPartResolving = resolve; });
      const resolveProxy = createHangingStorageProxy(notifyPartResolving);
      const feedback = new FeedbackGateway(new URL(`${backend.baseUrl}/feedback`), token, resolveProxy);

      const caller = new AbortController();
      const upload = feedback.upload(feedbackId, file, caller.signal);
      void upload.catch(() => {});
      await partResolving;
      await advanceFakeTimers(FEEDBACK_PART_TIMEOUT_MS - 1);
      expect(feedback.partRetries).toBe(0);
      await advanceFakeTimers(1);
      expect(feedback.partRetries).toBe(1);
      expect(resolveProxy).toHaveBeenCalledTimes(2);
      caller.abort();
      expect(await captureRejection(upload)).toMatchObject({ name: 'AbortError' });
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
      backend.verify();
    } finally {
      jest.useRealTimers();
      await backend.close();
    }
  });

  it('releases hanging proxy resolution immediately on abort and cleans up signal listeners', async () => {
    const path = join(home, 'abort-hanging-proxy-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });

    try {
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, {
        content: 'abort proxy resolution', version: '1.0.0', os: 'darwin', model: null,
      }));
      const endpoint = new URL(`${backend.baseUrl}/feedback`);

      const presignCaller = new AbortController();
      const presignBaseline = getEventListeners(presignCaller.signal, 'abort').length;
      const presignGateway = new FeedbackGateway(endpoint, token, () => new Promise<undefined>(() => {}));
      const presign = presignGateway.upload(feedbackId, file, presignCaller.signal);
      expect(getEventListeners(presignCaller.signal, 'abort').length).toBe(presignBaseline + 1);
      presignCaller.abort();
      expect(await captureRejection(presign)).toMatchObject({ name: 'AbortError' });
      const presignError = await presign.catch((error: unknown) => error);
      expect(classifyFeedbackUploadError(presignError)).toEqual({ error_class: 'aborted' });
      expect(getEventListeners(presignCaller.signal, 'abort').length).toBe(presignBaseline);
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

      let notifyPartResolving!: () => void;
      const partResolving = new Promise<void>((resolve) => { notifyPartResolving = resolve; });
      const partGateway = new FeedbackGateway(endpoint, token, createHangingStorageResolver(notifyPartResolving));
      const partCaller = new AbortController();
      const partBaseline = getEventListeners(partCaller.signal, 'abort').length;
      const part = partGateway.upload(feedbackId, file, partCaller.signal);
      await partResolving;
      partCaller.abort();
      expect(await captureRejection(part)).toMatchObject({ name: 'AbortError' });
      const partError = await part.catch((error: unknown) => error);
      expect(classifyFeedbackUploadError(partError)).toEqual({ error_class: 'aborted' });
      expect(getEventListeners(partCaller.signal, 'abort').length).toBe(partBaseline);
      expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
      backend.verify();
    } finally {
      await backend.close();
    }
  });

  it('reports proxy_used only when a proxy hop is actually selected over HTTP or the global env dispatcher', async () => {
    const path = join(home, 'proxy-usage-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    const proxy = await startConnectProxy();
    const deadPort = await bindUnusedPort();
    const directFallback = createPacProxyDispatcher([`http://127.0.0.1:${deadPort}`, undefined], { noProxy: '' });
    const loopbackBypass = createPacProxyDispatcher([proxy.proxyUrl]);
    const proxied = createPacProxyDispatcher([proxy.proxyUrl, undefined], { noProxy: '' });

    try {
      const backendPort = Number(new URL(backend.baseUrl).port);
      const feedbackEndpoint = new URL(`${backend.baseUrl}/feedback`);
      const submitBody = { content: 'proxy usage', version: '1.0.0', os: 'darwin', model: null };

      const directGateway = new FeedbackGateway(feedbackEndpoint, token, () => Promise.resolve(directFallback));
      const directId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      await directGateway.update(directId, { kind: 'cancel' });
      expect(directGateway.proxyUsed).toBe(false);
      expect(proxy.authorities).toEqual([]);

      const bypassGateway = new FeedbackGateway(feedbackEndpoint, token, () => Promise.resolve(loopbackBypass));
      const bypassId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      await bypassGateway.update(bypassId, { kind: 'cancel' });
      expect(bypassGateway.proxyUsed).toBe(false);
      expect(proxy.authorities).toEqual([]);

      const envGateway = new FeedbackGateway(feedbackEndpoint, token, undefined, true);
      const envId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      await envGateway.update(envId, { kind: 'cancel' });
      expect(envGateway.proxyUsed).toBe(false);
      expect(proxy.authorities).toEqual([]);

      const proxiedGateway = new FeedbackGateway(feedbackEndpoint, token, () => Promise.resolve(proxied));
      expect(proxiedGateway.proxyUsed).toBe(false);
      const feedbackId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      expect(await proxiedGateway.upload(feedbackId, file)).toBe(1);
      expect(proxiedGateway.proxyUsed).toBe(true);
      expect(proxy.authorities.length).toBeGreaterThanOrEqual(1);
      expect(proxy.authorities.every((authority) => authority === `127.0.0.1:${backendPort}`)).toBe(true);
      backend.verify();
    } finally {
      await directFallback?.close();
      await loopbackBypass?.close();
      await proxied?.close();
      await proxy.dispose();
      await backend.close();
    }
  });

  it('scopes proxy_used to each upload across cached PAC dispatchers and repeated gateway uploads', async () => {
    const path = join(home, 'scoped-proxy-usage-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    const proxy = await startConnectProxy();
    const cached = createPacProxyDispatcher([proxy.proxyUrl, undefined], { noProxy: '' });

    try {
      const feedbackEndpoint = new URL(`${backend.baseUrl}/feedback`);
      const resolveProxy = () => Promise.resolve(cached);
      const submitBody = { content: 'scoped proxy usage', version: '1.0.0', os: 'win32', model: null };

      const firstId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      const firstGateway = new FeedbackGateway(feedbackEndpoint, token, resolveProxy);
      expect(await firstGateway.upload(firstId, file)).toBe(1);
      expect(firstGateway.proxyUsed).toBe(true);

      await proxy.closeConnections();

      const secondId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      const secondGateway = new FeedbackGateway(feedbackEndpoint, token, resolveProxy);
      expect(await secondGateway.upload(secondId, file)).toBe(2);
      expect(secondGateway.proxyUsed).toBe(false);

      const thirdId = assertSubmittedFeedbackId(await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody));
      expect(await firstGateway.upload(thirdId, file)).toBe(3);
      expect(firstGateway.proxyUsed).toBe(false);

      backend.verify();
    } finally {
      await cached?.close();
      await proxy.dispose();
      await backend.close();
    }
  });

  async function connectRemoteFeedbackHost() {
    const remoteFeedbackRequests: string[] = [];
    const remoteGateway = createServer((req, res) => {
      remoteFeedbackRequests.push(req.url ?? '');
      res.writeHead(409).end();
    });
    await new Promise<void>((resolve) => remoteGateway.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => {
      remoteGateway.close(() => resolve());
    }));
    const address = remoteGateway.address();
    if (address === null || typeof address === 'string') throw new Error('No remote feedback gateway port.');    const remoteHome = await mkdtemp(join(home, 'remote-'));
    cleanups.push(() => rm(remoteHome, { recursive: true, force: true }));
    const remoteToken = 'test-remote-feedback-access-token';
    const oauth: IOAuthService = {
      ...server.core.accessor.get(IOAuthService),
      resolveTokenProvider: () => ({ getAccessToken: async () => remoteToken }),
      getCachedAccessToken: async () => remoteToken,
    };
    const remote = await startServer({
      hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: remoteHome,
      configPath: join(home, 'config.toml'), logLevel: 'silent', skipInstanceRegistry: true,
      env: { ...process.env, KIMI_CODE_FEEDBACK_BASE_URL: `http://127.0.0.1:${address.port}/coding/v1/` },
      seeds: [[IOAuthService, oauth]],
    });
    cleanups.push(() => remote.close());
    const remoteOrigin = `http://127.0.0.1:${remote.port}`;
    const forwarded: Parameters<HostSession['request']>[0][] = [];
    const forward = async ({ method, path, headers, body, signal }: Parameters<HostSession['request']>[0]) => {
      forwarded.push({ method, path, headers, body, signal });
      const forwardedHeaders = new Headers(authHeaders(remote));
      for (const [key, value] of Object.entries(headers)) {
        if (value !== undefined) forwardedHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const response = await fetch(remoteOrigin + path, { method, headers: forwardedHeaders, body: body && new Uint8Array(body), signal });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) };
    };
    const originalConnect = server.hostBridges.connect.bind(server.hostBridges);
    server.hostBridges.connect = async () => ({
      request: forward,
      openWebSocket: () => { throw new Error('Unexpected WebSocket.'); },
    });
    cleanups.push(() => {
      server.hostBridges.connect = originalConnect;
    });
    return {
      remote,
      remoteHome,
      forward,
      forwarded,
      remoteFeedbackRequests,
      connectCalls: [] as string[],
      originalConnect,
    };
  }

  it('attaches a remote-only session to the global feedback created on this host', async () => {
    const { remote, remoteHome, forwarded, remoteFeedbackRequests } = await connectRemoteFeedbackHost();
    const connect = server.hostBridges.connect.bind(server.hostBridges);
    const connectSpy: string[] = [];
    server.hostBridges.connect = async (id: string) => {
      connectSpy.push(id);
      return connect(id);
    };
    cleanups.push(() => {
      server.hostBridges.connect = connect;
    });
    const createdSession = await fetch(`http://127.0.0.1:${remote.port}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(remote, { 'content-type': 'application/json' }),
      body: JSON.stringify({ metadata: { cwd: remoteHome } }),
    });
    const { data: session } = await createdSession.json() as { data: { id: string; workspace_id: string } };
    const sessionDir = sessionDirOf(remoteHome, `sessions/${session.workspace_id}`, session.id);
    await writeFile(join(sessionDir, 'remote-only.txt'), 'This file belongs to the selected session.');
    const logs = join(remoteHome, 'logs');
    await mkdir(logs, { recursive: true });
    await writeFile(join(logs, 'kimi-code.log'), 'remote global log');
    await writeFile(join(logs, 'kimi-code-desktop.log'), 'remote desktop log');

    const { data: feedback } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'bug', content: 'Issue on a remote host', upload_session: true,
    });
    const path = `/feedback/${feedback.feedback_id}/attachments/session`;
    const attached = await request<{ upload_id: number }>('POST', path, { session_id: session.id, host_id: 'example' });
    expect(attached.code, JSON.stringify(attached)).toBe(0);
    expect(connectSpy).toEqual(['example']);
    const [prepare, download, remove] = forwarded;
    const downloadPath = download?.path;
    expect(prepare).toMatchObject({ method: 'POST', path: '/api/v1/feedback/session-archives' });
    expect(prepare?.body).toBeDefined();
    expect(JSON.parse(prepare!.body!.toString())).toEqual({ session_id: session.id });
    expect(download).toBeDefined();
    expect(download).toMatchObject({
      method: 'GET', path: expect.stringMatching(/^\/api\/v1\/files\/[^/]+$/),
      headers: { range: expect.stringMatching(/^bytes=0-\d+$/) },
    });
    expect(remove).toMatchObject({ method: 'DELETE', path: downloadPath });
    expect(forwarded).toHaveLength(3);
    const deleted = await fetch(`http://127.0.0.1:${remote.port}${downloadPath}`, { headers: authHeaders(remote) });
    expect(await deleted.json()).toMatchObject({ code: ErrorCode.FILE_NOT_FOUND });
    expect(uploads.get(attached.data.upload_id)).toMatchObject({ feedback_id: feedback.feedback_id, file_name: 'session.zip' });
    const archive = receivedParts.get(attached.data.upload_id)?.bytes;
    expect(archive?.includes(Buffer.from('remote-only.txt'))).toBe(true);
    for (const forbidden of ['logs/global/kimi-code.log', 'logs/kimi-desktop.log', 'logs/kimi-web.jsonl']) {
      expect(archive?.includes(Buffer.from(forbidden))).toBe(false);
    }
    expect(completed.at(-1)).toMatchObject({ upload_id: attached.data.upload_id });

    const previousUploads = uploads.size;
    const missing = await request('POST', path, { session_id: 'missing-session', host_id: 'example' });
    expect(missing.code).toBe(ErrorCode.SESSION_NOT_FOUND);
    expect(forwarded).toHaveLength(4);
    expect(uploads.size).toBe(previousUploads);
    expect(remoteFeedbackRequests).toEqual([]);
  });

  it('cancels the remote archive export when the feedback client disconnects', async () => {
    const { remote, remoteFeedbackRequests } = await connectRemoteFeedbackHost();
    const exportService = remote.core.accessor.get(ISessionExportService);
    const originalExport = exportService.export;
    const started = new Promise<AbortSignal>((resolve) => {
      exportService.export = async (_input, options) => {
        const signal = options?.signal;
        expect(signal).toBeDefined();
        resolve(signal!);
        await once(signal!, 'abort');
        throw new Error('Session export cancelled.');
      };
    });
    cleanups.push(() => {
      exportService.export = originalExport;
    });
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'other', content: 'Cancel the attachment', upload_session: true,
    });
    const previousUploads = uploads.size;
    const client = new AbortController();
    cleanups.push(() => client.abort());
    const response = fetch(`http://127.0.0.1:${server.port}/api/v1/feedback/${data.feedback_id}/attachments/session`, {
      method: 'POST', headers: authHeaders(server, { 'content-type': 'application/json' }), signal: client.signal,
      body: JSON.stringify({ host_id: 'example', session_id: 'example-session' }),
    });
    const remoteSignal = await Promise.race([
      started,
      response.then(async (result) => { throw new Error(await result.text()); }),
    ]);
    const stopped = once(remoteSignal, 'abort');
    client.abort();
    await expect(response).rejects.toMatchObject({ name: 'AbortError' });
    await stopped;
    expect(uploads.size).toBe(previousUploads);
    expect(remoteFeedbackRequests).toEqual([]);  });

  it('rates the selected historical turn, updates that rating, and uploads a session without diagnostics', async () => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    async function replyTo(text: string, count: number, modelAlias: 'stub' | 'alternate'): Promise<{ turnId: string; replyId: string }> {
      const prompt = await request('POST', `/sessions/${session.id}/prompts`, {
        content: [{ type: 'text', text }], model: modelAlias, permission_mode: 'yolo',
      });
      expect(prompt.code).toBe(0);
      return waitFor(async () => {
        const { data } = await request<{ turns: { turn_id: string; status: string; items: { item_id: string; type: string }[] }[] }>(
          'GET', `/sessions/${session.id}/agents/${MAIN_AGENT_ID}/turns`,
        );
        const replies = data.turns.filter((turn) =>
          turn.status === 'ended' && turn.items.some((item) => item.type === 'assistant_message'),
        );
        expect(replies).toHaveLength(count);
        const last = replies.at(-1);
        const reply = last?.items.findLast((item) => item.type === 'assistant_message');
        if (last === undefined || reply === undefined) throw new Error('No reply to rate.');
        return { turnId: last.turn_id, replyId: reply.item_id };
      });
    }

    model.script(withRequestId('request-1', say('First reply.')));
    managed.script(withRequestId('request-2', say('Second reply.')));
    const historical = await replyTo('first prompt', 1, 'stub');
    const newer = await replyTo('second prompt', 2, 'alternate');
    const newerRating = await request('POST', '/feedback', {
      kind: 'turn', session_id: session.id, turn_id: newer.turnId, reply_id: newer.replyId, rating: 'up',
    });
    expect(newerRating.code).toBe(0);
    expect(created.at(-1)).toMatchObject({
      content: 'null',
      model: 'different-model',
      info: { request_id: 'request-2', is_kfc: true },
    });
    await closeSessionById(server.core.accessor, session.id);
    const target = { kind: 'turn', session_id: session.id, turn_id: historical.turnId, reply_id: historical.replyId, rating: 'down' };
    expect((await request('POST', '/feedback', { ...target, turn_id: 'missing' })).code).toBe(ErrorCode.TURN_NOT_FOUND);
    expect((await request('POST', '/feedback', { ...target, reply_id: 'missing' })).code).toBe(ErrorCode.TURN_NOT_FOUND);
    const result = await request<{ feedback_id: number }>('POST', '/feedback', target);
    expect(result.code).toBe(0);
    expect(created.at(-1)).toMatchObject({
      session_id: session.id,
      content: 'null',
      model: 'stub',
      info: { kind: 'turn', source: 'rating', rating: 'down', turn_id: historical.turnId, reply_id: historical.replyId, request_id: 'request-1', model_id: 'stub', provider: 'openai', is_kfc: false },
    });
    const path = `/feedback/${result.data.feedback_id}`;
    expect((await request('PATCH', path, { kind: 'details', reasons: ['incorrect'], content: 'Wrong answer', upload_session: true })).code).toBe(0);
    expect(updates.at(-1)).toEqual({
      feedback_id: result.data.feedback_id, content: 'Wrong answer', info: { reasons: ['incorrect'], upload_session: true },
    });

    const logs = join(home, 'logs');
    await mkdir(logs, { recursive: true });
    await writeFile(join(logs, 'kimi-code.log'), 'global log that was not selected');
    await writeFile(join(logs, 'kimi-code-desktop.log'), 'desktop log that was not selected');

    const previousParts = receivedParts.size;
    const rejected = await request('POST', '/feedback/999/attachments/session', { session_id: session.id });
    expect(rejected.code).toBe(ErrorCode.FEEDBACK_REJECTED);
    expect(receivedParts.size).toBe(previousParts);
    const attached = await request<{ upload_id: number }>('POST', `${path}/attachments/session`, { session_id: session.id });
    expect(attached.code, JSON.stringify(attached)).toBe(0);
    expect(uploads.get(attached.data.upload_id)).toMatchObject({ feedback_id: result.data.feedback_id, file_name: 'session.zip' });
    const archive = receivedParts.get(attached.data.upload_id)?.bytes;
    expect(archive?.includes(Buffer.from('manifest.json'))).toBe(true);
    for (const forbidden of ['logs/global/kimi-code.log', 'logs/kimi-desktop.log', 'logs/kimi-web.jsonl']) {
      expect(archive?.includes(Buffer.from(forbidden))).toBe(false);
    }
    expect((await request('PATCH', path, { kind: 'cancel' })).code).toBe(0);
    expect(updates.at(-1)).toEqual({ feedback_id: result.data.feedback_id, info: { cancel: true } });
  });

  async function completedTurn(sessionId: string, text: string) {
    return waitFor(async () => {
      const { data } = await request<{ turns: { turn_id: string; status: string; items: { item_id: string; type: string; text?: string }[] }[] }>(
        'GET', `/sessions/${sessionId}/agents/${MAIN_AGENT_ID}/turns`,
      );
      const row = data.turns.find((turn) => turn.status === 'ended' && turn.items.some((item) => item.text === text));
      if (row === undefined) throw new Error(`Waiting for reply "${text}": ${JSON.stringify(data.turns)}`);
      return row;
    });
  }

  function delegate(background = false): ReplyStep {
    return agent(
      { description: 'Review example', prompt: 'Review the example.', run_in_background: background },
      { id: 'delegate', text: 'I will consult a helper.' },
    );
  }

  async function rateDelegatedReplies(prefix: 'recorded' | 'legacy') {
    const { data: session } = await request<{ id: string; workspace_id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    model.script(
      withRequestId(`${prefix}-delegate`, delegate()),
      withRequestId(`${prefix}-final`, say('The review is complete.')),
    );
    managed.script(withRequestId(`${prefix}-helper`, say('The helper reviewed the example.')));
    const prompt = await request('POST', `/sessions/${session.id}/prompts`, {
      content: [{ type: 'text', text: 'Review with a helper.' }], model: 'stub', permission_mode: 'yolo',
    });
    expect(prompt.code).toBe(0);
    const turn = await completedTurn(session.id, 'The review is complete.');
    await closeSessionById(server.core.accessor, session.id);
    if (prefix === 'legacy') {
      const dir = sessionDirOf(home, `sessions/${session.workspace_id}`, session.id);
      const wire = join(dir, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
      const lines = (await readFile(wire, 'utf8')).split('\n').map((line) => {
        if (line === '') return line;
        const record = JSON.parse(line) as Record<string, unknown>;
        if (record['type'] !== 'turn.ended') return line;
        delete record['modelSteps'];
        delete record['replyModel'];
        return JSON.stringify(record);
      });
      await writeFile(wire, lines.join('\n'));
    }
    const rate = async (text: string) => {
      const replyId = turn.items.find((item) => item.text === text)?.item_id;
      expect(replyId).toBeDefined();
      const rating = await request('POST', '/feedback', { kind: 'turn', session_id: session.id, turn_id: turn.turn_id, reply_id: replyId, rating: 'up' });
      expect(rating.code).toBe(0);
      return created.at(-1);
    };
    const final = await rate('The review is complete.');
    const earlier = await rate('I will consult a helper.');
    return { final, earlier };
  }

  it('recovers only recorded identifiers when reopening a session without model steps', async () => {
    const { final, earlier } = await rateDelegatedReplies('legacy');
    expect(final).toMatchObject({ model: null, info: { request_id: 'legacy-final' } });
    expect(final).not.toHaveProperty('info.is_kfc');
    expect(final).not.toHaveProperty('info.participating_models');
    expect(earlier).toHaveProperty('model', null);
    expect(earlier).not.toHaveProperty('info.request_id');
  });

  it('attributes the selected reply to the recorded step and its dispatched models after reopening', async () => {
    const { final, earlier } = await rateDelegatedReplies('recorded');
    const main = { role: 'step', provider: 'openai', model_id: 'stub', is_kfc: false };
    const child = { role: 'subagent', provider: 'openai', model_id: 'different-model', is_kfc: true };
    expect(final).toMatchObject({
      info: {
        model_id: 'stub', is_kfc: false, request_id: 'recorded-final',
        participating_models: [{ ...main, step: 1 }, { ...child, step: 1 }, { ...main, step: 2 }],
      },
    });
    expect(earlier).toMatchObject({
      info: { request_id: 'recorded-delegate', participating_models: [{ ...main, step: 1 }, { ...child, step: 1 }] },
    });
  });

  it('records a dispatched background model before it returns and keeps it out of a later reply', async () => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    model.script(
      withRequestId('background-delegate', delegate(true)),
      withRequestId('background-running', say('The helper is running.')),
      withRequestId('separate-reply', say('A separate reply.')),
      withRequestId('background-notification', say('The helper has finished.')),
    );
    managed.script(held('background-result', withRequestId('background-helper', say('A later helper result.'))));
    const result = model.hold('background-result');
    try {
      const base = `/sessions/${session.id}`;
      await request('POST', `${base}/prompts`, { content: [{ type: 'text', text: 'Start a background helper.' }], permission_mode: 'yolo' });
      const first = await completedTurn(session.id, 'The helper is running.');
      await result.reached();
      const rate = async (turnId: string) => {
        const rating = await request('POST', '/feedback', { kind: 'turn', session_id: session.id, turn_id: turnId, rating: 'up' });
        expect(rating.code).toBe(0);
        return created.at(-1);
      };
      const main = { role: 'step', model_id: 'stub', is_kfc: false };
      expect(await rate(first.turn_id)).toMatchObject({ info: {
        request_id: 'background-running',
        participating_models: [{ ...main, step: 1 }, { role: 'subagent', model_id: 'different-model', is_kfc: true }, { ...main, step: 2 }],
      } });
      await request('POST', `${base}/prompts`, { content: [{ type: 'text', text: 'A separate question.' }], permission_mode: 'yolo' });
      const next = await completedTurn(session.id, 'A separate reply.');
      expect(await rate(next.turn_id)).toMatchObject({ info: { request_id: 'separate-reply', participating_models: [{ ...main, step: 1 }] } });
    } finally {
      result.release();
    }
    await completedTurn(session.id, 'The helper has finished.');
  });
});









