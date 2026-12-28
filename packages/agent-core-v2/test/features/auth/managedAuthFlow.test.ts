import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type KimiOAuthToolkitOptions,
  type TokenInfo,
  type TokenStorage,
  type WorkspaceTarget,
} from '@moonshot-ai/kimi-code-account';
import {
  applyManagedKimiCodeConfig,
  type ManagedKimiConfigAdapter,
  type ManagedKimiConfigShape,
} from '#/features/providerCatalog/config/managedModels';
import { createKimiServices, type AccountReply, type KimiServicesOptions } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ManagedAuthFlow } from '#/features/auth/managedAuthFlow';

function managedFlow({ configAdapter, ...options }: KimiOAuthToolkitOptions & {
  configAdapter: ManagedKimiConfigAdapter<ManagedKimiConfigShape>;
}) {
  return new ManagedAuthFlow(new KimiOAuthToolkit(options), configAdapter);
}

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

function deviceLogin(account: ReturnType<typeof createKimiServices>) {
  return vi.fn<typeof fetch>(async (input, init) => {
    if (typeof init?.body !== 'string') throw new TypeError('expected form body');
    const response = await account.fetch(input, init);
    const pending = account.signIns().find((signIn) => signIn.state === 'pending');
    if (pending) await account.fetch(pending.verificationUrl);
    return response;
  });
}

const TEST_IDENTITY = {
  productName: 'kimi-code-cli',
  version: '0.0.0-test',
  platform: 'kimi_code_cli',
} as const;

function tempHome(): string {
  const homeDir = mkdtempSync(join(tmpdir(), 'kimi-managed-auth-'));
  onTestFinished(() => rmSync(homeDir, { recursive: true, force: true }));
  return homeDir;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ManagedAuthFlow login', () => {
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
    const config: ManagedKimiConfigShape = { providers: {} };
    const toolkit = managedFlow({
      homeDir: tempHome(),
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
      const toolkit = managedFlow({
        homeDir: tempHome(),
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
    const toolkit = managedFlow({
      homeDir: tempHome(),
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
    const toolkit = managedFlow({
      homeDir: tempHome(),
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
});

describe('ManagedAuthFlow sign-in recovery', () => {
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
    const toolkit = managedFlow({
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

describe('ManagedAuthFlow workspace changes', () => {
  it('removes managed config on logout when an adapter supports cleanup', async () => {
    const storage = new MemoryTokenStorage();
    storage.tokens.set('kimi-code', token('access-1'));
    const config = { providers: { [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi' } } };
    const write = vi.fn();
    const remove = vi.fn();
    const toolkit = managedFlow({
      homeDir: tempHome(),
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

    const config: ManagedKimiConfigShape = { providers: {} };
    const toolkit = managedFlow({
      homeDir: tempHome(),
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
    const config: ManagedKimiConfigShape = { providers: {} };
    const toolkit = managedFlow({
      homeDir: tempHome(),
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
});

describe('ManagedAuthFlow workspace switch', () => {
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
    const toolkit = managedFlow({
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
    await expect(toolkit.account.getCachedAccessToken()).resolves.toBe('after');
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
