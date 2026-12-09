import { AgentRunsSsoManager, type TokenInfo, type TokenStorage } from '@moonshot-ai/kimi-code-oauth';
import { describe, expect, it, vi } from 'vitest';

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
      const url = String(input);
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
    registerAgentRunsSsoRoutes(host, '/tmp/unused', { manager });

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
    const userPayload = userRes['data'] as { kind: string; userInfo?: { displayName: string; tenantName: string } };
    expect(userPayload.kind).toBe('ok');
    expect(userPayload.userInfo?.displayName).toBe('Bob');
    expect(userPayload.userInfo?.tenantName).toBe('Example Org');

    const logoutRes = await host.invoke('POST', '/sso/agentruns/logout');
    expect((logoutRes['data'] as Record<string, unknown>)['logged_out']).toBe(true);

    const afterLogout = await host.invoke('GET', '/sso/agentruns/status');
    expect((afterLogout['data'] as Record<string, unknown>)['signed_in']).toBe(false);
  });
});
