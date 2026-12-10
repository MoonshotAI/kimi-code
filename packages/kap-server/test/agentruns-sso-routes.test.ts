import { createTestHome, deferred } from '@moonshot-ai/testkit/fixtures';
import { AgentRunsSsoManager, type TokenInfo, type TokenStorage } from '@moonshot-ai/kimi-code-oauth';
import { describe, expect, it, vi } from 'vitest';

import { startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { registerAgentRunsSsoRoutes } from '../src/routes/agentrunsSso';

type Handler = (
  req: { id: string; query?: unknown; body?: unknown },
  reply: { send(payload: unknown): void },
) => Promise<void> | void;

function createMockRouteHost() {
  const routes = new Map<string, Handler>();
  return {
    routes,
    get(path: string, _opts: unknown, handler: Handler) {
      routes.set(`GET ${path}`, handler);
    },
    post(path: string, _opts: unknown, handler: Handler) {
      routes.set(`POST ${path}`, handler);
    },
    delete(path: string, _opts: unknown, handler: Handler) {
      routes.set(`DELETE ${path}`, handler);
    },
    async invoke(method: string, path: string): Promise<Record<string, unknown>> {
      const handler = routes.get(`${method} ${path}`);
      if (!handler) throw new Error(`Route not found: ${method} ${path}`);
      let payload: unknown;
      await handler(
        { id: 'req-1' },
        {
          send(data) {
            payload = data;
          },
        },
      );
      return payload as Record<string, unknown>;
    },
  };
}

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

describe('kap-server /sso/agentruns/* routes', () => {
  it('supports login, poll, status, userinfo, and logout without touching Kimi OAuth', async () => {
    const storage = createMemoryStorage();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      expect(url).not.toContain('kimi.com');
      if (url.endsWith('/api/oauth/device_authorization')) {
        return jsonResponse({
          device_code: 'dev-route-1',
          user_code: 'QWER-TYUI',
          verification_uri: 'https://sso.example.com/oauth/device',
          verification_uri_complete: 'https://sso.example.com/oauth/device?user_code=QWER-TYUI',
          expires_in: 600,
          interval: 1,
        });
      }
      if (url.endsWith('/api/oauth/token')) {
        return jsonResponse({
          access_token: 'oat-route-1',
          refresh_token: 'ort-route-1',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: 'openid profile email',
        });
      }
      if (url.endsWith('/api/oauth/userinfo')) {
        return jsonResponse({
          sub: 'u-42',
          preferred_username: 'bob',
          username: 'bob',
          name: 'Bob',
          display_name: 'Bob',
          is_platform_admin: false,
          tenant_id: 't-1',
          tenant_code: 'default',
          tenant_name: 'Example Org',
          roles: ['member'],
        });
      }
      if (url.endsWith('/api/oauth/revoke')) {
        return jsonResponse({});
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const manager = new AgentRunsSsoManager({
      storage,
      config: { oauthHost: 'https://sso.example.com', clientId: 'kimi-code-desktop', scope: 'openid profile email' },
      fetchImpl,
      sleep: async () => {},
    });

    const host = createMockRouteHost();
    registerAgentRunsSsoRoutes(host, '/tmp/unused', { manager, enabled: () => true });

    const startRes = await host.invoke('POST', '/sso/agentruns/login');
    expect((startRes['data'] as Record<string, unknown>)['user_code']).toBe('QWER-TYUI');

    await vi.waitFor(async () => {
      const pollRes = await host.invoke('GET', '/sso/agentruns/login');
      const data = pollRes['data'] as Record<string, unknown> | null;
      expect(data?.['status']).toBe('authenticated');
    });

    const statusRes = await host.invoke('GET', '/sso/agentruns/status');
    expect((statusRes['data'] as Record<string, unknown>)['signed_in']).toBe(true);

    const userRes = await host.invoke('GET', '/sso/agentruns/userinfo');
    const userPayload = userRes['data'] as { kind: string; user_info?: { display_name: string; tenant_name: string } };
    expect(userPayload.kind).toBe('ok');
    expect(userPayload.user_info?.display_name).toBe('Bob');
    expect(userPayload.user_info?.tenant_name).toBe('Example Org');

    const logoutRes = await host.invoke('POST', '/sso/agentruns/logout');
    expect((logoutRes['data'] as Record<string, unknown>)['logged_out']).toBe(true);

    const afterLogout = await host.invoke('GET', '/sso/agentruns/status');
    expect((afterLogout['data'] as Record<string, unknown>)['signed_in']).toBe(false);
  });
});


it('requires bearer authentication and explicit experimental opt-in on every SSO endpoint', async () => {
  const home = await createTestHome('agentruns-access');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '1');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AGENTRUNS_SSO', undefined);
  const server = await startServer({ host: '127.0.0.1', port: 0, homeDir: home.home, hostIdentity: TEST_HOST_IDENTITY, logLevel: 'silent' });
  const base = `http://127.0.0.1:${server.port}/api/v1`;
  try {
    const endpoints = [
      ['POST', 'login'], ['GET', 'login'], ['DELETE', 'login'],
      ['GET', 'status'], ['GET', 'userinfo'], ['POST', 'logout'],
    ];
    for (const [method, path] of endpoints) {
      const url = `${base}/sso/agentruns/${path}`;
      const anonymous = await fetch(url, { method });
      expect(anonymous.status).toBe(401);
      const denied = await fetch(url, { method, headers: authHeaders(server) });
      expect(await denied.json()).toMatchObject({ code: 40001, data: null, msg: expect.stringContaining('disabled') });
    }
    const meta = await (await fetch(`${base}/meta`, { headers: authHeaders(server) })).json() as {
      data: { experimental_flags: Record<string, boolean>; experimental_features: Array<{ id: string; stage: string }> };
    };
    expect(meta.data.experimental_flags['agentruns_sso']).toBe(false);
    expect(meta.data.experimental_features).toContainEqual(expect.objectContaining({ id: 'agentruns_sso', stage: 'experimental' }));
    const invalid = await fetch(`${base}/config`, {
      method: 'POST', headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify({ experimental: { cli: { agentruns_sso: 'yes' } } }),
    });
    expect(await invalid.json()).toMatchObject({ code: 40001 });
  } finally {
    await server.close();
    await home.remove();
  }
});

it('enables SSO via the host profile and serializes account data as snake_case over real HTTP', async () => {
  const home = await createTestHome('agentruns-http');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AGENTRUNS_SSO', undefined);
  vi.stubEnv('AGENTRUNS_OAUTH_HOST', 'https://sso.example.com');
  let pending = false;
  const provider = vi.fn(async (url: string) => {
    if (url.endsWith('/device_authorization')) return jsonResponse({
      device_code: 'device-code', user_code: 'CODE', verification_uri_complete: 'https://sso.example.com/device?code=CODE', expires_in: 600, interval: 1,
    });
    if (url.endsWith('/token') && pending) return jsonResponse({ error: 'authorization_pending' }, 400);
    if (url.endsWith('/token')) return jsonResponse({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 });
    if (url.endsWith('/userinfo')) return jsonResponse({
      sub: 'user-1', preferred_username: 'alice', display_name: 'Alice', tenant_id: 'tenant-1', tenant_name: 'Example Org', roles: ['member'],
    });
    if (url.endsWith('/revoke')) return jsonResponse({});
    throw new Error(`Unexpected SSO request: ${url}`);
  });
  const localFetch = fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    return url.startsWith('https://sso.example.com/') ? provider(url) : localFetch(input, init);
  });
  const server = await startServer({ host: '127.0.0.1', port: 0, homeDir: home.home, hostIdentity: TEST_HOST_IDENTITY, logLevel: 'silent' });
  const base = `http://127.0.0.1:${server.port}/api/v1`;
  const headers = authHeaders(server, { 'content-type': 'application/json' });
  const setEnabled = (enabled: boolean) => fetch(`${base}/config`, {
    method: 'POST', headers, body: JSON.stringify({ experimental: { cli: { agentruns_sso: enabled } } }),
  });
  try {
    expect(await (await setEnabled(true)).json()).toMatchObject({ code: 0 });
    const start = await fetch(`${base}/sso/agentruns/login`, { method: 'POST', headers, body: '{}' });
    expect(await start.json()).toMatchObject({ code: 0, data: { user_code: 'CODE' } });
    await vi.waitFor(async () => {
      const poll = await fetch(`${base}/sso/agentruns/login`, { headers });
      expect(await poll.json()).toMatchObject({ code: 0, data: { status: 'authenticated' } });
    });
    const status = await (await fetch(`${base}/sso/agentruns/status`, { headers })).json() as { data: Record<string, unknown> };
    expect(status.data).toMatchObject({ signed_in: true, user_info: { preferred_username: 'alice', display_name: 'Alice', tenant_name: 'Example Org' } });
    const info = await (await fetch(`${base}/sso/agentruns/userinfo`, { headers })).json() as { data: Record<string, unknown> };
    expect(info.data).toEqual({ kind: 'ok', user_info: {
      sub: 'user-1', preferred_username: 'alice', username: 'alice', name: 'Alice', display_name: 'Alice',
      is_platform_admin: false, tenant_id: 'tenant-1', tenant_code: '', tenant_name: 'Example Org', roles: ['member'],
    } });
    const logout = await fetch(`${base}/sso/agentruns/logout`, { method: 'POST', headers, body: '{}' });
    expect(await logout.json()).toMatchObject({ code: 0, data: { logged_out: true } });
    expect(provider).toHaveBeenCalledWith('https://sso.example.com/api/oauth/revoke');
    pending = true;
    const secondStart = await fetch(`${base}/sso/agentruns/login`, { method: 'POST', headers, body: '{}' });
    expect(await secondStart.json()).toMatchObject({ code: 0, data: { status: 'pending' } });
    expect(await (await setEnabled(false)).json()).toMatchObject({ code: 0 });
    expect(await (await fetch(`${base}/sso/agentruns/status`, { headers })).json()).toMatchObject({ code: 40001 });
    expect(await (await setEnabled(true)).json()).toMatchObject({ code: 0 });
    expect(await (await fetch(`${base}/sso/agentruns/login`, { headers })).json()).toMatchObject({ code: 0, data: { status: 'cancelled' } });
  } finally {
    await server.close();
    await home.remove();
  }
});

it('cancels a device authorization request when SSO is disabled before the provider responds', async () => {
  const home = await createTestHome('agentruns-disable-start');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AGENTRUNS_SSO', undefined);
  vi.stubEnv('AGENTRUNS_OAUTH_HOST', 'https://sso.example.com');
  const deviceEntered = deferred();
  const releaseDevice = deferred();
  const provider = vi.fn(async (url: string) => {
    if (url.endsWith('/device_authorization')) {
      deviceEntered.resolve();
      await releaseDevice.promise;
      return jsonResponse({
        device_code: 'late-device-code', user_code: 'LATE', verification_uri_complete: 'https://sso.example.com/device?code=LATE', expires_in: 600, interval: 1,
      });
    }
    if (url.endsWith('/token')) return jsonResponse({ access_token: 'late-access', refresh_token: 'late-refresh', expires_in: 3600 });
    if (url.endsWith('/userinfo')) return jsonResponse({ sub: 'user-1', preferred_username: 'alice' });
    throw new Error(`Unexpected SSO request: ${url}`);
  });
  const localFetch = fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    return url.startsWith('https://sso.example.com/') ? provider(url) : localFetch(input, init);
  });
  const server = await startServer({ host: '127.0.0.1', port: 0, homeDir: home.home, hostIdentity: TEST_HOST_IDENTITY, logLevel: 'silent' });
  const base = `http://127.0.0.1:${server.port}/api/v1`;
  const headers = authHeaders(server, { 'content-type': 'application/json' });
  const setEnabled = (enabled: boolean) => fetch(`${base}/config`, {
    method: 'POST', headers, body: JSON.stringify({ experimental: { cli: { agentruns_sso: enabled } } }),
  });
  let loginRequest: Promise<Response> | undefined;
  try {
    expect(await (await setEnabled(true)).json()).toMatchObject({ code: 0 });
    loginRequest = fetch(`${base}/sso/agentruns/login`, { method: 'POST', headers, body: '{}' });
    await deviceEntered.promise;
    expect(await (await setEnabled(false)).json()).toMatchObject({ code: 0 });
    releaseDevice.resolve();
    const started = await (await loginRequest).json() as { code: number };
    expect.soft(started).toMatchObject({ code: expect.any(Number) });
    expect.soft(started.code).not.toBe(0);
    expect.soft(provider).not.toHaveBeenCalledWith('https://sso.example.com/api/oauth/token');
    expect(await (await setEnabled(true)).json()).toMatchObject({ code: 0 });
    expect(await (await fetch(`${base}/sso/agentruns/status`, { headers })).json()).toMatchObject({ code: 0, data: { signed_in: false } });
  } finally {
    releaseDevice.resolve();
    await loginRequest;
    await server.close();
    await home.remove();
  }
});
