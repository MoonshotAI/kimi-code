import { afterEach, beforeEach, describe, expect, it, jest, type Mock } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  OAuthWorkspaceSwitchError,
  clearManagedKimiCodeConfig,
  resolveKimiCodeOAuthKey,
  resolveKimiCodeRuntimeAuth,
} from '@moonshot-ai/kimi-code-oauth';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import {
  buildAgentIdentitySnapshot,
  IAgentIdentity,
  type AgentIdentitySnapshot,
} from '#/app/agentIdentity/agentIdentity';
import { IAuthSummaryService, IOAuthService, IOAuthToolkit } from '#/app/auth/auth';
import { AuthSummaryService, OAuthService } from '#/app/auth/authService';
import {
  SERVICES_SECTION,
  servicesFromToml,
  servicesToToml,
  ServicesConfigSchema,
  type ServicesConfig,
} from '#/app/auth/configSection';
import { IWebSearchProviderService } from '#/app/auth/webSearch/webSearch';
import { WebSearchProviderService } from '#/app/auth/webSearch/webSearchService';
import { IAuthLegacyService } from '#/app/authLegacy/authLegacy';
import { AuthLegacyService } from '#/app/authLegacy/authLegacyService';
import { ModelOAuthTokenAdapter } from '#/app/kosongConfig/oauthTokenAdapter';
import { toErrorPayload } from '#/_base/errors/serialize';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import { MODELS_SECTION } from '#/app/kosongConfig/configSection';
import { IRegionService } from '#/app/region/region';
import { RegionService } from '#/app/region/regionService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IModelService, type ModelRecord } from '#/llm-adapter/model/model';
import {
  IProviderService,
  type ProviderConfig,
  type ProvidersChangedEvent,
} from '#/llm-adapter/provider/provider';
import { setEnv, restoreEnvs, setGlobal, restoreGlobals } from '#test/helpers/stubs';
import { waitForAssertion, waitUntil } from '#test/helpers/waitFor';
import { registerBootstrapServices } from '../bootstrap/stubs';
import { registerTelemetryServices } from '../telemetry/stubs';

type AnyMock = Mock<(...args: any[]) => any>;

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
  readonly logout: ReturnType<typeof jest.fn>;
  readonly switchWorkspace: ReturnType<typeof jest.fn>;
  readonly getCachedAccessToken: ReturnType<typeof jest.fn>;
  readonly tokenProvider: ReturnType<typeof jest.fn>;
  readonly getManagedUsage: ReturnType<typeof jest.fn>;
  readonly getManagedUserInfo: ReturnType<typeof jest.fn>;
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
  let providerSet: ReturnType<
    typeof jest.fn<(name: string, config: ProviderConfig) => Promise<void>>
  >;
  let configSet: ReturnType<typeof jest.fn>;
  let configReplace: ReturnType<typeof jest.fn<(domain: string, value: unknown) => Promise<void>>>;
  let configReplaceSections: ReturnType<
    typeof jest.fn<(sections: Record<string, unknown>) => Promise<void>>
  >;
  let replaceSectionsError: Error | undefined;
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
    providerSet = jest.fn(async (name: string, config: ProviderConfig) => {
      providers = { ...providers, [name]: config };
    });
    models = {};
    services = undefined;
    defaultModel = undefined;
    thinking = undefined;
    configSet = jest.fn(async (domain: string, value: unknown) => {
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
    configReplace = jest.fn(async (domain: string, value: unknown) => {
      applyConfigSection(domain, value);
    });
    replaceSectionsError = undefined;
    configReplaceSections = jest.fn(async (sections: Record<string, unknown>) => {
      if (replaceSectionsError !== undefined) throw replaceSectionsError;
      for (const [domain, value] of Object.entries(sections)) {
        applyConfigSection(domain, value);
      }
    });
    events = [];
    toolkit = {
      login: jest.fn<(...args: any[]) => any>(),
      logout: jest.fn().mockResolvedValue({ providerName: OAUTH_PROVIDER, ok: true }),
      switchWorkspace: jest.fn().mockResolvedValue({
        providerName: OAUTH_PROVIDER,
        ok: true,
        target: { kind: 'personal' },
      }),
      getCachedAccessToken: jest.fn().mockResolvedValue(undefined),
      tokenProvider: jest.fn().mockReturnValue({ getAccessToken: async () => 'access-token' }),
      getManagedUsage: jest.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
      getManagedUserInfo: jest.fn().mockResolvedValue({ kind: 'error', message: 'not configured' }),
    };
    ix = createServices(disposables, {
      base: [registerBootstrapServices, registerTelemetryServices],
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderService, {
          ready: Promise.resolve(),
          get: ((name: string) => providers[name]) as IProviderService['get'],
          list: (() => providers) as IProviderService['list'],
          set: providerSet as unknown as IProviderService['set'],
          onDidChangeProviders:
            providerChangedEmitter.event as IProviderService['onDidChangeProviders'],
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
          replaceSections:
            configReplaceSections as unknown as IConfigService['replaceSections'],
          reload: jest.fn().mockResolvedValue(undefined) as unknown as IConfigService['reload'],
          onDidChangeConfiguration: (() => ({
            dispose: () => {},
          })) as IConfigService['onDidChangeConfiguration'],
          onDidSectionChange: (() => ({
            dispose: () => {},
          })) as IConfigService['onDidSectionChange'],
        });
        reg.definePartialInstance(ILogService, {
          info: jest.fn(),
          warn: jest.fn(),
          debug: jest.fn(),
          error: jest.fn(),
        });
        reg.definePartialInstance(IEventService, {
          publish: (event: Event2) => events.push(event),
          subscribe: () => ({ dispose: () => {} }),
        });
        reg.defineInstance(IOAuthToolkit, toolkit as unknown as IOAuthToolkit);
        reg.definePartialInstance(ITelemetryService, {
          track2: jest.fn(),
          flush: jest.fn().mockResolvedValue(undefined),
        });
        reg.define(IRegionService, RegionService);
        reg.define(IOAuthService, OAuthService);
      },
    });
  });
  afterEach(() => {
    disposables.dispose();
    restoreGlobals();
    restoreEnvs();
  });

  function createService(): IOAuthService {
    return ix.get(IOAuthService);
  }

  function configBacking(): Record<string, unknown> {
    return { providers, models, services, defaultModel, thinking };
  }

  function applyConfigSection(domain: string, value: unknown): void {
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
  }

  function stubManagedModelsFetch(): ReturnType<typeof jest.fn> {
    const fetchMock = jest.fn().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'kimi-k2',
                limit: { context: 131072 },
                reasoning: { type: 'both' },
                display_name: 'Kimi K2',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    setGlobal('fetch', fetchMock);
    return fetchMock;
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

  function stubGatedManagedModelsFetch(): {
    fetchMock: ReturnType<typeof jest.fn>;
    releaseFetch: () => void;
  } {
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchMock = jest.fn().mockImplementation(async () => {
      await gate;
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'kimi-k2',
              limit: { context: 131072 },
              reasoning: { type: 'both' },
              display_name: 'Kimi K2',
            },
            {
              id: 'kimi-k2.5',
              limit: { context: 262144 },
              reasoning: { type: 'both' },
              display_name: 'Kimi K2.5',
            },
            {
              id: 'kimi-k3',
              limit: { context: 1048576 },
              reasoning: { type: 'both' },
              display_name: 'Kimi K3',
            },
          ],
        }),
        { status: 200 },
      );
    });
    setGlobal('fetch', fetchMock);
    return { fetchMock, releaseFetch };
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

    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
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
    providers[OAUTH_PROVIDER] = {
      type: 'kimi',
      baseUrl: 'https://api.example.com',
      displayName: 'Work Kimi',
    };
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
    setEnv('KIMI_CODE_BASE_URL', 'https://env-api.example.com/coding/v1');
    setEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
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
    setEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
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
    setEnv('KIMI_CODE_REGION_MARKER', 'off');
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
      setEnv('KIMI_CODE_OAUTH_HOST', '');
      providers[OAUTH_PROVIDER] = { type: 'kimi' };
      expect(await createService().getRegionAsync()).toBe('global');

      setEnv('KIMI_CODE_REGION_MARKER', 'off');
      const offRegions = new RegionService(ix.get(IProviderService), ix.get(IBootstrapService));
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
      setEnv('KIMI_CODE_HOME', envHome);
      setEnv('KIMI_CODE_OAUTH_HOST', '');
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
      setEnv('KIMI_CODE_OAUTH_HOST', '');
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
    setEnv('KIMI_CODE_BASE_URL', 'https://env-api.example.com/coding/v1');
    setEnv('KIMI_CODE_OAUTH_HOST', 'https://env-auth.example.com');
    stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);
    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));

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
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'kimi-code/kimi-k2' }),
    );
  });

  it('startLogin returns authenticated when model refresh fails on the already-authenticated fast path', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('network disabled in test'));
    setGlobal('fetch', fetchMock);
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
    expect(configReplaceSections).not.toHaveBeenCalled();
  });

  it('keeps a device-code login authenticated when model fetch is unavailable after authorization', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('network disabled in test'));
    setGlobal('fetch', fetchMock);
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    await expect(svc.startLogin(OAUTH_PROVIDER)).resolves.toMatchObject({
      provider: OAUTH_PROVIDER,
      status: 'pending',
    });
    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(configReplaceSections).not.toHaveBeenCalled();
  });

  it('refreshes managed models and sets the default model after a device-code login succeeds', async () => {
    const fetchMock = stubManagedModelsFetch();
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    const svc = createService();

    await svc.startLogin(OAUTH_PROVIDER);
    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(providerSet).toHaveBeenCalledWith(
      OAUTH_PROVIDER,
      expect.objectContaining({
        type: 'kimi',
        oauth: EXAMPLE_COM_SCOPED_REF,
      }),
    );
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({
        models: expect.objectContaining({
          'kimi-code/kimi-k2': expect.objectContaining({ model: 'kimi-k2' }),
        }),
        defaultModel: 'kimi-code/kimi-k2',
      }),
    );
  });

  it('keeps an in-flight OAuth flow alive when unrelated providers change', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => {});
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
      return new Promise(() => {});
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
      return new Promise(() => {});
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

    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('cancelled'));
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

    await waitForAssertion(() => {
      expect(providerSet).toHaveBeenCalled();
    });
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('pending');

    resolveProvision();
    await waitForAssertion(() => {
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

    await waitForAssertion(() => expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated'));
  });

  it('cancelLogin aborts a pending flow and marks it cancelled', async () => {
    let capturedSignal: AbortSignal | undefined;
    toolkit.login.mockImplementation((_provider, options) => {
      capturedSignal = options.signal;
      options.onDeviceCode(deviceAuth);
      return new Promise(() => {});
    });
    const svc = createService();
    await svc.startLogin(OAUTH_PROVIDER);

    const result = await svc.cancelLogin(OAUTH_PROVIDER);
    expect(result).toEqual({ cancelled: true, status: 'cancelled' });
    expect(capturedSignal?.aborted).toBe(true);
    expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('cancelled');
  });

  it('logout delegates to the toolkit and clears any pending flow', async () => {
    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return new Promise(() => {});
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
    const fetchMock = jest.fn().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'kimi-k2',
                limit: { context: 131072 },
                reasoning: { type: 'both' },
                display_name: 'Kimi K2',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    setGlobal('fetch', fetchMock);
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
    expect(configReplaceSections).toHaveBeenCalledTimes(1);
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.objectContaining({
          [OAUTH_PROVIDER]: expect.objectContaining({ type: 'kimi' }),
        }),
        models: expect.objectContaining({
          'kimi-code/kimi-k2': expect.objectContaining({ model: 'kimi-k2' }),
        }),
        defaultModel: 'kimi-code/kimi-k2',
        thinking: { enabled: true },
      }),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: 'event.model_catalog.changed',
        payload: result,
      }),
    ]);
  });

  it('leaves no half-written config when the atomic section write fails', async () => {
    stubManagedModelsFetch();
    const svc = createService();
    const providersBefore = providers;
    const modelsBefore = models;
    replaceSectionsError = new Error('disk full');

    const result = await svc.refreshOAuthProviderModels();

    expect(result.failed).toHaveLength(1);
    expect(result.changed).toEqual([]);
    expect(providers).toBe(providersBefore);
    expect(models).toBe(modelsBefore);
    expect(defaultModel).toBeUndefined();
    expect(configReplace).not.toHaveBeenCalled();
  });

  it('serializes concurrent refreshOAuthProviderModels runs so they never overlap', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = jest.fn().mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'kimi-k2',
              limit: { context: 131072 },
              reasoning: { type: 'both' },
              display_name: 'Kimi K2',
            },
          ],
        }),
        { status: 200 },
      );
    });
    setGlobal('fetch', fetchMock);
    const svc = createService();

    await Promise.all([svc.refreshOAuthProviderModels(), svc.refreshOAuthProviderModels()]);

    expect(maxInFlight).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts the refresh write when the managed provider was edited mid-fetch', async () => {
    let resolveFetch!: (value: unknown) => void;
    const fetchMock = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    setGlobal('fetch', fetchMock);
    const svc = createService();

    const pending = svc.refreshOAuthProviderModels();
    await waitForAssertion(() => expect(fetchMock).toHaveBeenCalled());
    providers = {
      ...providers,
      [OAUTH_PROVIDER]: {
        ...providers[OAUTH_PROVIDER]!,
        baseUrl: 'https://api.changed.example.com',
      },
    };
    resolveFetch(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'kimi-k2',
              limit: { context: 131072 },
              reasoning: { type: 'both' },
              display_name: 'Kimi K2',
            },
          ],
        }),
        { status: 200 },
      ),
    );

    await expect(pending).resolves.toEqual({ changed: [], unchanged: [], failed: [] });
    expect(configReplace).not.toHaveBeenCalled();
    expect(configReplaceSections).not.toHaveBeenCalled();
    expect(providers[OAUTH_PROVIDER]?.baseUrl).toBe('https://api.changed.example.com');
  });

  it('rewrites a lost default model on refresh even when the catalog is unchanged', async () => {
    stubManagedModelsFetch();
    const svc = createService();

    const first = await svc.refreshOAuthProviderModels();
    expect(first.changed).toHaveLength(1);
    expect(defaultModel).toBe('kimi-code/kimi-k2');

    configReplace.mockClear();
    configReplaceSections.mockClear();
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
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'kimi-code/kimi-k2' }),
    );
    expect<string | undefined>(defaultModel).toBe('kimi-code/kimi-k2');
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
    configReplaceSections.mockClear();
    events.length = 0;

    const second = await svc.refreshOAuthProviderModels();

    expect(second).toEqual({ changed: [], unchanged: [OAUTH_PROVIDER], failed: [] });
    expect(configReplace).not.toHaveBeenCalled();
    expect(configReplaceSections).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('keeps the default model the user selects while a refresh is in flight', async () => {
    const { fetchMock, releaseFetch } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await waitForAssertion(() => expect(fetchMock).toHaveBeenCalled());
    await configReplace('defaultModel', 'kimi-code/kimi-k2.5');
    releaseFetch();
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
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModel: 'kimi-code/kimi-k2.5' }),
    );
    expect(defaultModel).toBe('kimi-code/kimi-k2.5');
  });

  it('writes back the refreshed catalog and default when the user does not intervene mid-flight', async () => {
    const { fetchMock, releaseFetch } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await waitForAssertion(() => expect(fetchMock).toHaveBeenCalled());
    releaseFetch();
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
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({
        models: expect.objectContaining({
          'kimi-code/kimi-k3': expect.objectContaining({ model: 'kimi-k3' }),
        }),
        defaultModel: 'kimi-code/kimi-k2',
      }),
    );
    expect(defaultModel).toBe('kimi-code/kimi-k2');
  });

  it('keeps the thinking selection the user makes while a refresh is in flight', async () => {
    const { fetchMock, releaseFetch } = stubGatedManagedModelsFetch();
    models = {
      'kimi-code/kimi-k2': managedK2Alias,
      'kimi-code/kimi-k2.5': managedK25Alias,
    };
    defaultModel = 'kimi-code/kimi-k2';
    thinking = { enabled: true };
    const svc = createService();

    const refresh = svc.refreshOAuthProviderModels();
    await waitForAssertion(() => expect(fetchMock).toHaveBeenCalled());
    await configReplace('thinking', { enabled: false });
    releaseFetch();
    const result = await refresh;

    expect(result.failed).toEqual([]);
    expect(result.changed).toHaveLength(1);
    expect(configReplaceSections).toHaveBeenCalledWith(
      expect.objectContaining({ thinking: { enabled: false } }),
    );
    expect(thinking).toEqual({ enabled: false });
  });

  it('distinguishes device-code sign-in from cached credential refresh in oauth_login_finished', async () => {
    stubManagedModelsFetch();
    const track2 = ix.get(ITelemetryService).track2 as unknown as AnyMock;
    const svc = createService();

    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.resolve({ providerName: OAUTH_PROVIDER, ok: true });
    });
    await svc.startLogin(OAUTH_PROVIDER);
    await waitForAssertion(() => {
      expect(svc.getFlow(OAUTH_PROVIDER)?.status).toBe('authenticated');
    });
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

  it('reports oauth_login_finished error_type for membership revocation and omits it on cancel', async () => {
    const track2 = ix.get(ITelemetryService).track2 as unknown as AnyMock;
    const svc = createService();

    toolkit.login.mockImplementation((_provider, options) => {
      options.onDeviceCode(deviceAuth);
      return Promise.reject(new Error('REASON_BUSINESS_MEMBER_REMOVED'));
    });
    await svc.startLogin(OAUTH_PROVIDER);
    await waitForAssertion(() => {
      expect(track2).toHaveBeenCalledWith('oauth_login_finished', {
        provider: OAUTH_PROVIDER,
        status: 'denied',
        duration_ms: expect.any(Number),
        already_logged_in: false,
        error_type: 'Error',
      });
    });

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
    const track2 = telemetry.track2 as unknown as AnyMock;
    const telemetryFlush = telemetry.flush as unknown as AnyMock;
    telemetryFlush.mockImplementation(() => {
      expect(toolkit.logout).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    const svc = createService();

    await svc.logout(OAUTH_PROVIDER);

    expect(track2).toHaveBeenCalledWith('logout', {
      provider: OAUTH_PROVIDER,
      trigger: 'user',
    });
    expect(telemetryFlush).toHaveBeenCalledTimes(1);
    expect(toolkit.logout).toHaveBeenCalledTimes(1);
  });

  it('marks revocation-triggered logout and skips logout telemetry when no token is cached', async () => {
    const telemetry = ix.get(ITelemetryService);
    const track2 = telemetry.track2 as unknown as AnyMock;
    const telemetryFlush = telemetry.flush as unknown as AnyMock;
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

  it('surfaces model catalog refresh failures as a warning in switchManagedWorkspace', async () => {
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });
    setGlobal(
      'fetch',
      jest.fn(() => Promise.resolve(new Response('upstream unavailable', { status: 503 }))),
    );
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

    const response = await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_1' },
      OAUTH_PROVIDER,
    );

    expect(response).toEqual({
      kind: 'ok',
      provider: OAUTH_PROVIDER,
      target: { kind: 'business', business_id: 'biz_1' },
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

  it('reports oauth_workspace_switch_finished for ok and error outcomes', async () => {
    stubManagedModelsFetch();
    const track2 = ix.get(ITelemetryService).track2 as unknown as AnyMock;
    toolkit.getCachedAccessToken.mockResolvedValue('switched-token');
    toolkit.switchWorkspace.mockResolvedValue({
      providerName: OAUTH_PROVIDER,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });
    const svc = createService();

    await svc.switchManagedWorkspace(
      { kind: 'business', business_id: 'biz_1' },
      OAUTH_PROVIDER,
    );

    expect(track2).toHaveBeenCalledWith('oauth_workspace_switch_finished', {
      provider: OAUTH_PROVIDER,
      target_type: 'business',
      business_id: 'biz_1',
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
    const failure = await svc
      .switchManagedWorkspace({ kind: 'business', business_id: 'biz_disabled' }, OAUTH_PROVIDER)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      kind: 'error',
      status: 403,
      error_code: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
      message: BUSINESS_WORKSPACE_DISABLED_MESSAGE,
    });
    expect(track2).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: OAUTH_PROVIDER,
      target_type: 'business',
      business_id: 'biz_disabled',
      outcome: 'error',
      duration_ms: expect.any(Number),
      error_type: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    });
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
  let identitySlug: string | undefined;
  let resolveTokenProvider: ReturnType<typeof jest.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    defaultProvider = undefined;
    models = {};
    defaultModel = undefined;
    servicesConfig = undefined;
    identitySlug = undefined;
    resolveTokenProvider = jest
      .fn()
      .mockReturnValue({ getAccessToken: async () => 'access-token' });
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderService, {
          get: ((name: string) => providers[name]) as IProviderService['get'],
          getDefaultProvider: (() => defaultProvider) as IProviderService['getDefaultProvider'],
        });
        reg.definePartialInstance(IModelService, {
          get: ((id: string) => models[id]) as IModelService['get'],
          getDefaultModel: (() => defaultModel) as IModelService['getDefaultModel'],
        });
        reg.definePartialInstance(IOAuthService, {
          resolveTokenProvider:
            resolveTokenProvider as unknown as IOAuthService['resolveTokenProvider'],
        });
        const hostHeaders = {
          'User-Agent': 'kimi-code-cli/test',
          'X-Msh-Device-Id': 'device-test',
        };
        const snapshot = (): AgentIdentitySnapshot =>
          buildAgentIdentitySnapshot({ slug: identitySlug, hostRequestHeaders: hostHeaders });
        reg.defineInstance(IAgentIdentity, {
          _serviceBrand: undefined,
          resolved: () => Promise.resolve(snapshot()),
          current: snapshot,
        });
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
    restoreGlobals();
  });

  function createService(): IWebSearchProviderService {
    return ix.get(IWebSearchProviderService);
  }

  it('falls back to the local keyless provider when the managed provider is not configured', () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    expect(createService().getWebSearchProvider()).not.toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('falls back to the local keyless provider when the managed provider is not an OAuth kimi provider', () => {
    providers = { [OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    expect(createService().getWebSearchProvider()).not.toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('falls back to the local keyless provider when the oauth service yields no token provider', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    resolveTokenProvider.mockReturnValue(undefined);
    expect(createService().getWebSearchProvider()).not.toBeUndefined();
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
    const fetchMock = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        search_results: [{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }],
      }),
    });
    setGlobal('fetch', fetchMock);

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    const results = await provider!.search('hello');

    expect(results).toEqual([{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }]);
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

  it('sends the configured identity on the managed oauth search endpoint too', async () => {
    identitySlug = 'acme';
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1/',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    const fetchMock = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        search_results: [{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }],
      }),
    });
    setGlobal('fetch', fetchMock);

    const provider = createService().getWebSearchProvider();
    await provider!.search('hello');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('acme/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
  });

  it('builds a search provider from the services.moonshot_search api_key config', async () => {
    servicesConfig = {
      moonshotSearch: {
        baseUrl: 'https://search.example.com/search',
        apiKey: 'search-key',
        customHeaders: { 'X-Custom': 'yes' },
      },
    };
    const fetchMock = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        search_results: [{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }],
      }),
    });
    setGlobal('fetch', fetchMock);

    const provider = createService().getWebSearchProvider();
    expect(provider).not.toBeUndefined();
    expect(resolveTokenProvider).not.toHaveBeenCalled();
    const results = await provider!.search('hello');

    expect(results).toEqual([{ title: 'Title', url: 'https://example.com', snippet: 'Snippet' }]);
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
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ search_results: [] }),
      text: async () => '<html><body>no results</body></html>',
    });
    setGlobal('fetch', fetchMock);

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
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ search_results: [] }),
      text: async () => '<html><body>no results</body></html>',
    });
    setGlobal('fetch', fetchMock);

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

  it('falls back to the local keyless provider when services.moonshot_search has no baseUrl and no managed oauth', () => {
    servicesConfig = { moonshotSearch: { apiKey: 'search-key' } };
    expect(createService().getWebSearchProvider()).not.toBeUndefined();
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
      { get: ((name: string) => providers[name]) as IProviderService['get'] } as IProviderService,
      {
        resolveTokenProvider:
          resolveTokenProvider as unknown as IOAuthService['resolveTokenProvider'],
      } as IOAuthService,
      {
        get: ((domain: string) =>
          domain === SERVICES_SECTION ? servicesConfig : undefined) as IConfigService['get'],
      } as IConfigService,
      notFrozen,
      {
        get: ((id: string) => models[id]) as IModelService['get'],
        getDefaultModel: (() => defaultModel) as IModelService['getDefaultModel'],
      } as IModelService,
    );

    expect(svc.hasWebSearchProvider()).toBe(true);
    expect(() => svc.getWebSearchProvider()).toThrow(/before freeze/);

    servicesConfig = undefined;
    providers = {};
    expect(svc.hasWebSearchProvider()).toBe(true);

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

    const fetchMock = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        search_results: [{ title: 'Doc', url: 'https://example.test/doc', snippet: 'Body' }],
      }),
    });
    setGlobal('fetch', fetchMock);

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

    const fetchMock = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        search_results: [{ title: 'Doc', url: 'https://example.test/doc', snippet: 'Body' }],
      }),
    });
    setGlobal('fetch', fetchMock);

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
          oauth: {
            storage: 'file',
            key: 'oauth/kimi-code',
            oauth_host: 'https://auth.example.com',
          },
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
  let oauthStatus: ReturnType<typeof jest.fn>;
  let getCachedAccessToken: ReturnType<typeof jest.fn>;
  let reload: ReturnType<typeof jest.fn>;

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
    oauthStatus = jest.fn();
    getCachedAccessToken = jest.fn().mockResolvedValue(undefined);
    reload = jest.fn().mockResolvedValue(undefined);
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderService, {
          get: ((name: string) => providers[name]) as IProviderService['get'],
          list: (() => providers) as IProviderService['list'],
          getDefaultProvider: (() => defaultProvider) as IProviderService['getDefaultProvider'],
        });
        reg.definePartialInstance(IModelService, {
          get: ((id: string) => models[id]) as IModelService['get'],
          list: (() => models) as IModelService['list'],
          getDefaultModel: (() => defaultModel) as IModelService['getDefaultModel'],
        });
        reg.definePartialInstance(IConfigService, {
          get: ((domain: string) => {
            if (domain === MODELS_SECTION) return models;
            if (domain === 'defaultModel') return defaultModel;
            return undefined;
          }) as IConfigService['get'],
          reload: reload as unknown as IConfigService['reload'],
          onDidChangeConfiguration: (() => ({
            dispose: () => {},
          })) as IConfigService['onDidChangeConfiguration'],
          onDidSectionChange: (() => ({
            dispose: () => {},
          })) as IConfigService['onDidSectionChange'],
        });
        reg.definePartialInstance(IOAuthService, {
          status: oauthStatus as unknown as IOAuthService['status'],
          getCachedAccessToken:
            getCachedAccessToken as unknown as IOAuthService['getCachedAccessToken'],
        });
        reg.definePartialInstance(ILogService, {
          info: jest.fn(),
          warn: jest.fn(),
          debug: jest.fn(),
          error: jest.fn(),
        });
        reg.definePartialInstance(ITelemetryService, { track2: jest.fn() });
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
    const track2 = ix.get(ITelemetryService).track2 as unknown as AnyMock;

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
});

describe('AuthLegacyService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let models: Record<string, ModelRecord>;
  let defaultModel: string | undefined;
  let oauthStatus: ReturnType<typeof jest.fn>;
  let configReady: Promise<void>;
  let configReload: ReturnType<typeof jest.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    models = {};
    defaultModel = undefined;
    oauthStatus = jest.fn();
    configReady = Promise.resolve();
    configReload = jest.fn().mockResolvedValue(undefined);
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
      getCachedAccessToken: jest.fn(),
      resolveTokenProvider: jest.fn(() => ({
        getAccessToken: jest
          .fn()
          .mockRejectedValue(new BusinessMembershipRevokedError('REASON_BUSINESS_MEMBER_REMOVED')),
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
});
