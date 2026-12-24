import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { createModelCatalog, type ModelCatalog } from '@moonshot-ai/testkit/services';
import { parse as parseToml } from 'smol-toml';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/modelsDevUpstream';
import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders } from './helpers/auth';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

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
        limit: { context: 1047576, input: 1047576, output: 32768 },
        tool_call: true,
        reasoning: false,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
      'gpt-4o-mini': {
        id: 'gpt-4o-mini',
        name: 'GPT-4o mini',
        limit: { context: 128000 },
        tool_call: true,
        modalities: { input: ['text'], output: ['text'] },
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
        name: 'Claude Sonnet',
        limit: { context: 200000 },
        tool_call: true,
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
        tool_call: true,
        modalities: { input: ['text'], output: ['text'] },
      },
    },
  },
  'empty-models': {
    id: 'empty-models',
    name: 'Empty',
    api: 'https://empty.example/v1',
    npm: '@ai-sdk/openai',
    models: {},
  },
} as const;

const MANAGED_OPENAI_TOML = [
  '[providers.openai]',
  'type = "openai"',
  'api_key = "sk-managed"',
  'oauth = { storage = "file", key = "oauth/openai" }',
  '',
].join('\n');

const DEFAULTED_TOML = [
  'default_provider = "kimi"',
  'default_model = "k2"',
  '',
  '[providers.kimi]',
  'type = "kimi"',
  'api_key = "sk-test"',
  '',
  '[models.k2]',
  'provider = "kimi"',
  'model = "kimi-k2"',
  'max_context_size = 131072',
  '',
].join('\n');

function catalogFetchFail(): typeof fetch {
  return (async () => {
    throw new Error('network down');
  }) as unknown as typeof fetch;
}

describe('server-v2 /api/v1 catalog browse + import endpoints', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;
  let modelsDev: ModelCatalog;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-catalog-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(() => {
    resetModelsDevUpstreamForTest();
    modelsDev = createModelCatalog();
    modelsDev.providers(CATALOG);
    setModelsDevUpstreamForTest({ fetchImpl: modelsDev.fetch });
  });

  afterEach(() => {
    resetModelsDevUpstreamForTest();
    const problems = modelsDev.problems();
    if (problems.length > 0) throw new Error(`The fake models.dev catalog saw: ${problems.join('; ')}`);
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  async function boot(toml?: string): Promise<void> {
    await writeFile(join(home as string, 'config.toml'), toml ?? '', 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
  }

  async function getJson<T>(path: string): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function postJson<T>(
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: authHeaders(
        server as RunningServer,
        body === undefined ? {} : { 'content-type': 'application/json' },
      ),
      body: body === undefined ? undefined : JSON.stringify(body),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function putJson<T>(path: string, body: unknown): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'PUT',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function readConfigToml(): Promise<Record<string, unknown>> {
    const text = await readFile(join(home as string, 'config.toml'), 'utf-8');
    return parseToml(text) as Record<string, unknown>;
  }

  it('lists pruned directory entries with import eligibility resolved', async () => {
    await boot();
    const { status, body } = await getJson<{ items: Array<Record<string, unknown>> }>(
      '/api/v1/catalog/providers',
    );
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    const byId = new Map(body.data.items.map((item) => [item['id'], item]));

    const openai = byId.get('openai') as Record<string, unknown>;
    expect(openai['name']).toBe('OpenAI');
    expect(openai['wire_type']).toBe('openai');
    expect(openai['needs_base_url']).toBe(false);
    expect(openai['rejected']).toBe(false);
    expect(openai['reject_reason']).toBeNull();
    expect(openai['env_key']).toBe('OPENAI_API_KEY');
    const models = openai['models'] as Array<Record<string, unknown>>;
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      id: 'gpt-4.1',
      name: 'GPT-4.1',
      max_context_size: 1047576,
      reasoning: false,
    });
    expect(models[0]?.['capabilities']).toEqual(['image_in', 'tool_use']);

    const bedrock = byId.get('bedrock') as Record<string, unknown>;
    expect(bedrock['rejected']).toBe(true);
    expect(bedrock['reject_reason']).toBe('proprietary-sdk');
    expect(bedrock['wire_type']).toBeNull();

    const gateway = byId.get('gateway') as Record<string, unknown>;
    expect(gateway['rejected']).toBe(false);
    expect(gateway['needs_base_url']).toBe(true);
    expect(gateway['wire_type']).toBe('openai');
  });

  it('lists thinking levels, off effort, always-thinking and max output for catalog models that declare them', async () => {
    resetModelsDevUpstreamForTest();
    modelsDev = createModelCatalog();
    modelsDev.providers({
      thinker: {
        id: 'thinker',
        name: 'Thinker',
        api: 'https://thinker.example/v1',
        npm: '@ai-sdk/openai',
        models: {
          'think-1': {
            id: 'think-1',
            limit: { context: 262144, output: 32768 },
            tool_call: true,
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }],
            modalities: { input: ['text', 'image', 'video'], output: ['text'] },
          },
          'always-1': {
            id: 'always-1',
            limit: { context: 200000 },
            tool_call: true,
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
            modalities: { input: ['text'], output: ['text'] },
          },
          'plain-1': {
            id: 'plain-1',
            limit: { context: 128000 },
            tool_call: true,
            modalities: { input: ['text'], output: ['text'] },
          },
        },
      },
    });
    setModelsDevUpstreamForTest({ fetchImpl: modelsDev.fetch });
    await boot();
    const { status, body } = await getJson<{ items: Array<Record<string, unknown>> }>(
      '/api/v1/catalog/providers',
    );
    expect(status).toBe(200);
    const thinker = body.data.items.find((item) => item['id'] === 'thinker') as Record<string, unknown>;
    const models = thinker['models'] as Array<Record<string, unknown>>;
    const think = models.find((model) => model['id'] === 'think-1');
    expect(think).toMatchObject({
      max_output_size: 32768,
      support_efforts: ['low', 'high', 'max'],
      off_effort: 'none',
    });
    expect(think?.['capabilities']).toEqual(['image_in', 'video_in', 'thinking', 'tool_use']);
    const always = models.find((model) => model['id'] === 'always-1');
    expect(always?.['capabilities']).toEqual(['always_thinking', 'tool_use']);
    expect(always).not.toHaveProperty('off_effort');
    const plain = models.find((model) => model['id'] === 'plain-1');
    expect(plain).not.toHaveProperty('max_output_size');
    expect(plain).not.toHaveProperty('support_efforts');
    expect(plain).not.toHaveProperty('off_effort');
  });

  it('serves the second request from the in-memory cache', async () => {
    await boot();
    const first = await getJson('/api/v1/catalog/providers');
    const second = await getJson('/api/v1/catalog/providers');
    expect(first.body.code).toBe(0);
    expect(second.body.code).toBe(0);
    expect(modelsDev.requests('catalog')).toHaveLength(1);
  });

  it('falls back to the stale cache when a refetch fails', async () => {
    const t0 = 1_000_000;
    let now = t0;
    setModelsDevUpstreamForTest({ now: () => now });

    await boot();
    const first = await getJson<{ items: unknown[] }>('/api/v1/catalog/providers');
    expect(first.body.code).toBe(0);

    now = t0 + 11 * 60 * 1000;
    setModelsDevUpstreamForTest({ fetchImpl: catalogFetchFail() });
    const second = await getJson<{ items: unknown[] }>('/api/v1/catalog/providers');
    expect(second.body.code).toBe(0);
    expect(second.body.data.items.length).toBe(first.body.data.items.length);
  });

  it('answers 50004 when the fetch fails and no cache or snapshot exists', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: catalogFetchFail() });
    await boot();
    const { status, body } = await getJson('/api/v1/catalog/providers');
    expect(status).toBe(200);
    expect(body.code).toBe(50004);
    expect(body.msg).toContain('unavailable');
  });

  it('gets a single directory entry by id', async () => {
    await boot();
    const { status, body } = await getJson<Record<string, unknown>>(
      '/api/v1/catalog/providers/openai',
    );
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data['id']).toBe('openai');
    expect(body.data['wire_type']).toBe('openai');
  });

  it('answers 40417 for an unknown catalog id', async () => {
    await boot();
    const { body } = await getJson('/api/v1/catalog/providers/nope');
    expect(body.code).toBe(40417);
  });

  it('imports a catalog entry as a provider with all model aliases', async () => {
    await boot();
    const { status, body } = await postJson<{
      provider: Record<string, unknown>;
      models_imported: number;
    }>('/api/v1/providers:import_catalog', { catalog_id: 'openai', api_key: 'sk-imported' });
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data.models_imported).toBe(2);
    expect(body.data.provider).toMatchObject({
      id: 'openai',
      type: 'openai',
      base_url: 'https://api.openai.com/v1',
      has_api_key: true,
    });

    const config = await readConfigToml();
    const providers = config['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['openai']).toMatchObject({
      type: 'openai',
      base_url: 'https://api.openai.com/v1',
      api_key: 'sk-imported',
    });
    const models = config['models'] as Record<string, Record<string, unknown>>;
    expect(models['openai/gpt-4.1']).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      max_context_size: 1047576,
      max_input_size: 1047576,
      max_output_size: 32768,
      display_name: 'GPT-4.1',
    });
    expect(models['openai/gpt-4.1']?.['capabilities']).toEqual(['image_in', 'tool_use']);
    expect(models['openai/gpt-4o-mini']).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' });
  });

  it('never touches the global default pointers on import', async () => {
    await boot(DEFAULTED_TOML);
    const { status } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-imported',
    });
    expect(status).toBe(201);
    const config = await readConfigToml();
    expect(config['default_provider']).toBe('kimi');
    expect(config['default_model']).toBe('k2');
  });

  it('seeds the global default_model from the first catalog model on a fresh setup', async () => {
    await boot();
    const { status } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-imported',
    });
    expect(status).toBe(201);
    const config = await readConfigToml();
    expect(config['default_model']).toBe('openai/gpt-4.1');
  });

  it('re-imports an existing id as a refresh: credentials replaced, stale aliases dropped', async () => {
    await boot(DEFAULTED_TOML);
    const first = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-one',
    });
    expect(first.status).toBe(201);

    const before = await readConfigToml();
    const models = before['models'] as Record<string, unknown>;
    models['openai/retired'] = { provider: 'openai', model: 'retired', max_context_size: 1 };
    const { stringify: stringifyToml } = await import('smol-toml');
    await writeFile(join(home as string, 'config.toml'), stringifyToml(before), 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();

    const second = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-two',
    });
    expect(second.status).toBe(201);

    const after = await readConfigToml();
    const providers = after['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['openai']?.['api_key']).toBe('sk-two');
    const afterModels = after['models'] as Record<string, unknown>;
    expect(afterModels['openai/retired']).toBeUndefined();
    expect(afterModels['openai/gpt-4.1']).toBeDefined();
    expect(afterModels['k2']).toBeDefined();
  });

  it('keeps the stored api_key when a re-import omits it (tri-state like PUT)', async () => {
    await boot(DEFAULTED_TOML);
    const first = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-one',
    });
    expect(first.status).toBe(201);

    const second = await postJson<{ provider: { has_api_key: boolean } }>(
      '/api/v1/providers:import_catalog',
      { catalog_id: 'openai' },
    );
    expect(second.status).toBe(201);
    expect(second.body.data.provider.has_api_key).toBe(true);

    const after = await readConfigToml();
    const providers = after['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['openai']?.['api_key']).toBe('sk-one');
  });

  it('sets, keeps and clears the provider display name on import (tri-state like PUT)', async () => {
    await boot();
    const named = await postJson<{ provider: Record<string, unknown> }>('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-one',
      display_name: 'OpenAI (work)',
    });
    expect(named.status).toBe(201);
    expect(named.body.data.provider['display_name']).toBe('OpenAI (work)');

    const reimported = await postJson('/api/v1/providers:import_catalog', { catalog_id: 'openai' });
    expect(reimported.status).toBe(201);
    let providers = (await readConfigToml())['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['openai']?.['display_name']).toBe('OpenAI (work)');

    const cleared = await postJson('/api/v1/providers:import_catalog', { catalog_id: 'openai', display_name: '' });
    expect(cleared.status).toBe(201);
    providers = (await readConfigToml())['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['openai']).not.toHaveProperty('display_name');
  });

  it('answers 40417 for prototype-chain catalog ids (constructor/__proto__)', async () => {
    await boot();
    const first = await getJson('/api/v1/catalog/providers/constructor');
    expect(first.body.code).toBe(40417);
    const second = await getJson('/api/v1/catalog/providers/__proto__');
    expect(second.body.code).toBe(40417);
  });

  it('honors the id override for the local provider id', async () => {
    await boot();
    const { status, body } = await postJson<{ provider: Record<string, unknown> }>(
      '/api/v1/providers:import_catalog',
      { catalog_id: 'openai', api_key: 'sk-x', id: 'my-oai' },
    );
    expect(status).toBe(201);
    expect(body.data.provider['id']).toBe('my-oai');
    const config = await readConfigToml();
    const providers = config['providers'] as Record<string, unknown>;
    expect(providers['my-oai']).toBeDefined();
    expect(providers['openai']).toBeUndefined();
    const models = config['models'] as Record<string, unknown>;
    expect(models['my-oai/gpt-4.1']).toBeDefined();
  });

  it('answers 40004 for a rejected catalog entry', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'bedrock',
      api_key: 'sk-x',
    });
    expect(body.code).toBe(40004);
    expect(body.msg).toContain('proprietary-sdk');
  });

  it('answers 40004 when a needs-base-url entry is imported without one, 201 with one', async () => {
    await boot();
    const missing = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'gateway',
      api_key: 'sk-x',
    });
    expect(missing.body.code).toBe(40004);
    expect(missing.body.msg).toContain('base_url');

    const ok = await postJson<{ provider: Record<string, unknown> }>(
      '/api/v1/providers:import_catalog',
      { catalog_id: 'gateway', api_key: 'sk-x', base_url: 'https://gw.example/v1' },
    );
    expect(ok.status).toBe(201);
    expect(ok.body.data.provider['base_url']).toBe('https://gw.example/v1');
  });

  it('answers 40004 for an entry with no importable models', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'empty-models',
      api_key: 'sk-x',
    });
    expect(body.code).toBe(40004);
    expect(body.msg).toContain('no importable models');
  });

  it('answers 40003 when the target id is OAuth-managed', async () => {
    await boot(MANAGED_OPENAI_TOML);
    const { body } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-x',
    });
    expect(body.code).toBe(40003);
  });

  it('asks which catalog entry to import when none is named', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers:import_catalog', { api_key: 'sk-unused' });
    expect(body).toMatchObject({ code: 40001, msg: 'catalog_id is required for :import_catalog', data: null });
    expect(await readConfigToml()).toEqual({});
  });

  it('answers 40417 when importing an unknown catalog id', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'nope',
      api_key: 'sk-x',
    });
    expect(body.code).toBe(40417);
  });

  it('answers 50004 when the catalog is unavailable', async () => {
    setModelsDevUpstreamForTest({ fetchImpl: catalogFetchFail() });
    await boot();
    const { body } = await postJson('/api/v1/providers:import_catalog', {
      catalog_id: 'openai',
      api_key: 'sk-x',
    });
    expect(body.code).toBe(50004);
  });

  const REGISTRY_URL = 'https://internal.example/api.json';
  const REGISTRY_DOC = {
    'acme-claude': {
      id: 'acme-claude',
      name: 'Acme Claude',
      api: 'https://acme.example/anthropic',
      type: 'anthropic',
      models: {
        'claude-opus': {
          id: 'claude-opus',
          name: 'Claude Opus',
          limit: { context: 200000, output: 32000 },
          tool_call: true,
          reasoning: true,
          modalities: { input: ['text', 'image'], output: ['text'] },
          support_efforts: ['low', 'high'],
          default_effort: 'high',
        },
      },
    },
    'acme-gpt': {
      id: 'acme-gpt',
      name: 'Acme GPT',
      api: 'https://acme.example/v1',
      type: 'openai',
      models: {
        'gpt-x': { id: 'gpt-x', limit: { context: 128000 } },
      },
    },
    'bad-entry': { id: 'bad-entry' },
  } as const;

  function serveRegistry(doc: Readonly<Record<string, unknown>>): ModelCatalog {
    const registry = createModelCatalog();
    registry.providers(doc);
    setModelsDevUpstreamForTest({
      fetchImpl: (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return (url === REGISTRY_URL ? registry.fetch : modelsDev.fetch)(input, init);
      },
    });
    return registry;
  }

  it('imports every valid registry entry into one provider registry with full model metadata', async () => {
    const registry = serveRegistry(REGISTRY_DOC);
    await boot();
    const { status, body } = await postJson<{
      providers: Array<Record<string, unknown>>;
      models_imported: number;
    }>('/api/v1/providers:import_registry', { url: REGISTRY_URL, api_key: 'tok-1' });
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data.models_imported).toBe(2);
    expect(body.data.providers.map((p) => p['id']).toSorted()).toEqual(['acme-claude', 'acme-gpt']);
    expect(registry.requests('catalog').map((request) => request.authorization)).toEqual(['Bearer tok-1']);
    expect(() => registry.verify()).not.toThrow();

    const config = await readConfigToml();
    const providers = config['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['bad-entry']).toBeUndefined();
    expect(providers['acme-claude']).toEqual({
      type: 'anthropic',
      base_url: 'https://acme.example/anthropic',
      registry: 'internal-example',
      api_key: 'tok-1',
      display_name: 'Acme Claude',
    });
    expect(config['provider_registries']).toEqual({
      'internal-example': { url: REGISTRY_URL, api_key: 'tok-1' },
    });
    const models = config['models'] as Record<string, Record<string, unknown>>;
    expect(models['acme-claude/claude-opus']).toMatchObject({
      provider: 'acme-claude',
      model: 'claude-opus',
      max_context_size: 200000,
      display_name: 'Claude Opus',
      support_efforts: ['low', 'high'],
      default_effort: 'high',
    });
    expect(models['acme-claude/claude-opus']?.['capabilities']).toEqual([
      'tool_use',
      'thinking',
      'image_in',
    ]);
    expect(models['acme-gpt/gpt-x']).toMatchObject({
      max_context_size: 128000,
      capabilities: ['tool_use'],
    });
  });

  it('never touches the global default pointers or future thinking fields on registry import', async () => {
    serveRegistry(REGISTRY_DOC);
    await boot(`${DEFAULTED_TOML}\n[thinking]\nenabled = true\nfuture_option = "keep-me"\n`);
    const { status } = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(status).toBe(201);
    const config = await readConfigToml();
    expect(config['default_provider']).toBe('kimi');
    expect(config['default_model']).toBe('k2');
    expect(config['thinking']).toEqual({ enabled: true, future_option: 'keep-me' });
  });

  it('seeds the global default_model from the first registry model on a fresh setup', async () => {
    serveRegistry(REGISTRY_DOC);
    await boot();
    const { status } = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(status).toBe(201);
    const config = await readConfigToml();
    expect(config['default_model']).toBe('acme-claude/claude-opus');
  });

  it('re-imports the same URL as a refresh: vanished providers dropped, survivors rebuilt', async () => {
    serveRegistry(REGISTRY_DOC);
    await boot(DEFAULTED_TOML);
    const first = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(first.status).toBe(201);

    const before = await readConfigToml();
    const beforeModels = before['models'] as Record<string, Record<string, unknown>>;
    beforeModels['acme-gpt/gpt-x'] = {
      ...beforeModels['acme-gpt/gpt-x'],
      betaApi: true,
      max_context_size: 1,
    };
    const { stringify: stringifyToml } = await import('smol-toml');
    await writeFile(join(home as string, 'config.toml'), stringifyToml(before), 'utf-8');

    const slimDoc = { 'acme-gpt': REGISTRY_DOC['acme-gpt'] };
    serveRegistry(slimDoc);
    const second = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-2',
    });
    expect(second.status).toBe(201);

    const after = await readConfigToml();
    const providers = after['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['acme-claude']).toBeUndefined();
    expect(providers['acme-gpt']).toEqual({
      type: 'openai',
      base_url: 'https://acme.example/v1',
      registry: 'internal-example',
      api_key: 'tok-2',
      display_name: 'Acme GPT',
    });
    expect(after['provider_registries']).toEqual({
      'internal-example': { url: REGISTRY_URL, api_key: 'tok-2' },
    });
    const models = after['models'] as Record<string, Record<string, unknown>>;
    expect(models['acme-claude/claude-opus']).toBeUndefined();
    expect(models['acme-gpt/gpt-x']).toEqual({
      provider: 'acme-gpt',
      model: 'gpt-x',
      max_context_size: 128000,
      capabilities: ['tool_use'],
      display_name: 'gpt-x',
    });
    expect(after['default_model']).toBe('k2');
  });

  it('keeps a key rotated in settings across refreshes and fetches the registry with it', async () => {
    const slimDoc = { 'acme-gpt': REGISTRY_DOC['acme-gpt'] };
    const registry = serveRegistry(slimDoc);
    await boot();
    const imported = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(imported.status).toBe(201);

    const edited = await putJson<{ provider: unknown }>('/api/v1/providers/acme-gpt', {
      type: 'openai',
      base_url: 'https://acme.example/v1',
      api_key: 'tok-2',
      models: [{ model: 'gpt-x', max_context_size: 128000 }],
    });
    expect(edited.body.code).toBe(0);

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === REGISTRY_URL ? registry.fetch(input, init) : realFetch(input, init);
    });
    let refreshed: Awaited<ReturnType<typeof postJson<{ failed: unknown[] }>>>;
    try {
      refreshed = await postJson<{ failed: unknown[] }>('/api/v1/providers:refresh');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(refreshed.body.code).toBe(0);
    expect(refreshed.body.data.failed).toEqual([]);

    const after = await getJson<{ api_key?: string }>('/api/v1/providers/acme-gpt');
    expect(after.body.data.api_key).toBe('tok-2');
    expect(registry.requests('catalog').map((request) => request.authorization)).toEqual([
      'Bearer tok-1',
      'Bearer tok-2',
    ]);
  });

  it('keeps showing the provider id after resetting a registry provider name across refreshes', async () => {
    const slimDoc = { 'acme-gpt': REGISTRY_DOC['acme-gpt'] };
    const registry = serveRegistry(slimDoc);
    await boot();
    const imported = await postJson<{ providers: Array<Record<string, unknown>> }>(
      '/api/v1/providers:import_registry',
      { url: REGISTRY_URL, api_key: 'tok-1' },
    );
    expect(imported.status).toBe(201);
    expect(imported.body.data.providers[0]?.['display_name']).toBe('Acme GPT');

    const reset = await putJson<{ provider: Record<string, unknown> }>('/api/v1/providers/acme-gpt', {
      type: 'openai',
      base_url: 'https://acme.example/v1',
      display_name: '',
      models: [{ model: 'gpt-x', max_context_size: 128000 }],
    });
    expect(reset.body.code).toBe(0);
    let onDisk = await readConfigToml();
    expect(
      (onDisk['providers'] as Record<string, Record<string, unknown>>)['acme-gpt']?.['display_name'],
    ).toBe('acme-gpt');

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === REGISTRY_URL ? registry.fetch(input, init) : realFetch(input, init);
    });
    try {
      const refreshed = await postJson<{ failed: unknown[] }>('/api/v1/providers:refresh');
      expect(refreshed.body.code).toBe(0);
      expect(refreshed.body.data.failed).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }

    onDisk = await readConfigToml();
    expect(
      (onDisk['providers'] as Record<string, Record<string, unknown>>)['acme-gpt']?.['display_name'],
    ).toBe('acme-gpt');
    const after = await getJson<{ display_name?: string }>('/api/v1/providers/acme-gpt');
    expect(after.body.data.display_name).toBe('acme-gpt');
  });

  it('answers 40003 when a registry entry id is OAuth-managed', async () => {
    const managed = {
      'managed-one': {
        id: 'managed-one',
        name: 'Managed One',
        api: 'https://acme.example/v1',
        type: 'openai',
        models: { m: { id: 'm', limit: { context: 1 } } },
      },
    };
    const managedToml = [
      '[providers."managed-one"]',
      'type = "openai"',
      'api_key = "sk-managed"',
      'oauth = { storage = "file", key = "oauth/managed-one" }',
      '',
    ].join('\n');
    serveRegistry(managed);
    await boot(managedToml);
    const { body } = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(body.code).toBe(40003);
  });

  it('answers 40005 when the registry is unreachable', async () => {
    setModelsDevUpstreamForTest({
      fetchImpl: (async () => {
        throw new Error('connection refused');
      }) as unknown as typeof fetch,
    });
    await boot();
    const { body } = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(body.code).toBe(40005);
  });

  it('answers 40005 when the document has no valid entries', async () => {
    serveRegistry({ bad: { id: 'bad' } });
    await boot();
    const { body } = await postJson('/api/v1/providers:import_registry', {
      url: REGISTRY_URL,
      api_key: 'tok-1',
    });
    expect(body.code).toBe(40005);
    expect(body.msg).toContain('no importable providers');
  });

  it('answers 40001 when url is missing', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers:import_registry', { api_key: 'tok-1' });
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('url');
  });
});
