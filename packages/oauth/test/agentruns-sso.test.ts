import { describe, expect, it, vi } from 'vitest';

import {
  AGENTRUNS_SSO_STORAGE_KEY,
  AgentRunsSsoManager,
  DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
  DEFAULT_AGENTRUNS_OAUTH_HOST,
  pollAgentRunsDeviceToken,
  refreshAgentRunsToken,
  requestAgentRunsDeviceAuthorization,
  resolveAgentRunsSsoConfig,
} from '../src/agentruns-sso';
import { OAuthConnectionError, OAuthError } from '../src/errors';
import type { TokenStorage } from '../src/storage';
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

    expect([...storage.entries.keys()]).toEqual([AGENTRUNS_SSO_STORAGE_KEY]);
    expect(storage.entries.get(AGENTRUNS_SSO_STORAGE_KEY)?.accessToken).toBe('oat-1');

    now += 2000;
    const infoResult = await manager.getUserInfo();
    expect(infoResult).toMatchObject({
      kind: 'ok',
      userInfo: { displayName: 'Alice', tenantName: 'Example Org' },
    });
    expect(storage.entries.get(AGENTRUNS_SSO_STORAGE_KEY)?.refreshToken).toBe('ort-2');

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
    await storage.save(AGENTRUNS_SSO_STORAGE_KEY, {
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
    await storage.save(AGENTRUNS_SSO_STORAGE_KEY, {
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
    await storage.save(AGENTRUNS_SSO_STORAGE_KEY, {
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
