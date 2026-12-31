import { createHash } from 'node:crypto';
import { getEventListeners, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as timerPromisesSetTimeout } from 'node:timers/promises';

import { closeSessionById, getLiveSessionById, IAgentLifecycleService, IAgentLoopService, IOAuthService, ISessionExportService, ITelemetryService, MAIN_AGENT_ID, sessionDirOf } from '@moonshot-ai/agent-core-v2';
import { createPacProxyDispatcher } from '@moonshot-ai/agent-core-v2/_base/utils/proxy';
import {
  FileTokenStorage,
  OAuthUnauthorizedError,
  resolveKimiCodeOAuthRef,
  resolveKimiTokenStorageName,
} from '@moonshot-ai/kimi-code-account';
import { FEEDBACK_COMPLETE_TIMEOUT_MS } from '@moonshot-ai/agent-core-v2/features/feedback/feedbackUploadClient';
import {
  FEEDBACK_PRESIGN_TIMEOUT_MS,
  FEEDBACK_REQUEST_TIMEOUT_MS,
  fetchSubmitFeedback,
} from '@moonshot-ai/agent-core-v2/features/feedback/feedbackClient';
import { installNetworkGuard, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { agent, createFakeModel, held, say, type ReplyStep } from '@moonshot-ai/testkit/model';
import { createKimiServices, serviceError, startHttpProxy, startKimiServices } from '@moonshot-ai/testkit/services';
import { afterAll, afterEach, assert, beforeAll, beforeEach, describe, expect, it, onTestFinished, type TestContext, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type { ConversationService } from '../src/services/conversation/conversationService';
import { classifyFeedbackUploadError, FEEDBACK_PART_TIMEOUT_MS, FeedbackGateway, readFeedbackFile } from '../src/services/feedback/feedbackService';
import type { HostSession } from '../src/services/hosts/hostSession';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

const token = 'test-feedback-access-token';

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn((ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve(value);
      }, ms);
      signal?.addEventListener('abort', abort, { once: true });
    })),
}));

it('sends feedback to the configured managed deployment with its scoped OAuth credentials', async ({ onTestFinished }) => {
  const kimi = await startKimiServices({ accessToken: token });
  onTestFinished(() => kimi.close());
  const network = installNetworkGuard();
  onTestFinished(() => { network.uninstall(); });
  const baseUrl = kimi.baseUrl;
  const oauthHost = 'https://auth.example.test';
  const ref = resolveKimiCodeOAuthRef({ baseUrl, oauthHost });
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-deployment-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'config.toml'), (`[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
oauth = { storage = "file", key = "${ref.key}", oauth_host = "${oauthHost}" }
` + '\n[prompt_prediction]\nenabled = false\n'));
  await new FileTokenStorage(join(home, 'credentials')).save(resolveKimiTokenStorageName({ oauthKey: ref.key }), {
    accessToken: token, refreshToken: 'test-refresh', expiresAt: Math.floor(Date.now() / 1_000) + 3_600,
    expiresIn: 3_600, scope: '', tokenType: 'Bearer',
  });
  vi.stubEnv('KIMI_CODE_BASE_URL', undefined);
  vi.stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', undefined);
  vi.stubEnv('KIMI_OAUTH_HOST', undefined);
  const server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent', skipInstanceRegistry: true });
  onTestFinished(() => server.close());
  const result = await server.app.inject({
    method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
    payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Deployment feedback' },
  });
  expect(result.json()).toMatchObject({ code: 0, data: { feedback_id: 1 } });
  expect(kimi.requests().map((request) => request.endpoint)).toEqual(['feedback']);
  kimi.verify();
  network.assertNoViolations();
});

it('wires feedbackProxy and export lock counters through upload telemetry, keeps loopback bypass unproxied, and classifies presign timeouts', async ({ onTestFinished }) => {
  const kimi = await startKimiServices({ accessToken: token });
  onTestFinished(() => kimi.close());
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-proxy-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const oauth: IOAuthService = {
    _serviceBrand: undefined,
    onDidChangeIdentity: () => ({ dispose: () => {} }),
    notifyIdentityChanged: () => {},
    startLogin: async () => { throw new Error('Unexpected OAuth login.'); },
    getFlow: () => undefined,
    cancelLogin: async () => { throw new Error('Unexpected OAuth cancellation.'); },
    logout: async () => { throw new Error('Unexpected OAuth logout.'); },
    status: async () => ({ loggedIn: true }),
    refreshOAuthProviderModels: async () => ({ changed: [], unchanged: [], failed: [] }),
    getManagedUsage: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    getManagedUserInfo: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    listManagedWorkspaces: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    switchManagedWorkspace: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    listQuotaResetCards: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    getQuotaResetCardEligibility: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    useQuotaResetCard: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    resolveTokenProvider: () => ({ getAccessToken: async () => token }),
    getCachedAccessToken: async () => token,
    resolveIdentity: async () => null,
    getRegion: () => 'mainland-cn',
    getRegionAsync: async () => 'mainland-cn',
  };
  const events: Array<Record<string, unknown>> = [];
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
    seeds: [[IOAuthService, oauth]],
    feedbackProxy: async () => 'http://127.0.0.1:3128',
  });
  onTestFinished(() => server.close());
  server.core.accessor.get(ITelemetryService).addAppender({
    track: (record) => {
      if (record.event === 'feedback_attachment_upload') events.push({ ...record.properties });
    },
  });

  const createdSession = await server.app.inject({
    method: 'POST', url: '/api/v1/sessions', headers: authHeaders(server), payload: { metadata: { cwd: home } },
  });
  const { id: sessionId } = createdSession.json<{ data: { id: string } }>().data;
  const createdFeedback = await server.app.inject({
    method: 'POST', url: '/api/v1/feedback', headers: authHeaders(server),
    payload: { kind: 'global', source: 'sidebar', category: 'bug', content: 'Proxy telemetry', upload_session: true },
  });
  const { feedback_id: feedbackId } = createdFeedback.json<{ data: { feedback_id: number } }>().data;

  const exportService = server.core.accessor.get(ISessionExportService);
  const realExport = exportService.export.bind(exportService);
  const exportSpy = vi.spyOn(exportService, 'export').mockImplementationOnce(async (input, options) => ({
    ...(await realExport(input, options)),
    skippedFiles: 2,
    lockRetries: 3,
  }));
  onTestFinished(() => exportSpy.mockRestore());

  kimi.failNextStorage(serviceError(503, 'busy'));
  const realFetch = globalThis.fetch;
  const seenDispatchers: unknown[] = [];
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { dispatcher, ...rest } = (init ?? {}) as RequestInit & { dispatcher?: unknown };
    seenDispatchers.push(dispatcher);
    return realFetch(input, rest);
  });

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  vi.mocked(timerPromisesSetTimeout).mockClear();
  const attached = server.app.inject({
    method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
    payload: { session_id: sessionId },
  });
  await vi.waitFor(() => expect(timerPromisesSetTimeout).toHaveBeenCalledWith(1_000, undefined, expect.anything()));
  expect(kimi.requests('storage')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  const succeeded = await attached;

  expect(succeeded.json()).toMatchObject({ code: 0, data: { upload_id: 1 } });
  expect(seenDispatchers.length).toBeGreaterThanOrEqual(4);
  for (const dispatcher of seenDispatchers) expect(dispatcher).toBeDefined();
  expect(events.at(-1)).toMatchObject({
    emitter: 'server', attachment_kind: 'session', stage: 'complete', outcome: 'succeeded',
    proxy_used: false, part_retries: 1, skipped_files: 2, lock_retries: 3,
  });

  seenDispatchers.length = 0;
  const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
  onTestFinished(() => timeoutSpy.mockRestore());
  const presignHold = kimi.holdNext('upload-url');
  const failedUpload = server.app.inject({
    method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
    payload: { session_id: sessionId },
  });
  await presignHold.reached();
  expect(timeoutSpy).toHaveBeenCalledWith(FEEDBACK_PRESIGN_TIMEOUT_MS);
  await vi.advanceTimersByTimeAsync(FEEDBACK_PRESIGN_TIMEOUT_MS);
  const failed = await failedUpload;
  expect(presignHold.isReached).toBe(true);
  expect(failed.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
  expect(seenDispatchers[0]).toBeDefined();
  expect(events.at(-1)).toMatchObject({
    emitter: 'server', attachment_kind: 'session', stage: 'presign', outcome: 'failed',
    proxy_used: false, error_class: 'timeout', error_code: String(ErrorCode.INTERNAL_ERROR),
  });
  expect(JSON.stringify(events)).not.toContain('3128');
  kimi.verify();
});

it('fails closed without direct requests when system proxy resolution rejects', async ({ onTestFinished }) => {
  const kimi = await startKimiServices({ accessToken: token });
  onTestFinished(() => kimi.close());
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-proxy-fail-closed-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const oauth: IOAuthService = {
    _serviceBrand: undefined,
    onDidChangeIdentity: () => ({ dispose: () => {} }),
    notifyIdentityChanged: () => {},
    startLogin: async () => { throw new Error('Unexpected OAuth login.'); },
    getFlow: () => undefined,
    cancelLogin: async () => { throw new Error('Unexpected OAuth cancellation.'); },
    logout: async () => { throw new Error('Unexpected OAuth logout.'); },
    status: async () => ({ loggedIn: true }),
    refreshOAuthProviderModels: async () => ({ changed: [], unchanged: [], failed: [] }),
    getManagedUsage: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    getManagedUserInfo: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    listManagedWorkspaces: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    switchManagedWorkspace: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    listQuotaResetCards: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    getQuotaResetCardEligibility: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    useQuotaResetCard: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
    resolveTokenProvider: () => ({ getAccessToken: async () => token }),
    getCachedAccessToken: async () => token,
    resolveIdentity: async () => null,
    getRegion: () => 'mainland-cn',
    getRegionAsync: async () => 'mainland-cn',
  };
  const events: Array<Record<string, unknown>> = [];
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
    seeds: [[IOAuthService, oauth]],
    feedbackProxy: async () => { throw proxyError; },
  });
  onTestFinished(() => server.close());
  server.core.accessor.get(ITelemetryService).addAppender({
    track: (record) => {
      if (record.event === 'feedback_attachment_upload') events.push({ ...record.properties });
    },
  });
  const fetchSpy = vi.fn(globalThis.fetch);
  vi.stubGlobal('fetch', fetchSpy);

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
});

it.each([
  { unreadable: 'deleted archive', code: 'ENOENT', asDirectory: false },
  { unreadable: 'archive replaced by a directory', code: 'EISDIR', asDirectory: true },
])('keeps a $unreadable failure during delayed storage proxy resolution inside part retries and fs telemetry', async ({ code, asDirectory }) => {
  const kimi = await startKimiServices({ accessToken: token });
  const home = await mkdtemp(join(tmpdir(), 'kimi-feedback-unreadable-'));
  const pacScriptPath = join(home, 'proxy.pac');
  await writeFile(pacScriptPath, 'function FindProxyForURL() { return "DIRECT"; }');
  let server: RunningServer | undefined;
  let exportedPath: string | undefined;
  const feedbackProxy = vi.fn(async (url: string) => {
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
  const events: Array<Record<string, unknown>> = [];

  try {
    const oauth: IOAuthService = {
      _serviceBrand: undefined,
      onDidChangeIdentity: () => ({ dispose: () => {} }),
      notifyIdentityChanged: () => {},
      startLogin: async () => { throw new Error('Unexpected OAuth login.'); },
      getFlow: () => undefined,
      cancelLogin: async () => { throw new Error('Unexpected OAuth cancellation.'); },
      logout: async () => { throw new Error('Unexpected OAuth logout.'); },
      status: async () => ({ loggedIn: true }),
      refreshOAuthProviderModels: async () => ({ changed: [], unchanged: [], failed: [] }),
      getManagedUsage: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      getManagedUserInfo: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      listManagedWorkspaces: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      switchManagedWorkspace: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      listQuotaResetCards: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      getQuotaResetCardEligibility: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      useQuotaResetCard: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      resolveTokenProvider: () => ({ getAccessToken: async () => token }),
      getCachedAccessToken: async () => token,
      resolveIdentity: async () => null,
      getRegion: () => 'mainland-cn',
      getRegionAsync: async () => 'mainland-cn',
    };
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
      seeds: [[IOAuthService, oauth]],
      feedbackProxy,
    });
    server.core.accessor.get(ITelemetryService).addAppender({
      track: (record) => {
        if (record.event === 'feedback_attachment_upload') events.push({ ...record.properties });
      },
    });
    const exportService = server.core.accessor.get(ISessionExportService);
    const realExport = exportService.export.bind(exportService);
    vi.spyOn(exportService, 'export').mockImplementation(async (input, options) => {
      exportedPath = input.outputPath;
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

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.mocked(timerPromisesSetTimeout).mockClear();
    const pendingFailed = server.app.inject({
      method: 'POST', url: `/api/v1/feedback/${feedbackId}/attachments/session`, headers: authHeaders(server),
      payload: { session_id: sessionId },
    });
    for (let retry = 1; retry <= 3; retry += 1) {
      await vi.waitFor(() => expect(vi.mocked(timerPromisesSetTimeout)).toHaveBeenCalledTimes(retry));
      expect(vi.mocked(timerPromisesSetTimeout)).toHaveBeenLastCalledWith(1_000 * 2 ** (retry - 1), undefined, expect.anything());
      await vi.advanceTimersByTimeAsync(1_000 * 2 ** (retry - 1));
    }
    const failed = await pendingFailed;
    expect(failed.json()).toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    expect(feedbackProxy.mock.calls.filter(([target]) => target.includes('/storage/'))).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({
      emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'upload', outcome: 'failed',
      feedback_id: feedbackId, error_class: 'fs', error_code: code, part_count: 1, part_retries: 3, size_bucket: '<1mb',
    });
    expect(JSON.stringify(events)).not.toContain('session.zip');
    expect(JSON.stringify(events)).not.toContain('kimi-feedback-');
    expect(kimi.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
    kimi.verify();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await server?.close();
    await kimi.close();
    await rm(home, { recursive: true, force: true });
  }
});

function withRequestId(id: string, step: ReplyStep): ReplyStep {
  return { ...step, headers: { 'x-request-id': id } };
}

describe('desktop feedback', () => {
  let server: RunningServer;
  let home: string;
  let signedIn = true;
  const kimi = createKimiServices({ accessToken: token });
  const created = () => kimi.feedback().map((feedback) => feedback.body);
  const updates = () => kimi.requests('feedback-update').map((request) => request.json);
  const completed = () => kimi.requests('upload-complete').map((request) => request.json);
  const uploads = () => kimi.feedback().flatMap((feedback) => feedback.uploads);
  const uploadRequest = (id: number) => uploads().find((upload) => upload.id === id)?.request;
  const storedPartCount = () => uploads().filter((upload) => upload.bytes !== undefined).length;
  const storedPart = (id: number) => {
    const upload = uploads().find((candidate) => candidate.id === id);
    return upload?.bytes === undefined ? undefined : { method: upload.method, bytes: Buffer.from(upload.bytes) };
  };
  const uploadEvents: Array<{ context: Record<string, unknown>; properties: Record<string, unknown> }> = [];
  const lastUploadEvent = () => uploadEvents.at(-1);
  const model = createFakeModel();
  const managed = model.route('managed', req => req.path.startsWith('/managed/'));

  beforeAll(async () => {
    await kimi.listen();
    await model.listen();
    const managedBaseUrl = `${model.origin}/managed/v1`;
    vi.stubEnv('KIMI_CODE_BASE_URL', managedBaseUrl);
    vi.stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', `${kimi.baseUrl}/`);
    vi.stubEnv('KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START', '0');
    vi.stubEnv('KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS', '0');
    home = await mkdtemp(join(tmpdir(), 'kimi-feedback-test-'));
    await writeFile(join(home, 'config.toml'), (`default_model = "stub"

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

[secondary_model.models]
alternate = ""
` + '\n[prompt_prediction]\nenabled = false\n'));
    const oauth: IOAuthService = {
      _serviceBrand: undefined,
      onDidChangeIdentity: () => ({ dispose: () => {} }),
      notifyIdentityChanged: () => {},
      startLogin: async () => { throw new Error('Unexpected OAuth login.'); },
      getFlow: () => undefined,
      cancelLogin: async () => { throw new Error('Unexpected OAuth cancellation.'); },
      logout: async () => { throw new Error('Unexpected OAuth logout.'); },
      status: async () => ({ loggedIn: signedIn }),
      refreshOAuthProviderModels: async () => ({ changed: [], unchanged: [], failed: [] }),
      getManagedUsage: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      getManagedUserInfo: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      listManagedWorkspaces: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      switchManagedWorkspace: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      listQuotaResetCards: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      getQuotaResetCardEligibility: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      useQuotaResetCard: async () => ({ kind: 'error', message: 'Unavailable in this test.' }),
      resolveTokenProvider: () => ({
        getAccessToken: async () => {
          if (!signedIn) throw new OAuthUnauthorizedError('Not signed in.');
          return token;
        },
      }),
      getCachedAccessToken: async () => signedIn ? token : undefined,
      resolveIdentity: async () => null,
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
    server.core.accessor.get(ITelemetryService).addAppender({
      track: (record) => {
        if (record.event === 'feedback_attachment_upload') {
          uploadEvents.push({ context: { ...record.context }, properties: { ...record.properties } });
        }
      },
    });
  });

  beforeEach(() => {
    vi.stubEnv('KIMI_CODE_BASE_URL', `${model.origin}/managed/v1`);
    vi.stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', `${kimi.baseUrl}/`);
  });

  afterEach(() => {
    uploadEvents.length = 0;
    model.verify();
    kimi.verify();
  });

  afterAll(async () => {
    await server?.close();
    await model.close();
    await kimi.close();
    if (home !== undefined) await rm(home, { recursive: true, force: true });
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
      expect(created()).toEqual([]);
    } finally {
      signedIn = true;
    }

    const result = await request('POST', '/feedback', input);
    expect(result).toMatchObject({ code: 0, data: { feedback_id: 1 } });
    expect(created().at(-1)).toMatchObject({
      session_id: 'global',
      content: 'App issue',
      version: TEST_HOST_IDENTITY.version,
      info: { kind: 'global', source: 'sidebar', category: 'bug', client: 'desktop' },
    });
  });

  it.each([
    [400, ErrorCode.VALIDATION_FAILED, 'The feedback service rejected the submitted data.'],
    [422, ErrorCode.VALIDATION_FAILED, 'The feedback service rejected the submitted data.'],
    [401, ErrorCode.AUTH_TOKEN_UNAUTHORIZED, 'The feedback service did not authorize this operation.'],
    [403, ErrorCode.AUTH_TOKEN_UNAUTHORIZED, 'The feedback service did not authorize this operation.'],
    [409, ErrorCode.FEEDBACK_REJECTED, 'The feedback is unavailable or can no longer be changed.'],
    [413, ErrorCode.FILE_TOO_LARGE, 'The feedback attachment is too large.'],
    [500, ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.'],
  ])('explains why feedback was not accepted when the service answers %i', async (status, code, msg) => {
    const service = await startHttpFixture((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'internal detail' }));
    });
    onTestFinished(() => service.close());
    vi.stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', `${service.origin}/`);
    const result = await request('POST', '/feedback', { kind: 'global', source: 'sidebar', category: 'bug', content: 'App issue' });
    expect(result).toMatchObject({ code, msg, data: null });
  });

  it.each([
    'http://feedback.example.test/',
    'https://user:secret@feedback.example.test/',
  ])('never sends the sign-in token to the unsafe feedback address %s', async (address) => {
    vi.stubEnv('KIMI_CODE_FEEDBACK_BASE_URL', address);
    const result = await request('POST', '/feedback', { kind: 'global', source: 'sidebar', category: 'bug', content: 'App issue' });
    expect(result).toMatchObject({ code: ErrorCode.INTERNAL_ERROR, msg: 'Invalid feedback service URL.', data: null });
  });

  it('records the client and each upload choice without starting an upload', async () => {
    const previousUploads = uploads().length;
    const { code } = await request('POST', '/feedback', {
      kind: 'global', source: 'command', category: 'other', content: 'Feedback from a browser',
      session_id: 'example-session', upload_session: true, upload_logs: false,
    }, { 'x-kimi-client-ui-mode': 'web', 'x-kimi-client-version': '2.3.4', 'sec-ch-ua-platform': '"Windows"' });
    expect(code).toBe(0);
    expect(created().at(-1)).toMatchObject({ session_id: 'example-session', version: '2.3.4', os: 'Windows', info: { client: 'web', upload_session: true, upload_logs: false } });
    expect(uploads().length).toBe(previousUploads);
  });

  it('accepts exactly one attachment named file and uploads nothing otherwise', async () => {
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'command', category: 'bug', content: 'Wrong attachment',
    });
    const image = () => new Blob(['chosen image'], { type: 'image/png' });
    const forms = [new FormData(), new FormData(), new FormData(), new FormData()] as const;
    forms[0].append('picture', image(), 'image.png');
    forms[1].append('file', image(), 'first.png');
    forms[1].append('file', image(), 'second.png');
    forms[2].append('file', 'not a file');
    const before = uploads().length;
    for (const form of forms) {
      expect(await request('POST', `/feedback/${data.feedback_id}/attachments?kind=media`, form)).toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        msg: 'Send exactly one multipart file named file.',
      });
    }
    expect(uploads().length).toBe(before);
  });

  it('records menu as a global feedback source', async () => {
    const result = await request('POST', '/feedback', {
      kind: 'global', source: 'menu', category: 'suggestion', content: 'Feedback from Help menu',
    });
    expect(result.code).toBe(0);
    expect(created().at(-1)).toMatchObject({
      session_id: 'global',
      content: 'Feedback from Help menu',
      info: { kind: 'global', source: 'menu', category: 'suggestion', client: 'desktop' },
    });
  });

  it('records user_menu as a distinct global feedback source', async () => {
    const result = await request('POST', '/feedback', {
      kind: 'global', source: 'user_menu', category: 'bug', content: 'Feedback from account menu',
    });
    expect(result.code).toBe(0);
    expect(created().at(-1)).toMatchObject({
      session_id: 'global',
      content: 'Feedback from account menu',
      info: { kind: 'global', source: 'user_menu', category: 'bug', client: 'desktop' },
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
    expect(uploadRequest(result.data.upload_id)).toEqual({
      feedback_id: data.feedback_id,
      file_name: 'image.png',
      file_size: Buffer.byteLength('chosen image'),
      file_hash: createHash('sha256').update('chosen image').digest('hex'),
    });
    expect(storedPart(result.data.upload_id)).toEqual({ method: 'PUT', bytes: Buffer.from('chosen image') });
    expect(completed().at(-1)).toEqual({ upload_id: result.data.upload_id, parts: [{ part_number: 1, etag: `"testkit-etag-${String(result.data.upload_id)}"` }] });
    expect(lastUploadEvent()?.properties).toMatchObject({
      emitter: 'server', attachment_kind: 'media', stage: 'complete', outcome: 'succeeded',
      feedback_id: data.feedback_id, upload_id: result.data.upload_id,
      size_bytes: Buffer.byteLength('chosen image'), size_bucket: '<1mb', part_count: 1,
    });
    const invalid = new FormData();
    invalid.append('file', new Blob(['unexpected file type'], { type: 'text/plain' }), 'text.txt');
    expect((await request('POST', path, invalid)).code).toBe(ErrorCode.VALIDATION_FAILED);
    expect(lastUploadEvent()?.properties).toMatchObject({
      emitter: 'server', attachment_kind: 'media', stage: 'validation', outcome: 'failed',
      error_class: 'validation_failed', error_code: String(ErrorCode.VALIDATION_FAILED),
    });
    const oversized = new FormData();
    oversized.append('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/png' }), 'image.png');
    expect((await request('POST', path, oversized)).code).toBe(ErrorCode.FILE_TOO_LARGE);
    expect(lastUploadEvent()?.properties).toMatchObject({
      emitter: 'server', attachment_kind: 'media', stage: 'validation', outcome: 'failed',
      error_class: 'file_too_large', error_code: String(ErrorCode.FILE_TOO_LARGE),
    });
    expect((await request('POST', '/feedback/999/attachments?kind=media', form)).code).toBe(ErrorCode.FEEDBACK_REJECTED);
    expect(lastUploadEvent()?.properties).toMatchObject({
      emitter: 'server', attachment_kind: 'media', stage: 'presign', outcome: 'failed',
      feedback_id: 999, error_class: 'feedback_rejected', error_code: String(ErrorCode.FEEDBACK_REJECTED), http_status: 409,
    });
  });

  it('uses the signed POST method for a feedback attachment', async () => {
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'other', content: 'Example attachment',
    });
    kimi.uploadMethod('POST');
    onTestFinished(() => { kimi.uploadMethod('PUT'); });
    const form = new FormData();
    form.append('file', new Blob(['chosen image'], { type: 'image/png' }), 'image.png');
    const result = await request<{ upload_id: number }>('POST', `/feedback/${data.feedback_id}/attachments?kind=media`, form);
    expect(result.code).toBe(0);
    expect(storedPart(result.data.upload_id)).toEqual({ method: 'POST', bytes: Buffer.from('chosen image') });
    expect(completed().at(-1)).toEqual({ upload_id: result.data.upload_id, parts: [{ part_number: 1, etag: `"testkit-etag-${String(result.data.upload_id)}"` }] });
  });

  it('keeps a signed upload part active past one minute', async ({ onTestFinished }) => {
    const path = join(home, 'slow-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const slow = createKimiServices({ accessToken: token });
    vi.stubGlobal('fetch', slow.fetch);
    onTestFinished(async () => {
      await slow.close();
    });
    const submitted = await fetchSubmitFeedback(`${slow.baseUrl}/feedback`, token, { content: 'slow upload', version: '1.0.0', os: 'darwin', model: null });
    assert(submitted.kind === 'ok');
    const feedback = new FeedbackGateway(new URL(`${slow.baseUrl}/feedback`), token);
    const storage = slow.holdNext('storage');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const caller = new AbortController();
    const upload = feedback.upload(submitted.feedbackId, file, caller.signal);
    try {
      await storage.reached();
      vi.advanceTimersByTime(60_001);
      storage.release();
      await expect(upload).resolves.toBe(1);
    } finally {
      caller.abort();
      storage.release();
      await upload.catch(() => {});
    }
    expect(slow.requests('storage')).toHaveLength(1);
    const [stored] = slow.feedback()[0]?.uploads ?? [];
    expect(new TextDecoder().decode(stored?.bytes)).toBe('session');
    expect(stored?.completion).toEqual({ upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] });
    slow.verify();
  });

  it('times out a half-dead storage part after five minutes and recovers on retry', async ({ onTestFinished }) => {
    const path = join(home, 'half-dead-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const slow = createKimiServices({ accessToken: token });
    vi.stubGlobal('fetch', slow.fetch);
    onTestFinished(async () => {
      await slow.close();
    });
    const submitted = await fetchSubmitFeedback(`${slow.baseUrl}/feedback`, token, { content: 'stalled upload', version: '1.0.0', os: 'win32', model: null });
    assert(submitted.kind === 'ok');
    const feedback = new FeedbackGateway(new URL(`${slow.baseUrl}/feedback`), token);
    const stalled = slow.holdNext('storage');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const caller = new AbortController();
    onTestFinished(() => caller.abort());
    const upload = feedback.upload(submitted.feedbackId, file, caller.signal);
    try {
      await stalled.reached();
      await vi.advanceTimersByTimeAsync(FEEDBACK_PART_TIMEOUT_MS - 1_000);
      expect(feedback.partRetries).toBe(0);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(feedback.partRetries).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(upload).resolves.toBe(1);
    } finally {
      caller.abort();
      stalled.release();
      await upload.catch(() => {});
    }
    expect(slow.requests('storage')).toHaveLength(2);
    expect(slow.feedback()[0]?.uploads[0]?.completion).toEqual({ upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] });
    slow.verify();
  });

  it('retries a timed-out upload completion and finishes without re-uploading storage parts', async ({ onTestFinished }) => {
    const path = join(home, 'complete-retry-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const slow = createKimiServices({ accessToken: token });
    vi.stubGlobal('fetch', slow.fetch);
    onTestFinished(async () => {
      await slow.close();
    });
    const submitted = await fetchSubmitFeedback(`${slow.baseUrl}/feedback`, token, { content: 'complete retry', version: '1.0.0', os: 'win32', model: null });
    assert(submitted.kind === 'ok');
    const feedback = new FeedbackGateway(new URL(`${slow.baseUrl}/feedback`), token);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    onTestFinished(() => timeoutSpy.mockRestore());
    const firstComplete = slow.holdNext('upload-complete');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    vi.mocked(timerPromisesSetTimeout).mockClear();

    const upload = feedback.upload(submitted.feedbackId, file);
    await firstComplete.reached();
    expect(timeoutSpy).toHaveBeenCalledWith(FEEDBACK_COMPLETE_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(FEEDBACK_COMPLETE_TIMEOUT_MS);
    await vi.waitFor(() => expect(vi.mocked(timerPromisesSetTimeout)).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(upload).resolves.toBe(1);

    expect(slow.requests('upload-complete')).toHaveLength(2);
    expect(slow.requests('storage')).toHaveLength(1);
    expect(slow.feedback()[0]?.uploads[0]?.completion).toEqual({ upload_id: 1, parts: [{ part_number: 1, etag: '"testkit-etag-1"' }] });
    slow.verify();
  });

  it('retries transient proxy resolution failures during upload completion without re-uploading parts', async ({ onTestFinished }) => {
    const path = join(home, 'complete-proxy-retry-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(() => backend.close());
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'complete proxy retry', version: '1.0.0', os: 'darwin', model: null });
    assert(submitted.kind === 'ok');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const endpoint = new URL(`${backend.baseUrl}/feedback`);

    for (const mode of ['reject', 'timeout'] as const) {
      let stage = 'presign';
      let completeAttempts = 0;
      let notifyFirstComplete!: () => void;
      const firstComplete = new Promise<void>((resolve) => { notifyFirstComplete = resolve; });
      const resolveProxy = vi.fn(async () => {
        if (stage !== 'complete') return undefined;
        completeAttempts += 1;
        if (completeAttempts > 1) return undefined;
        notifyFirstComplete();
        if (mode === 'reject') {
          throw Object.assign(new Error('transient PAC failure'), { code: 'ERR_FEEDBACK_PROXY_RESOLUTION' });
        }
        return new Promise<undefined>(() => {});
      });
      const gateway = new FeedbackGateway(endpoint, token, resolveProxy);
      const beforeCompletes = backend.requests('upload-complete').length;
      const beforeParts = backend.requests('storage').length;

      const upload = gateway.upload(submitted.feedbackId, file, undefined, (nextStage) => { stage = nextStage; });
      await firstComplete;
      expect(completeAttempts).toBe(1);
      if (mode === 'timeout') {
        await vi.advanceTimersByTimeAsync(FEEDBACK_COMPLETE_TIMEOUT_MS);
      }
      await vi.advanceTimersByTimeAsync(1_000);

      const uploadId = await upload;
      expect(uploadId).toBeGreaterThan(0);
      expect(completeAttempts).toBe(2);
      expect(backend.requests('upload-complete')).toHaveLength(beforeCompletes + 1);
      expect(backend.requests('storage')).toHaveLength(beforeParts + 1);
    }

    const persistentError = Object.assign(new Error('mandatory PAC unavailable'), { code: 'ERR_FEEDBACK_PROXY_RESOLUTION' });
    let persistentStage = 'presign';
    let persistentAttempts = 0;
    const persistentGateway = new FeedbackGateway(endpoint, token, async () => {
      if (persistentStage !== 'complete') return undefined;
      persistentAttempts += 1;
      throw persistentError;
    });
    const beforeCompletes = backend.requests('upload-complete').length;
    const beforeParts = backend.requests('storage').length;
    const failed = persistentGateway.upload(submitted.feedbackId, file, undefined, (nextStage) => { persistentStage = nextStage; });
    void failed.catch(() => {});
    await vi.waitFor(() => expect(persistentAttempts).toBe(1));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(persistentAttempts).toBe(2));
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(failed).rejects.toBe(persistentError);
    expect(classifyFeedbackUploadError(persistentError)).toEqual({
      error_class: 'network', error_code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
    });
    expect(persistentAttempts).toBe(3);
    expect(backend.requests('upload-complete')).toHaveLength(beforeCompletes);
    expect(backend.requests('storage')).toHaveLength(beforeParts + 1);

    let abortStage = 'presign';
    let abortAttempts = 0;
    let notifyAbortAttempt!: () => void;
    const firstAbortAttempt = new Promise<void>((resolve) => { notifyAbortAttempt = resolve; });
    const caller = new AbortController();
    const abortGateway = new FeedbackGateway(endpoint, token, async () => {
      if (abortStage !== 'complete') return undefined;
      abortAttempts += 1;
      notifyAbortAttempt();
      throw persistentError;
    });
    const aborted = abortGateway.upload(submitted.feedbackId, file, caller.signal, (nextStage) => { abortStage = nextStage; });
    void aborted.catch(() => {});
    await firstAbortAttempt;
    expect(abortAttempts).toBe(1);
    caller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(abortAttempts).toBe(1);
    backend.verify();
  });

  it('resolves the proxy with the exact stage URL requested for submit, update, presign, storage, and completion', async ({ onTestFinished }) => {
    const path = join(home, 'stage-url-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(() => backend.close());
    const seen: Array<{ url: string; dispatcher?: unknown }> = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const { dispatcher, ...rest } = (init ?? {}) as RequestInit & { dispatcher?: unknown };
      seen.push({ url, dispatcher });
      return realFetch(input, rest);
    });
    const endpoint = new URL(`${backend.baseUrl}/feedback`);
    const stageDispatcher = { dispatch: vi.fn(), close: async () => {} };
    const resolveProxy = vi.fn(async (url: string) =>
      url === endpoint.href ? undefined : (stageDispatcher as never),
    );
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
    await expect(gateway.upload(feedbackId, file)).resolves.toBe(1);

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
  });

  it('resolves a per-url proxy dispatcher for storage parts and caches it across uploads', async ({ onTestFinished }) => {
    const path = join(home, 'proxied-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = createKimiServices({ accessToken: token });
    const seen: Array<{ url: string; dispatcher?: unknown }> = [];
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seen.push({ url: String(input instanceof Request ? input.url : input), dispatcher: (init as RequestInit & { dispatcher?: unknown } | undefined)?.dispatcher });
      return backend.fetch(input, init);
    });
    onTestFinished(async () => {
      await backend.close();
    });
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'proxied upload', version: '1.0.0', os: 'win32', model: null });
    assert(submitted.kind === 'ok');
    const resolveProxy = vi.fn(async (url: string) => url.includes('/storage/') ? 'http://127.0.0.1:3128' : undefined);
    const feedback = new FeedbackGateway(new URL(`${backend.baseUrl}/feedback`), token, resolveProxy);
    expect(feedback.proxyUsed).toBe(false);

    await feedback.upload(submitted.feedbackId, file);
    await feedback.upload(submitted.feedbackId, file);

    expect(feedback.proxyUsed).toBe(false);
    const storageDispatchers = seen.filter((entry) => entry.url.includes('/storage/')).map((entry) => entry.dispatcher);
    expect(storageDispatchers).toHaveLength(2);
    expect(storageDispatchers[0]).toBeDefined();
    expect(storageDispatchers[1]).toBe(storageDispatchers[0]);
    for (const entry of seen.filter((item) => !item.url.includes('/storage/'))) {
      expect(entry.dispatcher).toBeUndefined();
    }
    backend.verify();
  });

  it('passes through a dispatcher returned directly by the feedback proxy resolver', async ({ onTestFinished }) => {
    const path = join(home, 'pac-failover-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = createKimiServices({ accessToken: token });
    const seenDispatchers: unknown[] = [];
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seenDispatchers.push((init as RequestInit & { dispatcher?: unknown } | undefined)?.dispatcher);
      return backend.fetch(input, init);
    });
    onTestFinished(async () => {
      await backend.close();
    });
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'pac failover upload', version: '1.0.0', os: 'win32', model: null });
    assert(submitted.kind === 'ok');
    const pacDispatcher = { dispatch: vi.fn(), close: async () => {} };
    const feedback = new FeedbackGateway(new URL(`${backend.baseUrl}/feedback`), token, async () => pacDispatcher as never);
    expect(feedback.proxyUsed).toBe(false);
    seenDispatchers.length = 0;

    await feedback.upload(submitted.feedbackId, file);

    expect(feedback.proxyUsed).toBe(false);
    expect(seenDispatchers.length).toBeGreaterThanOrEqual(3);
    for (const dispatcher of seenDispatchers) {
      expect(dispatcher).toBe(pacDispatcher);
    }
    backend.verify();
  });

  it('bounds hanging proxy resolution by submit, presign, and completion timeouts', async ({ onTestFinished }) => {
    const path = join(home, 'hanging-proxy-timeouts-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(() => backend.close());
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'proxy timeouts', version: '1.0.0', os: 'darwin', model: null });
    assert(submitted.kind === 'ok');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const endpoint = new URL(`${backend.baseUrl}/feedback`);
    const never = () => new Promise<undefined>(() => {});

    const submitGateway = new FeedbackGateway(endpoint, token, never);
    const submit = submitGateway.update(submitted.feedbackId, { kind: 'cancel' });
    void submit.catch(() => {});
    await vi.advanceTimersByTimeAsync(FEEDBACK_REQUEST_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(submit).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

    const presignStages: string[] = [];
    const presignGateway = new FeedbackGateway(endpoint, token, never);
    const presign = presignGateway.upload(submitted.feedbackId, file, undefined, (stage) => { presignStages.push(stage); });
    void presign.catch(() => {});
    expect(presignStages).toEqual(['presign']);
    await vi.advanceTimersByTimeAsync(FEEDBACK_PRESIGN_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(presign).rejects.toMatchObject({ name: 'TimeoutError' });
    const presignError = await presign.catch((error: unknown) => error);
    expect(classifyFeedbackUploadError(presignError)).toEqual({ error_class: 'timeout' });
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

    let stage = 'presign';
    let completeResolutions = 0;
    let notifyFirstComplete!: () => void;
    let notifySecondComplete!: () => void;
    let notifyThirdComplete!: () => void;
    const firstComplete = new Promise<void>((resolve) => { notifyFirstComplete = resolve; });
    const secondComplete = new Promise<void>((resolve) => { notifySecondComplete = resolve; });
    const thirdComplete = new Promise<void>((resolve) => { notifyThirdComplete = resolve; });
    const completeGateway = new FeedbackGateway(endpoint, token, async () => {
      if (stage !== 'complete') return undefined;
      completeResolutions += 1;
      if (completeResolutions === 1) notifyFirstComplete();
      else if (completeResolutions === 2) notifySecondComplete();
      else if (completeResolutions === 3) notifyThirdComplete();
      return never();
    });
    const complete = completeGateway.upload(submitted.feedbackId, file, undefined, (nextStage) => { stage = nextStage; });
    void complete.catch(() => {});
    await firstComplete;
    await vi.advanceTimersByTimeAsync(FEEDBACK_COMPLETE_TIMEOUT_MS);
    expect(completeResolutions).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await secondComplete;
    expect(completeResolutions).toBe(2);
    await vi.advanceTimersByTimeAsync(FEEDBACK_COMPLETE_TIMEOUT_MS);
    expect(completeResolutions).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
    await thirdComplete;
    expect(completeResolutions).toBe(3);
    await vi.advanceTimersByTimeAsync(FEEDBACK_COMPLETE_TIMEOUT_MS);
    await expect(complete).rejects.toMatchObject({ name: 'TimeoutError' });
    const completeError = await complete.catch((error: unknown) => error);
    expect(classifyFeedbackUploadError(completeError)).toEqual({ error_class: 'timeout' });
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url', 'storage']);
    backend.verify();
  });

  it('times out hanging storage-part proxy resolution with the part budget', async ({ onTestFinished }) => {
    const path = join(home, 'hanging-part-proxy-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(() => backend.close());
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'part proxy timeout', version: '1.0.0', os: 'darwin', model: null });
    assert(submitted.kind === 'ok');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    let notifyPartResolving!: () => void;
    const partResolving = new Promise<void>((resolve) => { notifyPartResolving = resolve; });
    const resolveProxy = vi.fn((url: string) => {
      if (!url.includes('/storage/')) return Promise.resolve(undefined);
      notifyPartResolving();
      return new Promise<undefined>(() => {});
    });
    const feedback = new FeedbackGateway(new URL(`${backend.baseUrl}/feedback`), token, resolveProxy);

    const caller = new AbortController();
    const upload = feedback.upload(submitted.feedbackId, file, caller.signal);
    void upload.catch(() => {});
    await partResolving;
    await vi.advanceTimersByTimeAsync(FEEDBACK_PART_TIMEOUT_MS - 1);
    expect(feedback.partRetries).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(feedback.partRetries).toBe(1);
    expect(resolveProxy).toHaveBeenCalledTimes(2);
    caller.abort();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
    backend.verify();
  });

  it('releases hanging proxy resolution immediately on abort and cleans up signal listeners', async ({ onTestFinished }) => {
    const path = join(home, 'abort-hanging-proxy-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(() => backend.close());
    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, { content: 'abort proxy resolution', version: '1.0.0', os: 'darwin', model: null });
    assert(submitted.kind === 'ok');
    const endpoint = new URL(`${backend.baseUrl}/feedback`);

    const presignCaller = new AbortController();
    const presignBaseline = getEventListeners(presignCaller.signal, 'abort').length;
    const presignGateway = new FeedbackGateway(endpoint, token, () => new Promise<undefined>(() => {}));
    const presign = presignGateway.upload(submitted.feedbackId, file, presignCaller.signal);
    expect(getEventListeners(presignCaller.signal, 'abort').length).toBe(presignBaseline + 1);
    presignCaller.abort();
    await expect(presign).rejects.toMatchObject({ name: 'AbortError' });
    const presignError = await presign.catch((error: unknown) => error);
    expect(classifyFeedbackUploadError(presignError)).toEqual({ error_class: 'aborted' });
    expect(getEventListeners(presignCaller.signal, 'abort').length).toBe(presignBaseline);
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback']);

    let notifyPartResolving!: () => void;
    const partResolving = new Promise<void>((resolve) => { notifyPartResolving = resolve; });
    const partGateway = new FeedbackGateway(endpoint, token, (url) =>
      url.includes('/storage/')
        ? new Promise<undefined>(() => { notifyPartResolving(); })
        : Promise.resolve(undefined),
    );
    const partCaller = new AbortController();
    const partBaseline = getEventListeners(partCaller.signal, 'abort').length;
    const part = partGateway.upload(submitted.feedbackId, file, partCaller.signal);
    await partResolving;
    partCaller.abort();
    await expect(part).rejects.toMatchObject({ name: 'AbortError' });
    const partError = await part.catch((error: unknown) => error);
    expect(classifyFeedbackUploadError(partError)).toEqual({ error_class: 'aborted' });
    expect(getEventListeners(partCaller.signal, 'abort').length).toBe(partBaseline);
    expect(backend.requests().map((request) => request.endpoint)).toEqual(['feedback', 'upload-url']);
    backend.verify();
  });

  it('reports proxy_used only when a proxy hop is actually selected over HTTP or the global env dispatcher', async ({ onTestFinished }) => {
    const path = join(home, 'proxy-usage-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(async () => { await backend.close(); });

    const proxy = await startHttpProxy();
    onTestFinished(() => proxy.close());
    const proxyUrl = proxy.url;

    const deadServer = createNetServer();
    await new Promise<void>((resolve) => { deadServer.listen(0, '127.0.0.1', () => resolve()); });
    const deadPort = (deadServer.address() as AddressInfo).port;
    await new Promise<void>((resolve) => { deadServer.close(() => resolve()); });

    const backendPort = Number(new URL(backend.baseUrl).port);
    const feedbackEndpoint = new URL(`${backend.baseUrl}/feedback`);
    const submitBody = { content: 'proxy usage', version: '1.0.0', os: 'darwin', model: null };

    const directFallback = createPacProxyDispatcher([`http://127.0.0.1:${deadPort}`, undefined], { noProxy: '' });
    onTestFinished(async () => { await directFallback?.close(); });
    const directGateway = new FeedbackGateway(feedbackEndpoint, token, async () => directFallback);
    const directCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(directCreated.kind === 'ok');
    await directGateway.update(directCreated.feedbackId, { kind: 'cancel' });
    expect(directGateway.proxyUsed).toBe(false);
    expect(proxy.targets()).toEqual([]);

    const loopbackBypass = createPacProxyDispatcher([proxyUrl]);
    onTestFinished(async () => { await loopbackBypass?.close(); });
    const bypassGateway = new FeedbackGateway(feedbackEndpoint, token, async () => loopbackBypass);
    const bypassCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(bypassCreated.kind === 'ok');
    await bypassGateway.update(bypassCreated.feedbackId, { kind: 'cancel' });
    expect(bypassGateway.proxyUsed).toBe(false);
    expect(proxy.targets()).toEqual([]);

    const envGateway = new FeedbackGateway(feedbackEndpoint, token, undefined, true);
    const envCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(envCreated.kind === 'ok');
    await envGateway.update(envCreated.feedbackId, { kind: 'cancel' });
    expect(envGateway.proxyUsed).toBe(false);
    expect(proxy.targets()).toEqual([]);

    const proxied = createPacProxyDispatcher([proxyUrl, undefined], { noProxy: '' });
    onTestFinished(async () => { await proxied?.close(); });
    const proxiedGateway = new FeedbackGateway(feedbackEndpoint, token, async () => proxied);
    expect(proxiedGateway.proxyUsed).toBe(false);

    const submitted = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(submitted.kind === 'ok');
    await expect(proxiedGateway.upload(submitted.feedbackId, file)).resolves.toBe(1);
    expect(proxiedGateway.proxyUsed).toBe(true);
    expect(proxy.targets().length).toBeGreaterThanOrEqual(1);
    expect(proxy.targets().every((authority) => authority === `127.0.0.1:${backendPort}`)).toBe(true);
    proxy.verify();
    backend.verify();
  });

  it('scopes proxy_used to each upload across cached PAC dispatchers and repeated gateway uploads', async ({ onTestFinished }) => {
    const path = join(home, 'scoped-proxy-usage-attachment.zip');
    await writeFile(path, 'session');
    const file = await readFeedbackFile('session.zip', path);
    const backend = await startKimiServices({ accessToken: token });
    onTestFinished(async () => { await backend.close(); });

    const proxy = await startHttpProxy();
    onTestFinished(() => proxy.close());
    const proxyUrl = proxy.url;

    const feedbackEndpoint = new URL(`${backend.baseUrl}/feedback`);
    const cached = createPacProxyDispatcher([proxyUrl, undefined], { noProxy: '' });
    onTestFinished(async () => { await cached?.close(); });
    const resolveProxy = async () => cached;
    const submitBody = { content: 'scoped proxy usage', version: '1.0.0', os: 'win32', model: null };

    const firstCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(firstCreated.kind === 'ok');
    const firstGateway = new FeedbackGateway(feedbackEndpoint, token, resolveProxy);
    await expect(firstGateway.upload(firstCreated.feedbackId, file)).resolves.toBe(1);
    expect(firstGateway.proxyUsed).toBe(true);

    await proxy.close();

    const secondCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(secondCreated.kind === 'ok');
    const secondGateway = new FeedbackGateway(feedbackEndpoint, token, resolveProxy);
    await expect(secondGateway.upload(secondCreated.feedbackId, file)).resolves.toBe(2);
    expect(secondGateway.proxyUsed).toBe(false);

    const thirdCreated = await fetchSubmitFeedback(`${backend.baseUrl}/feedback`, token, submitBody);
    assert(thirdCreated.kind === 'ok');
    await expect(firstGateway.upload(thirdCreated.feedbackId, file)).resolves.toBe(3);
    expect(firstGateway.proxyUsed).toBe(false);

    backend.verify();
  });

  async function connectRemoteFeedbackHost({ onTestFinished }: TestContext) {
    const remoteToken = 'test-remote-feedback-access-token';
    const remoteKimi = await startKimiServices({ accessToken: remoteToken });
    onTestFinished(() => remoteKimi.close());
    const remoteHome = await mkdtemp(join(home, 'remote-'));
    const oauth: IOAuthService = {
      ...server.core.accessor.get(IOAuthService),
      resolveTokenProvider: () => ({ getAccessToken: async () => remoteToken }),
      getCachedAccessToken: async () => remoteToken,
    };
    const remote = await startServer({
      hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: remoteHome,
      configPath: join(home, 'config.toml'), logLevel: 'silent', skipInstanceRegistry: true,
      env: { ...process.env, KIMI_CODE_FEEDBACK_BASE_URL: `${remoteKimi.baseUrl}/` },
      seeds: [[IOAuthService, oauth]],
    });
    onTestFinished(() => remote.close());
    const remoteOrigin = `http://127.0.0.1:${remote.port}`;
    const forward = vi.fn<HostSession['request']>(async ({ method, path, headers, body, signal }) => {
      const forwardedHeaders = new Headers(authHeaders(remote));
      for (const [key, value] of Object.entries(headers)) {
        if (value !== undefined) forwardedHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const response = await fetch(remoteOrigin + path, { method, headers: forwardedHeaders, body: body && new Uint8Array(body), signal });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) };
    });
    const connect = vi.spyOn(server.hostBridges, 'connect').mockResolvedValue({
      request: forward,
      openWebSocket: () => { throw new Error('Unexpected WebSocket.'); },
    });
    onTestFinished(() => { connect.mockRestore(); });
    return { remote, remoteHome, connect, forward, remoteKimi };
  }

  it('attaches a remote-only session to the global feedback created on this host', async context => {
    const { remote, remoteHome, connect, forward, remoteKimi } = await connectRemoteFeedbackHost(context);
    const createdSession = await remote.app.inject({
      method: 'POST', url: '/api/v1/sessions', headers: authHeaders(remote), payload: { metadata: { cwd: remoteHome } },
    });
    const { data: session } = createdSession.json<{ data: { id: string; workspace_id: string } }>();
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
    expect(connect).toHaveBeenCalledWith('example');
    const [prepare, download, remove] = forward.mock.calls.map(([req]) => req);
    expect(prepare).toMatchObject({ method: 'POST', path: '/api/v1/feedback/session-archives' });
    assert.isDefined(prepare?.body);
    expect(JSON.parse(prepare.body.toString())).toEqual({ session_id: session.id });
    assert.isDefined(download);
    expect(download).toMatchObject({
      method: 'GET', path: expect.stringMatching(/^\/api\/v1\/files\/[^/]+$/),
      headers: { range: expect.stringMatching(/^bytes=0-\d+$/) },
    });
    expect(remove).toMatchObject({ method: 'DELETE', path: download.path });
    expect(forward).toHaveBeenCalledTimes(3);
    const deleted = await remote.app.inject({ method: 'GET', url: download.path, headers: authHeaders(remote) });
    expect(deleted.json()).toMatchObject({ code: ErrorCode.FILE_NOT_FOUND });
    expect(uploadRequest(attached.data.upload_id)).toMatchObject({ feedback_id: feedback.feedback_id, file_name: 'session.zip' });
    const archive = storedPart(attached.data.upload_id)?.bytes;
    expect(archive?.includes(Buffer.from('remote-only.txt'))).toBe(true);
    for (const forbidden of ['logs/global/kimi-code.log', 'logs/kimi-desktop.log', 'logs/kimi-web.jsonl']) {
      expect(archive?.includes(Buffer.from(forbidden))).toBe(false);
    }
    expect(completed().at(-1)).toMatchObject({ upload_id: attached.data.upload_id });
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: session.id },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'ssh', stage: 'complete', outcome: 'succeeded',
        feedback_id: feedback.feedback_id, upload_id: attached.data.upload_id, size_bucket: '<1mb', part_count: 1,
      },
    });

    const previousUploads = uploads().length;
    const missing = await request('POST', path, { session_id: 'missing-session', host_id: 'example' });
    expect(missing.code).toBe(ErrorCode.SESSION_NOT_FOUND);
    expect(forward).toHaveBeenCalledTimes(4);
    expect(uploads().length).toBe(previousUploads);
    expect(remoteKimi.requests()).toEqual([]);
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: 'missing-session' },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'ssh', stage: 'export', outcome: 'failed',
        error_class: 'session_not_found', error_code: String(ErrorCode.SESSION_NOT_FOUND),
      },
    });
  });

  it('cancels the remote archive export when the feedback client disconnects', async context => {
    const { remote, remoteKimi } = await connectRemoteFeedbackHost(context);
    const started = new Promise<AbortSignal>(resolve => {
      vi.spyOn(remote.core.accessor.get(ISessionExportService), 'export').mockImplementationOnce(async (_input, options) => {
        const signal = options?.signal;
        assert.isDefined(signal);
        resolve(signal);
        await once(signal, 'abort');
        throw new Error('Session export cancelled.');
      });
    });
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'other', content: 'Cancel the attachment', upload_session: true,
    });
    const previousUploads = uploads().length;
    const client = new AbortController();
    context.onTestFinished(() => client.abort());
    const response = fetch(`http://127.0.0.1:${server.port}/api/v1/feedback/${data.feedback_id}/attachments/session`, {
      method: 'POST', headers: authHeaders(server, { 'content-type': 'application/json' }), signal: client.signal,
      body: JSON.stringify({ host_id: 'example', session_id: 'example-session' }),
    });
    const remoteSignal = await Promise.race([
      started,
      response.then(async result => { throw new Error(await result.text()); }),
    ]);
    const stopped = once(remoteSignal, 'abort');
    client.abort();
    await expect(response).rejects.toMatchObject({ name: 'AbortError' });
    await stopped;
    expect(uploads().length).toBe(previousUploads);
    expect(remoteKimi.requests()).toEqual([]);
    await vi.waitFor(() => expect(lastUploadEvent()).toMatchObject({
      context: { session_id: 'example-session' },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'ssh', stage: 'export', outcome: 'aborted',
        feedback_id: data.feedback_id, error_class: 'aborted',
      },
    }));
  });

  it('aborts before export and upload when the client disconnects while opening the feedback gateway', async ({ onTestFinished }) => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    const { data } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'other', content: 'Disconnect during token refresh', upload_session: true,
    });
    let markTokenRequested!: () => void;
    let releaseToken!: (accessToken: string) => void;
    const tokenRequested = new Promise<void>((resolve) => { markTokenRequested = resolve; });
    const pendingToken = new Promise<string>((resolve) => { releaseToken = resolve; });
    const oauth = server.core.accessor.get(IOAuthService);
    const resolveTokenProvider = vi.spyOn(oauth, 'resolveTokenProvider').mockReturnValue({
      getAccessToken: () => {
        markTokenRequested();
        return pendingToken;
      },
    });
    const exportSpy = vi.spyOn(server.core.accessor.get(ISessionExportService), 'export');
    onTestFinished(() => {
      releaseToken(token);
      resolveTokenProvider.mockRestore();
      exportSpy.mockRestore();
    });

    let attachmentResponse!: ServerResponse;
    const seenByServer = new Promise<void>((resolve) => {
      const onRequest = (req: IncomingMessage, res: ServerResponse) => {
        if (!req.url?.includes('/attachments/session')) return;
        server.app.server.off('request', onRequest);
        attachmentResponse = res;
        resolve();
      };
      server.app.server.prependListener('request', onRequest);
      onTestFinished(() => { server.app.server.off('request', onRequest); });
    });

    const previousUploads = uploads().length;
    const previousRequests = kimi.requests().length;
    const client = new AbortController();
    onTestFinished(() => client.abort());
    const response = fetch(`http://127.0.0.1:${server.port}/api/v1/feedback/${data.feedback_id}/attachments/session`, {
      method: 'POST', headers: authHeaders(server, { 'content-type': 'application/json' }), signal: client.signal,
      body: JSON.stringify({ session_id: session.id }),
    });
    await seenByServer;
    await Promise.race([
      tokenRequested,
      response.then(async result => { throw new Error(await result.text()); }),
    ]);
    const serverClosed = once(attachmentResponse, 'close');
    client.abort();
    await expect(response).rejects.toMatchObject({ name: 'AbortError' });
    await serverClosed;
    releaseToken(token);

    await vi.waitFor(() => expect(lastUploadEvent()).toMatchObject({
      context: { session_id: session.id },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'export', outcome: 'aborted',
        feedback_id: data.feedback_id, error_class: 'aborted',
      },
    }));
    expect(exportSpy).not.toHaveBeenCalled();
    expect(uploads().length).toBe(previousUploads);
    expect(kimi.requests().length).toBe(previousRequests);
  });

  it('records export and storage failure stages without leaking file paths or response bodies', async ({ onTestFinished }) => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    const { data: feedback } = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global', source: 'sidebar', category: 'bug', content: 'Upload failure telemetry', upload_session: true,
    });
    const path = `/feedback/${feedback.feedback_id}/attachments/session`;
    const exportService = server.core.accessor.get(ISessionExportService);
    const exportSpy = vi.spyOn(exportService, 'export').mockImplementationOnce(async (_input, options) => {
      options?.onStats?.({ skippedFiles: 1, lockRetries: 3 });
      throw Object.assign(new Error('Locked /Users/alice/private/session.zip'), { code: 'EBUSY' });
    });
    onTestFinished(() => exportSpy.mockRestore());
    const locked = await request('POST', path, { session_id: session.id });
    expect(locked.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: session.id },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'export', outcome: 'failed',
        feedback_id: feedback.feedback_id, error_class: 'fs', error_code: 'EBUSY',
        skipped_files: 1, lock_retries: 3,
      },
    });
    expect(lastUploadEvent()?.properties).not.toHaveProperty('size_bytes');

    const missing = await request('POST', path, { session_id: 'missing-local-session' });
    expect(missing.code).toBe(ErrorCode.SESSION_NOT_FOUND);
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: 'missing-local-session' },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'export', outcome: 'failed',
        feedback_id: feedback.feedback_id, error_class: 'session_not_found',
      },
    });

    kimi.failNextStorage(serviceError(403, 'Private XML /Users/alice/private'));
    const denied = await request('POST', path, { session_id: session.id });
    expect(denied.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: session.id },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'upload', outcome: 'failed',
        feedback_id: feedback.feedback_id, error_class: 'http', http_status: 403, part_count: 1, size_bucket: '<1mb',
      },
    });
    expect(JSON.stringify(uploadEvents)).not.toContain('/Users/alice');
    expect(JSON.stringify(uploadEvents)).not.toContain('Private XML');
  });

  it('rates the selected historical turn, updates that rating, and uploads a session without diagnostics', async () => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    async function replyTo(text: string, count: number, model: 'stub' | 'alternate'): Promise<{ turnId: string; replyId: string }> {
      const prompt = await request('POST', `/sessions/${session.id}/prompts`, {
        content: [{ type: 'text', text }], model, permission_mode: 'yolo',
      });
      expect(prompt.code).toBe(0);
      return vi.waitFor(async () => {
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
      }, { timeout: 5_000 });
    }

    model.script(withRequestId('request-1', say('First reply.')));
    managed.script(withRequestId('request-2', say('Second reply.')));
    const historical = await replyTo('first prompt', 1, 'stub');
    const newer = await replyTo('second prompt', 2, 'alternate');
    const newerRating = await request('POST', '/feedback', {
      kind: 'turn', session_id: session.id, turn_id: newer.turnId, reply_id: newer.replyId, rating: 'up',
    });
    expect(newerRating.code).toBe(0);
    expect(created().at(-1)).toMatchObject({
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
    expect(created().at(-1)).toMatchObject({
      session_id: session.id,
      content: 'null',
      model: 'stub',
      info: { kind: 'turn', source: 'rating', rating: 'down', turn_id: historical.turnId, reply_id: historical.replyId, request_id: 'request-1', model_id: 'stub', provider: 'openai', is_kfc: false },
    });
    const path = `/feedback/${result.data.feedback_id}`;
    expect((await request('PATCH', path, { kind: 'details', reasons: ['incorrect'], content: 'Wrong answer', upload_session: true })).code).toBe(0);
    expect(updates().at(-1)).toEqual({
      feedback_id: result.data.feedback_id, content: 'Wrong answer', info: { reasons: ['incorrect'], upload_session: true },
    });

    const logs = join(home, 'logs');
    await mkdir(logs, { recursive: true });
    await writeFile(join(logs, 'kimi-code.log'), 'global log that was not selected');
    await writeFile(join(logs, 'kimi-code-desktop.log'), 'desktop log that was not selected');

    const previousParts = storedPartCount();
    const rejected = await request('POST', '/feedback/999/attachments/session', { session_id: session.id });
    expect(rejected.code).toBe(ErrorCode.FEEDBACK_REJECTED);
    expect(storedPartCount()).toBe(previousParts);
    expect(lastUploadEvent()?.properties).toMatchObject({
      emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'presign', outcome: 'failed',
      feedback_id: 999, error_class: 'feedback_rejected', http_status: 409, size_bucket: '<1mb',
    });
    const attached = await request<{ upload_id: number }>('POST', `${path}/attachments/session`, { session_id: session.id });
    expect(attached.code, JSON.stringify(attached)).toBe(0);
    expect(lastUploadEvent()).toMatchObject({
      context: { session_id: session.id },
      properties: {
        emitter: 'server', attachment_kind: 'session', host_kind: 'local', stage: 'complete', outcome: 'succeeded',
        feedback_id: result.data.feedback_id, upload_id: attached.data.upload_id, size_bucket: '<1mb', part_count: 1,
      },
    });
    expect(uploadRequest(attached.data.upload_id)).toMatchObject({ feedback_id: result.data.feedback_id, file_name: 'session.zip' });
    const archive = storedPart(attached.data.upload_id)?.bytes;
    expect(archive?.includes(Buffer.from('manifest.json'))).toBe(true);
    for (const forbidden of ['logs/global/kimi-code.log', 'logs/kimi-desktop.log', 'logs/kimi-web.jsonl']) {
      expect(archive?.includes(Buffer.from(forbidden))).toBe(false);
    }
    expect((await request('PATCH', path, { kind: 'cancel' })).code).toBe(0);
    expect(updates().at(-1)).toEqual({ feedback_id: result.data.feedback_id, info: { cancel: true } });
  });

  async function completedTurn(sessionId: string, text: string) {
    return vi.waitFor(async () => {
      const { data } = await request<{ turns: { turn_id: string; status: string; items: { item_id: string; type: string; text?: string }[] }[] }>(
        'GET', `/sessions/${sessionId}/agents/${MAIN_AGENT_ID}/turns`,
      );
      const row = data.turns.find(turn => turn.status === 'ended' && turn.items.some(item => item.text === text));
      if (row === undefined) throw new Error(`Waiting for reply "${text}": ${JSON.stringify(data.turns)}`);
      return row;
    }, { timeout: 5_000 });
  }

  function delegate(background = false): ReplyStep {
    return agent(
      { description: 'Review example', prompt: 'Review the example.', model: 'alternate', run_in_background: background },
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
      const lines = (await readFile(wire, 'utf8')).split('\n').map(line => {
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
      const replyId = turn.items.find(item => item.text === text)?.item_id;
      expect(replyId).toBeDefined();
      const rating = await request('POST', '/feedback', { kind: 'turn', session_id: session.id, turn_id: turn.turn_id, reply_id: replyId, rating: 'up' });
      expect(rating.code).toBe(0);
      return created().at(-1);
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
      held('main-reply', withRequestId('background-running', say('The helper is running.'))),
      withRequestId('separate-reply', say('A separate reply.')),
      withRequestId('background-notification', say('The helper has finished.')),
    );
    managed.script(held('background-result', withRequestId('background-helper', say('A later helper result.'))));
    const result = model.hold('background-result');
    try {
      const base = `/sessions/${session.id}`;
      await request('POST', `${base}/prompts`, { content: [{ type: 'text', text: 'Start a background helper.' }], permission_mode: 'yolo' });
      // Only a helper whose request went out before the turn ended counts towards that turn.
      await result.reached();
      model.hold('main-reply').release();
      const first = await completedTurn(session.id, 'The helper is running.');
      const rate = async (turnId: string) => {
        const rating = await request('POST', '/feedback', { kind: 'turn', session_id: session.id, turn_id: turnId, rating: 'up' });
        expect(rating.code).toBe(0);
        return created().at(-1);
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

  it('includes a background helper whose first model request starts only after the parent turn has ended', async () => {
    const { data: session } = await request<{ id: string }>('POST', '/sessions', { metadata: { cwd: home } });
    let releaseHelper!: () => void;
    const helperGate = new Promise<void>((resolve) => { releaseHelper = resolve; });
    let markHelperGated!: () => void;
    const helperGated = new Promise<void>((resolve) => { markHelperGated = resolve; });
    const liveSession = getLiveSessionById(server.core.accessor, session.id)!;
    const watch = liveSession.accessor.get(IAgentLifecycleService).onDidCreateScope(({ handle }) => {
      if (handle.id === MAIN_AGENT_ID) return;
      handle.accessor.get(IAgentLoopService).addLoopHook({
        point: 'turn.starting',
        hook: async () => {
          markHelperGated();
          await helperGate;
          return undefined;
        },
      });
    });
    model.script(
      withRequestId('late-delegate', delegate(true)),
      withRequestId('late-parent-reply', say('Parent finished first.')),
      say('Helper finished.'),
    );
    managed.script(held('late-helper-request', withRequestId('late-helper-reply', say('Helper reply.'))));
    const helperRequest = model.hold('late-helper-request');
    try {
      const base = `/sessions/${session.id}`;
      await request('POST', `${base}/prompts`, { content: [{ type: 'text', text: 'Start a gated background helper.' }], permission_mode: 'yolo' });
      await helperGated;
      const parent = await completedTurn(session.id, 'Parent finished first.');
      releaseHelper();
      await helperRequest.reached();
      const rating = await request('POST', '/feedback', { kind: 'turn', session_id: session.id, turn_id: parent.turn_id, rating: 'up' });
      expect(rating.code).toBe(0);
      expect(created().at(-1)).toMatchObject({ info: {
        request_id: 'late-parent-reply',
        participating_models: [
          { role: 'step', model_id: 'stub', is_kfc: false, step: 1 },
          { role: 'step', model_id: 'stub', is_kfc: false, step: 2 },
          { role: 'subagent', model_id: 'different-model', is_kfc: true, step: 2 },
        ],
      } });
    } finally {
      releaseHelper();
      helperRequest.release();
      watch.dispose();
    }
    await completedTurn(session.id, 'Helper finished.');
  });

  it('forwards valid trimmed contact on global create and turn detail update, omits when absent, and rejects invalid or overlong values', async () => {
    const omitted = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global',
      source: 'user_menu',
      category: 'bug',
      content: 'Without contact',
    });
    expect(omitted.code).toBe(0);
    expect(created().at(-1)).not.toHaveProperty('contact');

    const withContact = await request<{ feedback_id: number }>('POST', '/feedback', {
      kind: 'global',
      source: 'user_menu',
      category: 'suggestion',
      content: 'With contact',
      contact: '  user+test@example.com  ',
    });
    expect(withContact.code).toBe(0);
    expect(created().at(-1)).toMatchObject({ content: 'With contact', contact: 'user+test@example.com' });

    const invalidGlobal = await request('POST', '/feedback', {
      kind: 'global',
      source: 'user_menu',
      category: 'bug',
      content: 'Bad email',
      contact: 'not-an-email',
    });
    expect(invalidGlobal.code).toBe(ErrorCode.VALIDATION_FAILED);

    const overlongEmail = `${'a'.repeat(243)}@example.com`;
    const tooLongGlobal = await request('POST', '/feedback', {
      kind: 'global',
      source: 'user_menu',
      category: 'bug',
      content: 'Overlong email',
      contact: overlongEmail,
    });
    expect(tooLongGlobal.code).toBe(ErrorCode.VALIDATION_FAILED);

    const updateOmitted = await request<{ feedback_id: number }>('PATCH', `/feedback/${withContact.data.feedback_id}`, {
      kind: 'details',
      reasons: ['incorrect'],
      content: 'No contact update',
    });
    expect(updateOmitted.code).toBe(0);
    expect(updates().at(-1)).not.toHaveProperty('contact');

    const updateWithContact = await request<{ feedback_id: number }>('PATCH', `/feedback/${withContact.data.feedback_id}`, {
      kind: 'details',
      reasons: ['incorrect'],
      content: 'With contact update',
      contact: '  reply@example.com  ',
    });
    expect(updateWithContact.code).toBe(0);
    expect(updates().at(-1)).toMatchObject({
      feedback_id: withContact.data.feedback_id,
      content: 'With contact update',
      contact: 'reply@example.com',
    });

    const invalidUpdate = await request('PATCH', `/feedback/${withContact.data.feedback_id}`, {
      kind: 'details',
      reasons: ['incorrect'],
      contact: 'bad-email',
    });
    expect(invalidUpdate.code).toBe(ErrorCode.VALIDATION_FAILED);

    const tooLongUpdate = await request('PATCH', `/feedback/${withContact.data.feedback_id}`, {
      kind: 'details',
      reasons: ['incorrect'],
      contact: overlongEmail,
    });
    expect(tooLongUpdate.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('counts an emoji as two characters of the text limits before reaching the feedback service', async () => {
    const send = (content: string, contact?: string) =>
      request('POST', '/feedback', { kind: 'global', source: 'user_menu', category: 'bug', content, contact });
    const before = created().length;

    for (const count of [1001, 2001]) {
      expect(await send('😀'.repeat(count))).toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ path: 'content', message: 'Too big: expected string to have <=2000 characters' }],
      });
    }
    expect(await send('Overlong contact', `${'😀'.repeat(128)}@example.com`)).toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: [{ path: 'contact', message: 'Too big: expected string to have <=254 characters' }],
    });
    expect(created()).toHaveLength(before);

    expect((await send('😀'.repeat(1000))).code).toBe(0);
    expect(created().at(-1)).toMatchObject({ content: '😀'.repeat(1000) });
  });
});
