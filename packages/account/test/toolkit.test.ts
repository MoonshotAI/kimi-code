import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKimiServices, type AccountReply, type KimiServicesOptions } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  applyManagedKimiCodeConfig,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  isBusinessMembershipRevokedCode,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthWorkspaceSwitchError,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type ManagedKimiConfigShape,
  type TokenInfo,
  type TokenStorage,
  type WorkspaceTarget,
} from '../src';

class MemoryTokenStorage implements TokenStorage {
  readonly tokens = new Map<string, TokenInfo>();

  async load(name: string): Promise<TokenInfo | undefined> {
    return this.tokens.get(name);
  }

  async save(name: string, token: TokenInfo): Promise<void> {
    this.tokens.set(name, token);
  }

  async remove(name: string): Promise<void> {
    this.tokens.delete(name);
  }

  async list(): Promise<string[]> {
    return [...this.tokens.keys()];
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

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

const managedModels = [{ id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } }];

function accountForTest(options: KimiServicesOptions = {}) {
  const account = createKimiServices({ managedModels, ...options });
  onTestFinished(async () => {
    try {
      account.verify();
    } finally {
      await account.close();
    }
  });
  return account;
}

function rejectedWorkspaceSwitch(description = 'workspace switch rejected') {
  const account = accountForTest();
  account.accountReply('workspace-switch', {
    status: 400,
    body: { error: 'invalid_grant', error_description: description },
  });
  onTestFinished(() => {
    expect(account.requests().map(({ endpoint }) => endpoint)).toEqual(['workspace-switch', 'workspaces']);
  });
  return account;
}

function deviceLogin(account: ReturnType<typeof createKimiServices>) {
  return vi.fn<typeof fetch>(async (input, init) => {
    if (typeof init?.body !== 'string') throw new TypeError('expected form body');
    const response = await account.fetch(input, init);
    const pending = account.signIns().find((signIn) => signIn.state === 'pending');
    if (pending) await account.fetch(pending.verificationUrl);
    return response;
  });
}

function workspaces(current: 'personal' | 'business' | 'none') {
  return {
    workspaces: [
      { type: 'personal', current: current === 'personal', user: { nickname: 'Ada' } },
      {
        type: 'business',
        current: current === 'business',
        business: { id: 'biz_1', name: 'Acme', status: 'STATUS_ACTIVE' },
        roles: ['Member'],
      },
    ],
  };
}

const tempHomes: string[] = [];

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-token-identity-'));
  tempHomes.push(dir);
  return dir;
}

const TEST_IDENTITY = {
  productName: 'kimi-code-cli',
  version: '0.0.0-test',
  platform: 'kimi_code_cli',
} as const;

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempHomes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fetchInputUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  throw new TypeError('expected fetch input to be a string, URL, or Request');
}

describe('resolveKimiTokenStorageName', () => {
  it('maps config oauth keys to the file storage token name', () => {
    expect(
      resolveKimiTokenStorageName({
        providerName: KIMI_CODE_PROVIDER_NAME,
        oauthKey: 'oauth/kimi-code',
      }),
    ).toBe('kimi-code');
    expect(resolveKimiTokenStorageName({ oauthKey: 'kimi-code' })).toBe('kimi-code');
    expect(
      resolveKimiTokenStorageName({ oauthKey: 'oauth/kimi-code-env-0123456789abcdef' }),
    ).toBe('kimi-code-env-0123456789abcdef');
  });

  it('accepts non-managed providers with a valid key and rejects unsafe token keys', () => {
    expect(
      resolveKimiTokenStorageName({
        providerName: 'custom',
        oauthKey: 'oauth/kimi-code',
      }),
    ).toBe('kimi-code');
    expect(
      resolveKimiTokenStorageName({
        providerName: 'kimi-code-anthropic',
        oauthKey: 'oauth/kimi-code',
      }),
    ).toBe('kimi-code');
    expect(() => resolveKimiTokenStorageName({ oauthKey: '../kimi-code' })).toThrow(/Invalid/);
  });
});

describe('KimiOAuthToolkit', () => {
  it('can be constructed without host identity', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      storage,
      now: () => 100,
    });

    await expect(toolkit.tokenProvider().getAccessToken()).resolves.toBe('access-1');
  });

  it('reports status and exposes a bearer token provider', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(toolkit.status()).resolves.toEqual({
      providers: [{ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true }],
    });
    await expect(toolkit.tokenProvider().getAccessToken()).resolves.toBe('access-1');
  });

  it('resolves bearer token providers using the configured oauth key', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('custom-kimi-code', token('custom-access'));
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(
      toolkit
        .tokenProvider(KIMI_CODE_PROVIDER_NAME, { key: 'oauth/custom-kimi-code' })
        .getAccessToken(),
    ).resolves.toBe('custom-access');
  });

  it('refreshes configured bearer token refs against their OAuth host', async () => {
    const storage = new MemoryTokenStorage();
    const oauthHost = 'https://auth.dev.example.test';
    const oauthKey = resolveKimiCodeOAuthKey({
      oauthHost,
      baseUrl: 'https://api.dev.example.test/coding/v1',
    });
    storage.tokens.set(resolveKimiTokenStorageName({ oauthKey }), {
      ...token('expired-dev-access'),
      expiresAt: 100,
    });
    const account = accountForTest({
      accessToken: 'expired-dev-access',
      refreshToken: 'refresh-expired-dev-access',
      nextTokens: { access: 'rotated-dev-access', refresh: 'rotated-dev-refresh', scope: '' },
    });
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${oauthHost}/api/oauth/token`);
      if (typeof init?.body !== 'string') throw new TypeError('expected form body');
      expect(new URLSearchParams(init.body).get('grant_type')).toBe('refresh_token');
      return account.fetch(input, init);
    });
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 1_000,
      flowConfig: {
        name: 'kimi-code',
        oauthHost: 'https://auth.kimi.com',
        clientId: 'test-client-id',
      },
    });

    await expect(
      toolkit
        .tokenProvider(KIMI_CODE_PROVIDER_NAME, { key: oauthKey, oauthHost })
        .getAccessToken(),
    ).resolves.toBe('rotated-dev-access');
  });

  it('does not reuse a cached OAuth manager across different hosts for the same token key', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('custom-kimi-code', {
      ...token('expired-custom-access'),
      expiresAt: 100,
    });
    const requests: string[] = [];
    const account = accountForTest();
    for (const index of [1, 2]) {
      account.accountReply('refresh', {
        status: 200,
        body: { access_token: `rotated-${index}`, refresh_token: `refresh-${index}`, expires_in: 3600, scope: '', token_type: 'Bearer' },
      });
    }
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      requests.push(fetchInputUrl(input));
      return account.fetch(input, init);
    });
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 1_000,
      flowConfig: {
        name: 'kimi-code',
        oauthHost: 'https://auth.kimi.com',
        clientId: 'test-client-id',
      },
    });

    await expect(
      toolkit
        .tokenProvider(KIMI_CODE_PROVIDER_NAME, {
          key: 'oauth/custom-kimi-code',
          oauthHost: 'https://auth.one.test/',
        })
        .getAccessToken({ force: true }),
    ).resolves.toBe('rotated-1');
    await expect(
      toolkit
        .tokenProvider(KIMI_CODE_PROVIDER_NAME, {
          key: 'oauth/custom-kimi-code',
          oauthHost: 'https://auth.two.test',
        })
        .getAccessToken({ force: true }),
    ).resolves.toBe('rotated-2');

    expect(requests).toEqual([
      'https://auth.one.test/api/oauth/token',
      'https://auth.two.test/api/oauth/token',
    ]);
  });

  it('returns the cached access token without refreshing it', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', {
      ...token('cached-access'),
      expiresAt: 1,
    });
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 10_000,
    });

    await expect(toolkit.getCachedAccessToken()).resolves.toBe('cached-access');
  });

  it('resolves cached access tokens using the configured oauth key', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('custom-kimi-code', token('custom-cached-access'));
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(
      toolkit.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME, { key: 'oauth/custom-kimi-code' }),
    ).resolves.toBe('custom-cached-access');
  });

  it('returns undefined when no cached access token exists', async () => {
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage: new MemoryTokenStorage(),
      now: () => 100,
    });

    await expect(toolkit.getCachedAccessToken()).resolves.toBeUndefined();
  });

  it('derives user_id from the access token and caches business_id by that workspace-scoped id', async () => {
    const homeDir = tempHome();
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', { ...token(jwt({ user_id: 'u_biz_1' })), expiresAt: 5 });
    let now = 100;
    const account = accountForTest();
    account.accountReply('user-info', { status: 404, text: 'not found' });
    account.accountReply('user-info', { status: 404, text: 'not found' });
    let workspaceLookups = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = fetchInputUrl(input);
      if (url.endsWith('/workspaces')) {
        workspaceLookups += 1;
        account.accountReply('workspaces', { status: 200, body: workspaces('business') });
      }
      if (url.endsWith('/api/oauth/token')) {
        const body = typeof init?.body === 'string' ? init.body : '';
        const switchGrant = body.includes('workspace_switch');
        const userId = !switchGrant ? 'u_biz_1' : body.includes('biz_2') ? 'u_biz_2' : 'u_personal';
        account.accountReply(switchGrant ? 'workspace-switch' : 'refresh', {
          status: 200,
          body: {
            access_token: jwt({ user_id: userId, iat: now }),
            refresh_token: 'refresh-2',
            expires_in: 3600,
            token_type: 'Bearer',
          },
        });
      }
      return account.fetch(input, init);
    });
    vi.stubGlobal('fetch', fetchImpl);
    const createToolkit = (): KimiOAuthToolkit =>
      new KimiOAuthToolkit({
        homeDir,
        identity: TEST_IDENTITY,
        storage,
        fetchImpl,
        now: () => now,
      });
    const toolkit = createToolkit();

    try {
      await expect(toolkit.getCachedIdentity()).resolves.toEqual({
        userId: 'u_biz_1',
        businessId: undefined,
      });
      await expect(toolkit.ensureIdentity()).resolves.toEqual({
        userId: 'u_biz_1',
        businessId: 'biz_1',
      });
      await expect(createToolkit().getCachedIdentity()).resolves.toEqual({
        userId: 'u_biz_1',
        businessId: 'biz_1',
      });

      now = 20_000;
      await toolkit.ensureFresh();
      await expect(toolkit.ensureIdentity()).resolves.toEqual({
        userId: 'u_biz_1',
        businessId: 'biz_1',
      });
      expect(workspaceLookups).toBe(1);

      await toolkit.switchWorkspace({ kind: 'personal' });
      await expect(toolkit.getCachedIdentity()).resolves.toEqual({
        userId: 'u_personal',
        businessId: '',
      });
      await toolkit.switchWorkspace({ kind: 'business', businessId: 'biz_2' });
      const lookupsAfterSwitch = workspaceLookups;
      await expect(toolkit.ensureIdentity()).resolves.toEqual({
        userId: 'u_biz_2',
        businessId: 'biz_2',
      });
      expect(workspaceLookups).toBe(lookupsAfterSwitch);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shares one business_id lookup per user id and reports whichever token is current when it lands', async () => {
    const homeDir = tempHome();
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token(jwt({ user_id: 'u_1' })));
    const account = accountForTest();
    account.accountReply('workspaces', { status: 500, text: 'boom' });
    account.accountReply('workspaces', { status: 200, body: workspaces('none') });
    account.accountReply('workspaces', { status: 200, body: workspaces('business') });
    const toolkit = new KimiOAuthToolkit({
      homeDir,
      identity: TEST_IDENTITY,
      storage,
      fetchImpl: account.fetch,
    });

    await expect(toolkit.ensureIdentity()).resolves.toEqual({ userId: 'u_1', businessId: undefined });
    await expect(toolkit.ensureIdentity()).resolves.toEqual({ userId: 'u_1', businessId: undefined });
    expect(account.requests('workspaces')).toHaveLength(1);

    storage.tokens.set('kimi-code', token(jwt({ user_id: 'u_2' })));
    await expect(toolkit.ensureIdentity()).resolves.toEqual({ userId: 'u_2', businessId: undefined });

    storage.tokens.set('kimi-code', token(jwt({ user_id: 'u_3' })));
    const gate = account.holdNext('workspaces');
    const lookup = toolkit.ensureIdentity();
    await gate.reached();
    expect(account.requests('workspaces')).toHaveLength(3);
    await toolkit.logout();
    gate.release();
    await expect(lookup).resolves.toBeNull();
    storage.tokens.set('kimi-code', token(jwt({ user_id: 'u_3' })));
    await expect(toolkit.getCachedIdentity()).resolves.toEqual({ userId: 'u_3', businessId: 'biz_1' });

    storage.tokens.set('kimi-code', token('opaque-access-token'));
    await expect(toolkit.ensureIdentity()).resolves.toEqual({});
    expect(account.requests('workspaces')).toHaveLength(3);
  });

  it('provisions managed config after login when an adapter is configured', async () => {
    const storage = new MemoryTokenStorage();
    const order: string[] = [];
    const write = vi.fn(() => {
      order.push('write');
    });
    const onTokenGranted = vi.fn(() => {
      order.push('token-granted');
    });
    const fetchImpl = accountForTest().fetch;
    const config: { providers: Record<string, unknown> } = { providers: {} };
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
      fetchImpl,
      configAdapter: {
        read: () => config,
        write,
        apply: (target, input) => {
          target.providers[KIMI_CODE_PROVIDER_NAME] = {
            type: 'kimi',
            apiKey: '',
          };
          return {
            defaultModel: `kimi-code/${input.models[0]?.id ?? 'unknown'}`,
            defaultThinking: true,
          };
        },
      },
    });

    storage.tokens.set('kimi-code', token('access-1'));
    await expect(toolkit.login(undefined, { onTokenGranted })).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        defaultModel: 'kimi-code/kimi-for-coding',
      },
    });
    expect(write).toHaveBeenCalledWith(config);
    expect(order).toEqual(['token-granted', 'write']);
  });

  it.each([401, 402])(
    'force-refreshes a stored token when managed model provisioning rejects cached auth with HTTP %i',
    async (status) => {
      const storage = new MemoryTokenStorage();
      const write = vi.fn();
      const onDeviceCode = vi.fn();
      const config = { providers: {} };
      const oauthHost = 'https://auth.test';
      const oauthKey = resolveKimiCodeOAuthKey({ oauthHost });
      storage.tokens.set(resolveKimiTokenStorageName({ oauthKey }), token('stale-access'));
      const account = accountForTest({
        accessToken: 'stale-access',
        refreshToken: 'refresh-stale-access',
        nextTokens: { access: 'rotated-access', refresh: 'rotated-refresh', scope: '' },
      });
      account.accountReply('models', {
        status,
        body: { error: { message: 'The API Key appears to be invalid or may have expired.' } },
      });
      const fetchMock = vi.fn(account.fetch);
      const fetchImpl = fetchMock;
      const oauthFetch = vi.fn<typeof fetch>(async (input, init) => {
        if (typeof init?.body !== 'string') throw new TypeError('expected form body');
        expect(new URLSearchParams(init.body).get('grant_type')).toBe('refresh_token');
        return account.fetch(input, init);
      });
      vi.stubGlobal('fetch', oauthFetch);
      const toolkit = new KimiOAuthToolkit({
        homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
        identity: TEST_IDENTITY,
        storage,
        now: () => 100,
        fetchImpl,
        flowConfig: {
          name: 'kimi-code',
          oauthHost,
          clientId: 'test-client-id',
        },
        configAdapter: {
          read: () => config,
          write,
          apply: (target, input) => {
            target.providers[KIMI_CODE_PROVIDER_NAME] = {
              type: 'kimi',
              apiKey: '',
            };
            return {
              defaultModel: `kimi-code/${input.models[0]?.id ?? 'unknown'}`,
              defaultThinking: true,
            };
          },
        },
      });

      await expect(toolkit.login(undefined, { onDeviceCode })).resolves.toMatchObject({
        providerName: KIMI_CODE_PROVIDER_NAME,
        ok: true,
        provision: {
          defaultModel: 'kimi-code/kimi-for-coding',
        },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstModelRequest = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
      const secondModelRequest = fetchMock.mock.calls[1]?.[1] as RequestInit | undefined;
      expect(new Headers(firstModelRequest?.headers).get('authorization')).toBe(
        'Bearer stale-access',
      );
      expect(new Headers(secondModelRequest?.headers).get('authorization')).toBe(
        'Bearer rotated-access',
      );
      expect(oauthFetch).toHaveBeenCalledTimes(1);
      expect(onDeviceCode).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith(config);
    },
  );

  it('uses a scoped credential slot for non-default OAuth login environments', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('prod-access'));
    const config: ManagedKimiConfigShape = { providers: {} };
    const devBaseUrl = 'https://api.dev.example.test/coding/v1';
    const devOauthHost = 'https://auth.dev.example.test';
    const devOauthKey = resolveKimiCodeOAuthKey({
      oauthHost: devOauthHost,
      baseUrl: devBaseUrl,
    });
    const devStorageName = resolveKimiTokenStorageName({ oauthKey: devOauthKey });
    const write = vi.fn();
    const account = accountForTest({
      deviceCode: { userCode: 'WDJB-MJHT', interval: 1 },
      nextTokens: { access: 'dev-access', refresh: 'dev-refresh', scope: '' },
    });
    const fetchMock = vi.fn(account.fetch);
    const oauthFetch = deviceLogin(account);
    vi.stubGlobal('fetch', oauthFetch);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
      fetchImpl: fetchMock,
      flowConfig: {
        name: 'kimi-code',
        oauthHost: devOauthHost,
        clientId: 'test-client-id',
      },
      configAdapter: {
        read: () => config,
        write,
        apply: applyManagedKimiCodeConfig,
      },
    });

    await expect(toolkit.login(undefined, { baseUrl: devBaseUrl })).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    expect(oauthFetch).toHaveBeenCalledTimes(2);
    expect(storage.tokens.get('kimi-code')?.accessToken).toBe('prod-access');
    expect(storage.tokens.get(devStorageName)?.accessToken).toBe('dev-access');
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]?.oauth).toEqual({
      storage: 'file',
      key: devOauthKey,
      oauthHost: devOauthHost,
    });
    const modelRequest = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(new Headers(modelRequest?.headers).get('authorization')).toBe('Bearer dev-access');
    expect(write).toHaveBeenCalledWith(config);
  });

  it('starts a new device flow when the stored refresh token is invalid', async () => {
    const storage = new MemoryTokenStorage();
    const oauthHost = 'https://auth.test';
    const oauthKey = resolveKimiCodeOAuthKey({ oauthHost });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    storage.tokens.set(storageName, {
      ...token('stale-access'),
      refreshToken: 'revoked-refresh',
      expiresAt: 101,
    });
    const onDeviceCode = vi.fn();
    const account = accountForTest({
      deviceCode: { userCode: 'WDJB-MJHT', interval: 1 },
      nextTokens: { access: 'fresh-access', refresh: 'fresh-refresh', scope: '' },
    });
    account.accountReply('refresh', {
      status: 400,
      body: { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid' },
    });
    const fetchImpl = deviceLogin(account);
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
      flowConfig: {
        name: 'kimi-code',
        oauthHost,
        clientId: 'test-client-id',
      },
    });

    await expect(toolkit.login(undefined, { onDeviceCode })).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    expect(onDeviceCode).toHaveBeenCalledTimes(1);
    expect((await storage.load(storageName))?.accessToken).toBe('fresh-access');
    expect(account.requests().map((request) => request.endpoint)).toEqual(['refresh', 'device-authorization', 'sign-in-page', 'token']);
  });

  it('propagates the managed quota response', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const account = accountForTest();
    account.accountReply('usages', {
      status: 200,
      body: {
        goods_version: 1,
        usages: {
          limit_5h: { used_ratio: 0.5, reset_time: '2026-09-11T18:00:00Z' },
          limit_7d: { used_ratio: 0.1, reset_time: '2026-09-17T00:00:00Z' },
        },
        boosterWallet: {
          balance: {
            type: 'BOOSTER',
            amount: '20000000000',
            amountLeft: '10000000000',
          },
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimit: { currency: 'USD', priceInCents: '20000' },
          monthlyUsed: { currency: 'USD', priceInCents: '5000' },
        },
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(toolkit.getManagedUsage()).resolves.toMatchObject({
      kind: 'ok',
      quota: {
        usages: {
          limit5h: { usedRatio: 0.5, resetAt: '2026-09-11T18:00:00Z' },
          limit7d: { usedRatio: 0.1, resetAt: '2026-09-17T00:00:00Z' },
        },
        extraUsage: {
          balanceCents: 10000,
          totalCents: 20000,
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimitCents: 20000,
          monthlyUsedCents: 5000,
          currency: 'USD',
        },
      },
    });
  });

  it('returns null extraUsage when the payload has no boosterWallet', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const account = accountForTest();
    account.accountReply('usages', {
      status: 200,
      body: {
        goods_version: 2,
        usages: {
          limit_month_total: { used_ratio: 0.4, reset_time: '2026-10-01T00:00:00Z' },
        },
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(toolkit.getManagedUsage()).resolves.toMatchObject({
      kind: 'ok',
      quota: {
        usages: {
          monthTotal: { usedRatio: 0.4, resetAt: '2026-10-01T00:00:00Z' },
        },
        extraUsage: null,
      },
    });
  });

  it('propagates the managed profile response', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const account = accountForTest();
    account.accountReply('user-info', {
      status: 200,
      body: {
        user_id: 'u_123',
        global_id: 'u_123',
        goods_version: 2,
        nickname: 'moonwalker',
        avatar: 'https://example.com/avatar.png',
        phone: { country_code: '86', number: '176****0000' },
        status: 'USER_STATUS_NORMAL',
        region: 'REGION_CN',
        created_time: '2026-06-11T13:26:47.561184Z',
        last_login_time: '2026-07-16T03:12:03.033412Z',
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(toolkit.getManagedUserInfo()).resolves.toMatchObject({
      kind: 'ok',
      userInfo: {
        userId: 'u_123',
        globalId: 'u_123',
        goodsVersion: 2,
        nickname: 'moonwalker',
        avatar: 'https://example.com/avatar.png',
        phone: { countryCode: '86', number: '176****0000' },
        status: 'USER_STATUS_NORMAL',
        region: 'REGION_CN',
        createdTime: '2026-06-11T13:26:47.561184Z',
        lastLoginTime: '2026-07-16T03:12:03.033412Z',
      },
    });
  });

  it('normalizes managed profile fetch errors into the error result', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const account = accountForTest();
    account.accountReply('user-info', { status: 401, text: '' });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
    });

    await expect(toolkit.getManagedUserInfo()).resolves.toEqual({
      kind: 'error',
      status: 401,
      message: 'Authorization failed. Please check your API key (try /login).',
    });
  });

  it('removes managed config on logout when an adapter supports cleanup', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const config = { providers: { [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi' } } };
    const write = vi.fn();
    const remove = vi.fn();
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
      configAdapter: {
        read: () => config,
        write,
        apply: () => ({ defaultModel: 'kimi-code/kimi-for-coding', defaultThinking: true }),
        remove,
      },
    });

    await expect(toolkit.logout()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    expect(remove).toHaveBeenCalledWith(config);
    expect(write).toHaveBeenCalledWith(config);
    await expect(storage.load('kimi-code')).resolves.toBeUndefined();
  });

  it('skips force refresh and goes straight to device login when /models returns 401 REASON_BUSINESS_MEMBER_REMOVED', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('removed-access'));
    const account = accountForTest({
      accessToken: 'removed-access',
      deviceCode: { userCode: 'ABCD-1234', interval: 1, omitOptionalFields: true },
      nextTokens: { access: 'device-fresh-access', refresh: 'device-fresh-refresh' },
      managedModels: [{ id: 'kimi-for-coding', limit: { context: 200000 } }],
    });
    account.accountReply('models', {
      status: 401,
      body: { error: { code: 'REASON_BUSINESS_MEMBER_REMOVED', message: 'removed', type: 'invalid_authentication_error' } },
    });
    const oauthFetch = deviceLogin(account);
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', oauthFetch);

    const config = { providers: {} };
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
      sleep: async () => {},
      configAdapter: {
        read: () => config,
        write: () => {},
        apply: () => ({ defaultModel: 'kimi-code/kimi-for-coding', defaultThinking: true }),
      },
    });

    await expect(toolkit.login()).resolves.toMatchObject({ ok: true });
    const tokenCalls = account.requests().filter((request) => request.path.endsWith('/api/oauth/token'))
      .map((request) => new URLSearchParams(request.body).get('grant_type'));
    expect(account.requests('models').map((request) => request.authorization)).toEqual(['Bearer removed-access', 'Bearer device-fresh-access']);
    expect(tokenCalls).toEqual(['urn:ietf:params:oauth:grant-type:device_code']);
    expect(account.requests().map(({ endpoint }) => endpoint)).toEqual(['models', 'device-authorization', 'sign-in-page', 'token', 'models']);
  });

  it('serializes logout behind an in-flight switchWorkspace so config and credentials end cleared', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('initial-access'));

    const account = accountForTest({ managedModels: [{ id: 'kimi-for-coding', limit: { context: 200000 } }] });
    account.accountReply('user-info', {
      status: 200,
      body: {
        user_id: 'u-1', nickname: 'Alex', status: 'USER_STATUS_NORMAL', region: 'REGION_CN',
        user_level: 50, user_level_name: 'Premium', domain: 1, domain_name: 'DOMAIN_EXAMPLE', workspace_name: 'Acme AI',
      },
    });
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [{
          kind: 'business', business_id: 'biz-1', name: 'Acme AI', status: 'STATUS_ACTIVE',
          current: true, disabled: false, roles: ['ROLE_MEMBER'],
        }],
      },
    });
    const gate = account.holdNext('workspace-switch');
    account.accountReply('workspace-switch', {
      status: 200,
      body: { access_token: 'switched-access', refresh_token: 'switched-refresh', expires_in: 3600, scope: 'kimi-code', token_type: 'Bearer' },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const config: { providers: Record<string, unknown> } = { providers: {} };
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
      configAdapter: {
        read: () => config,
        write: () => {},
        apply: (target) => {
          target.providers[KIMI_CODE_PROVIDER_NAME] = { type: 'kimi', apiKey: '' };
          return { defaultModel: 'kimi-code/kimi-for-coding', defaultThinking: true };
        },
        remove: (target) => {
          delete target.providers[KIMI_CODE_PROVIDER_NAME];
        },
      },
    });

    const pendingSwitch = toolkit.switchWorkspace({ kind: 'business', businessId: 'biz-1' });
    expect((await gate.reached()).endpoint).toBe('workspace-switch');

    const pendingLogout = toolkit.logout();

    gate.release();

    await pendingSwitch;
    await pendingLogout;
    expect(account.requests().map(({ endpoint }) => endpoint).toSorted()).toEqual(['models', 'user-info', 'workspace-switch', 'workspaces']);

    await expect(storage.load('kimi-code')).resolves.toBeUndefined();
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toBeUndefined();
  });

  it('skips overwriting provisioned config when another process rotates the token before /models finishes', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('initial-access'));

    const account = accountForTest({ managedModels: [{ id: 'workspace-a-only', limit: { context: 200000 } }] });
    const gate = account.holdNext('models');
    account.accountReply('workspace-switch', {
      status: 200,
      body: { access_token: 'workspace-a-access', refresh_token: 'workspace-a-refresh', expires_in: 3600, scope: 'kimi-code', token_type: 'Bearer' },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const write = vi.fn();
    const config: { providers: Record<string, unknown> } = { providers: {} };
    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
      configAdapter: {
        read: () => config,
        write,
        apply: (target) => {
          target.providers[KIMI_CODE_PROVIDER_NAME] = { type: 'kimi', apiKey: '' };
          return { defaultModel: 'kimi-code/workspace-a-only', defaultThinking: true };
        },
      },
    });

    const pendingSwitch = toolkit.switchWorkspace({ kind: 'business', businessId: 'biz-a' });
    expect((await gate.reached()).authorization).toBe('Bearer workspace-a-access');

    storage.tokens.set('kimi-code', token('workspace-b-access'));
    gate.release();

    await expect(pendingSwitch).resolves.toMatchObject({ ok: true });
    expect(account.requests().map(({ endpoint }) => endpoint)).toEqual(['workspace-switch', 'models']);
    expect(write).not.toHaveBeenCalled();
  });

  it('honors custom oauthHost and baseUrl in listWorkspaces and getAccountProfile without an explicit oauthRef', async () => {
    const storage = new MemoryTokenStorage();
    const customOauthHost = 'https://auth.custom.example.test';
    const customBaseUrl = 'https://api.custom.example.test/coding/v1';
    const customKey = resolveKimiCodeOAuthKey({
      oauthHost: customOauthHost,
      baseUrl: customBaseUrl,
    });
    storage.tokens.set(
      resolveKimiTokenStorageName({ oauthKey: customKey }),
      token('custom-env-access'),
    );

    const seenAuthHeaders: string[] = [];
    const account = accountForTest({ accessToken: 'custom-env-access' });
    account.accountReply('user-info', {
      status: 200,
      body: {
        user_id: 'u-custom',
        nickname: 'Alex Chen',
        status: 'USER_STATUS_NORMAL',
        region: 'REGION_CN',
        user_level: 50,
        user_level_name: 'Premium',
        domain: 1,
        domain_name: 'DOMAIN_EXAMPLE',
        workspace_name: 'Acme AI',
      },
    });
    const workspaceList = {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: {
              id: 'biz-custom',
              name: 'Acme AI',
              status: 'STATUS_ACTIVE',
            },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    };
    account.accountReply('workspaces', workspaceList);
    account.accountReply('workspaces', workspaceList);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = fetchInputUrl(input);
      expect([`${customBaseUrl}/me`, `${customBaseUrl}/workspaces`]).toContain(url);
      seenAuthHeaders.push(new Headers(init?.headers).get('authorization') ?? '');
      return account.fetch(input, init);
    });

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    await expect(
      toolkit.listWorkspaces(undefined, {
        baseUrl: customBaseUrl,
        oauthHost: customOauthHost,
      }),
    ).resolves.toMatchObject({
      kind: 'ok',
      workspaces: [expect.objectContaining({ key: 'business:biz-custom', current: true })],
    });

    await expect(
      toolkit.getAccountProfile(undefined, {
        baseUrl: customBaseUrl,
        oauthHost: customOauthHost,
      }),
    ).resolves.toMatchObject({
      kind: 'ok',
      profile: expect.objectContaining({
        nickname: 'Alex Chen',
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme AI',
      }),
    });

    expect(seenAuthHeaders).toEqual([
      'Bearer custom-env-access',
      'Bearer custom-env-access',
      'Bearer custom-env-access',
    ]);
  });

  it('reclassifies 400 invalid_grant as target-scoped revocation when GET /workspaces omits the target business', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('business-a-access'));
    const account = rejectedWorkspaceSwitch();
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: { id: 'biz-a', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(401);
    expect(switchErr.oauthError).toBe('REASON_BUSINESS_MEMBER_REMOVED');
    expect(switchErr.revokedScope).toBe('target');
    expect(switchErr.committed).toBe(false);
    expect(switchErr.message).toBe(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
    expect(switchErr.cause).toBeInstanceOf(OAuthWorkspaceSwitchError);
    expect((await storage.load('kimi-code'))?.accessToken).toBe('business-a-access');
  });

  it.each<{ readonly label: string; readonly target: WorkspaceTarget }>([
    { label: 'business target', target: { kind: 'business', businessId: 'biz-b' } },
    { label: 'personal target', target: { kind: 'personal' } },
  ])(
    'reclassifies 400 invalid_grant as BusinessMembershipRevokedError when GET /workspaces returns 401 REASON_BUSINESS_MEMBER_REMOVED ($label)',
    async ({ target }) => {
      const storage = new MemoryTokenStorage();
      storage.tokens.set('kimi-code', token('business-a-access'));
      const account = rejectedWorkspaceSwitch();
      account.accountReply('workspaces', {
        status: 401,
        body: {
          error: {
            code: 'REASON_BUSINESS_MEMBER_REMOVED',
            message: 'removed',
            type: 'invalid_authentication_error',
          },
        },
      });
      const fetchImpl = account.fetch;
      vi.stubGlobal('fetch', fetchImpl);

      const toolkit = new KimiOAuthToolkit({
        homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
        identity: TEST_IDENTITY,
        storage,
        fetchImpl,
        now: () => 100,
      });

      const caught = await toolkit
        .switchWorkspace(target)
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(BusinessMembershipRevokedError);
      const revokedErr = caught as BusinessMembershipRevokedError;
      expect(revokedErr.reasonCode).toBe('REASON_BUSINESS_MEMBER_REMOVED');
      expect(revokedErr.message).toBe(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
      expect((await storage.load('kimi-code'))?.accessToken).toBe('business-a-access');
    },
  );

  it('reclassifies 400 invalid_grant as business_workspace_disabled when GET /workspaces marks target STATUS_DISABLED', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('business-a-access'));
    const account = rejectedWorkspaceSwitch();
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: { id: 'biz-a', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
          {
            type: 'business',
            business: { id: 'biz-b', name: 'Beta Studio', status: 'STATUS_DISABLED' },
            current: false,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(400);
    expect(switchErr.oauthError).toBe(BUSINESS_WORKSPACE_DISABLED_ERROR_CODE);
    expect(switchErr.message).toBe(BUSINESS_WORKSPACE_DISABLED_MESSAGE);
    expect(switchErr.committed).toBe(false);
    expect(switchErr.revokedScope).toBeUndefined();
    expect(isBusinessMembershipRevokedCode(switchErr.oauthError)).toBe(false);
    expect((await storage.load('kimi-code'))?.accessToken).toBe('business-a-access');
  });

  it('rethrows original invalid_grant error when GET /workspaces still shows the target business as STATUS_ACTIVE', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('business-a-access'));
    const account = rejectedWorkspaceSwitch();
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: { id: 'biz-a', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
          {
            type: 'business',
            business: { id: 'biz-b', name: 'Beta Studio', status: 'STATUS_ACTIVE' },
            current: false,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(400);
    expect(switchErr.oauthError).toBe('invalid_grant');
    expect(switchErr.message).toBe('workspace switch rejected');
    expect(switchErr.committed).toBe(false);
    expect(switchErr.revokedScope).toBeUndefined();
  });

  it('rethrows original invalid_grant error when switching to Personal fails and GET /workspaces succeeds', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('business-a-access'));
    const account = rejectedWorkspaceSwitch('SSO restriction prevents personal switch');
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: { id: 'biz-a', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'personal' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(400);
    expect(switchErr.oauthError).toBe('invalid_grant');
    expect(switchErr.message).toBe('SSO restriction prevents personal switch');
    expect(switchErr.committed).toBe(false);
    expect(switchErr.revokedScope).toBeUndefined();
  });

  it.each<{
    readonly label: string;
    readonly failWorkspaces: AccountReply;
  }>([
    { label: 'HTTP 500', failWorkspaces: { status: 500, body: { error: { message: 'internal error' } } } },
    { label: 'network error', failWorkspaces: { disconnect: true } },
  ])(
    'rethrows original invalid_grant error when GET /workspaces fails with $label',
    async ({ failWorkspaces }) => {
      const storage = new MemoryTokenStorage();
      storage.tokens.set('kimi-code', token('business-a-access'));
      const account = rejectedWorkspaceSwitch();
      account.accountReply('workspaces', failWorkspaces);
      const fetchImpl = account.fetch;
      vi.stubGlobal('fetch', fetchImpl);

      const toolkit = new KimiOAuthToolkit({
        homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
        identity: TEST_IDENTITY,
        storage,
        fetchImpl,
        now: () => 100,
      });

      const caught = await toolkit
        .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
      const switchErr = caught as OAuthWorkspaceSwitchError;
      expect(switchErr.status).toBe(400);
      expect(switchErr.oauthError).toBe('invalid_grant');
      expect(switchErr.message).toBe('workspace switch rejected');
      expect(switchErr.committed).toBe(false);
      expect(switchErr.revokedScope).toBeUndefined();
    },
  );

  it('uses cached access token without refresh_token or tombstoning when an expired token hits 400 invalid_grant on switchWorkspace', async () => {
    const storage = new MemoryTokenStorage();
    const expiredToken: TokenInfo = {
      ...token('expired-business-a-access'),
      expiresAt: 50,
    };
    storage.tokens.set('kimi-code', expiredToken);
    const saveSpy = vi.spyOn(storage, 'save');

    const account = rejectedWorkspaceSwitch();
    account.accountReply('workspaces', {
      status: 200,
      body: {
        workspaces: [
          {
            type: 'business',
            business: { id: 'biz-a', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
            current: true,
            roles: ['ROLE_MEMBER'],
          },
        ],
      },
    });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 1_000,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(401);
    expect(switchErr.oauthError).toBe('REASON_BUSINESS_MEMBER_REMOVED');
    expect(switchErr.revokedScope).toBe('target');
    expect(switchErr.committed).toBe(false);
    const grantTypes = account.requests().filter((request) => request.path.endsWith('/api/oauth/token'))
      .map((request) => new URLSearchParams(request.body).get('grant_type'));
    const workspaceAuthHeaders = account.requests('workspaces').map((request) => request.authorization);
    expect(grantTypes).toEqual(['urn:kimi:params:oauth:grant-type:workspace_switch']);
    expect(workspaceAuthHeaders).toEqual(['Bearer expired-business-a-access']);
    expect(saveSpy).not.toHaveBeenCalled();
    await expect(storage.load('kimi-code')).resolves.toEqual(expiredToken);
    await expect(toolkit.status()).resolves.toEqual({
      providers: [{ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true }],
    });
  });

  it('rethrows original invalid_grant error when GET /workspaces returns an empty 200 workspaces list', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('business-a-access'));
    const account = rejectedWorkspaceSwitch();
    account.accountReply('workspaces', { status: 200, body: { workspaces: [] } });
    const fetchImpl = account.fetch;
    vi.stubGlobal('fetch', fetchImpl);

    const toolkit = new KimiOAuthToolkit({
      homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl,
      now: () => 100,
    });

    const caught = await toolkit
      .switchWorkspace({ kind: 'business', businessId: 'biz-b' })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OAuthWorkspaceSwitchError);
    const switchErr = caught as OAuthWorkspaceSwitchError;
    expect(switchErr.status).toBe(400);
    expect(switchErr.oauthError).toBe('invalid_grant');
    expect(switchErr.message).toBe('workspace switch rejected');
    expect(switchErr.committed).toBe(false);
    expect(switchErr.revokedScope).toBeUndefined();
  });

  it.each<{ readonly label: string; readonly target: WorkspaceTarget }>([
    { label: 'business target', target: { kind: 'business', businessId: 'biz-b' } },
    { label: 'personal target', target: { kind: 'personal' } },
  ])(
    'reclassifies 400 invalid_grant as BusinessMembershipRevokedError when GET /workspaces returns 401 REASON_BUSINESS_MEMBER_DISABLED ($label)',
    async ({ target }) => {
      const storage = new MemoryTokenStorage();
      storage.tokens.set('kimi-code', token('business-a-access'));
      const account = rejectedWorkspaceSwitch();
      account.accountReply('workspaces', {
        status: 401,
        body: {
          error: {
            code: 'REASON_BUSINESS_MEMBER_DISABLED',
            message: 'disabled',
            type: 'invalid_authentication_error',
          },
        },
      });
      const fetchImpl = account.fetch;
      vi.stubGlobal('fetch', fetchImpl);

      const toolkit = new KimiOAuthToolkit({
        homeDir: join('/tmp', 'kimi-oauth-toolkit-test'),
        identity: TEST_IDENTITY,
        storage,
        fetchImpl,
        now: () => 100,
      });

      const caught = await toolkit
        .switchWorkspace(target)
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(BusinessMembershipRevokedError);
      const revokedErr = caught as BusinessMembershipRevokedError;
      expect(revokedErr.reasonCode).toBe('REASON_BUSINESS_MEMBER_DISABLED');
      expect(revokedErr.message).toBe(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE);
      expect((await storage.load('kimi-code'))?.accessToken).toBe('business-a-access');
    },
  );
});

describe('KimiOAuthToolkit sign-in recovery', () => {
  const rejected = { status: 401, body: { error: { message: 'The access token is not accepted.' } } };

  function signInWithStoredToken() {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('stored-access'));
    const account = accountForTest({
      accessToken: 'stored-access',
      refreshToken: 'refresh-stored-access',
      deviceCode: { userCode: 'ABCD-1234', interval: 1, omitOptionalFields: true },
    });
    vi.stubGlobal('fetch', deviceLogin(account));
    const written: unknown[] = [];
    const toolkit = new KimiOAuthToolkit<ManagedKimiConfigShape>({
      homeDir: tempHome(),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl: account.fetch,
      now: () => 100,
      sleep: async () => {},
      configAdapter: {
        read: () => ({ providers: {} }),
        write: (config) => {
          written.push(config);
        },
        apply: applyManagedKimiCodeConfig,
      },
    });
    return { account, toolkit, written, endpoints: () => account.requests().map(({ endpoint }) => endpoint) };
  }

  it.each([
    {
      label: 'the stored session cannot be renewed',
      arrange: (account: ReturnType<typeof accountForTest>) => {
        account.accountReply('models', rejected);
        account.accountReply('refresh', { status: 400, body: { error: 'invalid_grant' } });
      },
      endpoints: ['models', 'refresh', 'device-authorization', 'sign-in-page', 'token', 'models'],
    },
    {
      label: 'the renewed session is refused as well',
      arrange: (account: ReturnType<typeof accountForTest>) => {
        account.accountReply('models', rejected);
        account.accountReply('models', rejected);
      },
      endpoints: ['models', 'refresh', 'models', 'device-authorization', 'sign-in-page', 'token', 'models'],
    },
  ])('asks the user to sign in again when $label', async ({ arrange, endpoints }) => {
    const signIn = signInWithStoredToken();
    arrange(signIn.account);
    const onDeviceCode = vi.fn();

    await expect(signIn.toolkit.login(undefined, { onDeviceCode })).resolves.toMatchObject({
      ok: true,
      provision: { defaultModel: 'kimi-code/kimi-for-coding' },
    });

    expect(onDeviceCode).toHaveBeenCalledTimes(1);
    expect(signIn.endpoints()).toEqual(endpoints);
    expect(signIn.written).toHaveLength(1);
  });

  it.each([
    {
      label: 'the model list is unavailable',
      arrange: (account: ReturnType<typeof accountForTest>) => {
        account.accountReply('models', { status: 503, body: { error: { message: 'Down for maintenance' } } });
      },
      message: 'Down for maintenance',
      endpoints: ['models'],
    },
    {
      label: 'the model list is unavailable after renewing the session',
      arrange: (account: ReturnType<typeof accountForTest>) => {
        account.accountReply('models', rejected);
        account.accountReply('models', { status: 503, body: { error: { message: 'Down for maintenance' } } });
      },
      message: 'Down for maintenance',
      endpoints: ['models', 'refresh', 'models'],
    },
    {
      label: 'renewing the session is not allowed for this client',
      arrange: (account: ReturnType<typeof accountForTest>) => {
        account.accountReply('models', rejected);
        account.accountReply('refresh', { status: 400, body: { error: 'invalid_client', error_description: 'Unknown client' } });
      },
      message: 'Unknown client',
      endpoints: ['models', 'refresh'],
    },
  ])('reports the failure without asking to sign in again when $label', async ({ arrange, message, endpoints }) => {
    const signIn = signInWithStoredToken();
    arrange(signIn.account);
    const onDeviceCode = vi.fn();

    await expect(signIn.toolkit.login(undefined, { onDeviceCode })).rejects.toThrow(message);

    expect(onDeviceCode).not.toHaveBeenCalled();
    expect(signIn.endpoints()).toEqual(endpoints);
    expect(signIn.written).toEqual([]);
  });
});

describe('KimiOAuthToolkit workspace switch', () => {
  const profile = {
    user_id: 'u-1',
    nickname: 'Ada',
    status: 'USER_STATUS_NORMAL',
    region: 'REGION_CN',
    user_level: 50,
    user_level_name: 'Premium',
    domain: 1,
    domain_name: 'DOMAIN_EXAMPLE',
    workspace_name: 'Acme',
  };
  const acme: WorkspaceTarget = { kind: 'business', businessId: 'biz_1' };

  function switching() {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('before'));
    const account = accountForTest();
    vi.stubGlobal('fetch', account.fetch);
    const write = vi.fn();
    const toolkit = new KimiOAuthToolkit<ManagedKimiConfigShape>({
      homeDir: tempHome(),
      identity: TEST_IDENTITY,
      storage,
      fetchImpl: account.fetch,
      now: () => 100,
      configAdapter: { read: () => ({ providers: {} }), write, apply: applyManagedKimiCodeConfig },
    });
    const accepted = (access: string): AccountReply => ({
      status: 200,
      body: { access_token: access, refresh_token: `refresh-${access}`, expires_in: 3600, scope: '', token_type: 'Bearer' },
    });
    return { storage, account, toolkit, write, accepted, endpoints: () => account.requests().map(({ endpoint }) => endpoint) };
  }

  it('finishes the switch and lists what could not be saved or refreshed', async () => {
    const { storage, account, toolkit, write, accepted } = switching();
    account.accountReply('workspace-switch', accepted('after'));
    account.accountReply('models', { status: 503, body: { error: { message: 'Down for maintenance' } } });
    account.accountReply('user-info', { status: 200, body: profile });
    account.accountReply('workspaces', { status: 200, body: workspaces('business') });
    vi.spyOn(storage, 'save').mockRejectedValueOnce(new Error('disk is full'));

    await expect(toolkit.switchWorkspace(acme)).resolves.toMatchObject({
      ok: true,
      target: acme,
      profile: { activeWorkspaceName: 'Acme' },
      warning:
        'Workspace switched, but failed to persist credentials: disk is full Failed to refresh model config: Down for maintenance',
    });
    expect(write).not.toHaveBeenCalled();
    await expect(toolkit.getCachedAccessToken()).resolves.toBe('after');
    expect(account.requests('workspaces').map(({ authorization }) => authorization)).toEqual(['Bearer after']);
  });

  it('keeps the current session when the account service refuses the switch for its own reasons', async () => {
    const { storage, account, toolkit, endpoints } = switching();
    account.accountReply('workspace-switch', {
      status: 403,
      body: { error: 'access_denied', error_description: 'Single sign-on is required' },
    });

    await expect(toolkit.switchWorkspace(acme)).rejects.toMatchObject({
      message: expect.stringContaining('Single sign-on is required'),
      status: 403,
      oauthError: 'access_denied',
      committed: false,
    });
    expect(endpoints()).toEqual(['workspace-switch']);
    expect(storage.tokens.get('kimi-code')?.accessToken).toBe('before');
  });

  it.each([
    { moment: 'right after the switch', held: undefined, endpoints: ['workspace-switch'] },
    { moment: 'while models are loading', held: 'models', endpoints: ['workspace-switch', 'models'] },
    { moment: 'while the profile is loading', held: 'user-info', endpoints: ['workspace-switch', 'models', 'user-info', 'workspaces'] },
  ] as const)('follows another window that signs out or switches again $moment', async ({ held, endpoints }) => {
    const signedOut = expect.objectContaining({ message: 'No token for "managed:kimi-code". Run /login to authenticate.' });
    const switched = { providerName: KIMI_CODE_PROVIDER_NAME, ok: true, target: acme };
    for (const { other, outcome } of [
      { other: undefined, outcome: signedOut },
      { other: token('other-window'), outcome: switched },
    ]) {
      const run = switching();
      run.account.accountReply('workspace-switch', run.accepted('after'));
      if (held === 'user-info') {
        run.account.accountReply('user-info', { status: 200, body: profile });
        run.account.accountReply('workspaces', { status: 200, body: workspaces('business') });
      }
      const act = (): void => {
        if (other === undefined) run.storage.tokens.delete('kimi-code');
        else run.storage.tokens.set('kimi-code', other);
      };
      const gate = held === undefined ? undefined : run.account.holdNext(held);
      if (gate === undefined) {
        vi.spyOn(run.storage, 'save').mockImplementationOnce(async () => act());
      }
      const result = run.toolkit.switchWorkspace(acme).catch((error: unknown) => error);
      await gate?.reached();
      if (gate !== undefined) act();
      gate?.release();

      expect(await result).toEqual(outcome);
      expect(run.endpoints().toSorted()).toEqual([...endpoints].toSorted());
      expect(run.storage.tokens.get('kimi-code')).toEqual(other);
    }
  });
});

describe('KimiOAuthToolkit quota requests', () => {
  it('asks the configured address for the quota of the signed-in account', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const account = accountForTest({ accessToken: 'access-1' });
    account.accountReply('usages', {
      status: 200,
      body: { goods_version: 1, usages: { limit_5h: { used_ratio: 0.25, reset_time: '2026-12-22T18:00:00Z' } } },
    });
    const toolkit = new KimiOAuthToolkit({
      homeDir: tempHome(),
      identity: TEST_IDENTITY,
      storage,
      now: () => 100,
      fetchImpl: account.fetch,
    });

    await expect(
      toolkit.getManagedUsage(undefined, {
        baseUrl: `${account.origin}/team/coding/v1/`,
        oauthRef: { key: 'oauth/kimi-code' },
      }),
    ).resolves.toMatchObject({ kind: 'ok', quota: { usages: { limit5h: { usedRatio: 0.25, resetAt: '2026-12-22T18:00:00Z' } } } });

    expect(account.requests().map(({ path, authorization }) => [path, authorization])).toEqual([
      ['/team/coding/v1/usages', 'Bearer access-1'],
    ]);
  });

  it.each([
    { action: 'lists quota reset cards', run: (toolkit: KimiOAuthToolkit) => toolkit.listQuotaResetCards() },
    { action: 'checks a quota reset card', run: (toolkit: KimiOAuthToolkit) => toolkit.getQuotaResetCardEligibility('card_1') },
    { action: 'uses a quota reset card', run: (toolkit: KimiOAuthToolkit) => toolkit.useQuotaResetCard('card_1') },
  ])('answers with an error and sends nothing when a signed-out user $action', async ({ run }) => {
    const account = accountForTest();
    vi.stubGlobal('fetch', account.fetch);
    const toolkit = new KimiOAuthToolkit({
      homeDir: tempHome(),
      identity: TEST_IDENTITY,
      storage: new MemoryTokenStorage(),
      now: () => 100,
      fetchImpl: account.fetch,
    });

    await expect(run(toolkit)).resolves.toEqual({
      kind: 'error',
      status: 401,
      message: expect.stringMatching(/^No token for .*Run \/login to authenticate\.$/),
    });
    expect(account.requests()).toEqual([]);
  });
});
