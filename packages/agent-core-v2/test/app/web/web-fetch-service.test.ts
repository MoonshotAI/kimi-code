import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import {
  buildAgentIdentitySnapshot,
  IAgentIdentity,
  type AgentIdentitySnapshot,
} from '#/app/agentIdentity/agentIdentity';
import { IOAuthService } from '#/app/auth/auth';
import { SERVICES_SECTION, type ServicesConfig } from '#/app/auth/configSection';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { LocalFetchURLProvider } from '#/app/web/providers/local-fetch-url';
import { MoonshotFetchURLProvider } from '#/app/web/providers/moonshot-fetch-url';
import { IWebFetchService, type UrlFetcher } from '#/app/web/web';
import { WebFetchService } from '#/app/web/webService';
import { IProviderService, type ProviderConfig } from '#/llm-adapter/provider/provider';
import { setGlobal, restoreGlobals } from '#test/helpers/stubs';

const OAUTH_PROVIDER = 'managed:kimi-code';
const NON_OAUTH_PROVIDER = 'openai-main';
const HOST_HEADERS = {
  'User-Agent': 'kimi-code-cli/test',
  'X-Msh-Device-Id': 'device-test',
};

describe('WebFetchService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let providers: Record<string, ProviderConfig>;
  let servicesConfig: ServicesConfig | undefined;
  let identitySlug: string | undefined;
  let resolveTokenProvider: ReturnType<typeof mock>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    servicesConfig = undefined;
    identitySlug = undefined;
    resolveTokenProvider = mock().mockReturnValue({ getAccessToken: async () => 'access-token' });
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderService, {
          get: ((name: string) => providers[name]) as IProviderService['get'],
        });
        reg.definePartialInstance(IOAuthService, {
          resolveTokenProvider:
            resolveTokenProvider as unknown as IOAuthService['resolveTokenProvider'],
        });
        const snapshot = (): AgentIdentitySnapshot =>
          buildAgentIdentitySnapshot({ slug: identitySlug, hostRequestHeaders: HOST_HEADERS });
        reg.defineInstance(IAgentIdentity, {
          _serviceBrand: undefined,
          resolved: () => Promise.resolve(snapshot()),
          current: snapshot,
        });
        reg.definePartialInstance(IBootstrapService, {
          args: { requestHeaders: HOST_HEADERS },
        });
        reg.definePartialInstance(IConfigService, {
          get: ((domain: string) =>
            domain === SERVICES_SECTION ? servicesConfig : undefined) as IConfigService['get'],
        });
        reg.defineInstance(ITelemetryService, noopTelemetryService);
        reg.define(IWebFetchService, WebFetchService);
      },
    });
  });

  afterEach(() => {
    disposables.dispose();
    restoreGlobals();
  });

  function fetcher(): ReturnType<IWebFetchService['getUrlFetcher']> {
    return ix.get(IWebFetchService).getUrlFetcher();
  }

  it('yields the local fetcher when the managed provider is not configured', () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  function hostServiceWith(fetcher: UrlFetcher): typeof WebFetchService {
    return class HostWebFetchService extends WebFetchService {
      protected override createLocalFetcher(): UrlFetcher {
        return fetcher;
      }
    };
  }

  const localOverrideCase = {
    servicesConfig: undefined as ServicesConfig | undefined,
    providers: {} as Record<string, ProviderConfig>,
    remoteCalls: 0,
    isLocal: true,
  };
  const servicesConfigOverrideCase = {
    servicesConfig: {
      moonshotFetch: { baseUrl: 'https://fetch.example.com/fetch', apiKey: 'fetch-key' },
    } as ServicesConfig,
    providers: {} as Record<string, ProviderConfig>,
    remoteCalls: 1,
    isLocal: false,
  };
  const managedOauthOverrideCase = {
    servicesConfig: undefined as ServicesConfig | undefined,
    providers: {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    } as Record<string, ProviderConfig>,
    remoteCalls: 1,
    isLocal: false,
  };

  async function expectOverriddenLocalFetcher(testCase: typeof localOverrideCase): Promise<void> {
    const localFetch = mock<UrlFetcher['fetch']>().mockResolvedValue({
      content: 'local',
      kind: 'passthrough',
    });
    const localFetcher: UrlFetcher = { fetch: localFetch };
    servicesConfig = testCase.servicesConfig;
    providers = { ...testCase.providers };
    const remoteFetch = mock<typeof fetch>().mockResolvedValue(
      new Response('unavailable', { status: 503 }),
    );
    setGlobal('fetch', remoteFetch);
    const service = ix.createInstance(hostServiceWith(localFetcher));
    const options = { toolCallId: 'fetch-call', signal: new AbortController().signal };

    const result = await service.getUrlFetcher().fetch('https://example.com/page', options);

    expect(result).toEqual({ content: 'local', kind: 'passthrough' });
    expect(localFetch).toHaveBeenCalledTimes(1);
    expect(localFetch).toHaveBeenCalledWith('https://example.com/page', options);
    expect(remoteFetch).toHaveBeenCalledTimes(testCase.remoteCalls);
    expect(service.getUrlFetcher() === localFetcher).toBe(testCase.isLocal);
  }

  it('uses the overridden local fetcher for local requests', async () => {
    await expectOverriddenLocalFetcher(localOverrideCase);
  });

  it('uses the overridden local fetcher for services config requests', async () => {
    await expectOverriddenLocalFetcher(servicesConfigOverrideCase);
  });

  it('uses the overridden local fetcher for managed oauth requests', async () => {
    await expectOverriddenLocalFetcher(managedOauthOverrideCase);
  });

  it('yields the local fetcher when the managed provider is not an OAuth kimi provider', () => {
    providers = { [OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' } };
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('yields the local fetcher when the oauth service yields no token provider', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    resolveTokenProvider.mockReturnValue(undefined);
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
  });

  it('builds a Moonshot fetcher from the managed provider oauth ref', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    expect(fetcher()).toBeInstanceOf(MoonshotFetchURLProvider);
    expect(resolveTokenProvider).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('builds a Moonshot fetcher from the managed provider oauth ref without a trailing slash on baseUrl', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    const moonshot = fetcher() as MoonshotFetchURLProvider;
    expect(moonshot).toBeInstanceOf(MoonshotFetchURLProvider);
  });

  it('falls back to local when the managed provider has no oauth config even with type kimi', () => {
    providers = {
      [OAUTH_PROVIDER]: { type: 'kimi', apiKey: 'sk-test' },
    };
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
  });

  it('falls back to local when no providers exist at all', () => {
    providers = {};
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
  });

  it('returns the same local instance on every call when OAuth is unavailable', () => {
    providers = {};
    const first = fetcher();
    const second = fetcher();
    expect(first).toBe(second);
  });

  it('creates a new Moonshot instance on each call when OAuth is configured', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    const first = fetcher();
    const second = fetcher();
    expect(first).not.toBe(second);
  });

  it('propagates the error when the token provider throws', () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    resolveTokenProvider.mockImplementation(() => {
      throw new Error('OAuth resolution failure');
    });
    expect(() => fetcher()).toThrow('OAuth resolution failure');
  });

  it('fetches against /fetch with the OAuth access token, host identity headers, and custom headers', async () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1/',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
        customHeaders: { 'X-Custom': 'yes' },
      },
    };
    const fetchMock = mock().mockResolvedValue(new Response('page body', { status: 200 }));
    setGlobal('fetch', fetchMock);

    const result = await fetcher().fetch('https://example.com/page');

    expect(result).toEqual({ content: 'page body', kind: 'extracted' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/fetch');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer access-token');
    expect(headers['User-Agent']).toBe('kimi-code-cli/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
    expect(headers['X-Custom']).toBe('yes');
  });

  it('builds a Moonshot fetcher from the services.moonshot_fetch api_key config', async () => {
    servicesConfig = {
      moonshotFetch: {
        baseUrl: 'https://fetch.example.com/fetch',
        apiKey: 'fetch-key',
        customHeaders: { 'X-Config': '1' },
      },
    };
    const fetchMock = mock().mockResolvedValue(new Response('page body', { status: 200 }));
    setGlobal('fetch', fetchMock);

    expect(fetcher()).toBeInstanceOf(MoonshotFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
    const result = await fetcher().fetch('https://example.com/page');

    expect(result).toEqual({ content: 'page body', kind: 'extracted' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://fetch.example.com/fetch');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer fetch-key');
    expect(headers['User-Agent']).toBe('kimi-code-cli/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
    expect(headers['X-Config']).toBe('1');
  });

  it('sends the configured identity to a services-config endpoint', async () => {
    identitySlug = 'acme';
    servicesConfig = {
      moonshotFetch: { baseUrl: 'https://fetch.example.com/fetch', apiKey: 'fetch-key' },
    };
    const fetchMock = mock().mockResolvedValue(new Response('page body', { status: 200 }));
    setGlobal('fetch', fetchMock);

    await fetcher().fetch('https://example.com/page');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('acme/test');
  });

  it('sends the configured identity on the managed oauth endpoint too', async () => {
    identitySlug = 'acme';
    providers[OAUTH_PROVIDER] = {
      type: 'kimi',
      baseUrl: 'https://api.example.com/v1',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    };
    const fetchMock = mock().mockResolvedValue(new Response('page body', { status: 200 }));
    setGlobal('fetch', fetchMock);

    await fetcher().fetch('https://example.com/page');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('acme/test');
    expect(headers['X-Msh-Device-Id']).toBe('device-test');
  });

  it('prefers the services.moonshot_fetch config over the managed oauth provider', () => {
    servicesConfig = {
      moonshotFetch: { baseUrl: 'https://config.example.com/fetch', apiKey: 'config-key' },
    };
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://managed.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    expect(fetcher()).toBeInstanceOf(MoonshotFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it('builds a Moonshot fetcher from the services.moonshot_fetch oauth ref', () => {
    servicesConfig = {
      moonshotFetch: {
        baseUrl: 'https://fetch.example.com/fetch',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
    };
    expect(fetcher()).toBeInstanceOf(MoonshotFetchURLProvider);
    expect(resolveTokenProvider).toHaveBeenCalledWith(OAUTH_PROVIDER, {
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('yields the local fetcher when services.moonshot_fetch has no baseUrl and no managed oauth', () => {
    servicesConfig = { moonshotFetch: { apiKey: 'fetch-key' } };
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });
});
