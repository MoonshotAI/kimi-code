import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKimiServices, type KimiServicesOptions } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  OAuthUnauthorizedError,
  OAuthWorkspaceSwitchError,
  resolveKimiCodeOAuthKey,
  resolveKimiCodeRuntimeAuth,
} from '@moonshot-ai/kimi-code-account';
import { clearManagedKimiCodeConfig } from '#/features/providerCatalog/config/managedModels';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { IAuthSummaryService, IOAuthService, IOAuthToolkit } from '#/features/auth/auth';
import { AuthSummaryService, OAuthService } from '#/features/auth/authService';
import {
  SERVICES_SECTION,
  servicesFromToml,
  servicesToToml,
  ServicesConfigSchema,
  type ServicesConfig,
} from '#/features/web/config/configSection';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';
import { WebSearchProviderService } from '#/features/web/app/webSearch/webSearchService';
import { IAuthLegacyService } from '#/features/auth/authLegacy';
import { AuthLegacyService } from '#/features/auth/authLegacyService';
import { ModelOAuthTokenAdapter } from '#/features/providerCatalog/config/oauthTokenAdapter';
import { toErrorPayload } from '#/_base/errors/serialize';
import { IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import { ILogService } from '#/_base/log/log';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import { RegionService } from '#/features/serviceRegion/service';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { type ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import { MODELS_SECTION } from '#/features/providerCatalog/config/configSection';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { type ProviderConfig, type ProvidersChangedEvent } from '#/features/providerCatalog/catalog/provider/provider';

import { registerBootstrapServices } from '../../app/bootstrap/stubs';
import { registerTelemetryServices } from '../../app/telemetry/stubs';
import { stubAgentIdentity } from '../agentProfile/identity/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const OAUTH_PROVIDER = 'managed:kimi-code';
const NON_OAUTH_PROVIDER = 'openai-main';

const deviceAuth = {
  userCode: 'ABCD-EFGH',
  deviceCode: 'device-code',
  verificationUri: 'https://example.com/device',
  verificationUriComplete: 'https://example.com/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 5,
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const EXAMPLE_COM_SCOPED_REF = {
  storage: 'file',
  key: resolveKimiCodeOAuthKey({ baseUrl: 'https://api.example.com' }),
  oauthHost: 'https://auth.kimi.com',
} as const;

const ENV_SCOPED_REF = {
  storage: 'file',
  key: resolveKimiCodeOAuthKey({
    oauthHost: 'https://env-auth.example.com',
    baseUrl: 'https://env-api.example.com/coding/v1',
  }),
  oauthHost: 'https://env-auth.example.com',
} as const;

const OVERSEAS_SCOPED_REF = {
  storage: 'file',
  key: resolveKimiCodeOAuthKey({
    oauthHost: 'https://auth.kimi.ai',
    baseUrl: 'https://api.kimi.ai/coding/v1',
  }),
  oauthHost: 'https://auth.kimi.ai',
} as const;

interface FakeToolkit {
  readonly login: Mock<(...args: any[]) => any>;
  readonly logout: ReturnType<typeof vi.fn>;
  readonly switchWorkspace: ReturnType<typeof vi.fn>;
  readonly getCachedAccessToken: ReturnType<typeof vi.fn>;
  readonly getTokenStateKind: ReturnType<typeof vi.fn>;
  readonly getCachedIdentity: ReturnType<typeof vi.fn>;
  readonly ensureIdentity: ReturnType<typeof vi.fn>;
  readonly tokenProvider: ReturnType<typeof vi.fn>;
  readonly getManagedUsage: ReturnType<typeof vi.fn>;
  readonly getManagedUserInfo: ReturnType<typeof vi.fn>;
  readonly listWorkspaces: ReturnType<typeof vi.fn>;
  readonly listQuotaResetCards: ReturnType<typeof vi.fn>;
  readonly getQuotaResetCardEligibility: ReturnType<typeof vi.fn>;
  readonly useQuotaResetCard: ReturnType<typeof vi.fn>;
}

function serveAccount(options: KimiServicesOptions) {
  const account = createKimiServices(options);
  const fetchMock = vi.fn(account.fetch);
  vi.stubGlobal('fetch', fetchMock);
  onTestFinished(async () => {
    try {
      account.verify();
    } finally {
      await account.close();
    }
  });
  return { fetchMock, account };
}

describe('OAuthService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let models: Record<string, ModelRecord>;
  let services: Record<string, unknown> | undefined;
  let defaultModel: string | undefined;
  let thinking: { enabled?: boolean; effort?: string } | undefined;
  let toolkit: FakeToolkit;
  let providerSet: ReturnType<typeof vi.fn<(name: string, config: ProviderConfig) => Promise<void>>>;
  let configSet: ReturnType<typeof vi.fn>;
  let configReplace: ReturnType<typeof vi.fn<(domain: string, value: unknown) => Promise<void>>>;
  let events: Event2[];
  let providerChangedEmitter: Emitter<ProvidersChangedEvent>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providerChangedEmitter = new Emitter<ProvidersChangedEvent>();
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' },
    };
    providerSet = vi.fn(async (name: string, config: ProviderConfig) => {
      providers = { ...providers, [name]: config };
    });
    models = {};
    services = undefined;
    defaultModel = undefined;
    thinking = undefined;
    configSet = vi.fn(async (domain: string, value: unknown) => {
      if (domain === 'defaultModel') {
        defaultModel = value as string | undefined;
        return;
      }
      if (domain === 'thinking') {
        thinking = value as { enabled?: boolean; effort?: string } | undefined;
        return;
      }
      throw new Error(`unexpected config set: ${domain}`);
    });
    configReplace = vi.fn(async (domain: string, value: unknown) => {
      if (domain === 'providers') {
        providers = value as Record<string, ProviderConfig>;
        return;
      }
      if (domain === 'models') {
        models = value as Record<string, ModelRecord>;
        return;
      }
      if (domain === 'services') {
        services = value as Record<string, unknown> | undefined;
        return;
      }
      if (domain === 'defaultModel') {
        defaultModel = value as string | undefined;
        return;
      }
      if (domain === 'thinking') {
        thinking = value as { enabled?: boolean; effort?: string } | undefined;
        return;
      }
      throw new Error(`unexpected config replace: ${domain}`);
    });
    events = [];
    toolkit = {
      login: vi.fn<(...args: any[]) => any>(),
      logout: vi.fn().mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true }),
      switchWorkspace: vi.fn().mockResolvedValue({
        providerName: OAUTH_PROVIDER,
        ok: true,
        target: { kind: 'personal' },
      }),
      getCachedAccessToken: vi.fn().mockResolvedValue(undefined),
      getTokenStateKind: vi.fn().mockResolvedValue('missing'),
      getCachedIdentity: vi.fn().mockResolvedValue(null),
      ensureIdentity: vi.fn().mockResolvedValue(null),
      tokenProvider: vi.fn().mockReturnValue({ getAccessToken: async () => 'access-token' }),
      getManagedUsage: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      getManagedUserInfo: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      listWorkspaces: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      listQuotaResetCards: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      getQuotaResetCardEligibility: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      useQuotaResetCard: vi.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
    };
    ix = createServices(disposables, {
      base: [registerBootstrapServices, registerTelemetryServices],
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: ((name: string) => providers[name]) as IProviderCatalogService['getProviderConfig'],
          listProviderConfigs: (() => providers) as IProviderCatalogService['listProviderConfigs'],
          setProviderConfig: providerSet as unknown as IProviderCatalogService['setProviderConfig'],
          onDidChangeProviders: providerChangedEmitter.event as IProviderCatalogService['onDidChangeProviders'],
        });
        reg.definePartialInstance(IConfigService, {
          get: ((domain: string) => configBacking()[domain]) as IConfigService['get'],
          inspect: ((domain: string) => ({
            value: configBacking()[domain],
            defaultValue: undefined,
            userValue: configBacking()[domain],
            memoryValue: undefined,
          })) as IConfigService['inspect'],
          set: configSet as unknown as IConfigService['set'],
          replace: configReplace as unknown as IConfigService['replace'],
          reload: vi.fn().mockResolvedValue(undefined) as unknown as IConfigService['reload'],
          onDidChangeConfiguration: (() => ({ dispose: () => { } })) as IConfigService['onDidChangeConfiguration'],
          onDidSectionChange: (() => ({ dispose: () => { } })) as IConfigService['onDidSectionChange'],
        });
        reg.definePartialInstance(ILogService, {
          info: vi.fn(),
          warn: vi.fn(),
          debug: vi.fn(),
          error: vi.fn(),
        });
        reg.definePartialInstance(IEventService, {
          publish: (event: Event2) => events.push(event),
          subscribe: () => ({ dispose: () => {} }),
        });
        reg.defineInstance(IOAuthToolkit, toolkit as unknown as IOAuthToolkit);
        reg.definePartialInstance(ITelemetryService, {
          track2: vi.fn(),
          setIdentity: vi.fn(),
          flush: vi.fn().mockResolvedValue(undefined),
        });
        reg.define(IRegionService, RegionService);
        reg.define(IOAuthService, OAuthService);
      },
    });
  });
  afterEach(() => {
    disposables.dispose();
  });

  function createService(): IOAuthService {
    return ix.get(IOAuthService);
  }

  function configBacking(): Record<string, unknown> {
    return { providers, models, services, defaultModel, thinking };
  }

  const k2 = { id: 'kimi-k2', limit: { context: 131072 }, reasoning: { type: 'both' }, display_name: 'Kimi K2' };
  const managedModels = [
    k2,
    { id: 'kimi-k2.5', limit: { context: 262144 }, reasoning: { type: 'both' }, display_name: 'Kimi K2.5' },
    { id: 'kimi-k3', limit: { context: 1048576 }, reasoning: { type: 'both' }, display_name: 'Kimi K3' },
  ];

  function stubManagedModelsFetch() {
    return serveAccount({ managedModels: [k2] }).fetchMock;
  }

  const managedK2Alias: ModelRecord = {
    provider: OAUTH_PROVIDER,
    model: 'kimi-k2',
    maxContextSize: 131072,
    capabilities: ['thinking', 'tool_use'],
    displayName: 'Kimi K2',
  };

  const managedK25Alias: ModelRecord = {
    provider: OAUTH_PROVIDER,
    model: 'kimi-k2.5',
    maxContextSize: 262144,
    capabilities: ['thinking', 'tool_use'],
    displayName: 'Kimi K2.5',
  };

  function stubGatedManagedModelsFetch(models = managedModels) {
    const { account, fetchMock } = serveAccount({ managedModels: models });
    return { fetchMock, gate: account.holdNext('models') };
  }

  it('startLogin resolves a device-code flow and flips to authenticated on success', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    const start = await svc.startLogin(OAUTH_PROVIDER);
    expect(start).toMatchObject({
      provider: OAUTH_PROVIDER,
      verification_uri: deviceAuth.verificationUri,
      verification_uri_complete: deviceAuth.verificationUriComplete,
      user_code: deviceAuth.userCode,
      interval: deviceAuth.interval,
      status: 'pending',
    });
    expect(toolkit.login).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        oauthRef: EXAMPLE_COM_SCOPED_REF,
        baseUrl: 'https://api.example.com',
        oauthHost: undefined,
      }),
    );

    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
  });

  it('provisions the managed provider through the provider service after login', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    await flush();

    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        apiKey: '',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
  });

  it('keeps the provider display name a user set when login provisions the managed provider again', async () => {
    providers[OAUTH_PROVIDER] = { type: 'kimi', baseUrl: 'https://api.example.com', displayName: 'Work Kimi' };
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    await flush();

    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({ type: 'kimi', apiKey: '', displayName: 'Work Kimi' }),
    );
  });

  it('startLogin resolves an env-scoped oauth ref for the managed provider without oauth config', async () => {
    providers[OAUTH_PROVIDER] = { type: 'kimi', baseUrl: 'https://api.example.com' };
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    expect(toolkit.login).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        oauthRef: EXAMPLE_COM_SCOPED_REF,
        baseUrl: 'https://api.example.com',
      }),
    );
    await flush();
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
  });

  it('startLogin reuses the configured oauth ref when it matches the login environment', async () => {
    providers[OAUTH_PROVIDER] = {
      type: 'kimi',
      baseUrl: 'https://api.kimi.com/coding/v1',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    };
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    expect(toolkit.login).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        oauthRef: { storage: 'file', key: 'oauth/kimi-code' },
        baseUrl: 'https://api.kimi.com/coding/v1',
      }),
    );
  });

  it('startLogin honors KIMI_CODE_BASE_URL / KIMI_CODE_OAUTH_HOST for the login environment', async () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://env-api.example.com/coding/v1');
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    expect(toolkit.login).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        oauthRef: ENV_SCOPED_REF,
        baseUrl: 'https://env-api.example.com/coding/v1',
        oauthHost: 'https://env-auth.example.com',
      }),
    );
    await flush();
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        baseUrl: 'https://env-api.example.com/coding/v1',
        oauth: ENV_SCOPED_REF,
      }),
    );
  });

  it('startLogin without a region resolves the hydrated login environment', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const home = ix.get(IBootstrapService).homeDir;
    providers[OAUTH_PROVIDER] = { type: 'kimi' };
    try {
      await mkdir(home, { recursive: true });
      await writeFile(join(home, 'region'), 'global\n', 'utf-8');
      const svc = createService();
      await svc.startLogin(OAUTH_PROVIDER);

      expect(toolkit.login).toHaveBeenCalledWith(
        OAUTH_PROVIDER,
        expect.objectContaining({
          oauthRef: OVERSEAS_SCOPED_REF,
          baseUrl: 'https://api.kimi.ai/coding/v1',
          oauthHost: 'https://auth.kimi.ai',
        }),
      );
      await flush();
      expect(providerSet).toHaveBeenCalledWith(
        OAUTH_PROVIDER,
        expect.objectContaining({
          type: 'kimi',
          baseUrl: 'https://api.kimi.ai/coding/v1',
          oauth: OVERSEAS_SCOPED_REF,
        }),
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('startLogin with a region still honors env endpoint overrides', async () => {
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER, { region: 'global' });

    expect(toolkit.login).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        oauthHost: 'https://env-auth.example.com',
        baseUrl: 'https://api.example.com',
      }),
    );
  });

  it('getRegion resolves cn by default and global from the persisted login host', async () => {
    vi.stubEnv('KIMI_CODE_REGION_MARKER', 'off');
    const svc = createService();
    expect(await svc.getRegionAsync()).toBe('mainland-cn');

    providers[OAUTH_PROVIDER] = {
      type: 'kimi',
      oauth: { storage: 'file', key: OVERSEAS_SCOPED_REF.key, oauthHost: 'https://auth.kimi.ai' },
    };
    expect(await svc.getRegionAsync()).toBe('global');
  });

  it('getRegion reads the install marker from the bootstrapped home unless KIMI_CODE_REGION_MARKER=off', async () => {
    const home = ix.get(IBootstrapService).homeDir;
    try {
      await mkdir(home, { recursive: true });
      await writeFile(join(home, 'region'), 'global\n', 'utf-8');
      vi.stubEnv('KIMI_CODE_OAUTH_HOST', '');
      providers[OAUTH_PROVIDER] = { type: 'kimi' };
      expect(await createService().getRegionAsync()).toBe('global');

      vi.stubEnv('KIMI_CODE_REGION_MARKER', 'off');
      const offRegions = new RegionService(ix.get(IProviderCatalogService), ix.get(IBootstrapService));
      try {
        expect(await offRegions.getRegionAsync()).toBe('mainland-cn');
      } finally {
        offRegions.dispose();
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('getRegion reads the marker from the bootstrapped home, not KIMI_CODE_HOME', async () => {
    const bootstrapHome = ix.get(IBootstrapService).homeDir;
    const envHome = await mkdtemp(join(tmpdir(), 'kimi-v2-auth-envhome-'));
    try {
      await mkdir(bootstrapHome, { recursive: true });
      await writeFile(join(bootstrapHome, 'region'), 'global\n', 'utf-8');
      vi.stubEnv('KIMI_CODE_HOME', envHome);
      vi.stubEnv('KIMI_CODE_OAUTH_HOST', '');
      providers[OAUTH_PROVIDER] = { type: 'kimi' };
      expect(await createService().getRegionAsync()).toBe('global');
    } finally {
      await rm(bootstrapHome, { recursive: true, force: true });
      await rm(envHome, { recursive: true, force: true });
    }
  });

  it('getRegion resolves cn from the default-slot oauth ref despite an global marker', async () => {
    const home = ix.get(IBootstrapService).homeDir;
    try {
      await mkdir(home, { recursive: true });
      await writeFile(join(home, 'region'), 'global\n', 'utf-8');
      vi.stubEnv('KIMI_CODE_OAUTH_HOST', '');
      providers[OAUTH_PROVIDER] = {
        type: 'kimi',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      };
      expect(await createService().getRegionAsync()).toBe('mainland-cn');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('resolves the runtime credential slot to the env environment after an env-scoped login', async () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://env-api.example.com/coding/v1');
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));

    await svc.status(OAUTH_PROVIDER);
    expect(toolkit.getCachedAccessToken).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        key: resolveKimiCodeOAuthKey({
          oauthHost: 'https://env-auth.example.com',
          baseUrl: 'https://env-api.example.com/coding/v1',
        }),
      }),
    );
  });

  it('startLogin rejects when the device authorization fails before onDeviceCode', async () => {
    toolkit.login.mockRejectedValue(new Error('device authorization request failed'));
    const svc = createService();
    await expect(svc.startLogin(OAUTH_PROVIDER)).rejects.toThrow(
      'device authorization request failed',
    );
  });

  it('startLogin returns authenticated when login resolves without issuing a device code (already-authenticated fast path)', async () => {
    const fetchMock = stubManagedModelsFetch();
    toolkit.login.mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true });
    const svc = createService();

    const start = await svc.startLogin(OAUTH_PROVIDER);
    expect(start).toMatchObject({
      provider: OAUTH_PROVIDER,
      status: 'authenticated',
      flow_id: expect.any(String),
    });
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2');
  });

  it('publishes an authenticated identity change after fast-path provisioning', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true });
    const svc = createService();
    const changed = vi.fn();
    svc.onDidChangeIdentity(changed);

    await svc.startLogin(OAUTH_PROVIDER);

    expect(changed).toHaveBeenNthCalledWith(1, {
      provider: OAUTH_PROVIDER,
      kind: 'logged_out',
    });
    expect(changed).toHaveBeenNthCalledWith(2, {
      provider: OAUTH_PROVIDER,
      kind: 'authenticated',
    });
  });

  it('clears the previous identity when login provisioning fails after token grant', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    providerSet.mockRejectedValue(new Error('config is read-only'));
    const svc = createService();
    const changed = vi.fn();
    svc.onDidChangeIdentity(changed);

    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));

    expect(changed).toHaveBeenCalledExactlyOnceWith({
      provider: OAUTH_PROVIDER,
      kind: 'logged_out',
    });
  });

  it('startLogin returns authenticated when model refresh fails on the already-authenticated fast path', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network disabled in test'));
    vi.stubGlobal('fetch', fetchMock);
    toolkit.login.mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true });
    const svc = createService();

    await expect(svc.startLogin(OAUTH_PROVIDER)).resolves.toMatchObject({
      provider: OAUTH_PROVIDER,
      status: 'authenticated',
      flow_id: expect.any(String),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
    expect(configReplace).not.toHaveBeenCalledWith('defaultModel', expect.any(String));
  });

  it('keeps a device-code login authenticated when model fetch is unavailable after authorization', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network disabled in test'));
    vi.stubGlobal('fetch', fetchMock);
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    await expect(svc.startLogin(OAUTH_PROVIDER)).resolves.toMatchObject({
      provider: OAUTH_PROVIDER,
      status: 'pending',
    });
    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(configReplace).not.toHaveBeenCalledWith('defaultModel', expect.any(String));
  });

  it('refreshes managed models and sets the default model after a device-code login succeeds', async () => {
    const fetchMock = stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
    expect(configReplace).toHaveBeenCalledWith(
      'models',
      expect.objectContaining({
        'kimi-code/kimi-k2': expect.objectContaining({ model: 'kimi-k2' }),
      }),
    );
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2');
  });

  it('keeps an in-flight OAuth flow alive when unrelated providers change', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => { });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    providerChangedEmitter.fire({ added: ['other-provider'], removed: [], changed: [] });

    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');
  });

  it('aborts an in-flight OAuth flow when its provider is removed from config', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => { });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    providerChangedEmitter.fire({ added: [], removed: [OAUTH_PROVIDER], changed: [] });

    const flow = svc.getFlow(OAUTH_PROVIDER);
    expect(flow?.status).toBe('cancelled');
    expect(flow?.error_message).toBe('Provider configuration changed during login.');
  });

  it('marks an in-flight OAuth flow cancelled (not vanished) when its provider config changes', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => { });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    providerChangedEmitter.fire({ added: [], removed: [], changed: [OAUTH_PROVIDER] });

    const flow = svc.getFlow(OAUTH_PROVIDER);
    expect(flow?.status).toBe('cancelled');
    expect(flow?.error_message).toBe('Provider configuration changed during login.');
  });

  it('does not finalize a login whose provider changed after toolkit.login resolved', async () => {
    let resolveLogin!: (value: { providerName: string; ok: true }) => void;
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise((resolve) => {
        resolveLogin = resolve;
      });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    resolveLogin({ providerName: OAUTH_PROVIDER, ok: true });
    providerChangedEmitter.fire({ added: [], removed: [], changed: [OAUTH_PROVIDER] });

    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('cancelled'));
  });

  it('reports pending until provisioning finishes after the grant settles', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    let resolveProvision!: () => void;
    providerSet.mockImplementation((name: string, config: ProviderConfig) => {
      providers = { ...providers, [name]: config };
      return new Promise<void>((resolve) => {
        resolveProvision = resolve;
      });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    await vi.waitFor(() => {
      expect(providerSet).toHaveBeenCalled();
    });
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    resolveProvision();
    await vi.waitFor(() => {
      expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated');
    });
  });

  it('keeps the login authenticated when its own provisioning fires a provider change', async () => {
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    providerSet.mockImplementation((name: string, config: ProviderConfig) => {
      providers = { ...providers, [name]: config };
      providerChangedEmitter.fire({ added: [], removed: [], changed: [name] });
      return Promise.resolve();
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
  });

  it('cancelLogin aborts a pending flow and marks it cancelled', async () => {
    let capturedSignal: AbortSignal | undefined;
    toolkit.login.mockImplementation((_provider, options) => {
      capturedSignal = options.signal;
      options.onDeviceCode(deviceAuth);
      return new Promise(() => { });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    const result = await svc.cancelLogin(OAUTH_PROVIDER);
    expect(result).toEqual({ cancelled: true, status: 'cancelled' });
    expect(capturedSignal?.aborted).toBe(true);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('cancelled');
  });

  it('publishes a logged-out identity change after token removal', async () => {
    const svc = createService();
    const changed = vi.fn();
    svc.onDidChangeIdentity(changed);

    await svc.logout(OAUTH_PROVIDER);

    expect(changed).toHaveBeenCalledExactlyOnceWith({
      provider: OAUTH_PROVIDER,
      kind: 'logged_out',
    });
  });

  it('logout delegates to the toolkit and clears any pending flow', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => { });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    const result = await svc.logout(OAUTH_PROVIDER);
    expect(result).toEqual({ logged_out: true, provider: OAUTH_PROVIDER });
    expect(toolkit.logout).toHaveBeenCalledWith(OAUTH_PROVIDER, EXAMPLE_COM_SCOPED_REF);
    expect(configReplace).toHaveBeenCalledWith('providers', {
      [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' },
    });
  });

  it('logout removes managed provider models and dangling defaults', async () => {
    models = {
      'kimi-code/kimi-k2': {
        provider: OAUTH_PROVIDER,
        model: 'kimi-k2',
        maxContextSize: 131072,
      },
      'custom-default': {
        provider: NON_OAUTH_PROVIDER,
        model: 'gpt-4o',
        maxContextSize: 8192,
      },
    };
    defaultModel = 'kimi-code/kimi-k2';
    thinking = { enabled: true };
    const svc = createService();

    const result = await svc.logout(OAUTH_PROVIDER);

    expect(result).toEqual({ logged_out: true, provider: OAUTH_PROVIDER });
    expect(configReplace).toHaveBeenCalledWith('providers', {
      [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' },
    });
    expect(configReplace).toHaveBeenCalledWith('models', {
      'custom-default': {
        provider: NON_OAUTH_PROVIDER,
        model: 'gpt-4o',
        maxContextSize: 8192,
      },
    });
    expect(configReplace).toHaveBeenCalledWith('defaultModel', undefined);
    expect(configReplace).toHaveBeenCalledWith('thinking', undefined);
  });

  it('logout removes managed web services while preserving unrelated services', async () => {
    services = ServicesConfigSchema.parse({
      moonshotSearch: {
        baseUrl: 'https://api.example.com/search',
        apiKey: '',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      moonshotFetch: {
        baseUrl: 'https://api.example.com/fetch',
        apiKey: '',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      customService: {
        baseUrl: 'https://service.example.com',
      },
    });
    const svc = createService();

    await expect(svc.logout(OAUTH_PROVIDER)).resolves.toEqual({
      logged_out: true,
      provider: OAUTH_PROVIDER,
    });

    expect(configReplace).toHaveBeenCalledWith('services', {
      customService: {
        baseUrl: 'https://service.example.com',
      },
    });
  });

  it('logout surfaces managed provider cleanup write failures', async () => {
    const failure = new Error('config write failed');
    configReplace.mockRejectedValueOnce(failure);
    const svc = createService();

    await expect(svc.logout(OAUTH_PROVIDER)).rejects.toThrow('config write failed');
    expect(toolkit.logout).toHaveBeenCalledWith(OAUTH_PROVIDER, EXAMPLE_COM_SCOPED_REF);
  });

  it('status reports loggedIn based on the cached access token', async () => {
    const svc = createService();
    expect(await svc.status(OAUTH_PROVIDER)).toEqual({ loggedIn: false });

    toolkit.getCachedAccessToken.mockResolvedValue('cached-token');
    expect(await svc.status(OAUTH_PROVIDER)).toEqual({
      loggedIn: true,
      provider: OAUTH_PROVIDER,
    });
  });

  it('status says the stored login was rejected', async () => {
    toolkit.getTokenStateKind.mockResolvedValue('revoked');

    expect(await createService().status(OAUTH_PROVIDER)).toEqual({
      loggedIn: false,
      revoked: true,
    });
  });

  it('tells clients once when a token request finds the stored login rejected', async () => {
    const rejected = new OAuthUnauthorizedError(
      'Stored token for "kimi-code" was rejected; re-login required.',
      { reason: 'revoked' },
    );
    toolkit.tokenProvider.mockReturnValue({ getAccessToken: vi.fn().mockRejectedValue(rejected) });
    toolkit.getTokenStateKind.mockResolvedValue('revoked');
    const svc = createService();
    const provider = svc.resolveTokenProvider(OAUTH_PROVIDER);

    await expect(provider?.getAccessToken()).rejects.toBe(rejected);
    await expect(provider?.getAccessToken()).rejects.toBe(rejected);

    expect(events).toEqual([
      expect.objectContaining({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: [OAUTH_PROVIDER], failed: [] },
      }),
    ]);
  });

  it('tells clients again when a new login is rejected later', async () => {
    const rejected = new OAuthUnauthorizedError(
      'Stored token for "kimi-code" was rejected; re-login required.',
      { reason: 'revoked' },
    );
    toolkit.tokenProvider.mockReturnValue({ getAccessToken: vi.fn().mockRejectedValue(rejected) });
    toolkit.getTokenStateKind.mockResolvedValue('revoked');
    const svc = createService();
    const provider = svc.resolveTokenProvider(OAUTH_PROVIDER);

    await expect(provider?.getAccessToken()).rejects.toBe(rejected);
    svc.notifyIdentityChanged({ provider: OAUTH_PROVIDER, kind: 'authenticated' });
    await expect(provider?.getAccessToken()).rejects.toBe(rejected);

    expect(events.map((event) => event.type)).toEqual([
      'event.model_catalog.changed',
      'event.model_catalog.changed',
    ]);
  });

  it('uses the login the user renewed in another window after a rejection', async () => {
    const rejected = new OAuthUnauthorizedError(
      'Stored token for "kimi-code" was rejected; re-login required.',
      { reason: 'revoked' },
    );
    toolkit.tokenProvider.mockReturnValue({
      getAccessToken: vi.fn().mockRejectedValueOnce(rejected).mockResolvedValue('renewed-elsewhere'),
    });
    toolkit.getTokenStateKind.mockResolvedValueOnce('revoked').mockResolvedValue('valid');
    const provider = createService().resolveTokenProvider(OAUTH_PROVIDER);

    await expect(provider?.getAccessToken()).rejects.toBe(rejected);
    await expect(provider?.getAccessToken()).resolves.toBe('renewed-elsewhere');
  });

  it('leaves a revoked workspace membership to its own client flow', async () => {
    toolkit.tokenProvider.mockReturnValue({
      getAccessToken: vi.fn().mockRejectedValue(new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED')),
    });
    toolkit.getTokenStateKind.mockResolvedValue('revoked');
    const provider = createService().resolveTokenProvider(OAUTH_PROVIDER);

    await expect(provider?.getAccessToken()).rejects.toBeInstanceOf(BusinessMembershipRevokedError);

    expect(events).toEqual([]);
  });

  it('stays quiet when a token request fails without a rejected login', async () => {
    toolkit.tokenProvider.mockReturnValue({
      getAccessToken: vi
        .fn()
        .mockRejectedValueOnce(
          new OAuthUnauthorizedError('No token for "kimi-code"; login required.', {
            reason: 'missing',
          }),
        )
        .mockRejectedValueOnce(new Error('Token refresh failed (HTTP 503).')),
    });
    toolkit.getTokenStateKind.mockResolvedValue('missing');
    const provider = createService().resolveTokenProvider(OAUTH_PROVIDER);

    await expect(provider?.getAccessToken()).rejects.toThrow('login required');
    toolkit.getTokenStateKind.mockResolvedValue('revoked');
    await expect(provider?.getAccessToken()).rejects.toThrow('HTTP 503');

    expect(events).toEqual([]);
  });

  it('resolveTokenProvider delegates to the toolkit', () => {
    const svc = createService();
    const provider = svc.resolveTokenProvider(NON_OAUTH_PROVIDER, { storage: 'file', key: 'k' });
    expect(provider).toEqual({ getAccessToken: expect.any(Function) });
    expect(toolkit.tokenProvider).toHaveBeenCalledWith(NON_OAUTH_PROVIDER, {
      storage: 'file',
      key: 'k',
    });
  });

  it('resolveTokenProvider re-derives the managed provider oauth ref from the current base url', () => {
    const svc = createService();
    svc.resolveTokenProvider(OAUTH_PROVIDER, { storage: 'file', key: 'stale-key' });
    const expectedRef = resolveKimiCodeRuntimeAuth({
      configuredBaseUrl: 'https://api.example.com',
      configuredOAuthRef: { storage: 'file', key: 'stale-key' },
    }).oauthRef;
    expect(toolkit.tokenProvider).toHaveBeenCalledWith(OAUTH_PROVIDER, expectedRef);
  });

  it('getManagedUsage resolves the managed runtime auth and delegates to the toolkit', async () => {
    const quota = {
      kind: 'ok' as const,
      quota: { usages: {}, extraUsage: null },
    };
    toolkit.getManagedUsage.mockResolvedValue(quota);
    const svc = createService();

    await expect(svc.getManagedUsage(OAUTH_PROVIDER)).resolves.toBe(quota);
    expect(toolkit.getManagedUsage).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      oauthRef: EXAMPLE_COM_SCOPED_REF,
      baseUrl: 'https://api.example.com',
    });
  });

  it('getManagedUserInfo resolves the managed runtime auth and delegates to the toolkit', async () => {
    const userInfo = {
      kind: 'ok' as const,
      userInfo: {
        userId: 'u_1',
        nickname: 'moonwalker',
        status: 'USER_STATUS_NORMAL',
        region: 'REGION_CN',
        userLevel: 30,
        userLevelName: 'Vivace',
        domain: 1,
        domainName: 'DOMAIN_EXAMPLE',
      },
    };
    toolkit.getManagedUserInfo.mockResolvedValue(userInfo);
    const svc = createService();

    await expect(svc.getManagedUserInfo(OAUTH_PROVIDER)).resolves.toBe(userInfo);
    expect(toolkit.getManagedUserInfo).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      oauthRef: EXAMPLE_COM_SCOPED_REF,
      baseUrl: 'https://api.example.com',
    });
  });

  it('refreshOAuthProviderModels returns an empty result when no Kimi Code provider is configured', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    const svc = createService();

    await expect(svc.refreshOAuthProviderModels()).resolves.toEqual({
      changed: [],
      unchanged: [],
      failed: [],
    });
    expect(toolkit.tokenProvider).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('refreshOAuthProviderModels fetches models and writes back the changed sections', async () => {
    stubManagedModelsFetch();
    const svc = createService();

    const result = await svc.refreshOAuthProviderModels();

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      {
        provider_id: OAUTH_PROVIDER,
        provider_name: 'Kimi Code',
        added: 1,
        removed: 0,
      },
    ]);
    expect(configReplace).toHaveBeenCalledWith(
      'providers',
      expect.objectContaining({ [OAUTH_PROVIDER]: expect.objectContaining({ type: 'kimi' }) }),
    );
    expect(configReplace).toHaveBeenCalledWith(
      'models',
      expect.objectContaining({
        'kimi-code/kimi-k2': expect.objectContaining({ model: 'kimi-k2' }),
      }),
    );
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2');
    expect(configReplace).toHaveBeenCalledWith('thinking', { enabled: true });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'event.model_catalog.changed',
        payload: result,
      }),
    ]);
  });

  it('serializes concurrent refreshOAuthProviderModels runs so they never overlap', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const { fetchMock, account } = serveAccount({ managedModels: [k2] });
    const first = account.holdNext('models');
    fetchMock.mockImplementation(async (input, init) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await account.fetch(input, init);
      } finally {
        inFlight--;
      }
    });
    const svc = createService();

    const refreshes = Promise.all([svc.refreshOAuthProviderModels(), svc.refreshOAuthProviderModels()]);
    await first.reached();
    first.release();
    await refreshes;

    expect(maxInFlight).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts the refresh write when the managed provider was edited mid-fetch', async () => {
    const { fetchMock, gate } = stubGatedManagedModelsFetch([k2]);
    const svc = createService();

    const pending = svc.refreshOAuthProviderModels();
    await gate.reached();
    expect(fetchMock).toHaveBeenCalled();
    providers = {
      ...providers,
      [OAUTH_PROVIDER]: { ...providers[OAUTH_PROVIDER]!, baseUrl: 'https://api.changed.example.com' },
    };
    gate.release();

    await expect(pending).resolves.toEqual({ changed: [], unchanged: [], failed: [] });
    expect(configReplace).not.toHaveBeenCalled();
    expect(providers[OAUTH_PROVIDER]?.baseUrl).toBe('https://api.changed.example.com');
  });

  it('rewrites a lost default model on refresh even when the catalog is unchanged', async () => {
    stubManagedModelsFetch();
    const svc = createService();

    const first = await svc.refreshOAuthProviderModels();
    expect(first.changed).toHaveLength(1);
    expect(defaultModel).toBe('kimi-code/kimi-k2');

    configReplace.mockClear();
    events.length = 0;
    defaultModel = undefined;

    const second = await svc.refreshOAuthProviderModels();

    expect(second.failed).toEqual([]);
    expect(second.unchanged).toEqual([]);
    expect(second.changed).toEqual([
      {
        provider_id: OAUTH_PROVIDER,
        provider_name: 'Kimi Code',
        added: 0,
        removed: 0,
      },
    ]);
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2');
    expect(defaultModel).toBe('kimi-code/kimi-k2');
    expect(events).toEqual([
      expect.objectContaining({
        type: 'event.model_catalog.changed',
        payload: second,
      }),
    ]);
  });

  it('reports unchanged on refresh when the catalog and the default model are both intact', async () => {
    stubManagedModelsFetch();
    const svc = createService();

    await svc.refreshOAuthProviderModels();
    expect(defaultModel).toBe('kimi-code/kimi-k2');

    configReplace.mockClear();
    events.length = 0;

    const second = await svc.refreshOAuthProviderModels();

    expect(second).toEqual({ changed: [], unchanged: [OAUTH_PROVIDER], failed: [] });
    expect(configReplace).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('keeps the default model the user selects while a refresh is in flight', async () => {
    const { fetchMock, gate } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await gate.reached();
    expect(fetchMock).toHaveBeenCalled();
    await configReplace('defaultModel', 'kimi-code/kimi-k2.5');
    gate.release();
    const result = await refresh;

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      {
        provider_id: OAUTH_PROVIDER,
        provider_name: 'Kimi Code',
        added: 1,
        removed: 0,
      },
    ]);
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2.5');
    expect(defaultModel).toBe('kimi-code/kimi-k2.5');
  });

  it('writes back the refreshed catalog and default when the user does not intervene mid-flight', async () => {
    const { fetchMock, gate } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await gate.reached();
    expect(fetchMock).toHaveBeenCalled();
    gate.release();
    const result = await refresh;

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      {
        provider_id: OAUTH_PROVIDER,
        provider_name: 'Kimi Code',
        added: 1,
        removed: 0,
      },
    ]);
    expect(configReplace).toHaveBeenCalledWith(
      'models',
      expect.objectContaining({
        'kimi-code/kimi-k3': expect.objectContaining({ model: 'kimi-k3' }),
      }),
    );
    expect(configReplace).toHaveBeenCalledWith('defaultModel', 'kimi-code/kimi-k2');
    expect(defaultModel).toBe('kimi-code/kimi-k2');
  });

  it('keeps the thinking selection the user makes while a refresh is in flight', async () => {
    const { fetchMock, gate } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    thinking = { enabled: true };
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await gate.reached();
    expect(fetchMock).toHaveBeenCalled();
    await configReplace('thinking', { enabled: false });
    gate.release();
    const result = await refresh;

    expect(result.failed).toEqual([]);
    expect(result.changed).toHaveLength(1);
    expect(configReplace).toHaveBeenCalledWith('thinking', { enabled: false });
    expect(thinking).toEqual({ enabled: false });
  });

  it('surfaces model catalog refresh failures as a warning in switchManagedWorkspace', async () => {
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });
    serveAccount({}).account.accountReply('models', { status: 503, body: { message: 'upstream unavailable' } });
    const svc = createService();

    const response = await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_1' },
      OAUTH_PROVIDER,
    );

    expect(response).toMatchObject({
      kind: 'ok',
      provider: OAUTH_PROVIDER,
      target: { kind: 'business', business_id: 'biz_1' },
      warning: expect.stringContaining('Failed to refresh model catalog'),
    });
    expect(events.some((event) => event.type === 'event.model_catalog.changed')).toBe(true);
  });

  it('publishes ModelCatalogChanged after switchManagedWorkspace even when models are unchanged', async () => {
    stubManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': {
        provider: OAUTH_PROVIDER,
        model: 'kimi-k2',
        maxContextSize: 131072,
      },
    };
    defaultModel = 'kimi-code/kimi-k2';
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });
    const svc = createService();
    const identityChanged = vi.fn();
    svc.onDidChangeIdentity(identityChanged);

    const response = await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_1' },
      OAUTH_PROVIDER,
    );

    expect(response).toEqual({
      kind: 'ok',
      provider: OAUTH_PROVIDER,
      target: { kind: 'business', business_id: 'biz_1' },
    });
    expect(identityChanged).toHaveBeenCalledExactlyOnceWith({
      provider: OAUTH_PROVIDER,
      kind: 'authenticated',
    });
    expect(events.filter((event) => event.type === 'event.model_catalog.changed')).toHaveLength(1);
  });

  it('propagates REASON_BUSINESS_MEMBER_REMOVED from a target-scoped OAuthWorkspaceSwitchError in switchManagedWorkspace', async () => {
    toolkit.switchWorkspace.mockRejectedValue(
      new OAuthWorkspaceSwitchError(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE, {
        status: 401,
        oauthError: 'REASON_BUSINESS_MEMBER_REMOVED',
        committed: false,
        revokedScope: 'target',
      }),
    );
    const svc = createService();

    const response = await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_removed' },
      OAUTH_PROVIDER,
    );

    expect(response).toEqual({
      kind: 'error',
      status: 401,
      error_code: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
    });
  });

  it('propagates business_workspace_disabled from OAuthWorkspaceSwitchError in switchManagedWorkspace', async () => {
    toolkit.switchWorkspace.mockRejectedValue(
      new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
      }),
    );
    const svc = createService();

    const response = await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_disabled' },
      OAUTH_PROVIDER,
    );

    expect(response).toEqual({
      kind: 'error',
      status: 403,
      error_code: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
      message: BUSINESS_WORKSPACE_DISABLED_MESSAGE,
    });
  });

  it('distinguishes device-code sign-in from cached credential refresh in oauth_login_finished', async () => {
    stubManagedModelsFetch();
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;
    const svc = createService();

    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
    expect(track2).toHaveBeenCalledWith('oauth_login_finished', {
      provider: OAUTH_PROVIDER,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });

    toolkit.login.mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true });
    await svc.startLogin(OAUTH_PROVIDER);
    expect(track2).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: OAUTH_PROVIDER,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: true,
    });
  });

  it('keeps a login cancelled when it is cancelled while telemetry identity is resolving', async () => {
    stubManagedModelsFetch();
    const telemetry = ix.get(ITelemetryService);
    const track2 = telemetry.track2 as unknown as Mock;
    const setIdentity = telemetry.setIdentity as unknown as Mock;
    toolkit.getCachedIdentity.mockResolvedValue({ userId: 'u_1', businessId: undefined });
    let releaseIdentity!: (identity: { userId?: string; businessId?: string } | null) => void;
    const identityLookup = new Promise<{ userId?: string; businessId?: string } | null>((resolve) => {
      releaseIdentity = resolve;
    });
    toolkit.ensureIdentity.mockReturnValue(identityLookup);
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() => expect(toolkit.ensureIdentity).toHaveBeenCalledOnce());
    await svc.cancelLogin(OAUTH_PROVIDER);
    releaseIdentity({ userId: 'u_1', businessId: 'biz_1' });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('cancelled');
    const finished = track2.mock.calls.filter(([event]) => event === 'oauth_login_finished');
    expect(finished.map(([, payload]) => (payload as { status: string }).status)).toEqual([
      'cancelled',
    ]);
    expect(setIdentity).not.toHaveBeenCalled();
  });

  it('reports oauth_login_finished error_type for membership revocation and omits it on cancel', async () => {
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;
    const svc = createService();

    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.reject(new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED'));
    });
    await svc.startLogin(OAUTH_PROVIDER);
    await vi.waitFor(() =>
      expect(track2).toHaveBeenCalledWith('oauth_login_finished', {
        provider: OAUTH_PROVIDER,
        status: 'denied',
        duration_ms: expect.any(Number),
        already_logged_in: false,
        error_type: 'REASON_BUSINESS_MEMBER_REMOVED',
      }),
    );

    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => {});
    });
    await svc.startLogin(OAUTH_PROVIDER);
    await svc.cancelLogin(OAUTH_PROVIDER);
    expect(track2).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: OAUTH_PROVIDER,
      status: 'cancelled',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });
  });

  it('tracks and flushes logout before local credentials are removed', async () => {
    toolkit.getCachedAccessToken.mockResolvedValue('cached-token');
    const telemetry = ix.get(ITelemetryService);
    const track2 = telemetry.track2 as unknown as Mock;
    const telemetryFlush = telemetry.flush as unknown as Mock;
    telemetryFlush.mockImplementation(async () => {
      expect(toolkit.logout).not.toHaveBeenCalled();
    });
    const svc = createService();

    await svc.logout(OAUTH_PROVIDER);

    expect(track2).toHaveBeenCalledWith('logout', {
      provider: OAUTH_PROVIDER,
      trigger: 'user',
    });
    expect(telemetryFlush).toHaveBeenCalledOnce();
    expect(toolkit.logout).toHaveBeenCalledOnce();
  });

  it('keeps business identity on logout until credentials are removed', async () => {
    const telemetry = ix.get(ITelemetryService);
    const setIdentity = telemetry.setIdentity as unknown as Mock<(identity: { businessId?: string } | null) => void>;
    const telemetryFlush = telemetry.flush as unknown as Mock;
    toolkit.getCachedAccessToken.mockResolvedValue('cached-token');
    toolkit.getCachedIdentity.mockResolvedValue({ userId: 'u_1', businessId: 'biz_1' });
    const svc = createService();
    await svc.resolveIdentity?.(OAUTH_PROVIDER);
    setIdentity.mockClear();

    const steps: string[] = [];
    setIdentity.mockImplementation((identity) => {
      steps.push(`identity:${identity?.businessId ?? 'null'}`);
    });
    telemetryFlush.mockImplementation(() => {
      steps.push('flush');
      expect(setIdentity).not.toHaveBeenCalled();
      return Promise.resolve();
    });

    await svc.logout(OAUTH_PROVIDER);

    expect(steps).toEqual(['flush', 'identity:null']);
    expect(telemetryFlush.mock.invocationCallOrder[0]).toBeLessThan(
      toolkit.logout.mock.invocationCallOrder[0]!,
    );
    expect(toolkit.logout.mock.invocationCallOrder[0]).toBeLessThan(
      setIdentity.mock.invocationCallOrder[0]!,
    );
  });

  it('marks revocation-triggered logout and skips logout telemetry when no token is cached', async () => {
    const telemetry = ix.get(ITelemetryService);
    const track2 = telemetry.track2 as unknown as Mock;
    const telemetryFlush = telemetry.flush as unknown as Mock;
    const svc = createService();

    toolkit.getCachedAccessToken.mockResolvedValue('cached-token');
    await svc.logout(OAUTH_PROVIDER, { reason: 'revoked' });
    expect(track2).toHaveBeenCalledWith('logout', {
      provider: OAUTH_PROVIDER,
      trigger: 'revoked',
    });

    track2.mockClear();
    telemetryFlush.mockClear();
    toolkit.getCachedAccessToken.mockResolvedValue(undefined);
    await svc.logout(OAUTH_PROVIDER);
    expect(track2).not.toHaveBeenCalledWith('logout', expect.anything());
    expect(telemetryFlush).not.toHaveBeenCalled();
    expect(toolkit.logout).toHaveBeenCalledTimes(2);
  });

  it('reports oauth_workspace_switch_finished outcomes with the target business id', async () => {
    stubManagedModelsFetch();
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;
    const svc = createService();

    await svc.switchManagedWorkspace({ kind: 'business', business_id: 'biz_1' }, OAUTH_PROVIDER);
    expect(track2).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: OAUTH_PROVIDER,
      target_type: 'business',
      business_id: 'biz_1',
      outcome: 'ok',
      duration_ms: expect.any(Number),
    });

    await svc.switchManagedWorkspace({ kind: 'personal' }, OAUTH_PROVIDER);
    expect(track2).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: OAUTH_PROVIDER,
      target_type: 'personal',
      business_id: '',
      outcome: 'ok',
      duration_ms: expect.any(Number),
    });

    toolkit.switchWorkspace.mockRejectedValue(
      new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
      }),
    );
    await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_disabled' },
      OAUTH_PROVIDER,
    );
    expect(track2).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: OAUTH_PROVIDER,
      target_type: 'business',
      business_id: 'biz_disabled',
      outcome: 'error',
      duration_ms: expect.any(Number),
      error_type: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    });
  });

  describe('account data for workspace and quota pickers', () => {
    const runtimeAuth = { oauthRef: EXAMPLE_COM_SCOPED_REF, baseUrl: 'https://api.example.com' };
    const card = { id: 'card_1', cardName: 'Weekly reset', status: 'available', expiredAt: '2026-08-01T00:00:00Z' };
    const usedCard = { ...card, id: 'card_0', status: 'used', usedAt: '2026-07-01T00:00:00Z' };
    const cardWire = {
      id: 'card_1',
      card_name: 'Weekly reset',
      status: 'available',
      expired_at: '2026-08-01T00:00:00Z',
    };
    const usedCardWire = { ...cardWire, id: 'card_0', status: 'used', used_at: '2026-07-01T00:00:00Z' };

    it('lists personal and business workspaces, with the nickname only where the account has one', async () => {
      const personal = {
        kind: 'personal',
        key: 'personal',
        name: 'Personal workspace',
        current: true,
        disabled: false,
        switchable: false,
        roles: ['owner'],
      } as const;
      const business = {
        kind: 'business',
        key: 'biz_1',
        businessId: 'biz_1',
        name: 'Acme',
        status: 'NORMAL',
        current: false,
        disabled: false,
        switchable: true,
        nickname: 'Ada',
        roles: ['member', 'admin'],
      } as const;
      toolkit.listWorkspaces.mockResolvedValue({
        kind: 'ok',
        workspaces: [
          personal,
          business,
          { ...business, key: 'biz_2', businessId: 'biz_2', nickname: undefined, disabled: true, switchable: false },
        ],
      });

      const { businessId: _, ...businessWire } = business;
      await expect(createService().listManagedWorkspaces()).resolves.toStrictEqual({
        kind: 'ok',
        workspaces: [
          personal,
          { ...businessWire, business_id: 'biz_1' },
          {
            kind: 'business',
            key: 'biz_2',
            business_id: 'biz_2',
            name: 'Acme',
            status: 'NORMAL',
            current: false,
            disabled: true,
            switchable: false,
            roles: ['member', 'admin'],
          },
        ],
      });
      expect(toolkit.listWorkspaces).toHaveBeenCalledExactlyOnceWith(OAUTH_PROVIDER, runtimeAuth);
    });

    it('lists quota reset cards page by page in the language of the user', async () => {
      const svc = createService();
      toolkit.listQuotaResetCards
        .mockResolvedValueOnce({ kind: 'ok', page: { availableCards: [card], historyCards: [usedCard], nextPageToken: 'p2' } })
        .mockResolvedValueOnce({ kind: 'ok', page: { availableCards: [], historyCards: [usedCard] } });

      await expect(svc.listQuotaResetCards({ language: 'zh-CN', pageSize: 1 })).resolves.toStrictEqual({
        kind: 'ok',
        available_cards: [cardWire],
        history_cards: [usedCardWire],
        next_page_token: 'p2',
      });
      await expect(svc.listQuotaResetCards({ pageToken: 'p2' })).resolves.toStrictEqual({
        kind: 'ok',
        available_cards: [],
        history_cards: [usedCardWire],
      });
      expect(toolkit.listQuotaResetCards.mock.calls).toEqual([
        [OAUTH_PROVIDER, { ...runtimeAuth, language: 'zh-CN', pageSize: 1, pageToken: undefined }],
        [OAUTH_PROVIDER, { ...runtimeAuth, language: undefined, pageSize: undefined, pageToken: 'p2' }],
      ]);
    });

    it('checks and uses the chosen quota reset card', async () => {
      const svc = createService();
      toolkit.getQuotaResetCardEligibility.mockResolvedValue({
        kind: 'ok',
        eligibility: { usable: false, reason: 'no_quota_used', isLegacyPlan: true, resetCode5h: true, resetCode7d: false },
      });
      toolkit.useQuotaResetCard.mockResolvedValue({ kind: 'ok', result: { card: usedCard, quotaRefreshed: true } });

      await expect(svc.getQuotaResetCardEligibility('card_1', { language: 'en-US' })).resolves.toStrictEqual({
        kind: 'ok',
        usable: false,
        reason: 'no_quota_used',
        is_legacy_plan: true,
        reset_code_5h: true,
        reset_code_7d: false,
      });
      expect(toolkit.useQuotaResetCard).not.toHaveBeenCalled();
      await expect(svc.useQuotaResetCard('card_0', { language: 'en-US' })).resolves.toStrictEqual({
        kind: 'ok',
        card: usedCardWire,
        quota_refreshed: true,
      });
      const options = { ...runtimeAuth, language: 'en-US' };
      expect(toolkit.getQuotaResetCardEligibility).toHaveBeenCalledExactlyOnceWith('card_1', OAUTH_PROVIDER, options);
      expect(toolkit.useQuotaResetCard).toHaveBeenCalledExactlyOnceWith('card_0', OAUTH_PROVIDER, options);
    });

    it.each([
      { action: 'workspaces', call: (svc: IOAuthService) => svc.listManagedWorkspaces(), source: 'listWorkspaces' },
      { action: 'cards', call: (svc: IOAuthService) => svc.listQuotaResetCards(), source: 'listQuotaResetCards' },
      {
        action: 'eligibility',
        call: (svc: IOAuthService) => svc.getQuotaResetCardEligibility('card_1'),
        source: 'getQuotaResetCardEligibility',
      },
      { action: 'use', call: (svc: IOAuthService) => svc.useQuotaResetCard('card_1'), source: 'useQuotaResetCard' },
    ] as const)('passes on why the account refused $action', async ({ call, source }) => {
      const svc = createService();
      toolkit[source]
        .mockResolvedValueOnce({ kind: 'error', message: 'Too many requests', status: 429, errorCode: 'rate_limited' })
        .mockResolvedValueOnce({ kind: 'error', message: 'fetch failed' });

      await expect(call(svc)).resolves.toStrictEqual({
        kind: 'error',
        message: 'Too many requests',
        status: 429,
        error_code: 'rate_limited',
      });
      await expect(call(svc)).resolves.toStrictEqual({ kind: 'error', message: 'fetch failed' });
    });
  });

  it('answers a workspace switch with 401 when the account was signed out meanwhile', async () => {
    toolkit.getCachedAccessToken.mockResolvedValue(undefined);
    const telemetry = ix.get(ITelemetryService);
    const svc = createService();
    const identityChanged = vi.fn();
    svc.onDidChangeIdentity(identityChanged);

    await expect(svc.switchManagedWorkspace({ kind: 'business', business_id: 'biz_1' })).resolves.toEqual({
      kind: 'error',
      status: 401,
      message: 'Not logged in to Kimi Code.',
    });

    expect(telemetry.setIdentity).toHaveBeenCalledExactlyOnceWith(null);
    expect(telemetry.track2).toHaveBeenCalledExactlyOnceWith(
      'oauth_workspace_switch_finished',
      expect.objectContaining({ outcome: 'error', error_type: 'not_logged_in', business_id: 'biz_1' }),
    );
    expect(identityChanged).not.toHaveBeenCalled();
    expect(providerSet).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('switches the workspace and reports both an account warning and a settings file it could not write', async () => {
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'personal' },
      warning: 'The new session could not be saved to the keychain.',
    });
    providerSet.mockRejectedValue(new Error('config.toml is read-only'));
    const svc = createService();
    const identityChanged = vi.fn();
    svc.onDidChangeIdentity(identityChanged);

    await expect(svc.switchManagedWorkspace({ kind: 'personal' })).resolves.toEqual({
      kind: 'ok',
      provider: OAUTH_PROVIDER,
      target: { kind: 'personal' },
      warning:
        'The new session could not be saved to the keychain. Failed to refresh model catalog: config.toml is read-only',
    });
    expect(identityChanged).toHaveBeenCalledExactlyOnceWith({ provider: OAUTH_PROVIDER, kind: 'authenticated' });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: [OAUTH_PROVIDER], failed: [] },
      }),
    ]);
  });

  it('returns a partial account identity at once and completes it in the background unless asked to wait', async () => {
    const partial = { userId: 'user_1' };
    const complete = { userId: 'user_1', workspaceType: 'business', businessId: 'biz_1' };
    toolkit.getCachedIdentity.mockResolvedValue(partial);
    let finish = (_identity: unknown): void => {};
    toolkit.ensureIdentity.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const setIdentity = ix.get(ITelemetryService).setIdentity as unknown as Mock;
    const svc = createService();

    await expect(svc.resolveIdentity()).resolves.toBe(partial);
    expect(setIdentity).not.toHaveBeenCalled();
    finish(complete);
    await vi.waitFor(() => expect(setIdentity).toHaveBeenCalledExactlyOnceWith(complete));

    toolkit.ensureIdentity.mockResolvedValueOnce(complete);
    await expect(svc.resolveIdentity(OAUTH_PROVIDER, true)).resolves.toBe(complete);
    toolkit.ensureIdentity.mockRejectedValueOnce(new Error('offline'));
    await expect(svc.resolveIdentity(OAUTH_PROVIDER, true)).resolves.toBe(partial);
    expect(setIdentity).toHaveBeenCalledTimes(1);
  });

  it('keeps the model aliases a user wrote for the managed provider when the catalog is refreshed', async () => {
    serveAccount({ managedModels: managedModels.slice(1) });
    const mine: ModelRecord = { ...managedK25Alias, displayName: 'My long context', maxContextSize: 100_000 };
    models = { 'kimi-code/kimi-k2': managedK2Alias, mine, other: { provider: NON_OAUTH_PROVIDER, model: 'gpt-4.1', maxContextSize: 1 } };
    defaultModel = 'mine';
    thinking = { enabled: false };
    const svc = createService();

    await expect(svc.refreshOAuthProviderModels()).resolves.toMatchObject({
      changed: [{ provider_id: OAUTH_PROVIDER, added: 2, removed: 1 }],
      failed: [],
    });

    expect(Object.keys(models).toSorted()).toEqual(['kimi-code/kimi-k2.5', 'kimi-code/kimi-k3', 'mine', 'other']);
    expect(models['mine']).toEqual(mine);
    expect(defaultModel).toBe('mine');
    expect(thinking).toMatchObject({ enabled: false });
  });

  it('moves to the first available model when the default model left the catalog', async () => {
    serveAccount({ managedModels: managedModels.slice(1) });
    models = { 'kimi-code/kimi-k2': managedK2Alias };
    defaultModel = 'kimi-code/kimi-k2';

    await createService().refreshOAuthProviderModels();

    expect(defaultModel).toBe('kimi-code/kimi-k2.5');
    expect(Object.keys(models).toSorted()).toEqual(['kimi-code/kimi-k2.5', 'kimi-code/kimi-k3']);
  });

  it('reports a config file it cannot read and refreshes again once the file is repaired', async () => {
    const reload = ix.get(IConfigService).reload as unknown as Mock;
    reload.mockRejectedValueOnce(new Error('config.toml: invalid value'));
    stubManagedModelsFetch();
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;
    const svc = createService();

    await expect(svc.refreshOAuthProviderModels()).rejects.toThrow('config.toml: invalid value');
    expect(track2).toHaveBeenCalledExactlyOnceWith('oauth_models_refresh_finished', {
      changed_count: 0,
      unchanged_count: 0,
      failed_count: 1,
    });
    expect(configReplace).not.toHaveBeenCalled();

    await expect(svc.refreshOAuthProviderModels()).resolves.toMatchObject({
      changed: [{ provider_id: OAUTH_PROVIDER }],
    });
    expect(Object.keys(models)).toEqual(['kimi-code/kimi-k2']);
  });

  it.each([
    {
      label: 'the account offers no models right now',
      arrange: () => {
        serveAccount({ managedModels: [] });
        return () => Promise.resolve();
      },
    },
    {
      label: 'the user signs out meanwhile',
      arrange: () => {
        const { gate } = stubGatedManagedModelsFetch([k2]);
        return async () => {
          await gate.reached();
          providers = { [NON_OAUTH_PROVIDER]: providers[NON_OAUTH_PROVIDER]! };
          gate.release();
        };
      },
    },
  ])('leaves the configured models alone when $label', async ({ arrange }) => {
    const during = arrange();
    models = { 'kimi-code/kimi-k2': managedK2Alias };
    defaultModel = 'kimi-code/kimi-k2';
    const pending = createService().refreshOAuthProviderModels();
    await during();

    await expect(pending).resolves.toEqual({ changed: [], unchanged: [], failed: [] });
    expect(configReplace).not.toHaveBeenCalled();
    expect(models).toEqual({ 'kimi-code/kimi-k2': managedK2Alias });
  });

  it('reports a provider without a sign-in as a failed refresh', async () => {
    toolkit.tokenProvider.mockReturnValue(undefined);

    await expect(createService().refreshOAuthProviderModels()).resolves.toEqual({
      changed: [],
      unchanged: [],
      failed: [{ provider: OAUTH_PROVIDER, reason: 'OAuth token provider is not configured.' }],
    });
  });

  it('has nothing to cancel without a pending login, and forgets a finished login after five minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => {});
    });
    const svc = createService();

    await expect(svc.cancelLogin()).resolves.toEqual({ cancelled: false, status: 'cancelled' });
    await svc.startLogin();
    await expect(svc.cancelLogin()).resolves.toEqual({ cancelled: true, status: 'cancelled' });
    await expect(svc.cancelLogin()).resolves.toEqual({ cancelled: false, status: 'cancelled' });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1);
    expect(svc.getFlow()?.status).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(1);
    expect(svc.getFlow()).toBeUndefined();
  });

  it('signs in a self-named provider with its own credential slot and no region address', async () => {
    const ownRef = { storage: 'file', key: 'oauth/team' } as const;
    providers = { team: { type: 'kimi', baseUrl: 'https://team.example.com', oauth: ownRef } };
    toolkit.login.mockResolvedValue({ providerName: 'team', ok: true });

    await expect(createService().startLogin('team')).resolves.toMatchObject({ provider: 'team', status: 'authenticated' });

    expect(toolkit.login).toHaveBeenCalledExactlyOnceWith(
      'team',
      expect.objectContaining({ oauthRef: ownRef, baseUrl: undefined, oauthHost: undefined }),
    );
    expect(providers['team']).toEqual({ type: 'kimi', baseUrl: 'https://team.example.com', apiKey: '', oauth: ownRef });
  });

  it('does not report an unreadable credential store as signed out', async () => {
    toolkit.getCachedAccessToken.mockRejectedValue(new Error('credentials file is not readable'));

    await expect(createService().status(OAUTH_PROVIDER)).rejects.toThrow('credentials file is not readable');
  });
});

describe('WebSearchProviderService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let defaultProvider: string | undefined;
  let models: Record<string, ModelRecord>;
  let defaultModel: string | undefined;
  let servicesConfig: ServicesConfig | undefined;
  let resolveTokenProvider: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    defaultProvider = undefined;
    models = {};
    defaultModel = undefined;
    servicesConfig = undefined;
    resolveTokenProvider = vi
      .fn()
      .mockReturnValue({ getAccessToken: async () => 'access-token' });
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderCatalogService, {
          getProviderConfig: ((name: string) => providers[name]) as IProviderCatalogService['getProviderConfig'],
          getDefaultProviderId: (() => defaultProvider) as IProviderCatalogService['getDefaultProviderId'],
          getModelRecord: ((id: string) => models[id]) as IProviderCatalogService['getModelRecord'],
          getDefaultModelId: (() => defaultModel) as IProviderCatalogService['getDefaultModelId'],
          getProviderRegistry: (() => undefined) as IProviderCatalogService['getProviderRegistry'],
        });
        reg.definePartialInstance(IOAuthService, {
          resolveTokenProvider:
            resolveTokenProvider as unknown as IOAuthService['resolveTokenProvider'],
        });
        const hostHeaders = {
          'User-Agent': 'kimi-code-cli/test',
          'X-Msh-Device-Id': 'device-test',
        };
        reg.defineInstance(
          IAgentIdentity,
          stubAgentIdentity({ hostRequestHeaders: hostHeaders }),
        );
        reg.definePartialInstance(IBootstrapService, {
          args: { requestHeaders: hostHeaders },
        });
        reg.definePartialInstance(IConfigService, {
          get: ((domain: string) =>
            domain === SERVICES_SECTION ? servicesConfig : undefined) as IConfigService['get'],
        });
        reg.define(IWebSearchProviderService, WebSearchProviderService);
      },
    });
  });
  afterEach(() => {
    disposables.dispose();
  });

  function createService(): IWebSearchProviderService {
    return ix.get(IWebSearchProviderService);
  }

  it('returns undefined when the managed provider is not configured', () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    expect(createService().getWebSearchProvider()).toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('returns undefined when the managed provider is not an OAuth kimi provider', () => {
    providers = { [OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    expect(createService().getWebSearchProvider()).toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('returns undefined when the oauth service yields no token provider', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    resolveTokenProvider.mockReturnValue(undefined);
    expect(createService().getWebSearchProvider()).toBeUndefined();
  });

  it('builds a search provider from the managed provider oauth ref', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    expect(createService().getWebSearchProvider()).not.toBeUndefined();
    expect(resolveTokenProvider).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('searches against /search with the OAuth access token, host identity headers, and custom headers', async () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1/',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
        customHeaders: { 'X-Custom': 'yes' },
      },
    };
    const { fetchMock } = serveAccount({ searchResults: [{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }] });

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    const results = await provider!.search('hello');

    expect(results).toEqual([
      { title: 'Title', url: 'https://example.com', snippet: 'Snippet' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/search');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer access-token');
    expect(headers['User-Agent']).toBe('kimi-code-cli/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
    expect(headers['X-Custom']).toBe('yes');
    expect(JSON.parse(init.body as string)).toEqual({
      text_query: 'hello',
      search_mode: 'links',
    });
  });

  it('builds a search provider from the services.moonshot_search api_key config', async () => {
    servicesConfig = {
      moonshotSearch: {
        baseUrl: 'https://search.example.com/search',
        apiKey: 'search-key',
        customHeaders: { 'X-Custom': 'yes' },
      },
    };
    const { fetchMock } = serveAccount({ searchResults: [{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }] });

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
    const results = await provider!.search('hello');

    expect(results).toEqual([
      { title: 'Title', url: 'https://example.com', snippet: 'Snippet' },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://search.example.com/search');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer search-key');
    expect(headers['User-Agent']).toBe('kimi-code-cli/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
    expect(headers['X-Custom']).toBe('yes');
  });

  it('prefers the services.moonshot_search config over the managed oauth provider', async () => {
    servicesConfig = {
      moonshotSearch: { baseUrl: 'https://config.example.com/search', apiKey: 'config-key' },
    };
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://managed.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    const { fetchMock } = serveAccount({ searchResults: [] });

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    await provider!.search('hello');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://config.example.com/search');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer config-key');
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('builds a search provider from the services.moonshot_search oauth ref', async () => {
    servicesConfig = {
      moonshotSearch: {
        baseUrl: 'https://search.example.com/search',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    const { fetchMock } = serveAccount({ searchResults: [] });

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    expect(resolveTokenProvider).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
    await provider!.search('hello');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer access-token');
  });

  it('returns undefined when services.moonshot_search has no baseUrl and no managed oauth', () => {
    servicesConfig = { moonshotSearch: { apiKey: 'search-key' } };
    expect(createService().getWebSearchProvider()).toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('answers presence without touching a not-yet-frozen identity', () => {
    const notFrozen: IAgentIdentity = {
      _serviceBrand: undefined,
      resolved: () => new Promise(() => undefined),
      current: () => {
        throw new Error('identity read before freeze');
      },
    };
    servicesConfig = {
      moonshotSearch: { baseUrl: 'https://search.example.com/search', apiKey: 'k' },
    };
    const svc = new WebSearchProviderService(
      {
        getProviderConfig: ((name: string) => providers[name]) as IProviderCatalogService['getProviderConfig'],
        getModelRecord: ((id: string) => models[id]) as IProviderCatalogService['getModelRecord'],
        getDefaultModelId: (() => defaultModel) as IProviderCatalogService['getDefaultModelId'],
        getProviderRegistry: (() => undefined) as IProviderCatalogService['getProviderRegistry'],
      } as unknown as IProviderCatalogService,
      {
        resolveTokenProvider:
          resolveTokenProvider as unknown as IOAuthService['resolveTokenProvider'],
      } as IOAuthService,
      { args: { requestHeaders: {} } } as unknown as IBootstrapService,
      {
        get: ((domain: string) =>
          domain === SERVICES_SECTION ? servicesConfig : undefined) as IConfigService['get'],
      } as IConfigService,
      notFrozen,
    );

    expect(svc.hasWebSearchProvider()).toBe(true);
    expect(() => svc.getWebSearchProvider()).toThrow(/before freeze/);

    servicesConfig = undefined;
    providers = {};
    expect(svc.hasWebSearchProvider()).toBe(false);

    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    expect(svc.hasWebSearchProvider()).toBe(true);
  });

  it('prefers active model provider searchUrl over OAuth moonshot_search while honoring explicit non-OAuth overrides', async () => {
    providers = {
      'registry-kimi': {
        type: 'kimi',
        baseUrl: 'https://registry.example.test/v1',
        apiKey: 'YOUR_API_KEY',
        searchUrl: 'https://registry.example.test/v1/search',
        customHeaders: { 'X-Registry': '1' },
      },
      'registry-plain': {
        type: 'openai_responses',
        baseUrl: 'https://registry.example.test/v1',
        apiKey: 'YOUR_API_KEY',
      },
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://managed.example.test/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    models = {
      'registry-kimi/k3': { provider: 'registry-kimi', model: 'k3', maxContextSize: 131072 },
      'registry-plain/gpt': { provider: 'registry-plain', model: 'gpt', maxContextSize: 131072 },
    };
    servicesConfig = {
      moonshotSearch: {
        baseUrl: 'https://managed.example.test/v1/search',
        apiKey: '',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };

    const { fetchMock } = serveAccount({ searchResults: [] });

    const svc = createService();
    expect(svc.hasWebSearchProvider('registry-kimi/k3')).toBe(true);
    await svc.getWebSearchProvider('registry-kimi/k3')!.search('q1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://registry.example.test/v1/search');
    expect(
      ((fetchMock.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>)[
        'Authorization'
      ],
    ).toBe('Bearer YOUR_API_KEY');
    expect(
      ((fetchMock.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>)[
        'X-Registry'
      ],
    ).toBe('1');

    await svc.getWebSearchProvider('registry-plain/gpt')!.search('q2');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://managed.example.test/v1/search');

    servicesConfig = {
      moonshotSearch: {
        baseUrl: 'https://override.example.test/search',
        apiKey: 'override-key',
      },
    };
    await svc.getWebSearchProvider('registry-kimi/k3')!.search('q3');
    expect(fetchMock.mock.calls[2]?.[0]).toBe('https://override.example.test/search');
  });

  it('honors defaultProvider fallback and providerId precedence over provider', async () => {
    defaultModel = 'default-k3';
    defaultProvider = 'fallback-provider';
    providers = {
      'fallback-provider': {
        type: 'kimi',
        baseUrl: 'https://fallback.example.test/v1',
        apiKey: 'YOUR_API_KEY',
        searchUrl: 'https://fallback.example.test/v1/search',
      },
      'primary-provider': {
        type: 'kimi',
        baseUrl: 'https://primary.example.test/v1',
        apiKey: 'YOUR_API_KEY',
        searchUrl: 'https://primary.example.test/v1/search',
      },
    };
    models = {
      'default-k3': { model: 'k3', maxContextSize: 131072 },
      'dual-k3': {
        providerId: 'primary-provider',
        provider: 'fallback-provider',
        model: 'k3',
        maxContextSize: 131072,
      },
    };

    const { fetchMock } = serveAccount({ searchResults: [] });

    const svc = createService();
    expect(svc.hasWebSearchProvider()).toBe(true);
    await svc.getWebSearchProvider()!.search('q1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://fallback.example.test/v1/search');

    await svc.getWebSearchProvider('dual-k3')!.search('q2');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://primary.example.test/v1/search');
  });
});

describe('services config section', () => {
  it('registers the services section and validates its schema', () => {
    const registry = new ConfigRegistry();

    expect(registry.getSection(SERVICES_SECTION)).toBeDefined();
    expect(
      registry.validate(SERVICES_SECTION, {
        moonshotSearch: { baseUrl: 'https://api.example.com/search', apiKey: 'search-key' },
        moonshotFetch: { baseUrl: 'https://api.example.com/fetch' },
        customService: { baseUrl: 'https://service.example.com', retries: 3 },
      }),
    ).toEqual({
      moonshotSearch: { baseUrl: 'https://api.example.com/search', apiKey: 'search-key' },
      moonshotFetch: { baseUrl: 'https://api.example.com/fetch' },
      customService: { baseUrl: 'https://service.example.com', retries: 3 },
    });
    expect(() =>
      registry.validate(SERVICES_SECTION, { moonshotSearch: { baseUrl: 42 } }),
    ).toThrow();
  });

  it('maps services from TOML snake_case to camelCase', () => {
    expect(
      servicesFromToml({
        moonshot_search: {
          base_url: 'https://api.example.com/search',
          api_key: 'search-key',
          custom_headers: { 'X-Search': '1' },
          oauth: { storage: 'file', key: 'oauth/kimi-code', oauth_host: 'https://auth.example.com' },
        },
        moonshot_fetch: { base_url: 'https://api.example.com/fetch', api_key: 'fetch-key' },
      }),
    ).toEqual({
      moonshotSearch: {
        baseUrl: 'https://api.example.com/search',
        apiKey: 'search-key',
        customHeaders: { 'X-Search': '1' },
        oauth: { storage: 'file', key: 'oauth/kimi-code', oauthHost: 'https://auth.example.com' },
      },
      moonshotFetch: { baseUrl: 'https://api.example.com/fetch', apiKey: 'fetch-key' },
    });
  });

  it('maps services back to TOML snake_case, preserving unknown entries', () => {
    expect(
      servicesToToml(
        {
          moonshotSearch: {
            baseUrl: 'https://api.example.com/search',
            apiKey: 'search-key',
            customHeaders: { 'X-Search': '1' },
            oauth: {
              storage: 'file',
              key: 'oauth/kimi-code',
              oauthHost: 'https://auth.example.com',
            },
          },
        },
        { custom_service: { base_url: 'https://service.example.com' } },
      ),
    ).toEqual({
      moonshot_search: {
        base_url: 'https://api.example.com/search',
        api_key: 'search-key',
        custom_headers: { 'X-Search': '1' },
        oauth: { storage: 'file', key: 'oauth/kimi-code', oauth_host: 'https://auth.example.com' },
      },
      custom_service: { base_url: 'https://service.example.com' },
    });
  });

  it('preserves unknown services when managed services are removed', () => {
    const rawServices = {
      moonshot_search: {
        base_url: 'https://api.example.com/search',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      moonshot_fetch: {
        base_url: 'https://api.example.com/fetch',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      custom_service: {
        base_url: 'https://service.example.com',
        retries: 3,
      },
    };
    const services = ServicesConfigSchema.parse(servicesFromToml(rawServices));
    const config = { providers: {}, services };

    clearManagedKimiCodeConfig(config);

    expect(servicesToToml(config.services, rawServices)).toEqual({
      custom_service: {
        base_url: 'https://service.example.com',
        retries: 3,
      },
    });
  });
});

describe('AuthSummaryService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let models: Record<string, ModelRecord>;
  let defaultModel: string | undefined;
  let defaultProvider: string | undefined;
  let oauthStatus: ReturnType<typeof vi.fn>;
  let getCachedAccessToken: ReturnType<typeof vi.fn>;
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    defaultProvider = undefined;
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' },
    };
    models = {
      kimi: {
        provider: OAUTH_PROVIDER,
        model: 'kimi-k2',
        protocol: 'openai',
        maxContextSize: 128000,
      },
      openai: {
        provider: NON_OAUTH_PROVIDER,
        model: 'gpt-4.1',
        protocol: 'openai',
        maxContextSize: 128000,
      },
    };
    defaultModel = 'kimi';
    oauthStatus = vi.fn();
    getCachedAccessToken = vi.fn().mockResolvedValue(undefined);
    reload = vi.fn().mockResolvedValue(undefined);
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderCatalogService, {
          getProviderConfig: ((name: string) => providers[name]) as IProviderCatalogService['getProviderConfig'],
          listProviderConfigs: (() => providers) as IProviderCatalogService['listProviderConfigs'],
          getDefaultProviderId: (() => defaultProvider) as IProviderCatalogService['getDefaultProviderId'],
          getModelRecord: ((id: string) => models[id]) as IProviderCatalogService['getModelRecord'],
          listModelRecords: (() => models) as IProviderCatalogService['listModelRecords'],
          getDefaultModelId: (() => defaultModel) as IProviderCatalogService['getDefaultModelId'],
          getProviderRegistry: (() => undefined) as IProviderCatalogService['getProviderRegistry'],
        });
        reg.definePartialInstance(IConfigService, {
          get: ((domain: string) => {
            if (domain === MODELS_SECTION) return models;
            if (domain === 'defaultModel') return defaultModel;
            return undefined;
          }) as IConfigService['get'],
          reload: reload as unknown as IConfigService['reload'],
          onDidChangeConfiguration: (() => ({ dispose: () => { } })) as IConfigService['onDidChangeConfiguration'],
          onDidSectionChange: (() => ({ dispose: () => { } })) as IConfigService['onDidSectionChange'],
        });
        reg.definePartialInstance(IOAuthService, {
          status: oauthStatus as unknown as IOAuthService['status'],
          getCachedAccessToken: getCachedAccessToken as unknown as IOAuthService['getCachedAccessToken'],
        });
        reg.definePartialInstance(ILogService, {
          info: vi.fn(),
          warn: vi.fn(),
          debug: vi.fn(),
          error: vi.fn(),
        });
        reg.definePartialInstance(ITelemetryService, { track2: vi.fn() });
        reg.define(IAuthSummaryService, AuthSummaryService);
      },
    });
  });
  afterEach(() => disposables.dispose());

  function createSummary(): IAuthSummaryService {
    return ix.get(IAuthSummaryService);
  }

  it('summarize reports status only for providers configured with oauth', async () => {
    oauthStatus.mockResolvedValue({ loggedIn: true, provider: OAUTH_PROVIDER });
    const result = await createSummary().summarize();
    expect(result).toEqual([{ loggedIn: true, provider: OAUTH_PROVIDER }]);
    expect(oauthStatus).toHaveBeenCalledWith(OAUTH_PROVIDER);
    expect(oauthStatus).not.toHaveBeenCalledWith(NON_OAUTH_PROVIDER);
  });

  it('summarize skips providers whose status throws', async () => {
    const OTHER_OAUTH = 'kimi-code-anthropic';
    providers[OTHER_OAUTH] = {
      type: 'kimi',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    };
    oauthStatus.mockImplementation((name: string) => {
      if (name === OTHER_OAUTH) throw new Error('No OAuth manager configured');
      return { loggedIn: true, provider: name };
    });
    const result = await createSummary().summarize();
    expect(result).toEqual([{ loggedIn: true, provider: OAUTH_PROVIDER }]);
    expect(oauthStatus).toHaveBeenCalledWith(OAUTH_PROVIDER);
    expect(oauthStatus).toHaveBeenCalledWith(OTHER_OAUTH);
  });

  it('ensureReady throws provisioning_required when provider-backed config has no providers', async () => {
    providers = {};
    await expect(createSummary().ensureReady()).rejects.toMatchObject({
      code: 'auth.provisioning_required',
      details: undefined,
    });
    expect(oauthStatus).not.toHaveBeenCalled();
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady throws model_not_resolved when the default model alias is missing', async () => {
    defaultModel = 'missing';

    await expect(createSummary().ensureReady()).rejects.toMatchObject({
      code: 'auth.model_not_resolved',
      details: { model_id: 'missing' },
    });
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady throws model_not_resolved when the model provider is missing', async () => {
    delete providers[OAUTH_PROVIDER];

    await expect(createSummary().ensureReady()).rejects.toMatchObject({
      code: 'auth.model_not_resolved',
      details: { model_id: 'kimi', provider_id: OAUTH_PROVIDER },
    });
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady throws token_missing when an oauth provider has no cached token', async () => {
    await expect(createSummary().ensureReady()).rejects.toMatchObject({
      code: 'auth.token_missing',
      details: { provider_id: OAUTH_PROVIDER },
    });
    expect(getCachedAccessToken).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('ensureReady propagates cached token read failures', async () => {
    getCachedAccessToken.mockRejectedValue(new Error('token store unreadable'));

    await expect(createSummary().ensureReady()).rejects.toThrow('token store unreadable');
    expect(getCachedAccessToken).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('ensureReady emits auth_ensure_ready_failed with reason unexpected for non-auth-classified failures', async () => {
    getCachedAccessToken.mockRejectedValue(new Error('token store unreadable'));
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;

    await expect(createSummary().ensureReady()).rejects.toThrow('token store unreadable');
    expect(track2).toHaveBeenCalledWith('auth_ensure_ready_failed', {
      reason: 'unexpected',
      has_model_override: false,
    });
  });

  it('ensureReady accepts provider api keys and ambient AWS credentials', async () => {
    providers['bedrock-main'] = { type: 'bedrock', env: { AWS_REGION: 'us-east-1' } };
    models['bedrock'] = {
      provider: 'bedrock-main',
      model: 'global.moonshotai.kimi-k3.1',
      maxContextSize: 128000,
    };
    await expect(createSummary().ensureReady('openai')).resolves.toBeUndefined();
    await expect(createSummary().ensureReady('bedrock')).resolves.toBeUndefined();
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady accepts Vertex AI ADC without an API key', async () => {
    providers['vertex-main'] = {
      type: 'vertexai',
      env: { GOOGLE_CLOUD_PROJECT: 'test-project', GOOGLE_CLOUD_LOCATION: 'global' },
    };
    models['vertex'] = {
      provider: 'vertex-main',
      model: 'gemini-test',
      protocol: 'google-genai',
      maxContextSize: 128000,
    };

    await expect(createSummary().ensureReady('vertex')).resolves.toBeUndefined();
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady resolves a providerless model through the configured defaultProvider', async () => {
    models = {
      flat: { model: 'gpt-4.1', protocol: 'openai', maxContextSize: 128000 },
    };
    defaultModel = 'flat';
    defaultProvider = NON_OAUTH_PROVIDER;

    await expect(createSummary().ensureReady()).resolves.toBeUndefined();
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });

  it('ensureReady accepts cached oauth tokens', async () => {
    getCachedAccessToken.mockResolvedValue('access-token');
    await expect(createSummary().ensureReady('kimi')).resolves.toBeUndefined();
    expect(getCachedAccessToken).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('ensureReady follows the environment variable a provider reads its key from', async () => {
    providers['env-key'] = { type: 'openai', baseUrl: 'https://llm.example.com', apiKeyEnv: 'TEAM_LLM_KEY' };
    models['env'] = { provider: 'env-key', model: 'gpt-4.1', maxContextSize: 128000 };
    vi.stubEnv('TEAM_LLM_KEY', '  ');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const track2 = ix.get(ITelemetryService).track2 as unknown as Mock;

    await expect(createSummary().ensureReady('env')).rejects.toMatchObject({
      name: 'AuthCredentialEnvMissingError',
      code: 'config.invalid',
      message: expect.stringMatching(/env-key.*TEAM_LLM_KEY/s),
      details: { provider_id: 'env-key' },
    });
    expect(track2).toHaveBeenCalledExactlyOnceWith('auth_ensure_ready_failed', {
      reason: 'token_missing',
      has_model_override: true,
    });

    vi.stubEnv('TEAM_LLM_KEY', 'sk-team');
    await expect(createSummary().ensureReady('env')).resolves.toBeUndefined();
    expect(track2).toHaveBeenCalledTimes(1);
  });

  it('ensureReady accepts api_key_command without running it', async () => {
    providers['cmd-key'] = {
      type: 'openai',
      baseUrl: 'https://llm.example.com',
      apiKeyCommand: 'exit 7',
    };
    models['cmd'] = { provider: 'cmd-key', model: 'gpt-4.1', maxContextSize: 128000 };
    await expect(createSummary().ensureReady('cmd')).resolves.toBeUndefined();
  });

  it('ensureReady names the provider that has no credential at all', async () => {
    providers['bare'] = { type: 'openai', baseUrl: 'https://llm.example.com' };
    models['bare'] = { provider: 'bare', model: 'gpt-4.1', maxContextSize: 128000 };

    await expect(createSummary().ensureReady('bare')).rejects.toMatchObject({
      code: 'auth.token_missing',
      details: { provider_id: 'bare' },
    });
    expect(getCachedAccessToken).not.toHaveBeenCalled();
  });
});

describe('AuthLegacyService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let models: Record<string, ModelRecord>;
  let defaultModel: string | undefined;
  let oauthStatus: ReturnType<typeof vi.fn>;
  let configReady: Promise<void>;
  let configReload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    models = {};
    defaultModel = undefined;
    oauthStatus = vi.fn();
    configReady = Promise.resolve();
    configReload = vi.fn().mockResolvedValue(undefined);
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IConfigService, {
          ready: configReady,
          getAll: (() => ({
            providers,
            models,
            defaultModel,
          })) as IConfigService['getAll'],
          reload: configReload as unknown as IConfigService['reload'],
        });
        reg.definePartialInstance(IOAuthService, {
          status: oauthStatus as unknown as IOAuthService['status'],
        });
        reg.define(IAuthLegacyService, AuthLegacyService);
      },
    });
  });
  afterEach(() => disposables.dispose());

  function createService(): IAuthLegacyService {
    return ix.get(IAuthLegacyService);
  }

  it('returns an empty snapshot when no providers are configured', async () => {
    await expect(createService().get()).resolves.toEqual({
      models_ready: false,
      providers_count: 0,
      managed_provider: null,
    });
    expect(oauthStatus).not.toHaveBeenCalled();
  });

  it('counts every configured provider, not only oauth ones', async () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } },
      [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' },
    };
    oauthStatus.mockResolvedValue({ loggedIn: false });
    const summary = await createService().get();
    expect(summary.providers_count).toBe(2);
  });

  it('reports models_ready when the default model resolves to a configured provider', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    models = { k2: { provider: NON_OAUTH_PROVIDER, model: 'kimi-k2', maxContextSize: 128000 } };
    defaultModel = 'k2';
    const summary = await createService().get();
    expect(summary.models_ready).toBe(true);
    expect(summary.managed_provider).toBeNull();
  });

  it('is not models_ready when a provider exists but no default model is set', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    models = { k2: { provider: NON_OAUTH_PROVIDER, model: 'kimi-k2' } };
    const summary = await createService().get();
    expect(summary.providers_count).toBe(1);
    expect(summary.models_ready).toBe(false);
    expect(summary.managed_provider).toBeNull();
  });

  it('is not models_ready when the default model dangles', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    models = { k2: { provider: NON_OAUTH_PROVIDER, model: 'kimi-k2' } };
    defaultModel = 'gone';
    const summary = await createService().get();
    expect(summary.models_ready).toBe(false);
  });

  it('is not models_ready when the default model points at a missing provider', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    models = { k2: { provider: 'ghost', model: 'kimi-k2' } };
    defaultModel = 'k2';
    const summary = await createService().get();
    expect(summary.models_ready).toBe(false);
  });

  it('reports models_ready for a providerless flat default model', async () => {
    models = {
      flat: {
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt',
        protocol: 'openai',
        maxContextSize: 128000,
        apiKey: 'sk-x',
      },
    };
    defaultModel = 'flat';
    const summary = await createService().get();
    expect(summary.models_ready).toBe(true);
  });

  it('surfaces managed_provider.unauthenticated when configured without a cached token', async () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } },
    };
    oauthStatus.mockResolvedValue({ loggedIn: false });
    const summary = await createService().get();
    expect(summary.managed_provider).toEqual({
      name: OAUTH_PROVIDER,
      status: 'unauthenticated',
    });
    expect(summary.models_ready).toBe(false);
  });

  it('surfaces managed_provider.authenticated when a cached token exists', async () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } },
    };
    models = { k2: { provider: OAUTH_PROVIDER, model: 'kimi-k2', maxContextSize: 128000 } };
    defaultModel = 'k2';
    oauthStatus.mockResolvedValue({ loggedIn: true, provider: OAUTH_PROVIDER });
    const summary = await createService().get();
    expect(summary.managed_provider).toEqual({
      name: OAUTH_PROVIDER,
      status: 'authenticated',
    });
    expect(summary.models_ready).toBe(true);
  });

  it('reports a rejected managed login as revoked', async () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } },
    };
    oauthStatus.mockResolvedValue({ loggedIn: false, revoked: true });
    await expect(createService().get()).resolves.toMatchObject({
      managed_provider: { name: OAUTH_PROVIDER, status: 'revoked' },
    });
  });

  it('treats a throwing oauth status as unauthenticated', async () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } },
    };
    oauthStatus.mockRejectedValue(new Error('token storage unavailable'));
    await expect(createService().get()).resolves.toMatchObject({
      managed_provider: { name: OAUTH_PROVIDER, status: 'unauthenticated' },
    });
  });

  it('waits for config readiness before reading the snapshot', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const svc = new AuthLegacyService(
      {
        ready: gate,
        getAll: () => ({ providers, models, defaultModel }),
      } as unknown as IConfigService,
      { status: oauthStatus } as unknown as IOAuthService,
    );
    const pending = svc.get();
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    models = { k2: { provider: NON_OAUTH_PROVIDER, model: 'kimi-k2', maxContextSize: 128000 } };
    defaultModel = 'k2';
    release();
    await expect(pending).resolves.toMatchObject({ models_ready: true });
  });

  it('re-reads the snapshot on every call without forcing a reload', async () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    const svc = createService();
    await expect(svc.get()).resolves.toMatchObject({ models_ready: false });
    models = { k2: { provider: NON_OAUTH_PROVIDER, model: 'kimi-k2', maxContextSize: 128000 } };
    defaultModel = 'k2';
    await expect(svc.get()).resolves.toMatchObject({ models_ready: true });
    expect(configReload).not.toHaveBeenCalled();
  });

  it('preserves providerErrorCode when ModelOAuthTokenAdapter encounters BusinessMembershipRevokedError during refresh', async () => {
    const adapter = new ModelOAuthTokenAdapter({
      getCachedAccessToken: vi.fn(),
      resolveTokenProvider: vi.fn(() => ({
        getAccessToken: vi
          .fn()
          .mockRejectedValue(
            new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED'),
          ),
      })),
    } as unknown as IOAuthService);

    const caught = await adapter
      .getAccessToken('managed:kimi-code', { storage: 'file', key: 'oauth/kimi-code' })
      .catch((error: unknown) => error);

    expect(toErrorPayload(caught)).toMatchObject({
      code: 'provider.auth_error',
      message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
      retryable: false,
      details: {
        statusCode: 401,
        providerErrorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      },
    });
  });

  it('reports a rejected stored token from ModelOAuthTokenAdapter as a non-retryable auth error', async () => {
    const rejected = new OAuthUnauthorizedError(
      'Stored token for "kimi-code" was rejected; re-login required.',
      { reason: 'revoked' },
    );
    const adapter = new ModelOAuthTokenAdapter({
      getCachedAccessToken: vi.fn(),
      resolveTokenProvider: vi.fn(() => ({
        getAccessToken: vi.fn().mockRejectedValue(rejected),
      })),
    } as unknown as IOAuthService);

    const caught = await adapter
      .getAccessToken('managed:kimi-code', { storage: 'file', key: 'oauth/kimi-code' })
      .catch((error: unknown) => error);

    expect(caught).toMatchObject({ statusCode: 401, retryable: false, cause: rejected });
    expect(toErrorPayload(caught)).toMatchObject({
      code: 'provider.auth_error',
      message: 'Stored token for "kimi-code" was rejected; re-login required.',
      retryable: false,
      details: { statusCode: 401 },
    });
  });
});
