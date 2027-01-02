import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { IOAuthService } from '#/features/auth/auth';
import { SERVICES_SECTION, type ServicesConfig } from '#/features/web/config/configSection';
import {
  buildAgentIdentitySnapshot,
  IAgentIdentity,
  type AgentIdentitySnapshot,
} from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { type ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { LocalFetchURLProvider } from '#/features/web/app/providers/local-fetch-url';
import { MoonshotFetchURLProvider } from '#/features/web/app/providers/moonshot-fetch-url';
import { IWebFetchService, type UrlFetcher } from '#/features/web/app/web';
import { WebFetchService } from '#/features/web/app/webService';

import { stubAgentIdentity } from '../agentProfile/identity/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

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
  let resolveTokenProvider: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    providers = {};
    servicesConfig = undefined;
    identitySlug = undefined;
    resolveTokenProvider = vi
      .fn()
      .mockReturnValue({ getAccessToken: async () => 'access-token' });
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IProviderCatalogService, {
          getProviderConfig: ((name: string) => providers[name]) as IProviderCatalogService['getProviderConfig'],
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
  });

  function fetcher(): ReturnType<IWebFetchService['getUrlFetcher']> {
    return ix.get(IWebFetchService).getUrlFetcher();
  }

  it('yields the local fetcher when the managed provider is not configured', () => {
    providers = { [NON_OAUTH_PROVIDER]: { type: 'openai', apiKey: 'sk-test' } };
    expect(fetcher()).toBeInstanceOf(LocalFetchURLProvider);
    expect(resolveTokenProvider).not.toHaveBeenCalled();
  });

  it.each(['local', 'services config', 'managed oauth'] as const)(
    'uses the overridden local fetcher for %s requests',
    async (source) => {
      const localFetcher: UrlFetcher = {
        fetch: vi.fn<UrlFetcher['fetch']>().mockResolvedValue({ content: 'local', kind: 'passthrough' }),
      };
      class HostWebFetchService extends WebFetchService {
        protected override createLocalFetcher(): UrlFetcher {
          return localFetcher;
        }
      }
      if (source === 'services config') {
        servicesConfig = { moonshotFetch: { baseUrl: 'https://fetch.example.com/fetch', apiKey: 'fetch-key' } };
      } else if (source === 'managed oauth') {
        providers[OAUTH_PROVIDER] = {
          type: 'kimi',
          baseUrl: 'https://api.example.com/v1',
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        };
      }
      const remoteFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('unavailable', { status: 503 }));
      vi.stubGlobal('fetch', remoteFetch);
      const service = ix.createInstance(HostWebFetchService);
      const options = { toolCallId: 'fetch-call', signal: new AbortController().signal };

      const result = await service.getUrlFetcher().fetch('https://example.com/page', options);

      expect(result).toEqual({ content: 'local', kind: 'passthrough' });
      expect(localFetcher.fetch).toHaveBeenCalledExactlyOnceWith('https://example.com/page', options);
      expect(remoteFetch).toHaveBeenCalledTimes(source === 'local' ? 0 : 1);
      expect(service.getUrlFetcher() === localFetcher).toBe(source === 'local');
    },
  );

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

  it('fetches against /fetch with the OAuth access token, host identity headers, and custom headers', async () => {
    providers = {
      [OAUTH_PROVIDER]: {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1/',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
        customHeaders: { 'X-Custom': 'yes' },
      },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      text: async () => 'page body',
    });
    vi.stubGlobal('fetch', fetchMock);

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
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      text: async () => 'page body',
    });
    vi.stubGlobal('fetch', fetchMock);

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
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, text: async () => 'page body' });
    vi.stubGlobal('fetch', fetchMock);

    await fetcher().fetch('https://example.com/page');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('acme/test');
  });

  it('keeps the host token on the managed oauth endpoint under a custom identity', async () => {
    identitySlug = 'acme';
    providers[OAUTH_PROVIDER] = {
      type: 'kimi',
      baseUrl: 'https://api.example.com/v1',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    };
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, text: async () => 'page body' });
    vi.stubGlobal('fetch', fetchMock);

    await fetcher().fetch('https://example.com/page');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('kimi-code-cli/test');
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
