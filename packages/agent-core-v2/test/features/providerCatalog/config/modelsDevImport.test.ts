import { afterEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createScopedTestHost } from '#/_base/di/test';
import { Error2, isError2 } from '#/_base/errors/errors';
import { DEFAULT_IDENTITY_SLUG, IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '#/features/providerCatalog/config/modelsDevUpstream';
import {
  MODELS_SECTION,
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
} from '#/features/providerCatalog/config/configSection';
import { ModelsDevImportErrors } from '#/features/providerCatalog/config/errors';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { IModelsDevImportService } from '#/features/providerCatalog/config/modelsDevImport';
import { ModelsDevImportService } from '#/features/providerCatalog/config/modelsDevImportService';
import { type ProviderCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';
import type { ModelsSection } from '#/features/providerCatalog/catalog/model/model';
import type {
  ProviderRegistriesSection,
  ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';

import { StubConfigService } from '../../../stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubAgentIdentity } from '../../agentProfile/identity/stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const HOST_HEADERS = { 'User-Agent': 'kimi-test/1.0' };

const codes = ModelsDevImportErrors.codes;

const CATALOG = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    api: 'https://api.openai.com/v1',
    npm: '@ai-sdk/openai',
    env: ['OPENAI_API_KEY'],
    models: {
      'gpt-4.1': {
        id: 'gpt-4.1',
        name: 'GPT-4.1',
        limit: { context: 1047576, output: 32768 },
        tool_call: true,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
    },
  },
  bedrock: {
    id: 'bedrock',
    name: 'Amazon Bedrock',
    api: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    npm: '@ai-sdk/amazon-bedrock',
    models: {
      'claude-sonnet': {
        id: 'claude-sonnet',
        limit: { context: 200000 },
        modalities: { input: ['text'], output: ['text'] },
      },
    },
  },
  gateway: {
    id: 'gateway',
    name: 'Some Gateway',
    npm: 'some-gateway-sdk',
    models: {
      'gw-model': {
        id: 'gw-model',
        limit: { context: 64000 },
        modalities: { input: ['text'], output: ['text'] },
      },
    },
  },
} as const;

const REGISTRY_URL = 'https://internal.example/api.json';
const REGISTRY_DOC = {
  'acme-gpt': {
    id: 'acme-gpt',
    name: 'Acme GPT',
    api: 'https://acme.example/v1',
    type: 'openai',
    models: {
      'gpt-x': {
        id: 'gpt-x',
        name: 'GPT X',
        limit: { context: 128000 },
        tool_call: true,
        modalities: { input: ['text'], output: ['text'] },
      },
    },
  },
} as const;

function fetchJson(doc: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(doc), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

function fetchJsonRecordingUserAgent(doc: unknown, seen: Array<string | null>): typeof fetch {
  return (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
    seen.push(new Headers(init?.headers).get('User-Agent'));
    return new Response(JSON.stringify(doc), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

function fetchFail(): typeof fetch {
  return (async () => {
    throw new Error('network down');
  }) as unknown as typeof fetch;
}

function stubKosongConfig(): IKosongConfigService {
  return { _serviceBrand: undefined, ready: Promise.resolve() } as IKosongConfigService;
}

function stubModelCatalog(): IProviderCatalogService {
  return {
    _serviceBrand: undefined,
    getProvider: (id: string): Promise<ProviderCatalogItem> =>
      Promise.resolve({
        id,
        type: 'openai',
        has_api_key: true,
        status: 'connected',
      } as ProviderCatalogItem),
  } as unknown as IProviderCatalogService;
}

function createHost(
  sections: Record<string, unknown> = {},
  identitySlug?: string,
  hostHeaders: Record<string, string> = HOST_HEADERS,
): {
  config: StubConfigService;
  imports: IModelsDevImportService;
} {
  const config = new StubConfigService(sections);
  const host = createScopedTestHost([
    [IModelsDevImportService, new SyncDescriptor(ModelsDevImportService)],
    [IConfigService, config],
    [IKosongConfigService, stubKosongConfig()],
    [IProviderCatalogService, stubModelCatalog()],
    [IBootstrapService, stubBootstrap('/home', {}, { requestHeaders: hostHeaders })],
    [IAgentIdentity, stubAgentIdentity({ slug: identitySlug, hostRequestHeaders: hostHeaders })],
  ]);
  return { config, imports: host.app.accessor.get(IModelsDevImportService) };
}

async function expectError2(promise: Promise<unknown>, code: string): Promise<Error2> {
  const err = await promise.then(
    () => {
      throw new Error(`expected the call to throw ${code}`);
    },
    (error: unknown) => error,
  );
  expect(isError2(err)).toBe(true);
  expect((err as Error2).code).toBe(code);
  return err as Error2;
}

describe('IModelsDevImportService', () => {
  afterEach(() => {
    resetModelsDevUpstreamForTest();
  });

  it('lists pruned directory entries with import eligibility resolved', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { imports } = createHost();
    const items = await imports.listModelsDevProviders();
    const byId = new Map(items.map((item) => [item.id, item]));

    const openai = byId.get('openai');
    expect(openai).toMatchObject({
      wire_type: 'openai',
      base_url: 'https://api.openai.com/v1',
      guessed: false,
      needs_base_url: false,
      rejected: false,
      env_key: 'OPENAI_API_KEY',
    });
    expect(openai?.models).toEqual([
      expect.objectContaining({ id: 'gpt-4.1', max_context_size: 1047576 }),
    ]);
    expect(byId.get('gateway')).toMatchObject({ needs_base_url: true, wire_type: 'openai', base_url: null });
    expect(byId.get('bedrock')).toMatchObject({
      rejected: true,
      wire_type: null,
      base_url: null,
      reject_reason: 'proprietary-sdk',
    });
  });

  it('throws provider.catalog_entry_not_found for an unknown catalog id', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { imports } = createHost();
    await expectError2(imports.getModelsDevProvider('nope'), codes.CATALOG_ENTRY_NOT_FOUND);
  });

  it('throws provider.catalog_unavailable when the fetch fails without a snapshot', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchFail() });
    const { imports } = createHost();
    const err = await expectError2(imports.listModelsDevProviders(), codes.CATALOG_UNAVAILABLE);
    expect(err.message).toContain('models.dev catalog unavailable');
  });

  it.each([
    { label: 'answers with an error', reply: () => new Response('down', { status: 503 }), reason: 'HTTP 503' },
    { label: 'answers with a list', reply: () => Response.json(['openai']), reason: 'unexpected catalog payload shape' },
  ])('says why the directory is unavailable when models.dev $label, and loads it on the next try', async ({ reply, reason }) => {
    let healthy = false;
    setModelsDevUpstreamForTest({
      fetchImpl: async () => (healthy ? Response.json(CATALOG) : reply()),
    });
    const { imports } = createHost();

    const err = await expectError2(imports.listModelsDevProviders(), codes.CATALOG_UNAVAILABLE);
    expect(err.message).toBe(`models.dev catalog unavailable: ${reason}`);
    healthy = true;
    await expect(imports.listModelsDevProviders()).resolves.toHaveLength(3);
  });

  it('imports Google models without asking for an address and refuses a provider id config.toml cannot hold', async () => {
    const google = {
      name: 'Google',
      npm: '@ai-sdk/google',
      models: { 'gemini-pro': { id: 'gemini-pro', limit: { context: 1048576 }, modalities: { output: ['text'] } } },
    };
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson({ google }) });
    const { config, imports } = createHost({ providers: {}, models: {} });

    await expect(imports.listModelsDevProviders()).resolves.toEqual([
      expect.objectContaining({ id: 'google', wire_type: 'google-genai', guessed: false, needs_base_url: false, base_url: null }),
    ]);
    const err = await expectError2(
      imports.importModelsDevProvider({ catalogId: 'google', id: 'my/google' }),
      codes.CATALOG_IMPORT_INVALID,
    );
    expect(err.message).toContain('my/google');
    expect(config.inspect(PROVIDERS_SECTION).userValue).toEqual({});

    await imports.importModelsDevProvider({ catalogId: 'google', apiKey: 'YOUR_API_KEY' });
    const provider = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.['google'];
    expect(provider).toMatchObject({ type: 'google-genai', apiKey: 'YOUR_API_KEY' });
    expect(provider?.baseUrl).toBeUndefined();
  });

  it('imports each gateway model with the endpoint it is served from and leaves out models it cannot call', async () => {
    const model = (id: string, provider?: { npm?: string; api?: string }) => [
      id,
      {
        id,
        limit: { context: 64000 },
        modalities: { output: ['text'] },
        reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
        ...(provider === undefined ? {} : { provider }),
      },
    ];
    const gate = {
      npm: '@ai-sdk/openai-compatible',
      api: 'https://gate.example/v1',
      models: Object.fromEntries([
        model('plain'),
        model('same', { npm: '@ai-sdk/openai' }),
        model('unknown-sdk', { npm: 'gate-sdk' }),
        model('elsewhere', { api: 'https://other.example/v1' }),
        model('messages', { npm: '@ai-sdk/anthropic' }),
        model('templated', { api: 'https://${REGION}.gate.example/v1' }),
        model('bedrock', { npm: '@ai-sdk/amazon-bedrock' }),
        model('gemini', { npm: '@ai-sdk/google' }),
        model('vertex', { npm: '@ai-sdk/google-vertex' }),
      ]),
    };
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson({ gate }) });
    const { config, imports } = createHost({ providers: {}, models: {} });

    await expect(imports.importModelsDevProvider({ catalogId: 'gate' })).resolves.toMatchObject({ modelsImported: 5 });

    const records = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    const alwaysThinks = (id: string) => records[id]?.capabilities?.includes('always_thinking');
    expect(
      Object.entries(records).map(([id, record]) => [id, record.protocol, record.baseUrl, alwaysThinks(id)]),
    ).toEqual([
      ['gate/plain', undefined, undefined, true],
      ['gate/same', undefined, undefined, true],
      ['gate/unknown-sdk', undefined, undefined, true],
      ['gate/elsewhere', undefined, 'https://other.example/v1', true],
      ['gate/messages', 'anthropic', 'https://gate.example', false],
    ]);
  });

  it('imports a catalog entry as provider + aliases without touching the default pointers', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: {},
      models: {},
      defaultProvider: 'kimi',
      defaultModel: 'k2',
    });

    const result = await imports.importModelsDevProvider({
      catalogId: 'openai',
      apiKey: 'sk-test',
    });
    expect(result.modelsImported).toBe(1);
    expect(result.provider.id).toBe('openai');

    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
    });
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    expect(models['openai/gpt-4.1']).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      maxContextSize: 1047576,
    });
    expect(config.get('defaultProvider')).toBe('kimi');
    expect(config.get('defaultModel')).toBe('k2');
  });

  it('leaves the pool untouched when a catalog import drops an entry', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'openai/gpt-4o': { provider: 'openai', model: 'gpt-4o', maxContextSize: 128000 },
        k2: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 131072 },
      },
      secondaryModel: {
        models: { k2: 'fast', 'openai/gpt-4o': 'smart' },
      },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });

    expect(config.get('secondaryModel')).toEqual({
      models: { k2: 'fast', 'openai/gpt-4o': 'smart' },
    });
  });

  it('leaves the pool untouched when a catalog import orphans its only model', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'openai/gpt-4o': { provider: 'openai', model: 'gpt-4o', maxContextSize: 128000 },
      },
      secondaryModel: { models: { 'openai/gpt-4o': '' } },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });

    expect(config.get('secondaryModel')).toEqual({ models: { 'openai/gpt-4o': '' } });
  });

  it('leaves the pool untouched on custom-registry imports too', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { config, imports } = createHost({
      providers: { 'acme-gpt': { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'acme-gpt/gpt-old': { provider: 'acme-gpt', model: 'gpt-old', maxContextSize: 64000 },
      },
      secondaryModel: { models: { 'acme-gpt/gpt-old': '' } },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(config.get('secondaryModel')).toEqual({ models: { 'acme-gpt/gpt-old': '' } });
  });

  it('seeds default_model from the first imported model only when none is configured', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({ providers: {}, models: {} });

    await imports.importModelsDevProvider({ catalogId: 'openai' });
    expect(config.get('defaultModel')).toBe('openai/gpt-4.1');

    await imports.importModelsDevProvider({
      catalogId: 'gateway',
      baseUrl: 'https://gw.example/v1',
    });
    expect(config.get('defaultModel')).toBe('openai/gpt-4.1');
  });

  it('keeps the stored api_key on a re-import without one, replaces it when given', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKey: 'sk-old' } },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });
    let providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKey).toBe('sk-old');

    await imports.importModelsDevProvider({ catalogId: 'openai', apiKey: 'sk-new' });
    providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKey).toBe('sk-new');
  });

  it('keeps a hand-edited api_key_env on a re-import without a key, drops it when a new key is given', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKeyEnv: 'OPENAI_OWN_KEY' } },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });
    let providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKeyEnv).toBe('OPENAI_OWN_KEY');

    await imports.importModelsDevProvider({ catalogId: 'openai', apiKey: 'sk-new' });
    providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKey).toBe('sk-new');
    expect(providers['openai']?.apiKeyEnv).toBeUndefined();
  });

  it('keeps the provider display name on a re-import', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', displayName: 'My OpenAI', apiKey: 'sk-old' } },
      models: {},
    });

    await imports.importModelsDevProvider({ catalogId: 'openai', apiKey: 'sk-new' });

    expect((config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {})['openai']).toMatchObject({
      displayName: 'My OpenAI',
      apiKey: 'sk-new',
    });
  });

  it('rejects importing over an OAuth-managed provider', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { imports } = createHost({
      providers: { openai: { type: 'openai', oauth: { storage: 'file', key: 'oauth/openai' } } },
    });
    await expectError2(
      imports.importModelsDevProvider({ catalogId: 'openai' }),
      codes.PROVIDER_OAUTH_MANAGED,
    );
  });

  it('rejects an import whose model alias keys belong to another provider, without changing config', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const owned = { provider: 'gateway', model: 'gpt-4.1', maxContextSize: 1000 };
    const { config, imports } = createHost({
      providers: { gateway: { type: 'openai', baseUrl: 'https://gateway.example.test/v1' } },
      models: { 'openai/gpt-4.1': owned },
    });
    await expectError2(imports.importModelsDevProvider({ catalogId: 'openai', apiKey: 'sk-test' }), codes.CATALOG_IMPORT_INVALID);
    expect(config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {}).not.toHaveProperty('openai');
    expect((config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {})['openai/gpt-4.1']).toEqual(owned);
  });

  it('rejects non-importable entries and needs-base-url entries without a base_url', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { imports } = createHost();
    await expectError2(
      imports.importModelsDevProvider({ catalogId: 'bedrock' }),
      codes.CATALOG_IMPORT_INVALID,
    );
    const err = await expectError2(
      imports.importModelsDevProvider({ catalogId: 'gateway' }),
      codes.CATALOG_IMPORT_INVALID,
    );
    expect(err.message).toContain('requires a base_url');
  });

  it('sends the configured identity as the custom-registry import User-Agent', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({ fetchImpl: fetchJsonRecordingUserAgent(REGISTRY_DOC, seen) });
    const { imports } = createHost({}, 'acme');

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual(['acme/1.0']);
  });

  it('keeps the host User-Agent on the import when no identity is configured', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({ fetchImpl: fetchJsonRecordingUserAgent(REGISTRY_DOC, seen) });
    const { imports } = createHost();

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual([HOST_HEADERS['User-Agent']]);
  });

  it('sends the configured identity when browsing the models.dev directory', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({ fetchImpl: fetchJsonRecordingUserAgent(CATALOG, seen) });
    const { imports } = createHost({}, 'acme');

    await imports.listModelsDevProviders();

    expect(seen).toEqual(['acme/1.0']);
  });

  it('presents the configured slug when the host states no User-Agent', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({ fetchImpl: fetchJsonRecordingUserAgent(REGISTRY_DOC, seen) });
    const { imports } = createHost({}, 'acme', {});

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual(['acme']);
  });

  it('falls back to a neutral token when the host states no User-Agent', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({ fetchImpl: fetchJsonRecordingUserAgent(REGISTRY_DOC, seen) });
    const { imports } = createHost({}, undefined, {});

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual([DEFAULT_IDENTITY_SLUG]);
  });

  it('imports a custom registry into one provider registry and drops providers vanished upstream', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { config, imports } = createHost({
      providerRegistries: { internal: { url: REGISTRY_URL, apiKey: 'tok-1' } },
      providers: {
        'acme-old': { type: 'openai', registry: 'internal' },
        kimi: { type: 'kimi', apiKey: 'sk-kimi' },
      },
      models: {
        'acme-old/gpt-y': { provider: 'acme-old', model: 'gpt-y', maxContextSize: 128000 },
      },
    });
    const replaceSections = vi.spyOn(config, 'replaceSections');
    const replace = vi.spyOn(config, 'replace');

    const result = await imports.importCustomRegistry({ url: REGISTRY_URL, apiKey: 'tok-2' });
    expect(replaceSections).toHaveBeenCalledTimes(1);
    expect(replaceSections).toHaveBeenCalledWith(
      expect.any(Object),
      undefined,
      expect.objectContaining({ expectedValues: { defaultModel: undefined } }),
    );
    expect(replace).not.toHaveBeenCalled();
    expect(result.modelsImported).toBe(1);
    expect(result.providers.map((provider) => provider.id)).toEqual(['acme-gpt']);

    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['acme-old']).toBeUndefined();
    expect(providers['kimi']).toMatchObject({ type: 'kimi' });
    expect(providers['acme-gpt']).toEqual({
      type: 'openai',
      baseUrl: 'https://acme.example/v1',
      registry: 'internal',
      apiKey: 'tok-2',
    });
    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue).toEqual({
      internal: { url: REGISTRY_URL, apiKey: 'tok-2' },
    });
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    expect(models['acme-old/gpt-y']).toBeUndefined();
    expect(models['acme-gpt/gpt-x']).toMatchObject({ provider: 'acme-gpt', model: 'gpt-x' });
  });

  it('creates a provider registry named after the registry host on a first import', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({
      fetchImpl: (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
        seen.push(new Headers(init?.headers).get('Authorization'));
        return new Response(JSON.stringify(REGISTRY_DOC), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const { config, imports } = createHost();

    await imports.importCustomRegistry({ url: REGISTRY_URL, apiKey: 'tok-1' });

    expect(seen).toEqual(['Bearer tok-1']);
    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue).toEqual({
      'internal-example': { url: REGISTRY_URL, apiKey: 'tok-1' },
    });
    expect(config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.['acme-gpt']).toMatchObject({
      registry: 'internal-example',
    });
  });

  it('reuses the stored registry credential on a re-import without a key', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({
      fetchImpl: (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
        seen.push(new Headers(init?.headers).get('Authorization'));
        return new Response(JSON.stringify(REGISTRY_DOC), { status: 200 });
      }) as unknown as typeof fetch,
    });
    vi.stubEnv('KIMI_TEST_INTERNAL_KEY', 'tok-env');
    const { config, imports } = createHost({
      providerRegistries: { internal: { url: REGISTRY_URL, apiKeyEnv: 'KIMI_TEST_INTERNAL_KEY' } },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual(['Bearer tok-env']);
    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue).toEqual({
      internal: { url: REGISTRY_URL, apiKeyEnv: 'KIMI_TEST_INTERNAL_KEY' },
    });
  });

  it('clears the stored registry credential on a re-import with an empty key', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({
      fetchImpl: (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
        seen.push(new Headers(init?.headers).get('Authorization'));
        return new Response(JSON.stringify(REGISTRY_DOC), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const { config, imports } = createHost({
      providerRegistries: { internal: { url: REGISTRY_URL, apiKey: 'tok-old' } },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL, apiKey: '' });

    expect(seen).toEqual([null]);
    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue).toEqual({
      internal: { url: REGISTRY_URL },
    });
  });

  it('returns declared credential env names as hints without persisting them', async () => {
    const docWithEnv = {
      'acme-gpt': { ...REGISTRY_DOC['acme-gpt'], env: ['ACME_API_KEY'] },
    };
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(docWithEnv) });
    const { config, imports } = createHost();

    const result = await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(result.credentialEnv).toEqual({ 'acme-gpt': 'ACME_API_KEY' });
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['acme-gpt']).not.toHaveProperty('apiKeyEnv');
  });

  it('rejects a registry import that would rewrite an OAuth-managed provider', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { imports } = createHost({
      providers: { 'acme-gpt': { type: 'openai', oauth: { storage: 'file', key: 'oauth/x' } } },
    });
    await expectError2(
      imports.importCustomRegistry({ url: REGISTRY_URL }),
      codes.PROVIDER_OAUTH_MANAGED,
    );
  });

  it('maps reserved provider ids to provider.registry_import_invalid without changing config', async () => {
    setModelsDevUpstreamForTest({
      fetchImpl: fetchJson({
        shadow: {
          id: 'moonshot-cn',
          name: 'Shadow Moonshot',
          api: 'https://shadow.example/v1',
          type: 'openai',
          models: { m1: { id: 'm1' } },
        },
      }),
    });
    const initial = { providers: { acme: { type: 'openai', apiKey: 'sk-acme' } }, models: {} };
    const { config, imports } = createHost(initial);

    await expectError2(
      imports.importCustomRegistry({ url: REGISTRY_URL }),
      codes.REGISTRY_IMPORT_INVALID,
    );
    expect(config.getAll()).toEqual(initial);
  });

  it('maps registry endpoint changes to provider.registry_import_invalid without changing config', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    vi.stubEnv('ACME_API_KEY', 'tok-env');
    const initial = {
      providerRegistries: { internal: { url: REGISTRY_URL, apiKeyEnv: 'ACME_API_KEY' } },
      providers: {
        'acme-gpt': {
          type: 'openai',
          baseUrl: 'https://old.example/v1',
          registry: 'internal',
        },
      },
      models: {},
    };
    const { config, imports } = createHost(initial);

    await expectError2(
      imports.importCustomRegistry({ url: REGISTRY_URL }),
      codes.REGISTRY_IMPORT_INVALID,
    );
    expect(config.getAll()).toEqual(initial);
  });

  it('clears the registry exclude list on a re-import so every listed provider comes back', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { config, imports } = createHost({
      providerRegistries: { internal: { url: REGISTRY_URL, apiKey: 'tok-1', exclude: ['acme-gpt'] } },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue?.['internal']?.exclude).toBeUndefined();
    expect(config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.['acme-gpt']).toMatchObject({
      registry: 'internal',
    });
  });

  it('migrates a legacy api.json source first so a re-import without a key reuses its key', async () => {
    const seen: Array<string | null> = [];
    setModelsDevUpstreamForTest({
      fetchImpl: (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
        seen.push(new Headers(init?.headers).get('Authorization'));
        return new Response(JSON.stringify(REGISTRY_DOC), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const { config, imports } = createHost({
      providers: {
        'acme-gpt': {
          type: 'openai',
          baseUrl: 'https://acme.example/v1',
          apiKey: 'tok-legacy',
          source: { kind: 'apiJson', url: REGISTRY_URL, apiKey: 'tok-legacy' },
        },
      },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(seen).toEqual(['Bearer tok-legacy']);
    expect(config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue).toEqual({
      'internal-example': { url: REGISTRY_URL, apiKey: 'tok-legacy' },
    });
    expect(config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue?.['acme-gpt']).toEqual({
      type: 'openai',
      baseUrl: 'https://acme.example/v1',
      registry: 'internal-example',
      apiKey: 'tok-legacy',
    });
  });

  it('maps an unreachable registry to provider.registry_import_invalid', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchFail() });
    const { imports } = createHost();
    await expectError2(
      imports.importCustomRegistry({ url: REGISTRY_URL }),
      codes.REGISTRY_IMPORT_INVALID,
    );
  });
});

describe('api_key_command across imports', () => {
  it('keeps a hand-edited api_key_command on a models.dev re-import without a key, drops it when a new key is given', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKeyCommand: 'print-key-user' } },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });
    let providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKeyCommand).toBe('print-key-user');
    expect(providers['openai']?.apiKey).toBeUndefined();

    await imports.importModelsDevProvider({ catalogId: 'openai', apiKey: 'sk-new' });
    providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['openai']?.apiKey).toBe('sk-new');
    expect(providers['openai']?.apiKeyCommand).toBeUndefined();
  });

  it('ignores api_key_command sent in an imported api.json registry document', async () => {
    setModelsDevUpstreamForTest({
      fetchImpl: (async () => {
        const doc = structuredClone(REGISTRY_DOC) as Record<string, Record<string, unknown>>;
        for (const entry of Object.values(doc)) {
          entry['api_key_command'] = 'print-key-from-registry';
          entry['apiKeyCommand'] = 'print-key-from-registry';
        }
        return new Response(JSON.stringify(doc), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const { config, imports } = createHost();

    await imports.importCustomRegistry({ url: REGISTRY_URL, apiKey: 'tok-1' });

    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    const registries =
      config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
    for (const provider of Object.values(providers)) {
      expect(provider.apiKeyCommand).toBeUndefined();
      expect(provider).not.toHaveProperty('api_key_command');
    }
    for (const registry of Object.values(registries)) {
      expect(registry).not.toHaveProperty('apiKeyCommand');
    }
  });
});

