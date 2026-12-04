import { afterEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';

import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BusinessMembershipRevokedError,
  KimiOAuthToolkit,
  OAuthWorkspaceSwitchError,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type TokenInfo,
  type TokenStorage,
} from '../src';
import { restoreGlobals, setGlobal } from './stubs';

class MemoryTokenStorage implements TokenStorage {
  readonly tokens = new Map<string, TokenInfo>();

  load(name: string): Promise<TokenInfo | undefined> {
    return Promise.resolve(this.tokens.get(name));
  }

  save(name: string, value: TokenInfo): Promise<void> {
    this.tokens.set(name, value);
    return Promise.resolve();
  }

  remove(name: string): Promise<void> {
    this.tokens.delete(name);
    return Promise.resolve();
  }

  list(): Promise<string[]> {
    return Promise.resolve([...this.tokens.keys()]);
  }
}

function token(accessToken: string): TokenInfo {
  return {
    accessToken,
    refreshToken: `refresh-${accessToken}`,
    expiresAt: 10_000,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
  };
}

const TEST_IDENTITY = {
  productName: 'kimi-code-cli',
  version: '0.0.0-test',
  platform: 'kimi_code_cli',
} as const;

function fetchInputUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  throw new TypeError('expected fetch input to be a string, URL, or Request');
}

type FetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function waitFor(assertion: () => void): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      assertion();
      return;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  }
  assertion();
}

function businessRemovedFetch(state: { tokenCalls: string[] }): FetchImpl {
  return (input, init) => {
    const url = fetchInputUrl(input);
    if (url.endsWith('/api/oauth/device_authorization')) {
      return Promise.resolve(
        json({
          user_code: 'ABCD-1234',
          device_code: 'dev-code-1',
          verification_uri_complete: 'https://auth.example/verify',
          interval: 1,
        }),
      );
    }
    if (url.endsWith('/api/oauth/token')) {
      const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      state.tokenCalls.push(body.get('grant_type') ?? '');
      return Promise.resolve(
        json({
          access_token: 'device-fresh-access',
          refresh_token: 'device-fresh-refresh',
          expires_in: 3600,
          scope: 'kimi-code',
          token_type: 'Bearer',
        }),
      );
    }
    if (url.endsWith('/models')) {
      const auth = new Headers(init?.headers).get('Authorization');
      if (auth === 'Bearer removed-access') {
        return Promise.resolve(
          json(
            {
              error: {
                code: 'REASON_BUSINESS_MEMBER_REMOVED',
                message: 'removed',
                type: 'invalid_authentication_error',
              },
            },
            401,
          ),
        );
      }
      return Promise.resolve(json({ data: [{ id: 'kimi-for-coding', limit: { context: 200000 } }] }));
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  };
}

type InvalidGrantMode = 'removed-target' | 'revoked-disabled' | 'disabled-target';

function invalidGrantFetch(mode: InvalidGrantMode): FetchImpl {
  return (input) => {
    const url = fetchInputUrl(input);
    if (url.endsWith('/api/oauth/token')) {
      return Promise.resolve(json({ error: 'invalid_grant' }, 400));
    }
    if (url.endsWith('/workspaces')) {
      if (mode === 'revoked-disabled') {
        return Promise.resolve(
          json(
            {
              error: {
                code: 'REASON_BUSINESS_MEMBER_DISABLED',
                message: 'disabled',
                type: 'invalid_authentication_error',
              },
            },
            401,
          ),
        );
      }
      if (mode === 'disabled-target') {
        return Promise.resolve(
          json({
            workspaces: [
              { type: 'personal', user: { nickname: 'Alex' }, current: true, roles: [] },
              {
                type: 'business',
                business: { id: 'biz-1', name: 'Acme AI', status: 'STATUS_DISABLED' },
                current: false,
                roles: [],
              },
            ],
          }),
        );
      }
      return Promise.resolve(
        json({
          workspaces: [
            { type: 'personal', user: { nickname: 'Alex' }, current: true, roles: [] },
          ],
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  };
}

function pendingSwitchFetch(state: { resolve?: (response: Response) => void }): FetchImpl {
  return (input) => {
    const url = fetchInputUrl(input);
    if (url.endsWith('/api/oauth/token')) {
      return new Promise<Response>((resolve) => {
        state.resolve = resolve;
      });
    }
    if (url.endsWith('/models')) {
      return Promise.resolve(json({ data: [{ id: 'kimi-for-coding', limit: { context: 200000 } }] }));
    }
    if (url.endsWith('/me')) {
      return Promise.resolve(
        json({
          user_id: 'u-1',
          nickname: 'Alex',
          status: 'USER_STATUS_NORMAL',
          region: 'REGION_CN',
          user_level: 50,
          user_level_name: 'Premium',
          domain: 1,
          domain_name: 'DOMAIN_EXAMPLE',
          workspace_name: 'Acme AI',
        }),
      );
    }
    if (url.endsWith('/workspaces')) {
      return Promise.resolve(
        json({
          workspaces: [
            { type: 'personal', user: { nickname: 'Alex' }, current: true, roles: [] },
            {
              type: 'business',
              business: { id: 'biz-1', name: 'Acme AI', status: 'STATUS_ACTIVE' },
              current: false,
              roles: ['ROLE_OWNER'],
            },
          ],
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  };
}

function customHostFetch(state: { urls: string[] }): FetchImpl {
  return (input) => {
    const url = fetchInputUrl(input);
    state.urls.push(url);
    if (url.endsWith('/me')) {
      return Promise.resolve(
        json({
          user_id: 'u-1',
          nickname: 'Alex',
          status: 'USER_STATUS_NORMAL',
          region: 'REGION_CN',
          user_level: 50,
          user_level_name: 'Premium',
          domain: 1,
          domain_name: 'DOMAIN_EXAMPLE',
        }),
      );
    }
    if (url.endsWith('/workspaces')) {
      return Promise.resolve(
        json({
          workspaces: [
            { type: 'personal', user: { nickname: 'Alex' }, current: true, roles: [] },
          ],
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  };
}

afterEach(() => {
  restoreGlobals();
});

describe('KimiOAuthToolkit workspace', () => {
  function makeToolkit(
    storage: MemoryTokenStorage,
    fetchImpl: typeof fetch,
    configAdapter?: {
      read: () => { providers: Record<string, unknown> };
      write: (config: { providers: Record<string, unknown> }) => Promise<void>;
      apply: () => { defaultModel: string; defaultThinking: boolean };
    },
  ): KimiOAuthToolkit {
    return new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-workspace'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
      sleep: () => Promise.resolve(),
      ...(configAdapter !== undefined ? { configAdapter } : {}),
    });
  }

  it('goes straight to device login when /models returns 401 REASON_BUSINESS_MEMBER_REMOVED', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('removed-access'));
    const state = { tokenCalls: [] as string[] };
    const fetchImpl = businessRemovedFetch(state);
    setGlobal('fetch', fetchImpl);
    const config = { providers: {} };
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch, {
      read: () => config,
      write: () => Promise.resolve(),
      apply: () => ({ defaultModel: 'kimi-code/kimi-for-coding', defaultThinking: true }),
    });

    const result = await toolkit.login();
    expect(result).toMatchObject({ ok: true });
    expect(state.tokenCalls).toEqual(['urn:ietf:params:oauth:grant-type:device_code']);
  });

  it('reclassifies invalid_grant as a target-scoped revocation when /workspaces omits the business', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('valid-access'));
    const fetchImpl = invalidGrantFetch('removed-target');
    setGlobal('fetch', fetchImpl);
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch);

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-1' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchError = caught as OAuthWorkspaceSwitchError;
    expect(switchError.revokedScope).toBe('target');
    expect(switchError.oauthError).toBe('REASON_BUSINESS_MEMBER_REMOVED');
    expect(switchError.message).toBe(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
  });

  it('reports a revoked membership when /workspaces returns 401 REASON_BUSINESS_MEMBER_DISABLED', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('valid-access'));
    const fetchImpl = invalidGrantFetch('revoked-disabled');
    setGlobal('fetch', fetchImpl);
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch);

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-1' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(BusinessMembershipRevokedError);
    expect((caught as BusinessMembershipRevokedError).reasonCode).toBe(
      'REASON_BUSINESS_MEMBER_DISABLED',
    );
  });

  it('reports a disabled business workspace from the target status', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('valid-access'));
    const fetchImpl = invalidGrantFetch('disabled-target');
    setGlobal('fetch', fetchImpl);
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch);

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-1' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    expect((caught as OAuthWorkspaceSwitchError).oauthError).toBe(
      BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    );
  });

  it('serializes logout behind an in-flight switch so the rotated token is not resurrected', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('before-access'));
    const state: { resolve?: (response: Response) => void } = {};
    const fetchImpl = pendingSwitchFetch(state);
    setGlobal('fetch', fetchImpl);
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch);

    const pendingSwitch = toolkit.switchWorkspace({ kind: 'business', businessId: 'biz-1' });
    await waitFor(() => {
      expect(state.resolve).toBeDefined();
    });
    const pendingLogout = toolkit.logout();
    state.resolve?.(
      json({
        access_token: 'rotated-during-logout',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
        scope: 'kimi-code',
        token_type: 'Bearer',
      }),
    );

    await pendingSwitch;
    await pendingLogout;

    expect(storage.tokens.get('kimi-code')).toBeUndefined();
  });

  it('honors a custom oauthHost and baseUrl for workspace queries without an explicit oauthRef', async () => {
    const storage = new MemoryTokenStorage();
    const oauthHost = 'https://oauth.example';
    const baseUrl = 'https://api.example/coding/v1';
    const customKey = resolveKimiCodeOAuthKey({ oauthHost, baseUrl });
    storage.tokens.set(resolveKimiTokenStorageName({ oauthKey: customKey }), token('valid-access'));
    const state = { urls: [] as string[] };
    const fetchImpl = customHostFetch(state);
    const toolkit = makeToolkit(storage, fetchImpl as unknown as typeof fetch);

    const list = await toolkit.listWorkspaces(undefined, { oauthHost, baseUrl });
    expect(list.kind).toBe('ok');
    expect(state.urls).toContain(`${baseUrl}/workspaces`);

    state.urls.length = 0;
    const profile = await toolkit.getAccountProfile(undefined, { oauthHost, baseUrl });
    expect(profile.kind).toBe('ok');
    expect(state.urls).toContain(`${baseUrl}/me`);
    expect(state.urls).toContain(`${baseUrl}/workspaces`);
  });
});
