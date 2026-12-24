import { createKimiServices } from '@moonshot-ai/testkit/services';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { IConfigService, IOAuthService } from '@moonshot-ai/agent-core-v2';
import {
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  FileTokenStorage,
  KIMI_CODE_PROVIDER_NAME,
  KIMI_CODE_OAUTH_KEY,
  OAuthWorkspaceSwitchError,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type DeviceAuthorization,
} from '@moonshot-ai/kimi-code-account';
import { applyManagedKimiCodeLogoutConfig } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';
import { parse as parseToml } from 'smol-toml';
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KimiAuthFacade, type KimiAuthIdentityChange } from '#/auth';
import { ensureConfigFile } from '#/config/index';
import { SDKRpcClientV2 } from '#/sdk-rpc-client-v2';
import type { TelemetryClient } from '#/telemetry';
import { engineAuthConfigStore } from '#/v2/auth-config-store';
import { TEST_IDENTITY } from './test-identity';

function managedFlow(facade: KimiAuthFacade) {
  return Reflect.get(facade, 'flow') as Record<'login' | 'switchWorkspace' | 'logout', (...args: readonly unknown[]) => Promise<unknown>>;
}

interface ToolkitStub {
  getCachedAccessToken: (...args: readonly unknown[]) => Promise<string | undefined>;
  getCachedIdentity: (
    ...args: readonly unknown[]
  ) => Promise<{ userId?: string; businessId?: string } | null>;
}

const deviceAuth: DeviceAuthorization = {
  userCode: 'ABCD-EFGH',
  deviceCode: 'device-code',
  verificationUri: 'https://example.com/device',
  verificationUriComplete: 'https://example.com/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 5,
};

const provisionedLogin = {
  providerName: KIMI_CODE_PROVIDER_NAME,
  ok: true as const,
  provision: {
    providerName: KIMI_CODE_PROVIDER_NAME,
    defaultModel: 'model',
    defaultThinking: false,
    models: [],
  },
};

describe('KimiAuthFacade identity notifications', () => {
  let homeDir: string;
  let configPath: string;
  let onIdentityChanged: ReturnType<typeof vi.fn<(change: KimiAuthIdentityChange) => void>>;
  let facade: KimiAuthFacade;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    onIdentityChanged = vi.fn<(change: KimiAuthIdentityChange) => void>();
    facade = new KimiAuthFacade({ homeDir, configPath, onIdentityChanged });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('notifies after login provisions the managed config', async () => {
    vi.spyOn(managedFlow(facade), 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      return {
        providerName: KIMI_CODE_PROVIDER_NAME,
        ok: true,
        provision: {
          providerName: KIMI_CODE_PROVIDER_NAME,
          defaultModel: 'model',
          defaultThinking: false,
          models: [],
        },
      };
    });

    await facade.login();

    expect(onIdentityChanged).toHaveBeenNthCalledWith(1, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
    expect(onIdentityChanged).toHaveBeenNthCalledWith(2, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('clears the previous identity when login provisioning fails after token grant', async () => {
    vi.spyOn(managedFlow(facade), 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      throw new Error('config is read-only');
    });

    await expect(facade.login()).rejects.toThrow('config is read-only');
    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('keeps the previous identity when login fails before token grant', async () => {
    vi.spyOn(managedFlow(facade), 'login').mockRejectedValue(new Error('device authorization expired'));

    await expect(facade.login()).rejects.toThrow('device authorization expired');
    expect(onIdentityChanged).not.toHaveBeenCalled();
  });

  it('notifies after logout removes the managed token', async () => {
    vi.spyOn(managedFlow(facade), 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await facade.logout();

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('logs out with a config.toml hook on an event the engine accepts', async () => {
    const text = '[[hooks]]\nevent = "TurnStarted"\ncommand = "echo hi"\n';
    await writeFile(configPath, text, 'utf8');

    await facade.logout();

    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it('notifies after switching the managed workspace', async () => {
    const target = { kind: 'personal' } as const;
    vi.spyOn(managedFlow(facade), 'switchWorkspace').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target,
    });

    await facade.switchWorkspace(target);

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('forwards facade changes into the engine after reloading config', async () => {
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    vi.spyOn(managedFlow(client.auth), 'login').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME,
        defaultModel: 'model',
        defaultThinking: false,
        models: [],
      },
    });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.login();

      await vi.waitFor(() => expect(changed).toHaveBeenCalledExactlyOnceWith({
        provider: KIMI_CODE_PROVIDER_NAME,
        kind: 'authenticated',
      }));
    } finally {
      await client.close();
    }
  });
});

describe('KimiAuthFacade telemetry', () => {
  let homeDir: string;
  let configPath: string;
  let telemetry: {
    track: ReturnType<typeof vi.fn<TelemetryClient['track']>>;
    flush: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let facade: KimiAuthFacade;
  let toolkit: ToolkitStub;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-tel-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    telemetry = {
      track: vi.fn<TelemetryClient['track']>(),
      flush: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    facade = new KimiAuthFacade({
      homeDir,
      configPath,
      telemetry,
    });
    toolkit = Reflect.get(facade, 'toolkit') as ToolkitStub;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('derives oauth_login_finished already_logged_in from actual device authorization', async () => {
    const onDeviceCode = vi.fn();
    vi.spyOn(managedFlow(facade), 'login').mockImplementation(async (_provider, options) => {
      (options as { onDeviceCode?: (auth: DeviceAuthorization) => void }).onDeviceCode?.(deviceAuth);
      return provisionedLogin;
    });

    await facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });

    expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth);
    expect(telemetry.track).toHaveBeenCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });

    vi.spyOn(managedFlow(facade), 'login').mockResolvedValue(provisionedLogin);
    await facade.login();
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: true,
    });
  });

  it('awaits asynchronous onDeviceCode callbacks and propagates their rejections', async () => {
    let finishCallback!: () => void;
    let callbackFinished = false;
    const onDeviceCode = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finishCallback = () => {
          callbackFinished = true;
          resolve();
        };
      });
    });
    let releaseLogin!: () => void;
    vi.spyOn(managedFlow(facade), 'login').mockImplementation(async (_provider, options) => {
      await (options as {
        onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void>;
      }).onDeviceCode?.(deviceAuth);
      expect(callbackFinished).toBe(true);
      await new Promise<void>((resolve) => {
        releaseLogin = resolve;
      });
      return provisionedLogin;
    });

    const pending = facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });
    await vi.waitFor(() => expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth));
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finishCallback();
    await vi.waitFor(() => expect(releaseLogin).toBeDefined());
    releaseLogin();
    await pending;
    expect(telemetry.track).toHaveBeenCalledWith('oauth_login_finished', expect.objectContaining({
      status: 'authenticated',
      already_logged_in: false,
    }));

    vi.spyOn(managedFlow(facade), 'login').mockImplementation(async (_provider, options) => {
      await (options as {
        onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void>;
      }).onDeviceCode?.(deviceAuth);
      return provisionedLogin;
    });
    await expect(
      facade.login(KIMI_CODE_PROVIDER_NAME, {
        onDeviceCode: async () => {
          throw new Error('callback failed');
        },
      }),
    ).rejects.toThrow('callback failed');
  });

  it('reports login failure error_type and omits it when cancelled', async () => {
    vi.spyOn(managedFlow(facade), 'login').mockRejectedValueOnce(
      new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED'),
    );
    await expect(facade.login()).rejects.toThrow();
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'denied',
      duration_ms: expect.any(Number),
      already_logged_in: false,
      error_type: 'REASON_BUSINESS_MEMBER_REMOVED',
    });

    const controller = new AbortController();
    vi.spyOn(managedFlow(facade), 'login').mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(
      facade.login(KIMI_CODE_PROVIDER_NAME, { signal: controller.signal }),
    ).rejects.toThrow('aborted');
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'cancelled',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });
  });

  it('tracks and flushes logout before removing managed credentials', async () => {
    const logoutSpy = vi.spyOn(managedFlow(facade), 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    const tokenSpy = vi
      .spyOn(toolkit, 'getCachedAccessToken')
      .mockResolvedValue('cached-token');
    telemetry.flush.mockImplementation(async () => {
      expect(logoutSpy).not.toHaveBeenCalled();
    });

    await facade.logout();

    expect(telemetry.track).toHaveBeenCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'user',
    });
    expect(telemetry.flush).toHaveBeenCalledOnce();
    expect(logoutSpy).toHaveBeenCalledOnce();

    await facade.logout(undefined, { reason: 'revoked' });
    expect(telemetry.track).toHaveBeenLastCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'revoked',
    });

    telemetry.track.mockClear();
    telemetry.flush.mockClear();
    tokenSpy.mockResolvedValue(undefined);
    await facade.logout();
    expect(telemetry.track).not.toHaveBeenCalled();
    expect(telemetry.flush).not.toHaveBeenCalled();
    expect(logoutSpy).toHaveBeenCalledTimes(3);
  });

  it('reports oauth_workspace_switch_finished success and error_type', async () => {
    vi.spyOn(managedFlow(facade), 'switchWorkspace').mockResolvedValueOnce({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });

    await facade.switchWorkspace({ kind: 'business', businessId: 'biz_1' });

    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_1',
      outcome: 'ok',
      duration_ms: expect.any(Number),
    });

    vi.spyOn(managedFlow(facade), 'switchWorkspace').mockRejectedValueOnce(
      new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
      }),
    );
    await expect(
      facade.switchWorkspace({ kind: 'business', businessId: 'biz_disabled' }),
    ).rejects.toThrow(BUSINESS_WORKSPACE_DISABLED_MESSAGE);
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_disabled',
      outcome: 'error',
      duration_ms: expect.any(Number),
      error_type: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    });
  });

  it('syncs telemetry business identity before login and switch events and clears it after logout flush', async () => {
    const setIdentity = vi.fn<NonNullable<TelemetryClient['setIdentity']>>();
    const steps: string[] = [];
    const trackedTelemetry: TelemetryClient = {
      track: vi.fn((event) => {
        steps.push(`track:${event}`);
      }),
      setIdentity: (identity) => {
        steps.push(`identity:${identity === null ? 'null' : (identity.businessId ?? '')}`);
        setIdentity(identity);
      },
      flush: vi.fn(async () => {
        steps.push('flush');
      }),
    };
    const authFacade = new KimiAuthFacade({
      homeDir,
      configPath,
      telemetry: trackedTelemetry,
    });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save('kimi-code', {
      accessToken: 'cached-token',
      refreshToken: 'refresh',
      expiresAt: 0,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    const authToolkit = Reflect.get(authFacade, 'toolkit') as ToolkitStub;
    let identity: { userId: string; businessId: string } | null = null;
    vi.spyOn(authToolkit, 'getCachedIdentity').mockImplementation(async () => identity);
    vi.spyOn(managedFlow(authFacade), 'login').mockImplementation(async () => {
      identity = { userId: 'u_biz_1', businessId: 'biz_1' };
      return provisionedLogin;
    });
    vi.spyOn(managedFlow(authFacade), 'switchWorkspace').mockImplementation(async (target) => {
      const next = target as { kind: 'personal' } | { kind: 'business'; businessId: string };
      await storage.save('kimi-code', {
        accessToken: 'switched-token',
        refreshToken: 'refresh-2',
        expiresAt: 0,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      });
      identity =
        next.kind === 'business'
          ? { userId: `u_${next.businessId}`, businessId: next.businessId }
          : { userId: 'u_personal', businessId: '' };
      return { providerName: KIMI_CODE_PROVIDER_NAME, ok: true, target: next };
    });

    await authFacade.login();
    await authFacade.switchWorkspace({ kind: 'business', businessId: 'biz_2' });
    await authFacade.switchWorkspace({ kind: 'personal' });
    await authFacade.logout();

    expect(steps).toEqual([
      'identity:biz_1',
      'track:oauth_login_finished',
      'identity:biz_2',
      'track:oauth_workspace_switch_finished',
      'identity:',
      'track:oauth_workspace_switch_finished',
      'track:logout',
      'flush',
      'identity:null',
    ]);
    expect(setIdentity).toHaveBeenNthCalledWith(1, { userId: 'u_biz_1', businessId: 'biz_1' });
    expect(setIdentity).toHaveBeenNthCalledWith(2, { userId: 'u_biz_2', businessId: 'biz_2' });
    expect(setIdentity).toHaveBeenNthCalledWith(3, { userId: 'u_personal', businessId: '' });
    expect(setIdentity).toHaveBeenLastCalledWith(null);
  });
});

describe('KimiAuthFacade inside the harness', () => {
  let homeDir: string;
  let configPath: string;

  const managedBaseUrl = 'https://api.example.test/coding/v1';
  const oauthKey = resolveKimiCodeOAuthKey({ baseUrl: managedBaseUrl });
  const managedProvider = [
    `[providers."${KIMI_CODE_PROVIDER_NAME}"]`,
    'type = "kimi"',
    `base_url = "${managedBaseUrl}"`,
    `oauth = { storage = "file", key = "${oauthKey}" }`,
    '',
    '[models."kimi-code/kimi-for-coding"]',
    `provider = "${KIMI_CODE_PROVIDER_NAME}"`,
    'model = "kimi-for-coding"',
    'max_context_size = 262144',
    '',
  ];

  const gateway = [
    '[providers.gateway]',
    'type = "openai"',
    'base_url = "https://gateway.example.test/v1"',
    '',
    '[models.gateway-model]',
    'provider = "gateway"',
    'model = "gateway-model"',
    '',
  ];

  async function seedToken(key: string): Promise<void> {
    await new FileTokenStorage(join(homeDir, 'credentials')).save(
      resolveKimiTokenStorageName({ providerName: KIMI_CODE_PROVIDER_NAME, oauthKey: key }),
      {
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: 0,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      },
    );
  }

  function stubManagedModels(): void {
    const account = createKimiServices({
      managedModels: [{ id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } }],
    });
    const otherRequests: number[] = [];
    const fetchModels: typeof fetch = async (input, init) => {
      const response = await account.fetch(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith('/models')) otherRequests.push(response.status);
      return response;
    };
    vi.stubGlobal('fetch', fetchModels);
    onTestFinished(() => {
      account.verify();
      expect(account.requests('models').length).toBeGreaterThan(0);
      expect(otherRequests.filter((status) => status !== 404)).toEqual([]);
    });
  }

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-harness-'));
    configPath = join(homeDir, 'config.toml');
  });

  afterEach(async () => {
    await rm(homeDir, { recursive: true, force: true });
  });

  it('signs out when config.toml has entries only the engine accepts', async () => {
    await writeFile(
      configPath,
      [
        'default_model = "kimi-code/kimi-for-coding"',
        '',
        ...managedProvider,
        '[providers.gateway]',
        'type = "my-gateway"',
        'base_url = "https://gateway.example.test/v1"',
        '',
        '[models.gateway-model]',
        'provider = "gateway"',
        'model = "gateway-model"',
        '',
      ].join('\n'),
      'utf8',
    );
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.logout();

      expect(parseToml(await readFile(configPath, 'utf8'))).toEqual({
        providers: {
          gateway: { type: 'my-gateway', base_url: 'https://gateway.example.test/v1' },
        },
        models: { 'gateway-model': { provider: 'gateway', model: 'gateway-model' } },
      });
      expect(changed).toHaveBeenCalledWith({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    } finally {
      await client.close();
    }
  });

  it('refuses to sign out over a config.toml section the engine rejects', async () => {
    const text = [
      ...managedProvider,
      '[models.broken]',
      'provider = "gateway"',
      'model = "broken"',
      'max_context_size = "large"',
      '',
    ].join('\n');
    await writeFile(configPath, text, 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await expect(client.auth.logout()).rejects.toThrow(
        `Cannot change settings while ${slashPathOf(configPath)} is invalid`,
      );
      expect(await readFile(configPath, 'utf8')).toBe(text);
    } finally {
      await client.close();
    }
  });

  it('keeps a section another writer changed while signing out', async () => {
    await writeFile(configPath, [...managedProvider, ...gateway].join('\n'), 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const config = () => client.engineAccessor.get(IConfigService);
    const store = engineAuthConfigStore(configPath, config);
    try {
      const shape = await store.read();
      await config().replace('defaultModel', 'gateway-model');
      applyManagedKimiCodeLogoutConfig(shape);
      await store.write(shape);

      expect(parseToml(await readFile(configPath, 'utf8'))).toEqual({
        default_model: 'gateway-model',
        providers: { gateway: { type: 'openai', base_url: 'https://gateway.example.test/v1' } },
        models: { 'gateway-model': { provider: 'gateway', model: 'gateway-model' } },
      });
    } finally {
      await client.close();
    }
  });

  it('refuses to write a config key it does not manage', async () => {
    const text = managedProvider.join('\n');
    await writeFile(configPath, text, 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const store = engineAuthConfigStore(configPath, () => client.engineAccessor.get(IConfigService));
    try {
      const shape = await store.read();
      shape['hooks'] = [];

      await expect(store.write(shape)).rejects.toThrow('hooks');
      expect(await readFile(configPath, 'utf8')).toBe(text);
    } finally {
      await client.close();
    }
  });

  it('keeps the comments of a fresh config.toml when signing in', async () => {
    await ensureConfigFile(configPath);
    const header = await readFile(configPath, 'utf8');
    await seedToken(KIMI_CODE_OAUTH_KEY);
    stubManagedModels();
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.auth.login();

      const text = await readFile(configPath, 'utf8');
      expect(text.startsWith(header)).toBe(true);
      expect(parseToml(text)).toMatchObject({ default_model: 'kimi-code/kimi-for-coding' });
    } finally {
      await client.close();
    }
  });

  it('signs in again when config.toml has entries only the engine accepts', async () => {
    await writeFile(
      configPath,
      [...managedProvider, ...gateway].join('\n'),
      'utf8',
    );
    await seedToken(oauthKey);
    stubManagedModels();
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await expect(client.auth.login()).resolves.toMatchObject({
        ok: true,
        defaultModel: 'kimi-code/kimi-for-coding',
      });

      const config = parseToml(await readFile(configPath, 'utf8'));
      expect(config).toMatchObject({
        default_model: 'kimi-code/kimi-for-coding',
        providers: {
          [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi', base_url: managedBaseUrl },
          gateway: { type: 'openai', base_url: 'https://gateway.example.test/v1' },
        },
        models: {
          'kimi-code/kimi-for-coding': { provider: KIMI_CODE_PROVIDER_NAME, max_context_size: 262144 },
          'gateway-model': { provider: 'gateway', model: 'gateway-model' },
        },
      });
      expect(config['models']).not.toHaveProperty(['gateway-model', 'max_context_size']);
      await vi.waitFor(() =>
        expect(changed).toHaveBeenCalledWith({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' }),
      );
    } finally {
      await client.close();
    }
  });
});

describe('the signed-in account', () => {
  async function openAccount(options: { readonly signedIn: boolean }) {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-account-'));
    const services = createKimiServices({ accessToken: 'first-access', refreshToken: 'refresh' });
    const oauthKey = resolveKimiCodeOAuthKey({ baseUrl: services.baseUrl });
    const configPath = join(homeDir, 'config.toml');
    await writeFile(
      configPath,
      `[providers."${KIMI_CODE_PROVIDER_NAME}"]\ntype = "kimi"\nbase_url = "${services.baseUrl}"\noauth = { storage = "file", key = "${oauthKey}" }\n`,
    );
    if (options.signedIn) {
      await new FileTokenStorage(join(homeDir, 'credentials')).save(
        resolveKimiTokenStorageName({ providerName: KIMI_CODE_PROVIDER_NAME, oauthKey }),
        { accessToken: 'first-access', refreshToken: 'refresh', expiresAt: 1, scope: '', tokenType: 'Bearer', expiresIn: 3600 },
      );
    }
    const fetched = vi.fn(services.fetch);
    vi.stubGlobal('fetch', fetched);
    onTestFinished(async () => {
      vi.unstubAllGlobals();
      await services.close();
      await rm(homeDir, { recursive: true, force: true });
    });
    const addresses = () => fetched.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));
    return { homeDir, configPath, services, addresses, facade: new KimiAuthFacade({ homeDir, configPath, identity: TEST_IDENTITY }) };
  }

  it('renews a refused session and keeps the caller and device identity on both model requests', async () => {
    const { homeDir, configPath, facade, services } = await openAccount({ signedIn: true });
    await expect(facade.getManagedUsage()).resolves.toMatchObject({ kind: 'ok' });
    const firstAccess = services.accessToken;
    const start = services.requests().length;
    services.accountReply('models', { status: 401, body: { error: { message: 'Session expired' } } });

    const login = await facade.login();

    expect(login.defaultModel).toBe(`kimi-code/${services.modelName}`);
    expect(parseToml(await readFile(configPath, 'utf8'))).toMatchObject({ default_model: login.defaultModel });
    const requests = services.requests().slice(start);
    expect(requests.map(({ endpoint }) => endpoint)).toEqual(['models', 'refresh', 'models']);
    expect(services.requests('models').map(({ accessToken }) => accessToken)).toEqual([firstAccess, services.accessToken]);
    const deviceId = (await readFile(join(homeDir, 'device_id'), 'utf8')).trim();
    for (const { headers } of requests) {
      expect(headers).toMatchObject({
        'user-agent': `${TEST_IDENTITY.productName}/${TEST_IDENTITY.version}`,
        'x-msh-platform': TEST_IDENTITY.platform,
        'x-msh-version': TEST_IDENTITY.version,
        'x-msh-device-id': deviceId,
        'x-msh-device-name': expect.stringMatching(/\S/),
        'x-msh-device-model': expect.stringMatching(/\S/),
        'x-msh-os-version': expect.stringMatching(/\S/),
      });
    }
    services.verify();
  });

  it('keeps the newer configuration when another client changes workspace during model discovery', async () => {
    const { homeDir, configPath, services, facade } = await openAccount({ signedIn: true });
    const oauthKey = resolveKimiCodeOAuthKey({ baseUrl: services.baseUrl });
    const slot = resolveKimiTokenStorageName({ providerName: KIMI_CODE_PROVIDER_NAME, oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    services.accountReply('workspace-switch', {
      status: 200,
      body: { access_token: services.accessToken, refresh_token: 'switched-refresh', expires_in: 3600, token_type: 'Bearer' },
    });
    const gate = services.holdNext('models');
    const switching = facade.switchWorkspace({ kind: 'business', businessId: 'workspace-a' });
    try {
      await gate.reached();
      const current = await storage.load(slot);
      if (current === undefined) throw new Error('Expected the switched credentials');
      await storage.save(slot, { ...current, accessToken: 'workspace-b-access', refreshToken: 'workspace-b-refresh' });
      const config = await readFile(configPath, 'utf8');
      await writeFile(configPath, `default_model = "kimi-code/workspace-b-model"\n${config}`, 'utf8');
    } finally {
      gate.release();
    }

    await expect(switching).resolves.toMatchObject({ ok: true });
    await expect(facade.getCachedAccessToken()).resolves.toBe('workspace-b-access');
    expect(parseToml(await readFile(configPath, 'utf8'))).toMatchObject({ default_model: 'kimi-code/workspace-b-model' });
    services.verify();
  });

  it('answers usage, user info, workspaces and profile from the endpoint in config.toml with a renewed token', async () => {
    const { addresses, facade, services } = await openAccount({ signedIn: true });

    expect(await facade.status()).toEqual({ providers: [expect.objectContaining({ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true })] });
    expect(await facade.getManagedUsage()).toMatchObject({ kind: 'ok' });
    expect(await facade.getManagedUserInfo()).toMatchObject({ kind: 'ok', userInfo: { nickname: services.nickname } });
    expect(await facade.listWorkspaces()).toMatchObject({ kind: 'ok', workspaces: [expect.objectContaining({ kind: 'personal', name: services.nickname })] });
    expect(await facade.getAccountProfile()).toMatchObject({ kind: 'ok' });

    const asked = services.requests().filter(({ endpoint }) => endpoint !== 'refresh');
    expect(new Set(asked.map(({ accessToken }) => accessToken))).toEqual(new Set([services.accessToken]));
    expect(services.accessToken).not.toBe('first-access');
    expect(services.requests('refresh')).toHaveLength(1);
    expect(addresses().filter((address) => address.startsWith(`${services.baseUrl}/`))).toHaveLength(asked.length);
    await expect(facade.resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME).getAccessToken()).resolves.toBe(services.accessToken);
  });

  it('tells a program to sign in when nobody is, and sends no request', async () => {
    const { facade, services } = await openAccount({ signedIn: false });

    expect(await facade.status()).toEqual({ providers: [expect.objectContaining({ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: false })] });
    await expect(facade.resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME).getAccessToken()).rejects.toMatchObject({
      name: 'KimiError',
      code: 'auth.login_required',
    });
    expect(services.requests()).toEqual([]);
  });
});
