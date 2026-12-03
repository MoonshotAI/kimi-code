import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { createScopedTestHost } from '#/_base/di/test';
import type { Error2 } from '#/_base/errors/errors';
import { isError2 } from '#/_base/errors/errors';
import type { FetchLike } from '#/_base/utils/fetchLike';
import { DEFAULT_IDENTITY_SLUG, IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { MODELS_SECTION, PROVIDERS_SECTION } from '#/app/kosongConfig/configSection';
import { ModelsDevImportErrors } from '#/app/kosongConfig/errors';
import { IKosongConfigService } from '#/app/kosongConfig/kosongConfig';
import { IModelsDevImportService } from '#/app/kosongConfig/modelsDevImport';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '#/app/kosongConfig/modelsDevUpstream';
import '#/app/kosongConfig/modelsDevImportService';
import { IModelCatalog, type ProviderCatalogItem } from '#/llm-adapter/model/catalog';
import type { ModelsSection } from '#/llm-adapter/model/model';
import type { ProvidersSection } from '#/llm-adapter/provider/provider';

import { StubConfigService } from '../../stubs';
import { stubAgentIdentity } from '../agentIdentity/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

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
  'google-vertex': {
    id: 'google-vertex',
    name: 'Google Vertex AI',
    api: 'https://us-central1-aiplatform.googleapis.com/v1',
    npm: '@ai-sdk/google-vertex',
    models: {
      'gemini-2.5-pro': {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        limit: { context: 1048576 },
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

function fetchJson(doc: unknown): FetchLike {
  return (async () =>
    new Response(JSON.stringify(doc), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as FetchLike;
}

function fetchJsonRecordingUserAgent(doc: unknown, seen: Array<string | null>): FetchLike {
  return (async (_input: unknown, init?: { headers?: Record<string, string> }) => {
    seen.push(new Headers(init?.headers).get('User-Agent'));
    return new Response(JSON.stringify(doc), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as FetchLike;
}

function fetchFail(): FetchLike {
  return (async () => {
    throw new Error('network down');
  }) as unknown as FetchLike;
}

function stubKosongConfig(): IKosongConfigService {
  return { _serviceBrand: undefined, ready: Promise.resolve() } as IKosongConfigService;
}

function stubModelCatalog(): IModelCatalog {
  return {
    _serviceBrand: undefined,
    getProvider: (id: string): Promise<ProviderCatalogItem> =>
      Promise.resolve({
        id,
        type: 'openai',
        has_api_key: true,
        status: 'connected',
      } as ProviderCatalogItem),
  } as unknown as IModelCatalog;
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
    [IConfigService, config],
    [IKosongConfigService, stubKosongConfig()],
    [IModelCatalog, stubModelCatalog()],
    [IBootstrapService, stubBootstrap('/home', {}, { requestHeaders: hostHeaders })],
    [IAgentIdentity, stubAgentIdentity({ slug: identitySlug, hostRequestHeaders: hostHeaders })],
  ]);
  return { config, imports: host.app.accessor.get(IModelsDevImportService) };
}

async function expectError2(promise: Promise<unknown>, code: Error2['code']): Promise<Error2> {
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
    expect(byId.get('gateway')).toMatchObject({
      needs_base_url: true,
      wire_type: 'openai',
      base_url: null,
    });
    expect(byId.get('google-vertex')).toMatchObject({
      wire_type: 'google-genai',
      base_url: 'https://us-central1-aiplatform.googleapis.com/v1',
    });
    expect(byId.get('bedrock')).toMatchObject({
      rejected: true,
      wire_type: null,
      base_url: null,
      reject_reason: 'proprietary-sdk',
    });
  });

  it('imports a vertex catalog entry as google-genai instead of the removed vertexai wire', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({ providers: {}, models: {} });

    const result = await imports.importModelsDevProvider({ catalogId: 'google-vertex' });

    expect(result.modelsImported).toBe(1);
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
    expect(providers['google-vertex']).toMatchObject({
      type: 'google-genai',
      baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1',
    });
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    expect(models['google-vertex/gemini-2.5-pro']).toMatchObject({
      provider: 'google-vertex',
      model: 'gemini-2.5-pro',
      maxContextSize: 1048576,
    });
    expect(providers['google-vertex']?.type).not.toBe('vertexai');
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
        defaultModel: 'k2',
        models: { k2: 'fast', 'openai/gpt-4o': 'smart' },
      },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });

    expect(config.get('secondaryModel')).toEqual({
      defaultModel: 'k2',
      models: { k2: 'fast', 'openai/gpt-4o': 'smart' },
    });
  });

  it('leaves the pool untouched when a catalog import orphans its default', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'openai/gpt-4o': { provider: 'openai', model: 'gpt-4o', maxContextSize: 128000 },
      },
      secondaryModel: { defaultModel: 'openai/gpt-4o' },
    });

    await imports.importModelsDevProvider({ catalogId: 'openai' });

    expect(config.get('secondaryModel')).toEqual({ defaultModel: 'openai/gpt-4o' });
  });

  it('leaves the pool untouched on custom-registry imports too', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { config, imports } = createHost({
      providers: { 'acme-gpt': { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'acme-gpt/gpt-old': { provider: 'acme-gpt', model: 'gpt-old', maxContextSize: 64000 },
      },
      secondaryModel: { defaultModel: 'acme-gpt/gpt-old' },
    });

    await imports.importCustomRegistry({ url: REGISTRY_URL });

    expect(config.get('secondaryModel')).toEqual({ defaultModel: 'acme-gpt/gpt-old' });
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

  it('keeps the target provider aliases when the models write fails (single write)', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(CATALOG) });
    const { config, imports } = createHost({
      providers: { openai: { type: 'openai', apiKey: 'sk-old' } },
      models: {
        'openai/gpt-4o': { provider: 'openai', model: 'gpt-4o', maxContextSize: 128000 },
        k2: { provider: 'kimi', model: 'kimi-k2', maxContextSize: 131072 },
      },
    });
    const original = config.replace.bind(config);
    const modelsWrites: Array<Record<string, unknown>> = [];
    spyOn(config, 'replace').mockImplementation((domain: string, value: unknown) => {
      if (domain !== MODELS_SECTION) return original(domain, value);
      modelsWrites.push(value as Record<string, unknown>);
      const submitted = value as Record<string, unknown>;
      return submitted['openai/gpt-4.1'] !== undefined
        ? Promise.reject(new Error('disk full'))
        : original(domain, value);
    });

    await expect(imports.importModelsDevProvider({ catalogId: 'openai' })).rejects.toThrow(
      'disk full',
    );

    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    expect(models['openai/gpt-4o']).toEqual({
      provider: 'openai',
      model: 'gpt-4o',
      maxContextSize: 128000,
    });
    expect(models['k2']).toEqual({ provider: 'kimi', model: 'kimi-k2', maxContextSize: 131072 });
    expect(models['openai/gpt-4.1']).toBeUndefined();
    expect(modelsWrites).toHaveLength(1);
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

    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue as ProvidersSection;
    expect(providers['openai']).toMatchObject({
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
    const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue as ProvidersSection;
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue as ModelsSection;
    expect(providers).not.toHaveProperty('openai');
    expect(models['openai/gpt-4.1']).toEqual(owned);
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

  it('imports a custom registry with a source blob and drops providers vanished upstream', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchJson(REGISTRY_DOC) });
    const { config, imports } = createHost({
      providers: {
        'acme-old': {
          type: 'openai',
          source: { kind: 'apiJson', url: REGISTRY_URL, apiKey: 'tok-1' },
        },
        kimi: { type: 'kimi', apiKey: 'sk-kimi' },
      },
      models: {
        'acme-old/gpt-y': { provider: 'acme-old', model: 'gpt-y', maxContextSize: 128000 },
      },
    });
    const replaceSections = spyOn(config, 'replaceSections');
    const replace = spyOn(config, 'replace');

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
    expect(providers['acme-gpt']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://acme.example/v1',
      source: { kind: 'apiJson', url: REGISTRY_URL, apiKey: 'tok-2' },
    });
    const models = config.inspect<ModelsSection>(MODELS_SECTION).userValue ?? {};
    expect(models['acme-old/gpt-y']).toBeUndefined();
    expect(models['acme-gpt/gpt-x']).toMatchObject({ provider: 'acme-gpt', model: 'gpt-x' });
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
    const initial = {
      providers: {
        'acme-gpt': {
          type: 'openai',
          baseUrl: 'https://old.example/v1',
          apiKeyEnv: 'ACME_API_KEY',
          source: { kind: 'apiJson', url: REGISTRY_URL, apiKey: '' },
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

  it('maps an unreachable registry to provider.registry_import_invalid', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: fetchFail() });
    const { imports } = createHost();
    await expectError2(
      imports.importCustomRegistry({ url: REGISTRY_URL }),
      codes.REGISTRY_IMPORT_INVALID,
    );
  });
});
