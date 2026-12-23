import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyManagedKimiCodeConfig,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type KimiOAuthToolkitOptions,
  type ManagedKimiConfigAdapter,
  type ManagedKimiConfigShape,
  type TokenInfo,
  type TokenStorage,
} from '@moonshot-ai/kimi-code-account';
import { createKimiServices, type KimiServicesOptions } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ManagedAuthFlow } from '#/features/auth/managedAuthFlow';

function managedFlow({ configAdapter, ...options }: KimiOAuthToolkitOptions<ManagedKimiConfigShape> & {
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
