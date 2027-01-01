import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createScopedTestHost } from '#/_base/di/test';
import { isError2 } from '#/_base/errors/errors';
import { ILogService, type LogPayload } from '#/_base/log/log';
import { IOAuthService } from '#/features/auth/auth';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IEventService } from '#/app/event/event';
import { IProviderDiscoveryService, type RetiredModel } from '#/features/providerCatalog/config/discovery';
import { ProviderDiscoveryService } from '#/features/providerCatalog/config/discoveryService';
import {
  MODEL_CATALOG_SECTION,
  MODELS_SECTION,
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
} from '#/features/providerCatalog/config/configSection';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { KosongConfigService } from '#/features/providerCatalog/config/kosongConfigService';
import { HostRequestHeadersAdapter } from '#/features/providerCatalog/config/hostRequestHeadersAdapter';
import { IHostRequestHeaders } from '#/features/providerCatalog/catalog/model/host-request-headers';
import { IModelOAuthTokens } from '#/features/providerCatalog/catalog/model/model-oauth';
import '#/features/providerCatalog/catalog/model/errors';
import {
  type ModelRecord,
} from '#/features/providerCatalog/catalog/model/model';
import {
  type ProviderConfig,
} from '#/features/providerCatalog/catalog/provider/provider';

import { StubConfigService, stubModelOAuthTokens, stubOAuthService, stubTokenProvider } from '../../../stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubAgentIdentity } from '../../agentProfile/identity/stubs';
import {
  IProviderCatalogService,
  ProviderCatalogService,
} from '#/features/providerCatalog/catalog/providerCatalogService';

function stubEvents(): IEventService & { published: Array<{ type: string; payload: unknown }> } {
  const published: Array<{ type: string; payload: unknown }> = [];
  return {
    published,
    _serviceBrand: undefined,
    onDidPublish: () => ({ dispose: () => {} }),
    publish: (event: { type: string; payload: unknown }) => {
      published.push(event);
    },
    subscribe: () => ({ dispose: () => {} }),
  } as unknown as IEventService & { published: Array<{ type: string; payload: unknown }> };
}

function stubLogService(): ILogService {
  return {
    _serviceBrand: undefined,
    level: 'debug',
    setLevel: () => {},
    flush: async () => {},
    error: () => {},
    warn: () => {},
    info: () => {},
    debug: () => {},
    child: () => {
      throw new Error('child loggers are not used by KosongConfigService');
    },
  } satisfies ILogService;
}

async function createHost(
  sections: Record<string, unknown> = {},
  oauth: IOAuthService = stubOAuthService(),
): Promise<{
  host: ReturnType<typeof createScopedTestHost>;
  config: StubConfigService;
  events: ReturnType<typeof stubEvents>;
  discovery: IProviderDiscoveryService;
  providers: IProviderCatalogService;
  models: IProviderCatalogService;
}> {
  const config = new StubConfigService(sections);
  const events = stubEvents();
  const host = createScopedTestHost([
    [IProviderCatalogService, new SyncDescriptor(ProviderCatalogService)],
    [IKosongConfigService, new SyncDescriptor(KosongConfigService)],
    [IProviderDiscoveryService, new SyncDescriptor(ProviderDiscoveryService)],
    [IHostRequestHeaders, new SyncDescriptor(HostRequestHeadersAdapter)],
    [IModelOAuthTokens, stubModelOAuthTokens()],
    [IConfigService, config],
    [IOAuthService, oauth],
    [IEventService, events],
    [ILogService, stubLogService()],
    [
      IBootstrapService,
      stubBootstrap('/tmp/kimi-home', {}, { requestHeaders: { 'User-Agent': 'kimi-test/1.0' } }),
    ],
    [
      IAgentIdentity,
      stubAgentIdentity({ hostRequestHeaders: { 'User-Agent': 'kimi-test/1.0' } }),
    ],
  ]);
  const providers = host.app.accessor.get(IProviderCatalogService);
  const models = host.app.accessor.get(IProviderCatalogService);
  const bridge = host.app.accessor.get(IKosongConfigService);
  await bridge.ready;
  return {
    host,
    config,
    events,
    discovery: host.app.accessor.get(IProviderDiscoveryService),
    providers,
    models,
  };
}

const staticProviders: Record<string, ProviderConfig> = {
  'static-p': { type: 'openai', modelSource: 'static', apiKey: 'sk-static' },
};

const staticModels: Record<string, ModelRecord> = {
  s1: { provider: 'static-p', model: 'static-model', maxContextSize: 1000 },
};

const staticSections: Record<string, unknown> = {
  providers: staticProviders,
  models: staticModels,
  defaultModel: 's1',
};

describe('refreshProviderModels modelSource short-circuit', () => {
  it('answers scoped refreshes of static providers with unchanged and no I/O', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { host, discovery } = await createHost(staticSections);
    try {
      const result = await discovery.refreshProviderModels({ providerId: 'static-p' });
      expect(result).toEqual({ changed: [], unchanged: ['static-p'], failed: [] });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it('returns an empty result when nothing is refreshable', async () => {
    const { host, discovery, events } = await createHost(staticSections);
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });
      expect(result).toEqual({ changed: [], unchanged: [], failed: [] });
      expect(events.published).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('hides static entries from the orchestrator and merges them back verbatim', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, events, providers, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        ...staticProviders,
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: staticModels,
      defaultModel: 's1',
      thinking: { enabled: true },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });
      expect(result.changed).toEqual([
        { provider_id: 'acme', provider_name: 'Acme', added: 1, removed: 0 },
      ]);
      expect(result.unchanged).toEqual([]);
      expect(result.failed).toEqual([]);
      expect(events.published).toEqual([
        expect.objectContaining({ type: 'event.model_catalog.changed' }),
      ]);

      const providerRecords = providers.listProviderConfigs();
      expect(Object.keys(providerRecords).toSorted()).toEqual(['acme', 'static-p']);
      expect(providerRecords['static-p']).toEqual({ type: 'openai', modelSource: 'static', apiKey: 'sk-static' });
      const modelRecords = models.listModelRecords();
      expect(modelRecords['s1']).toEqual({ provider: 'static-p', model: 'static-model', maxContextSize: 1000 });
      expect(modelRecords['acme/m1']).toBeDefined();
      expect(config.get<string>('defaultModel')).toBe('s1');
      expect(config.get('thinking')).toEqual({ enabled: true });
    } finally {
      host.dispose();
    }
  });

  it('keeps a static provider of a registry out of the registry refresh', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
            pinned: {
              id: 'pinned',
              name: 'Pinned',
              api: 'https://pinned.example.test/v1',
              type: 'openai',
              models: { remote: { id: 'remote', name: 'Remote' } },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const pinned: ProviderConfig = {
      type: 'openai',
      baseUrl: 'https://pinned.example.test/v1',
      registry: 'reg',
      modelSource: 'static',
    };
    const pinnedModel: ModelRecord = { provider: 'pinned', model: 'kept', maxContextSize: 1000 };
    const { host, discovery, providers, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: { acme: { type: 'openai', registry: 'reg' }, pinned },
      models: { 'pinned/kept': pinnedModel },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(result.changed.map((change) => change.provider_id)).toEqual(['acme']);
      expect(providers.listProviderConfigs()['pinned']).toEqual(pinned);
      const modelRecords = models.listModelRecords();
      expect(modelRecords['pinned/kept']).toEqual(pinnedModel);
      expect(modelRecords['pinned/remote']).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('persists upgrade metadata and publishes an ordinary catalog change', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: {
                current: {
                  id: 'current',
                  upgrade: {
                    model: 'next',
                    migration_markdown: 'Use next',
                    retirement_at: '2030-01-01T00:00:00Z',
                  },
                },
                next: { id: 'next', default_effort: 'high' },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, events, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        ...staticProviders,
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: {
        ...staticModels,
        'acme/current': {
          provider: 'acme',
          model: 'current',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'current',
        },
        'acme/next': {
          provider: 'acme',
          model: 'next',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'next',
          defaultEffort: 'high',
        },
      },
      defaultModel: 's1',
      thinking: { enabled: true },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });
      expect(result).toEqual({
        changed: [{ provider_id: 'acme', provider_name: 'Acme', added: 0, removed: 0 }],
        unchanged: [],
        failed: [],
      });
      expect(models.listModelRecords()['acme/current']?.upgrade).toEqual({
        model: 'acme/next',
        migrationMarkdown: 'Use next',
        retirementAt: '2030-01-01T00:00:00Z',
      });
      expect(config.get<string>('defaultModel')).toBe('s1');
      expect(events.published).toEqual([
        expect.objectContaining({ type: 'event.model_catalog.changed', payload: result }),
      ]);
    } finally {
      host.dispose();
    }
  });

  describe('when the registry drops the default model', () => {
    function stubRegistryModels(models: Record<string, unknown>): void {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                acme: {
                  id: 'acme',
                  name: 'Acme',
                  api: 'https://acme.example.test/v1',
                  type: 'openai',
                  models,
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        ),
      );
    }

    const retiringSections: Record<string, unknown> = {
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        ...staticProviders,
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: {
        ...staticModels,
        'acme/current': {
          provider: 'acme',
          model: 'current',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'Current',
          supportEfforts: ['low', 'high'],
          defaultEffort: 'high',
          upgrade: { model: 'acme/next', migrationMarkdown: 'Use next' },
          overrides: { displayName: 'Pinned Current' },
        },
        'acme/next': {
          provider: 'acme',
          model: 'next',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'next',
          defaultEffort: 'high',
        },
      },
      defaultModel: 'acme/current',
      thinking: { enabled: true },
    };

    it('moves the default to the declared replacement and reports the retirement', async () => {
      stubRegistryModels({ next: { id: 'next', default_effort: 'high' } });
      const { host, config, discovery, events } = await createHost(retiringSections);
      const retirements: RetiredModel[] = [];
      discovery.onDidRetireModel((event) => retirements.push(event));
      try {
        const result = await discovery.refreshProviderModels({ scope: 'all' });
        expect(result).toEqual({
          changed: [{ provider_id: 'acme', provider_name: 'Acme', added: 0, removed: 1 }],
          unchanged: [],
          failed: [],
          retired_default: {
            from: 'acme/current',
            to: 'acme/next',
            from_display_name: 'Pinned Current',
          },
        });
        expect(config.get<string>('defaultModel')).toBe('acme/next');
        expect(config.get('thinking')).toEqual({ enabled: true });
        expect(events.published).toEqual([
          expect.objectContaining({ type: 'event.model_catalog.changed', payload: result }),
        ]);
        expect(retirements).toEqual([{ from: 'acme/current', to: 'acme/next', fromDisplayName: 'Pinned Current' }]);
        expect(discovery.retiredModelReplacement('acme/current')).toBe('acme/next');
        expect(discovery.retiredModelReplacement('acme/next')).toBeUndefined();
      } finally {
        host.dispose();
      }
    });

    it('reports the retirement before it asks the next registry', async () => {
      const { host, config, discovery, events } = await createHost({
        ...retiringSections,
        providerRegistries: {
          reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' },
          later: { url: 'https://later.example.test/api.json', apiKey: 'sk-registry' },
        },
        providers: {
          ...(retiringSections['providers'] as Record<string, unknown>),
          other: { type: 'openai', registry: 'later' },
        },
      });
      const retirements: RetiredModel[] = [];
      discovery.onDidRetireModel((event) => retirements.push(event));
      let whenLaterAsked: unknown;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const later = String(input).startsWith('https://later.');
          if (later) {
            whenLaterAsked = {
              retirements: [...retirements],
              defaultModel: config.get<string>('defaultModel'),
              replacement: discovery.retiredModelReplacement('acme/current'),
              published: events.published.length,
            };
          }
          const id = later ? 'other' : 'acme';
          const models = later ? { one: { id: 'one' } } : { next: { id: 'next', default_effort: 'high' } };
          return Response.json({ [id]: { id, name: id, api: `https://${id}.example.test/v1`, type: 'openai', models } });
        }),
      );
      try {
        const result = await discovery.refreshProviderModels({ scope: 'all' });
        expect(whenLaterAsked).toEqual({
          retirements: [{ from: 'acme/current', to: 'acme/next', fromDisplayName: 'Pinned Current' }],
          defaultModel: 'acme/next',
          replacement: 'acme/next',
          published: 0,
        });
        expect(result.retired_default).toMatchObject({ from: 'acme/current', to: 'acme/next' });
        expect(retirements).toHaveLength(1);
        expect(events.published).toHaveLength(1);
      } finally {
        host.dispose();
      }
    });

    it('clears the default without reporting a retirement when the replacement is gone too', async () => {
      stubRegistryModels({ other: { id: 'other' } });
      const { host, config, discovery } = await createHost(retiringSections);
      const retirements: RetiredModel[] = [];
      discovery.onDidRetireModel((event) => retirements.push(event));
      try {
        const result = await discovery.refreshProviderModels({ scope: 'all' });
        expect(result.retired_default).toBeUndefined();
        expect(retirements).toEqual([]);
        expect(config.get<string>('defaultModel')).toBeUndefined();
        expect(config.get('thinking')).toBeUndefined();
        expect(discovery.retiredModelReplacement('acme/current')).toBeUndefined();
      } finally {
        host.dispose();
      }
    });
  });

  it('throws provider.not_found for an unknown scoped provider', async () => {
    const { host, discovery } = await createHost(staticSections);
    try {
      await expect(discovery.refreshProviderModels({ providerId: 'missing' })).rejects.toSatisfy(
        (error) => isError2(error) && error.code === 'provider.not_found',
      );
    } finally {
      host.dispose();
    }
  });
});

describe('refreshProviderModels write behavior', () => {
  it('serializes concurrent runs so they never overlap', async () => {
    const { host, discovery } = await createHost(
      {
        providers: {
          [KIMI_CODE_PROVIDER_NAME]: {
            type: 'kimi',
            baseUrl: 'https://api.example.test/v1',
            oauth: { storage: 'file', key: 'oauth/kimi-code' },
          },
        },
        models: {},
      },
      stubOAuthService(stubTokenProvider(['access-token'])),
    );
    try {
      let inFlight = 0;
      let maxInFlight = 0;
      const fetchMock = vi.fn().mockImplementation(async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight--;
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: 'kimi-k2',
                limit: { context: 131072 },
                reasoning: { type: 'both' },
                display_name: 'Kimi K2',
              },
            ],
          }),
        };
      });
      vi.stubGlobal('fetch', fetchMock);

      await Promise.all([
        discovery.refreshProviderModels({ scope: 'all' }),
        discovery.refreshProviderModels({ scope: 'all' }),
      ]);

      expect(maxInFlight).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      host.dispose();
    }
  });

  it('sends the host User-Agent on custom-registry fetches', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, discovery } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: {},
    });
    try {
      await discovery.refreshProviderModels({ scope: 'all' });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://registry.example.test/api.json',
        expect.objectContaining({
          headers: expect.objectContaining({ 'User-Agent': 'kimi-test/1.0' }),
        }),
      );
    } finally {
      host.dispose();
    }
  });

  it('publishes ModelCatalogChanged when backfilling a registry provider displayName with unchanged models', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme Provider',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, events } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        acme: {
          type: 'openai',
          baseUrl: 'https://acme.example.test/v1',
          apiKey: 'sk-registry',
          registry: 'reg',
        },
      },
      models: {
        'acme/m1': {
          provider: 'acme',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'M1',
        },
      },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result).toEqual({
        changed: [],
        unchanged: ['acme'],
        failed: [],
      });
      expect(config.inspect<Record<string, { displayName?: string }>>('providers').userValue?.['acme']?.displayName).toBe(
        'Acme Provider',
      );
      expect(events.published).toEqual([
        expect.objectContaining({ type: 'event.model_catalog.changed' }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('migrates legacy api.json sources before refreshing and fetches with the migrated key', async () => {
    const fetchMock = vi.fn(
      async (_input: unknown, init?: { headers?: Record<string, string> }) =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          {
            status: new Headers(init?.headers).get('Authorization') === 'Bearer sk-rotated' ? 200 : 401,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery } = await createHost({
      providers: {
        acme: {
          type: 'openai',
          baseUrl: 'https://acme.example.test/v1',
          apiKey: 'sk-rotated',
          source: { kind: 'apiJson', url: 'https://registry.example.test/api.json', apiKey: 'sk-revoked' },
        },
      },
      models: {},
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(config.get(PROVIDER_REGISTRIES_SECTION)).toEqual({
        'registry-example-test': { url: 'https://registry.example.test/api.json', apiKey: 'sk-rotated' },
      });
      expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)?.['acme']).toEqual({
        type: 'openai',
        baseUrl: 'https://acme.example.test/v1',
        registry: 'registry-example-test',
        apiKey: 'sk-rotated',
        displayName: 'Acme',
      });
      expect(config.get<Record<string, unknown>>(MODELS_SECTION)?.['acme/m1']).toMatchObject({ model: 'm1' });
    } finally {
      host.dispose();
    }
  });

  it('refreshes a hand-configured API-key provider at the managed endpoint', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'kimi-k2',
                limit: { context: 262144 },
                reasoning: { type: 'both' },
                display_name: 'Fresh K2',
              },
              { id: 'kimi-k2.5', limit: { context: 131072 } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, events, providers, models } = await createHost({
      providers: {
        'my-kimi': { type: 'kimi', baseUrl, apiKey: 'sk-distributed-key' },
      },
      models: {
        'my-kimi/kimi-k2': {
          provider: 'my-kimi',
          model: 'kimi-k2',
          maxContextSize: 262144,
          displayName: 'Old K2',
        },
      },
      defaultModel: 'my-kimi/kimi-k2',
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(result.changed).toEqual([
        { provider_id: 'my-kimi', provider_name: 'my-kimi', added: 1, removed: 0 },
      ]);
      expect(events.published).toEqual([
        expect.objectContaining({ type: 'event.model_catalog.changed' }),
      ]);
      expect(fetchMock).toHaveBeenCalledWith(
        `${baseUrl}/models`,
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer sk-distributed-key' }),
        }),
      );
      expect(providers.listProviderConfigs()['my-kimi']).toEqual({
        type: 'kimi',
        baseUrl,
        apiKey: 'sk-distributed-key',
      });
      const modelRecords = models.listModelRecords();
      expect(modelRecords['my-kimi/kimi-k2']?.displayName).toBe('Fresh K2');
      expect(modelRecords['my-kimi/kimi-k2.5']).toBeDefined();
      expect(config.get<string>('defaultModel')).toBe('my-kimi/kimi-k2');
    } finally {
      host.dispose();
    }
  });

  it('still refreshes provider registries after an earlier provider changed in the same run', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('api.json')) {
        return new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ data: [{ id: 'kimi-k2', limit: { context: 262144 } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { host, discovery, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        'my-kimi': { type: 'kimi', baseUrl, apiKey: 'sk-distributed-key' },
        acme: { type: 'openai', registry: 'reg' },
      },
      models: {},
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(result.changed.map((change) => change.provider_id).toSorted()).toEqual(['acme', 'my-kimi']);
      expect(models.listModelRecords()['acme/m1']).toBeDefined();
    } finally {
      host.dispose();
    }
  });

  it('clears a stale defaultModel whose alias upstream dropped', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'kimi-k3', limit: { context: 1048576 }, reasoning: { type: 'both' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, models } = await createHost({
      providers: {
        'my-kimi': { type: 'kimi', baseUrl, apiKey: 'sk-distributed-key' },
      },
      models: {
        'my-kimi/kimi-k2': {
          provider: 'my-kimi',
          model: 'kimi-k2',
          maxContextSize: 262144,
          displayName: 'Old K2',
        },
      },
      defaultModel: 'my-kimi/kimi-k2',
      thinking: { enabled: true },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(result.changed).toEqual([
        { provider_id: 'my-kimi', provider_name: 'my-kimi', added: 1, removed: 1 },
      ]);
      expect(config.get('defaultModel')).toBeUndefined();
      expect(config.get('thinking')).toBeUndefined();
      const modelRecords = models.listModelRecords();
      expect(modelRecords['my-kimi/kimi-k3']).toBeDefined();
      expect(modelRecords['my-kimi/kimi-k2']).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  it('leaves the subagent model pool untouched when a refresh drops its default alias', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'kimi-k3', limit: { context: 1048576 }, reasoning: { type: 'both' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery } = await createHost({
      providers: {
        'my-kimi': { type: 'kimi', baseUrl, apiKey: 'sk-distributed-key' },
      },
      models: {
        'my-kimi/kimi-k2': { provider: 'my-kimi', model: 'kimi-k2', maxContextSize: 262144 },
      },
      secondaryModel: {
        models: { 'my-kimi/kimi-k2': 'fast and cheap' },
      },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.changed).toEqual([
        { provider_id: 'my-kimi', provider_name: 'my-kimi', added: 1, removed: 1 },
      ]);
      expect(config.get('secondaryModel')).toEqual({
        models: { 'my-kimi/kimi-k2': 'fast and cheap' },
      });
    } finally {
      host.dispose();
    }
  });

  it('leaves the whole pool untouched even when a refresh drops one of several entries', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'kimi-k3', limit: { context: 1048576 }, reasoning: { type: 'both' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery } = await createHost({
      providers: {
        ...staticProviders,
        'my-kimi': { type: 'kimi', baseUrl, apiKey: 'sk-distributed-key' },
      },
      models: {
        ...staticModels,
        'my-kimi/kimi-k2': { provider: 'my-kimi', model: 'kimi-k2', maxContextSize: 262144 },
      },
      secondaryModel: {
        models: { s1: 'static fallback', 'my-kimi/kimi-k2': 'managed' },
      },
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.changed).toEqual([
        { provider_id: 'my-kimi', provider_name: 'my-kimi', added: 1, removed: 1 },
      ]);
      expect(config.get('secondaryModel')).toEqual({
        models: { s1: 'static fallback', 'my-kimi/kimi-k2': 'managed' },
      });
    } finally {
      host.dispose();
    }
  });

  it('never exposes a halfway-removed catalog: the registries stay untouched until the single atomic write', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m2: { id: 'm2', name: 'M2' } },
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { host, config, discovery, providers, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: {
        'acme/m1': { provider: 'acme', model: 'm1', maxContextSize: 1000 },
      },
      defaultModel: 'acme/m1',
    });
    try {
      let seenDuringWrite: { providers: readonly string[]; models: readonly string[] } | undefined;
      const originalReplaceSections = config.replaceSections.bind(config);
      vi.spyOn(config, 'replaceSections').mockImplementation(async (sections) => {
        seenDuringWrite = {
          providers: Object.keys(providers.listProviderConfigs()),
          models: Object.keys(models.listModelRecords()),
        };
        await originalReplaceSections(sections);
      });

      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(seenDuringWrite).toEqual({ providers: ['acme'], models: ['acme/m1'] });
      expect(vi.mocked(config.replaceSections).mock.calls.length).toBe(1);
      expect(providers.listProviderConfigs()['acme']).toBeDefined();
      expect(models.listModelRecords()['acme/m2']).toBeDefined();
      expect(models.listModelRecords()['acme/m1']).toBeUndefined();
      expect(config.get('defaultModel')).toBeUndefined();
    } finally {
      host.dispose();
    }
  });
});

describe('refreshProviderModels api_key_env credentials', () => {
  it('fails an open-platform provider with conflicting api_key_env and oauth, without affecting others', async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('api.json')) {
        return new Response(
          JSON.stringify({
            acme: {
              id: 'acme',
              name: 'Acme',
              api: 'https://acme.example.test/v1',
              type: 'openai',
              models: { m1: { id: 'm1', name: 'M1' } },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ id: 'kimi-k2', context_length: 262144, supports_reasoning: true }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { host, discovery, models } = await createHost({
      providerRegistries: { reg: { url: 'https://registry.example.test/api.json', apiKey: 'sk-registry' } },
      providers: {
        'moonshot-cn': {
          type: 'kimi',
          apiKeyEnv: 'KIMI_TEST_OPEN_PLATFORM_KEY',
          oauth: { storage: 'file', key: 'oauth/moonshot' },
        },
        acme: {
          type: 'openai',
          registry: 'reg',
        },
      },
      models: {},
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]).toMatchObject({ provider: 'moonshot-cn' });
      expect(result.failed[0]?.reason).toContain('mutually exclusive');
      expect(result.changed).toEqual([
        { provider_id: 'acme', provider_name: 'Acme', added: 1, removed: 0 },
      ]);
      expect(models.listModelRecords()['acme/m1']).toBeDefined();
    } finally {
      host.dispose();
    }
  });

  it('refreshes an open-platform provider through api_key_env without persisting the secret', async () => {
    vi.stubEnv('KIMI_TEST_OPEN_PLATFORM_KEY', 'sk-open-platform');
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'kimi-k2', context_length: 262144 }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { host, discovery, providers } = await createHost({
      providers: {
        'moonshot-cn': { type: 'kimi', apiKeyEnv: 'KIMI_TEST_OPEN_PLATFORM_KEY' },
      },
      models: {},
    });
    try {
      const result = await discovery.refreshProviderModels({ scope: 'all' });
      expect(result.failed).toEqual([]);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.moonshot.cn/v1/models',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer sk-open-platform' }),
        }),
      );
      expect(providers.listProviderConfigs()['moonshot-cn']).toEqual({
        type: 'kimi',
        baseUrl: 'https://api.moonshot.cn/v1',
        apiKeyEnv: 'KIMI_TEST_OPEN_PLATFORM_KEY',
      });
    } finally {
      host.dispose();
    }
  });
});

describe('refreshProviderModels defaultModel self-heal', () => {
  const managedProviders = {
    [KIMI_CODE_PROVIDER_NAME]: {
      type: 'kimi',
      baseUrl: 'https://api.example.test/v1',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    },
  };

  const managedModels = {
    'kimi-code/kimi-k2': {
      provider: KIMI_CODE_PROVIDER_NAME,
      model: 'kimi-k2',
      maxContextSize: 131072,
      capabilities: ['thinking', 'tool_use'],
      displayName: 'Kimi K2',
    },
  };

  function stubManagedCatalogFetch(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(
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
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );
  }

  it('rewrites a missing defaultModel even when the catalog is unchanged', async () => {
    stubManagedCatalogFetch();
    const { host, config, discovery, events, models } = await createHost(
      {
        providers: managedProviders,
        models: managedModels,
      },
      stubOAuthService(stubTokenProvider(['access-token'])),
    );
    try {
      const replaceSections = vi.spyOn(config, 'replaceSections');
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result.failed).toEqual([]);
      expect(result.unchanged).toEqual([]);
      expect(result.changed).toEqual([
        { provider_id: KIMI_CODE_PROVIDER_NAME, provider_name: 'Kimi Code', added: 0, removed: 0 },
      ]);
      expect(replaceSections).toHaveBeenCalledTimes(1);
      expect(config.get<string>('defaultModel')).toBe('kimi-code/kimi-k2');
      expect(config.get('thinking')).toEqual({ enabled: true });
      expect(models.listModelRecords()['kimi-code/kimi-k2']).toBeDefined();
      expect(events.published).toEqual([
        expect.objectContaining({ type: 'event.model_catalog.changed' }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('keeps a default model the user selected while the catalog fetch was in flight', async () => {
    const twoModels = {
      'kimi-code/kimi-k2': {
        provider: KIMI_CODE_PROVIDER_NAME,
        model: 'kimi-k2',
        maxContextSize: 131072,
        capabilities: ['thinking', 'tool_use'],
        displayName: 'Kimi K2',
      },
      'kimi-code/kimi-k3': {
        provider: KIMI_CODE_PROVIDER_NAME,
        model: 'kimi-k3',
        maxContextSize: 131072,
        capabilities: ['thinking', 'tool_use'],
        displayName: 'Kimi K3',
      },
    };
    const { host, config, discovery, events } = await createHost(
      {
        providers: managedProviders,
        models: twoModels,
      },
      stubOAuthService(stubTokenProvider(['access-token'])),
    );
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () => {
            await config.set('defaultModel', 'kimi-code/kimi-k3');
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
                    id: 'kimi-k3',
                    limit: { context: 131072 },
                    reasoning: { type: 'both' },
                    display_name: 'Kimi K3',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        ),
      );
      const replaceSections = vi.spyOn(config, 'replaceSections');
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result).toEqual({
        changed: [],
        unchanged: [KIMI_CODE_PROVIDER_NAME],
        failed: [],
      });
      expect(replaceSections).not.toHaveBeenCalled();
      expect(events.published).toEqual([]);
      expect(config.get<string>('defaultModel')).toBe('kimi-code/kimi-k3');
    } finally {
      host.dispose();
    }
  });

  it('reports unchanged and skips writes when the catalog and defaultModel are intact', async () => {
    stubManagedCatalogFetch();
    const { host, config, discovery, events } = await createHost(
      {
        providers: managedProviders,
        models: managedModels,
        defaultModel: 'kimi-code/kimi-k2',
        thinking: { enabled: true },
      },
      stubOAuthService(stubTokenProvider(['access-token'])),
    );
    try {
      const replaceSections = vi.spyOn(config, 'replaceSections');
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result).toEqual({
        changed: [],
        unchanged: [KIMI_CODE_PROVIDER_NAME],
        failed: [],
      });
      expect(replaceSections).not.toHaveBeenCalled();
      expect(events.published).toEqual([]);
      expect(config.get<string>('defaultModel')).toBe('kimi-code/kimi-k2');
    } finally {
      host.dispose();
    }
  });

  it('reports unchanged when the defaultModel belongs to a static provider', async () => {
    stubManagedCatalogFetch();
    const { host, config, discovery, events } = await createHost(
      {
        providers: { ...staticProviders, ...managedProviders },
        models: { ...staticModels, ...managedModels },
        defaultModel: 's1',
        thinking: { enabled: false },
      },
      stubOAuthService(stubTokenProvider(['access-token'])),
    );
    try {
      const replaceSections = vi.spyOn(config, 'replaceSections');
      const result = await discovery.refreshProviderModels({ scope: 'all' });

      expect(result).toEqual({
        changed: [],
        unchanged: [KIMI_CODE_PROVIDER_NAME],
        failed: [],
      });
      expect(replaceSections).not.toHaveBeenCalled();
      expect(events.published).toEqual([]);
      expect(config.get<string>('defaultModel')).toBe('s1');
      expect(config.get('thinking')).toEqual({ enabled: false });
    } finally {
      host.dispose();
    }
  });
});

describe('modelCatalog config section', () => {
  it('self-registers and validates', () => {
    const registry = new ConfigRegistry();
    expect(registry.getSection(MODEL_CATALOG_SECTION)).toBeDefined();
    expect(
      registry.validate(MODEL_CATALOG_SECTION, {
        refreshIntervalMs: 1000,
        refreshOnStart: false,
      }),
    ).toEqual({ refreshIntervalMs: 1000, refreshOnStart: false });
    expect(() => registry.validate(MODEL_CATALOG_SECTION, { refreshIntervalMs: -1 })).toThrow();
  });
});
