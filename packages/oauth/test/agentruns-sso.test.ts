import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  AGENTRUNS_SSO_STORAGE_KEY,
  AgentRunsSsoManager,
  DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
  DEFAULT_AGENTRUNS_OAUTH_HOST,
  pollAgentRunsDeviceToken,
  refreshAgentRunsToken,
  requestAgentRunsDeviceAuthorization,
  resolveAgentRunsSsoConfig,
  resolveAgentRunsSsoStorageKey,
} from '../src/agentruns-sso';
import { OAuthConnectionError, OAuthError } from '../src/errors';
import { FileTokenStorage, type TokenStorage } from '../src/storage';
import type { TokenInfo } from '../src/types';

function createMemoryStorage(): TokenStorage & { readonly entries: Map<string, TokenInfo> } {
  const entries = new Map<string, TokenInfo>();
  return {
    entries,
    async load(name) {
      return entries.get(name);
    },
    async save(name, token) {
      entries.set(name, token);
    },
    async remove(name) {
      entries.delete(name);
    },
    async list() {
      return [...entries.keys()];
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const configuredStorageKey = resolveAgentRunsSsoStorageKey({
  oauthHost: 'https://sso.example.com',
  clientId: DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
  scope: 'openid profile email',
});

describe('AgentRuns OAuth protocol', () => {
  const config = {
    oauthHost: 'https://sso.example.com',
    clientId: 'example-desktop',
    scope: 'openid profile email',
  };

  it('sends the configured client and scope without Kimi device headers through the injected fetch', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe('https://sso.example.com/api/oauth/device_authorization');
      expect(request.method).toBe('POST');
      expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
      expect(request.headers.get('x-msh-device-id')).toBeNull();
      expect(request.headers.get('x-msh-platform')).toBeNull();
      expect(new URLSearchParams(await request.text())).toEqual(new URLSearchParams({
        client_id: config.clientId,
        scope: config.scope,
      }));
      return jsonResponse({
        device_code: 'device-code',
        user_code: 'ABCD-EFGH',
        verification_uri_complete: 'https://sso.example.com/verify?code=ABCD-EFGH',
      });
    });

    const authorization = await requestAgentRunsDeviceAuthorization(config, { fetchImpl });
    expect(authorization.userCode).toBe('ABCD-EFGH');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each(['poll', 'refresh'] as const)('uses the injected clock and defaults an empty token_type during %s', async (operation) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: '',
    }));
    const options = { fetchImpl, nowSec: 1000 };
    const result = operation === 'poll'
      ? await pollAgentRunsDeviceToken(config, 'device-code', options)
      : { kind: 'success' as const, token: await refreshAgentRunsToken(config, 'old-refresh-token', options) };
    expect(result.kind).toBe('success');
    if (result.kind !== 'success') throw new Error('Expected successful token polling');
    const token = result.token;

    expect(token.expiresAt).toBe(4600);
    expect(token.tokenType).toBe('Bearer');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('forwards cancellation to the injected fetch and preserves its failure cause', async () => {
    const controller = new AbortController();
    const cancelled = new Error('Authorization cancelled');
    controller.abort(cancelled);
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.signal?.aborted).toBe(true);
      init?.signal?.throwIfAborted();
      return jsonResponse({});
    });

    await expect(pollAgentRunsDeviceToken(config, 'device-code', {
      fetchImpl,
      signal: controller.signal,
    })).rejects.toMatchObject({
      name: OAuthConnectionError.name,
      cause: cancelled,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('resolveAgentRunsSsoConfig', () => {
  it.each(['https://sso.example.com', 'http://127.0.0.1:5173'])('accepts %s and normalizes the explicit configuration', (host) => {
    expect(resolveAgentRunsSsoConfig({
      AGENTRUNS_OAUTH_HOST: ` ${host}/ `,
      AGENTRUNS_OAUTH_CLIENT_ID: ' example-desktop ',
    })).toEqual({
      oauthHost: host,
      clientId: 'example-desktop',
      scope: 'openid profile email',
    });
  });

  it('uses defaults for blank environment variables', () => {
    expect(resolveAgentRunsSsoConfig({
      AGENTRUNS_OAUTH_HOST: ' ',
      AGENTRUNS_OAUTH_CLIENT_ID: ' ',
    })).toEqual({
      oauthHost: DEFAULT_AGENTRUNS_OAUTH_HOST,
      clientId: DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
      scope: 'openid profile email',
    });
  });

  it.each([
    'not-a-url',
    '///',
    'ftp://sso.example.com',
    'file:///tmp/oauth',
    'https://user@sso.example.com',
    'https://user:password@sso.example.com',
  ])('rejects invalid host %s with a configuration error', (host) => {
    expect(() => resolveAgentRunsSsoConfig({ AGENTRUNS_OAUTH_HOST: host })).toThrow(
      new OAuthError('AGENTRUNS_OAUTH_HOST must be an HTTP or HTTPS URL without credentials'),
    );
  });
});

describe('AgentRunsSsoManager', () => {
  it('completes device flow, caches userinfo, refreshes token, revokes on logout, and never contacts kimi.com', async () => {
    const storage = createMemoryStorage();
    let now = 1_700_000_000;
    const requestedUrls: string[] = [];
    const refreshBodies: string[] = [];
    const userInfoAuthorizations: Array<string | null> = [];
    const revocationBodies: string[] = [];
    let pollCount = 0;

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-1',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=ABCD-EFGH',
          expires_in: 600,
          interval: 5,
        });
      }
      if (url.endsWith('/api/oauth/token')) {
        const body = init?.body;
        if (typeof body !== 'string') throw new Error('Expected form-encoded request body');
        if (body.includes('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code')) {
          pollCount += 1;
          if (pollCount === 1) {
            return jsonResponse({ error: 'authorization_pending' }, 400);
          }
          if (pollCount === 2) {
            return jsonResponse({ error: 'slow_down' }, 400);
          }
          return jsonResponse({
            access_token: 'oat-1',
            refresh_token: 'ort-1',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'openid profile email',
            id_token: 'id.jwt.token',
          });
        }
        if (body.includes('grant_type=refresh_token')) {
          refreshBodies.push(body);
          return jsonResponse({
            access_token: 'oat-2',
            refresh_token: 'ort-2',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'openid profile email',
          });
        }
      }
      if (url.endsWith('/api/oauth/userinfo')) {
        userInfoAuthorizations.push(new Headers(init?.headers).get('authorization'));
        return jsonResponse({
          sub: 'u-1',
          preferred_username: 'alice',
          username: 'alice',
          name: 'Alice',
          display_name: 'Alice',
          email: 'alice@example.com',
          is_platform_admin: false,
          tenant_id: 't-1',
          tenant_code: 'default',
          tenant_name: 'Example Org',
          roles: ['member'],
        });
      }
      if (url.endsWith('/api/oauth/revoke')) {
        const body = init?.body;
        if (typeof body !== 'string') throw new Error('Expected form-encoded request body');
        revocationBodies.push(body);
        return jsonResponse({});
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const sleeps: number[] = [];
    const manager = new AgentRunsSsoManager({
      storage,
      config: {
        oauthHost: 'https://sso.example.com',
        clientId: 'kimi-code-desktop',
        scope: 'openid profile email',
      },
      fetchImpl,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += Math.ceil(ms / 1000);
      },
    });

    const start = await manager.startLogin();
    expect(start.status).toBe('pending');
    expect(start.userCode).toBe('ABCD-EFGH');

    await vi.waitFor(() => {
      expect(manager.getFlow()?.status).toBe('authenticated');
    });
    expect(sleeps).toEqual([5000, 10000]);

    expect([...storage.entries.keys()]).toEqual([configuredStorageKey]);
    expect(storage.entries.get(configuredStorageKey)?.accessToken).toBe('oat-1');

    now += 2000;
    const infoResult = await manager.getUserInfo();
    expect(infoResult).toMatchObject({
      kind: 'ok',
      userInfo: { displayName: 'Alice', tenantName: 'Example Org' },
    });
    expect(storage.entries.get(configuredStorageKey)?.refreshToken).toBe('ort-2');

    await manager.logout();
    expect(storage.entries.size).toBe(0);
    expect((await manager.getStatus()).signedIn).toBe(false);
    expect(requestedUrls.some((u) => u.endsWith('/api/oauth/revoke'))).toBe(true);
    expect(requestedUrls.some((url) => url.includes('kimi.com') || url.includes('kimi.ai'))).toBe(false);
    expect(refreshBodies).toEqual([expect.stringContaining('refresh_token=ort-1')]);
    expect(userInfoAuthorizations).toEqual(['Bearer oat-1', 'Bearer oat-2']);
    expect(revocationBodies).toEqual([expect.stringContaining('token=ort-2')]);
  });

  it('clears local session when refresh returns invalid_grant', async () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_000;
    await storage.save(configuredStorageKey, {
      accessToken: 'expired-oat',
      refreshToken: 'revoked-ort',
      expiresAt: now - 10,
      expiresIn: 3600,
      scope: 'openid profile',
      tokenType: 'Bearer',
    });

    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: 'invalid_grant', error_description: 'session invalidated' }, 400),
    );

    const manager = new AgentRunsSsoManager({
      storage,
      config: resolveAgentRunsSsoConfig({ AGENTRUNS_OAUTH_HOST: 'https://sso.example.com/' }),
      fetchImpl,
      now: () => now,
    });

    const result = await manager.getUserInfo();
    expect(result.kind).toBe('unauthenticated');
    expect(storage.entries.size).toBe(0);
  });

  it('marks flow denied when user rejects authorization', async () => {
    const storage = createMemoryStorage();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-deny',
          user_code: 'WXYZ-2345',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=WXYZ-2345',
          expires_in: 600,
          interval: 1,
        });
      }
      return jsonResponse({ error: 'access_denied', error_description: 'denied by user' }, 400);
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
      sleep: async () => {},
    });

    await manager.startLogin();
    await vi.waitFor(() => {
      expect(manager.getFlow()?.status).toBe('denied');
    });
    expect(storage.entries.size).toBe(0);
  });

  it('marks flow expired when device token polling returns expired_token', async () => {
    const storage = createMemoryStorage();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-exp',
          user_code: 'EXPD-1234',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=EXPD-1234',
          expires_in: 600,
          interval: 1,
        });
      }
      return jsonResponse({ error: 'expired_token' }, 400);
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
      sleep: async () => {},
    });

    await manager.startLogin();
    await vi.waitFor(() => {
      expect(manager.getFlow()?.status).toBe('expired');
    });
  });

  it('cancels a pending device flow immediately', async () => {
    const storage = createMemoryStorage();
    let sleepSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-cancel',
          user_code: 'CANC-9999',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=CANC-9999',
          expires_in: 600,
          interval: 30,
        });
      }
      return jsonResponse({ error: 'authorization_pending' }, 400);
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
      sleep: (_ms, signal) =>
        new Promise<void>((resolve) => {
          sleepSignal = signal;
          signal?.addEventListener('abort', () => resolve(), { once: true });
        }),
    });

    await manager.startLogin();
    await vi.waitFor(() => {
      expect(sleepSignal).toBeDefined();
    });

    const cancelled = manager.cancelLogin();
    expect(cancelled).toEqual({ cancelled: true, status: 'cancelled' });
    expect(sleepSignal?.aborted).toBe(true);
    expect(manager.getFlow()?.status).toBe('cancelled');
  });

  it('retries transient network errors and marks flow error after repeated failures', async () => {
    const storage = createMemoryStorage();
    let tokenAttempts = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-net',
          user_code: 'NETW-5555',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=NETW-5555',
          expires_in: 600,
          interval: 1,
        });
      }
      tokenAttempts += 1;
      throw new TypeError('network unreachable');
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
      sleep: async () => {},
    });

    await manager.startLogin();
    await vi.waitFor(() => {
      expect(manager.getFlow()?.status).toBe('error');
    });
    expect(tokenAttempts).toBe(3);
    expect(manager.getFlow()?.errorMessage).toContain('network unreachable');
  });

  it('completes local logout even when remote revoke fails offline', async () => {
    const storage = createMemoryStorage();
    await storage.save(configuredStorageKey, {
      accessToken: 'oat-offline',
      refreshToken: 'ort-offline',
      expiresAt: 1_700_003_600,
      expiresIn: 3600,
      scope: 'openid profile',
      tokenType: 'Bearer',
    });

    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError('offline');
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
    });

    const result = await manager.logout();
    expect(result).toEqual({ loggedOut: true });
    expect(storage.entries.size).toBe(0);
    expect((await manager.getStatus()).signedIn).toBe(false);
  });

  it('does not resurrect session if logout happens while refresh is in flight', async () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_000;
    await storage.save(configuredStorageKey, {
      accessToken: 'expiring-oat',
      refreshToken: 'ort-race',
      expiresAt: now - 10,
      expiresIn: 3600,
      scope: 'openid profile',
      tokenType: 'Bearer',
    });

    let resolveRefresh: ((value: Response) => void) | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/oauth/token')) {
        return new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        });
      }
      return jsonResponse({});
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile' },
      fetchImpl,
      now: () => now,
    });

    const refreshPromise = manager.getUserInfo();
    await vi.waitFor(() => {
      expect(resolveRefresh).toBeDefined();
    });

    await manager.logout();
    resolveRefresh?.(
      jsonResponse({
        access_token: 'new-oat',
        refresh_token: 'new-ort',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: 'openid profile',
      }),
    );

    const userInfoResult = await refreshPromise;
    expect(userInfoResult.kind).toBe('unauthenticated');
    expect(storage.entries.size).toBe(0);
  });
});

const sessionConfig = {
  oauthHost: 'https://sso.example.com',
  clientId: 'example-desktop',
  scope: 'openid profile email',
};
const sessionNow = 1_700_000_000;

function deviceResponse(account: string): Response {
  return jsonResponse({
    device_code: account,
    user_code: 'ABCD-EFGH',
    verification_uri_complete: 'https://sso.example.com/verify?code=ABCD-EFGH',
    expires_in: 600,
    interval: 1,
  });
}

function accountTokenResponse(account: string): Response {
  return jsonResponse({
    access_token: `at-${account}`,
    refresh_token: `rt-${account}`,
    expires_in: 3600,
    token_type: 'Bearer',
  });
}

function accountInfoResponse(account: string): Response {
  return jsonResponse({ sub: account, preferred_username: account });
}

function createAccountServer(intercept?: (request: Request) => Promise<Response | undefined>) {
  let account = 'old';
  const requests: Request[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    const response = await intercept?.(request.clone());
    if (response !== undefined) return response;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith('/device_authorization')) return deviceResponse(account);
    if (pathname.endsWith('/token')) {
      const form = new URLSearchParams(await request.text());
      const device = form.get('device_code');
      const refresh = form.get('refresh_token');
      if (device !== null) return accountTokenResponse(device);
      if (refresh !== null) return accountTokenResponse(refresh.replace(/^rt-/, ''));
    }
    if (pathname.endsWith('/userinfo')) {
      const name = request.headers.get('authorization')?.replace(/^Bearer at-/, '') ?? '';
      return accountInfoResponse(name);
    }
    if (pathname.endsWith('/revoke')) return jsonResponse({});
    throw new Error(`Unexpected request: ${request.url}`);
  });
  return { fetchImpl, requests, setAccount: (next: string) => { account = next; } };
}

async function signInAccount(
  manager: AgentRunsSsoManager,
  server: ReturnType<typeof createAccountServer>,
  account: string,
): Promise<void> {
  server.setAccount(account);
  await manager.startLogin();
  await vi.waitFor(() => {
    expect(manager.getFlow()?.status).toBe('authenticated');
  });
}

async function storedAccountToken(storage: TokenStorage): Promise<TokenInfo | undefined> {
  const names = await storage.list();
  if (names.length !== 1 || names[0] === undefined) return undefined;
  return storage.load(names[0]);
}

describe('AgentRuns session isolation', () => {
  it('requires a new login for legacy credentials without an issuer identity', async () => {
    const storage = createMemoryStorage();
    await storage.save(AGENTRUNS_SSO_STORAGE_KEY, {
      accessToken: 'at-legacy', refreshToken: 'rt-legacy', expiresAt: sessionNow + 3600,
      expiresIn: 3600, tokenType: 'Bearer', scope: sessionConfig.scope,
    });
    const server = createAccountServer();
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });

    expect((await manager.getStatus()).signedIn).toBe(false);
    expect((await manager.getUserInfo()).kind).toBe('unauthenticated');
    expect(server.requests).toEqual([]);
  });

  it.each([
    { label: 'OAuth host', config: { ...sessionConfig, oauthHost: 'https://other.example.com' } },
    { label: 'client ID', config: { ...sessionConfig, clientId: 'other-desktop' } },
  ])('keeps persisted credentials isolated when the $label changes', async ({ config }) => {
    const dir = mkdtempSync(join(tmpdir(), 'agentruns-isolation-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const server = createAccountServer();
    const original = new AgentRunsSsoManager({
      storage: new FileTokenStorage(dir), config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow,
    });
    await signInAccount(original, server, 'old');
    const changedServer = createAccountServer();
    const changed = new AgentRunsSsoManager({
      storage: new FileTokenStorage(dir), config, fetchImpl: changedServer.fetchImpl, now: () => sessionNow,
    });

    expect((await changed.getStatus()).signedIn).toBe(false);
    expect((await changed.getUserInfo()).kind).toBe('unauthenticated');
    expect(changedServer.requests).toEqual([]);
    expect((await original.getStatus()).signedIn).toBe(true);
  });

  it('restores a session for equivalent URL spellings after reconstructing storage and manager', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentruns-equivalent-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const server = createAccountServer();
    const original = new AgentRunsSsoManager({
      storage: new FileTokenStorage(dir), config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow,
    });
    await signInAccount(original, server, 'old');
    const equivalent = new AgentRunsSsoManager({
      storage: new FileTokenStorage(dir),
      config: { ...sessionConfig, oauthHost: 'https://SSO.EXAMPLE.COM:443/' },
      fetchImpl: server.fetchImpl,
      now: () => sessionNow,
    });

    expect((await equivalent.getStatus()).signedIn).toBe(true);
    expect(await equivalent.getUserInfo()).toMatchObject({ kind: 'ok', userInfo: { sub: 'old' } });
  });

  it.each(['cancel', 'logout'] as const)('does not begin polling after %s during the device request', async (action) => {
    const storage = createMemoryStorage();
    const deviceRequested = deferred();
    const deviceResponseReady = deferred<Response>();
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/device_authorization')) {
        deviceRequested.resolve();
        return deviceResponseReady.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    const starting = manager.startLogin().then((flow) => flow, () => undefined);
    await deviceRequested.promise;
    if (action === 'cancel') manager.cancelLogin();
    else await manager.logout();
    deviceResponseReady.resolve(deviceResponse('old'));
    await starting;
    await manager.getStatus();

    expect(server.requests.filter((request) => request.url.endsWith('/token'))).toEqual([]);
    expect((await manager.getStatus()).signedIn).toBe(false);
    expect(manager.getFlow()?.status).not.toBe('authenticated');
  });

  it('keeps the second login when the first device request arrives last', async () => {
    const storage = createMemoryStorage();
    const firstDeviceRequested = deferred();
    const firstDeviceResponse = deferred<Response>();
    let deviceRequests = 0;
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/device_authorization') && ++deviceRequests === 1) {
        firstDeviceRequested.resolve();
        return firstDeviceResponse.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    const first = manager.startLogin().then((flow) => flow, () => undefined);
    await firstDeviceRequested.promise;
    await signInAccount(manager, server, 'new');
    const winningFlow = manager.getFlow()?.flowId;
    firstDeviceResponse.resolve(deviceResponse('old'));
    await first;
    await manager.getStatus();

    expect(manager.getFlow()?.flowId).toBe(winningFlow);
    expect((await storedAccountToken(storage))?.accessToken).toBe('at-new');
    expect((await manager.getStatus()).userInfo?.sub).toBe('new');
  });

  it.each([200, 401])('ignores an old userinfo %s response after another account signs in', async (status) => {
    const storage = createMemoryStorage();
    const oldInfoRequested = deferred();
    const oldInfoResponse = deferred<Response>();
    let holdOldInfo = false;
    const server = createAccountServer(async (request) => {
      if (holdOldInfo && request.url.endsWith('/userinfo') && request.headers.get('authorization') === 'Bearer at-old') {
        oldInfoRequested.resolve();
        return oldInfoResponse.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    holdOldInfo = true;
    const previous = manager.getUserInfo();
    await oldInfoRequested.promise;
    await signInAccount(manager, server, 'new');
    holdOldInfo = false;
    oldInfoResponse.resolve(status === 200 ? accountInfoResponse('old') : jsonResponse({ error: 'invalid_token' }, 401));
    const result = await previous;

    expect(result).not.toMatchObject({ kind: 'ok', userInfo: { sub: 'old' } });
    expect((await storedAccountToken(storage))?.accessToken).toBe('at-new');
    expect((await manager.getStatus()).userInfo?.sub).toBe('new');
  });

  it.each(['success', 'invalid_grant'] as const)('preserves a new login after an old refresh returns %s', async (result) => {
    const storage = createMemoryStorage();
    const refreshRequested = deferred();
    const refreshResponseReady = deferred<Response>();
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/token')) {
        const body = new URLSearchParams(await request.text());
        if (body.get('refresh_token') === 'rt-old') {
          refreshRequested.resolve();
          return refreshResponseReady.promise;
        }
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    const previous = manager.getUserInfo({ forceRefresh: true });
    await refreshRequested.promise;
    await signInAccount(manager, server, 'new');
    refreshResponseReady.resolve(result === 'success'
      ? accountTokenResponse('old-refreshed')
      : jsonResponse({ error: 'invalid_grant' }, 400));
    await previous;

    expect((await storedAccountToken(storage))?.accessToken).toBe('at-new');
    expect((await manager.getStatus()).userInfo?.sub).toBe('new');
  });

  it('keeps a new account when an earlier remote logout response arrives', async () => {
    const storage = createMemoryStorage();
    const revokeRequested = deferred();
    const revokeResponseReady = deferred<Response>();
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/revoke')) {
        revokeRequested.resolve();
        return revokeResponseReady.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    const logout = manager.logout();
    await revokeRequested.promise;
    await signInAccount(manager, server, 'new');
    revokeResponseReady.resolve(jsonResponse({}));
    await logout;

    expect((await storedAccountToken(storage))?.accessToken).toBe('at-new');
    expect((await manager.getStatus()).userInfo?.sub).toBe('new');
  });

  it('does not share old refresh work with a newly signed-in account', async () => {
    const storage = createMemoryStorage();
    const oldRefreshRequested = deferred();
    const oldRefreshResponse = deferred<Response>();
    const newRefreshRequested = deferred();
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/token')) {
        const form = new URLSearchParams(await request.text());
        if (form.get('refresh_token') === 'rt-old') {
          oldRefreshRequested.resolve();
          return oldRefreshResponse.promise;
        }
        if (form.get('refresh_token') === 'rt-new') {
          newRefreshRequested.resolve();
          return accountTokenResponse('new-refreshed');
        }
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    const oldRefresh = manager.getUserInfo({ forceRefresh: true });
    await oldRefreshRequested.promise;
    await signInAccount(manager, server, 'new');
    const newRefresh = manager.getUserInfo({ forceRefresh: true });
    oldRefreshResponse.resolve(accountTokenResponse('old-refreshed'));
    const results = await Promise.all([oldRefresh, newRefresh]);

    expect(server.requests.filter((request) => request.url.endsWith('/token'))).toHaveLength(4);
    expect(newRefreshRequested.settled).toBe(true);
    expect(results[1]).toMatchObject({ kind: 'ok', userInfo: { sub: 'new-refreshed' } });
    expect((await storedAccountToken(storage))?.accessToken).toBe('at-new-refreshed');
  });

  it('adopts the winner when two managers rotate the same persisted refresh token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentruns-rotation-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const firstRefreshRequested = deferred();
    const firstRefreshResponse = deferred<Response>();
    const refreshTokens: Array<string | null> = [];
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/token')) {
        const form = new URLSearchParams(await request.text());
        if (form.get('grant_type') === 'refresh_token') {
          const token = form.get('refresh_token');
          refreshTokens.push(token);
          if (refreshTokens.length === 1) {
            firstRefreshRequested.resolve();
            return firstRefreshResponse.promise;
          }
          if (token === 'rt-old') return jsonResponse({ error: 'invalid_grant' }, 400);
        }
      }
      return undefined;
    });
    const firstStorage = new FileTokenStorage(dir);
    const first = new AgentRunsSsoManager({ storage: firstStorage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    const second = new AgentRunsSsoManager({ storage: new FileTokenStorage(dir), config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(first, server, 'old');
    const firstRefresh = first.getUserInfo({ forceRefresh: true });
    await firstRefreshRequested.promise;
    const secondRefresh = second.getUserInfo({ forceRefresh: true });
    firstRefreshResponse.resolve(accountTokenResponse('rotated'));
    const results = await Promise.all([firstRefresh, secondRefresh]);

    expect(results.map((result) => result.kind)).toEqual(['ok', 'ok']);
    expect(refreshTokens.filter((token) => token === 'rt-old')).toHaveLength(1);
    expect((await storedAccountToken(firstStorage))?.accessToken).toBe('at-rotated');
  });

  it('does not expose an old account after the active environment configuration changes', async () => {
    vi.stubEnv('AGENTRUNS_OAUTH_HOST', sessionConfig.oauthHost);
    vi.stubEnv('AGENTRUNS_OAUTH_CLIENT_ID', sessionConfig.clientId);
    const storage = createMemoryStorage();
    const oldInfoRequested = deferred();
    const oldInfoResponse = deferred<Response>();
    let holdInfo = false;
    const server = createAccountServer(async (request) => {
      if (holdInfo && request.url.endsWith('/userinfo')) {
        oldInfoRequested.resolve();
        return oldInfoResponse.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    holdInfo = true;
    const oldInfo = manager.getUserInfo();
    await oldInfoRequested.promise;
    vi.stubEnv('AGENTRUNS_OAUTH_HOST', 'https://other.example.com');
    oldInfoResponse.resolve(accountInfoResponse('old'));
    const previous = await oldInfo;
    holdInfo = false;
    const current = await manager.getUserInfo();

    expect(previous).not.toMatchObject({ kind: 'ok', userInfo: { sub: 'old' } });
    expect(current.kind).toBe('unauthenticated');
    expect(await manager.getStatus()).toMatchObject({ signedIn: false, userInfo: null });
    expect(server.requests.filter((request) => new URL(request.url).hostname === 'other.example.com')).toEqual([]);
  });

  it('does not restore a session when logout overlaps an awaited login save', async () => {
    const storage = createMemoryStorage();
    const saveStarted = deferred();
    const saveAllowed = deferred();
    const saveFinished = deferred();
    const originalSave = storage.save.bind(storage);
    storage.save = async (name, token) => {
      if (token.accessToken === 'at-new') {
        saveStarted.resolve();
        await saveAllowed.promise;
      }
      await originalSave(name, token);
      if (token.accessToken === 'at-new') saveFinished.resolve();
    };
    const server = createAccountServer();
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    const key = (await storage.list())[0];
    const oldToken = await storedAccountToken(storage);
    if (key === undefined || oldToken === undefined) throw new Error('Expected persisted account');
    await storage.save(key, { ...oldToken, refreshToken: '' });
    server.setAccount('new');
    await manager.startLogin();
    await saveStarted.promise;
    const logout = manager.logout();
    saveAllowed.resolve();
    await Promise.all([saveFinished.promise, logout]);

    expect(await storage.list()).toEqual([]);
    expect(await manager.getStatus()).toMatchObject({ signedIn: false, userInfo: null });
  });
  it('cancels a pending device request when the environment switches issuer', async () => {
    vi.stubEnv('AGENTRUNS_OAUTH_HOST', sessionConfig.oauthHost);
    vi.stubEnv('AGENTRUNS_OAUTH_CLIENT_ID', sessionConfig.clientId);
    const storage = createMemoryStorage();
    const deviceRequested = deferred();
    const deviceReady = deferred<Response>();
    const server = createAccountServer(async (request) => {
      if (request.url.endsWith('/device_authorization')) {
        deviceRequested.resolve();
        return deviceReady.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, fetchImpl: server.fetchImpl, now: () => sessionNow });
    const starting = manager.startLogin().then((flow) => flow, () => undefined);
    await deviceRequested.promise;
    vi.stubEnv('AGENTRUNS_OAUTH_HOST', 'https://other.example.com');
    await manager.getStatus();
    deviceReady.resolve(deviceResponse('old'));
    await starting;

    expect(server.requests.filter((request) => request.url.endsWith('/token'))).toEqual([]);
    expect(await storage.list()).toEqual([]);
    expect((await manager.getStatus()).signedIn).toBe(false);
  });
  it('finishes logout when a replacement login is only pending and then cancelled', async () => {
    const storage = createMemoryStorage();
    const deviceRequested = deferred();
    const deviceReady = deferred<Response>();
    let holdDevice = false;
    const server = createAccountServer(async (request) => {
      if (holdDevice && request.url.endsWith('/device_authorization')) {
        deviceRequested.resolve();
        return deviceReady.promise;
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    holdDevice = true;
    const logout = manager.logout();
    const starting = manager.startLogin().then((flow) => flow, () => undefined);
    await deviceRequested.promise;
    await logout;
    manager.cancelLogin();
    deviceReady.resolve(deviceResponse('new'));
    await starting;

    expect(await storage.list()).toEqual([]);
    expect(await manager.getStatus()).toMatchObject({ signedIn: false, userInfo: null });
  });
  it('preserves a token rotation when a replacement login is cancelled before authorization', async () => {
    const storage = createMemoryStorage();
    const refreshRequested = deferred();
    const refreshReady = deferred<Response>();
    const deviceRequested = deferred();
    const deviceReady = deferred<Response>();
    let holdDevice = false;
    const server = createAccountServer(async (request) => {
      if (holdDevice && request.url.endsWith('/device_authorization')) {
        deviceRequested.resolve();
        return deviceReady.promise;
      }
      if (request.url.endsWith('/token')) {
        const form = new URLSearchParams(await request.text());
        if (form.get('refresh_token') === 'rt-old') {
          refreshRequested.resolve();
          return refreshReady.promise;
        }
      }
      return undefined;
    });
    const manager = new AgentRunsSsoManager({ storage, config: sessionConfig, fetchImpl: server.fetchImpl, now: () => sessionNow });
    await signInAccount(manager, server, 'old');
    const refreshing = manager.getUserInfo({ forceRefresh: true });
    await refreshRequested.promise;
    holdDevice = true;
    const starting = manager.startLogin().then((flow) => flow, () => undefined);
    await deviceRequested.promise;
    refreshReady.resolve(accountTokenResponse('old-rotated'));
    await refreshing;
    manager.cancelLogin();
    deviceReady.resolve(deviceResponse('new'));
    await starting;

    expect((await storedAccountToken(storage))?.refreshToken).toBe('rt-old-rotated');
    expect(await manager.getUserInfo()).toMatchObject({ kind: 'ok', userInfo: { sub: 'old-rotated' } });
  });
});
