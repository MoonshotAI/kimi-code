import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { parse as parseToml } from 'smol-toml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders } from './helpers/auth';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: Array<{ path: string; message: string }>;
}

const DEFAULTED_TOML = [
  'default_provider = "openai"',
  'default_model = "gpt4o"',
  '',
  '[providers.kimi]',
  'type = "kimi"',
  'api_key = "sk-test"',
  '',
  '[providers.openai]',
  'type = "openai"',
  'api_key = "sk-openai"',
  '',
  '[models.k2]',
  'provider = "kimi"',
  'model = "kimi-k2"',
  'max_context_size = 131072',
  '',
  '[models.gpt4o]',
  'provider = "openai"',
  'model = "gpt-4o"',
  'max_context_size = 128000',
  '',
].join('\n');

const KEEP_DEFAULT_TOML = DEFAULTED_TOML.replace('default_provider = "openai"\n', '').replace(
  'default_model = "gpt4o"',
  'default_model = "k2"',
);

const DANGLING_DEFAULT_TOML = [
  'default_model = "gone"',
  '',
  '[providers.kimi]',
  'type = "kimi"',
  'api_key = "sk-test"',
  '',
].join('\n');

const POOL_TOML = [
  DEFAULTED_TOML,
  '[secondary_model.models]',
  'k2 = "fast"',
  'gpt4o = "smart"',
  '',
].join('\n');

const POOL_ONLY_DANGLING_TOML = [
  DEFAULTED_TOML,
  '[secondary_model.models]',
  'gpt4o = "smart"',
  '',
].join('\n');

const MANAGED_TOML = [
  '[providers."managed:kimi-code"]',
  'type = "kimi"',
  'api_key = ""',
  'base_url = "https://api.example.test/v1"',
  'oauth = { storage = "file", key = "oauth/kimi-code" }',
  '',
  '[models."managed:kimi-code/kimi-k2"]',
  'provider = "managed:kimi-code"',
  'model = "kimi-k2"',
  'max_context_size = 131072',
  '',
].join('\n');

const CREATE_BODY = {
  id: 'my-openai',
  type: 'openai',
  api_key: 'sk-test-openai',
  base_url: 'https://api.openai.example/v1',
  default_model: 'gpt-4.1',
  models: [
    {
      model: 'gpt-4.1',
      max_context_size: 1047576,
      display_name: 'GPT-4.1',
      capabilities: ['vision'],
      max_output_size: 32768,
    },
    { model: 'gpt-4o-mini', max_context_size: 128000 },
  ],
} as const;

const REPLACE_BODY = {
  type: 'openai',
  base_url: 'https://api.openai.example/v1',
  default_model: 'gpt-4.1',
  models: [
    { model: 'gpt-4.1', max_context_size: 1047576, display_name: 'GPT-4.1' },
    { model: 'gpt-4o-mini', max_context_size: 128000 },
  ],
} as const;

describe('server-v2 /api/v1 provider write endpoints', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-provider-write-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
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

  async function putJson<T>(
    path: string,
    body: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'PUT',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function deleteJson<T>(
    path: string,
  ): Promise<{ status: number; text: string; body: Envelope<T> | undefined }> {
    const res = await fetch(`${base}${path}`, {
      method: 'DELETE',
      headers: authHeaders(server as RunningServer),
    } as never);
    const text = await res.text();
    return {
      status: res.status,
      text,
      body: text.length === 0 ? undefined : (JSON.parse(text) as Envelope<T>),
    };
  }

  async function readConfigToml(): Promise<Record<string, unknown>> {
    const text = await readFile(join(home as string, 'config.toml'), 'utf-8');
    return parseToml(text) as Record<string, unknown>;
  }

  it('creates a provider with model aliases and persists them to config.toml', async () => {
    await boot();
    const { status, body } = await postJson<unknown>('/api/v1/providers', CREATE_BODY);
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      id: 'my-openai',
      type: 'openai',
      base_url: 'https://api.openai.example/v1',
      default_model: 'my-openai/gpt-4.1',
      has_api_key: true,
      status: 'connected',
      models: ['my-openai/gpt-4.1', 'my-openai/gpt-4o-mini'],
    });

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      'my-openai': {
        type: 'openai',
        api_key: 'sk-test-openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'my-openai/gpt-4.1',
      },
    });
    expect(onDisk['models']).toEqual({
      'my-openai/gpt-4.1': {
        provider: 'my-openai',
        model: 'gpt-4.1',
        max_context_size: 1047576,
        display_name: 'GPT-4.1',
        capabilities: ['vision'],
        max_output_size: 32768,
      },
      'my-openai/gpt-4o-mini': {
        provider: 'my-openai',
        model: 'gpt-4o-mini',
        max_context_size: 128000,
      },
    });

    const providers = await getJson<{ items: unknown[] }>('/api/v1/providers');
    expect(providers.body.data.items).toEqual([body.data]);

    const models = await getJson<{ items: unknown[] }>('/api/v1/models');
    expect(models.body.data.items).toEqual([
      {
        provider: 'my-openai',
        model: 'my-openai/gpt-4.1',
        display_name: 'GPT-4.1',
        max_context_size: 1047576,
        capabilities: ['vision'],
        fold: false,
      },
      {
        provider: 'my-openai',
        model: 'my-openai/gpt-4o-mini',
        display_name: 'gpt-4o-mini',
        max_context_size: 128000,
        fold: false,
      },
    ]);
  });

  it('creates a credential-less provider (env-resolved types may omit api_key)', async () => {
    await boot();
    const { status, body } = await postJson<unknown>('/api/v1/providers', {
      id: 'vertex',
      type: 'vertexai',
      models: [{ model: 'gemini-2.5-pro', max_context_size: 1048576 }],
    });
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      id: 'vertex',
      type: 'vertexai',
      default_model: 'vertex/gemini-2.5-pro',
      has_api_key: false,
      status: 'unconfigured',
      models: ['vertex/gemini-2.5-pro'],
    });
  });

  it('seeds the global default_model on a fresh setup (the provider default wins)', async () => {
    await boot();
    const { status } = await postJson<unknown>('/api/v1/providers', CREATE_BODY);
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['default_model']).toBe('my-openai/gpt-4.1');

    const config = await getJson<{ default_model: string | null }>('/api/v1/config');
    expect(config.body.data.default_model).toBe('my-openai/gpt-4.1');
    const auth = await getJson<{ models_ready: boolean }>('/api/v1/auth');
    expect(auth.body.data).toMatchObject({ models_ready: true });
  });

  it('seeds the first model when the create body names no provider default', async () => {
    await boot();
    const { status } = await postJson<unknown>('/api/v1/providers', {
      id: 'my-openai',
      type: 'openai',
      api_key: 'sk-test-openai',
      models: [
        { model: 'gpt-4o-mini', max_context_size: 128000 },
        { model: 'gpt-4.1', max_context_size: 1047576 },
      ],
    });
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['default_model']).toBe('my-openai/gpt-4o-mini');
  });

  it('keeps an existing global default_model on create', async () => {
    await boot(DEFAULTED_TOML);
    const { status } = await postJson<unknown>('/api/v1/providers', CREATE_BODY);
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['default_model']).toBe('gpt4o');
  });

  it('leaves even a dangling default_model untouched on create', async () => {
    await boot(DANGLING_DEFAULT_TOML);
    const { status } = await postJson<unknown>('/api/v1/providers', CREATE_BODY);
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['default_model']).toBe('gone');
  });

  it('rejects a duplicate provider id with 40921', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { body } = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      id: 'openai',
    });
    expect(body.code).toBe(40921);
    expect(body.data).toBeNull();

    const providers = await getJson<{ items: Array<{ id: string }> }>('/api/v1/providers');
    expect(providers.body.data.items.map((p) => p.id)).toEqual(['kimi', 'openai']);
  });

  it('accepts a Unicode provider id (Chinese + space)', async () => {
    await boot();
    const { status, body } = await postJson<{ id: string }>('/api/v1/providers', {
      ...CREATE_BODY,
      id: '测试 Kimi',
    });
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data.id).toBe('测试 Kimi');

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({ '测试 Kimi': { type: 'openai' } });
    expect(onDisk['models']).toMatchObject({
      '测试 Kimi/gpt-4.1': { provider: '测试 Kimi', model: 'gpt-4.1' },
    });
  });

  it('creates models with support_efforts and adaptive_thinking', async () => {
    await boot();
    const { status } = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      models: [
        {
          model: 'gpt-4.1',
          max_context_size: 1047576,
          support_efforts: ['low', 'max'],
          adaptive_thinking: true,
          protocol: 'openai_responses',
        },
      ],
    });
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toMatchObject({
      'my-openai/gpt-4.1': {
        support_efforts: ['low', 'max'],
        adaptive_thinking: true,
        protocol: 'openai_responses',
      },
    });
  });

  it('creates models with off_effort', async () => {
    await boot();
    const { status } = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      models: [
        {
          model: 'gpt-4.1',
          max_context_size: 1047576,
          support_efforts: ['low', 'high'],
          off_effort: 'none',
        },
      ],
    });
    expect(status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toMatchObject({
      'my-openai/gpt-4.1': { support_efforts: ['low', 'high'], off_effort: 'none' },
    });
  });

  it('updates off_effort on replace and keeps the stored one when a model omits it', async () => {
    await boot(
      [
        '[providers.openai]',
        'type = "openai"',
        'api_key = "sk-openai"',
        '',
        '[models."openai/gpt-4o"]',
        'provider = "openai"',
        'model = "gpt-4o"',
        'max_context_size = 128000',
        'support_efforts = ["low", "high"]',
        'off_effort = "none"',
        '',
        '[models."openai/gpt-4o-mini"]',
        'provider = "openai"',
        'model = "gpt-4o-mini"',
        'max_context_size = 128000',
        'support_efforts = ["low", "high"]',
        'off_effort = "none"',
        '',
      ].join('\n'),
    );
    const { status } = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      models: [
        { model: 'gpt-4o', max_context_size: 128000, support_efforts: ['low', 'high'], off_effort: 'minimal' },
        { model: 'gpt-4o-mini', max_context_size: 128000, support_efforts: ['low', 'high'] },
      ],
    });
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toMatchObject({
      'openai/gpt-4o': { off_effort: 'minimal' },
      'openai/gpt-4o-mini': { off_effort: 'none' },
    });
  });

  it('rejects invalid create bodies with 40001', async () => {
    await boot();
    const cases: Array<{ name: string; body: unknown; path?: string }> = [
      {
        name: 'id with illegal characters',
        body: { ...CREATE_BODY, id: 'bad!id' },
        path: 'id',
      },
      { name: 'unknown wire type', body: { ...CREATE_BODY, type: 'custom' }, path: 'type' },
      { name: 'empty models list', body: { ...CREATE_BODY, models: [] }, path: 'models' },
      {
        name: 'default_model outside the models list',
        body: { ...CREATE_BODY, default_model: 'gpt-5' },
        path: 'default_model',
      },
    ];
    for (const { name, body, path } of cases) {
      const { body: envelope } = await postJson('/api/v1/providers', body);
      expect(envelope.code, name).toBe(40001);
      expect(envelope.data, name).toBeNull();
      if (path !== undefined) {
        expect(
          envelope.details?.some((detail) => detail.path === path),
          name,
        ).toBe(true);
      }
    }
  });

  it('refuses to create a provider with both an API key and an environment variable for it', async () => {
    await boot();
    const { body } = await postJson('/api/v1/providers', { ...CREATE_BODY, api_key_env: 'KIMI_TEST_OPENAI_KEY' });
    expect(body.code).toBe(40001);
    expect(body.msg).toMatch(/apiKey.*apiKeyEnv/);
    expect(await readConfigToml()).toEqual({});
  });

  it('deletes a provider and its model aliases, keeping unrelated defaults', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, text } = await deleteJson<unknown>('/api/v1/providers/openai');
    expect(status).toBe(204);
    expect(text).toBe('');

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({ kimi: { type: 'kimi', api_key: 'sk-test' } });
    expect(onDisk['models']).toEqual({
      k2: { provider: 'kimi', model: 'kimi-k2', max_context_size: 131072 },
    });
    expect(onDisk['default_model']).toBe('k2');

    const providers = await getJson<{ items: Array<{ id: string }> }>('/api/v1/providers');
    expect(providers.body.data.items.map((p) => p.id)).toEqual(['kimi']);
    const models = await getJson<{ items: Array<{ model: string }> }>('/api/v1/models');
    expect(models.body.data.items.map((m) => m.model)).toEqual(['k2']);
  });

  it('never touches default_provider/default_model when deleting their owner (204, pointers dangling)', async () => {
    await boot(DEFAULTED_TOML);
    const { status, text } = await deleteJson<unknown>('/api/v1/providers/openai');
    expect(status).toBe(204);
    expect(text).toBe('');

    const onDisk = await readConfigToml();
    expect(onDisk['default_provider']).toBe('openai');
    expect(onDisk['default_model']).toBe('gpt4o');
    expect(onDisk['providers']).toEqual({ kimi: { type: 'kimi', api_key: 'sk-test' } });
    expect(onDisk['models']).toEqual({
      k2: { provider: 'kimi', model: 'kimi-k2', max_context_size: 131072 },
    });
  });

  it('leaves the secondary_model pool untouched when a provider is deleted', async () => {
    await boot(POOL_TOML);
    const { status } = await deleteJson<unknown>('/api/v1/providers/openai');
    expect(status).toBe(204);

    const onDisk = await readConfigToml();
    expect(onDisk['secondary_model']).toEqual({
      models: { k2: 'fast', gpt4o: 'smart' },
    });
  });

  it('keeps the secondary_model section even when its only entry dangles after deletion', async () => {
    await boot(POOL_ONLY_DANGLING_TOML);
    const { status } = await deleteJson<unknown>('/api/v1/providers/openai');
    expect(status).toBe(204);

    const onDisk = await readConfigToml();
    expect(onDisk['secondary_model']).toEqual({
      models: { gpt4o: 'smart' },
    });
  });

  it('round-trips a created provider: delete removes every trace from config.toml', async () => {
    await boot();
    const created = await postJson<unknown>('/api/v1/providers', CREATE_BODY);
    expect(created.status).toBe(201);

    const { status } = await deleteJson<unknown>('/api/v1/providers/my-openai');
    expect(status).toBe(204);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toBeUndefined();
    expect(onDisk['models']).toBeUndefined();
    expect(onDisk['default_model']).toBe('my-openai/gpt-4.1');

    const providers = await getJson<{ items: unknown[] }>('/api/v1/providers');
    expect(providers.body.data.items).toEqual([]);
  });

  it('rejects deleting an OAuth-managed provider with 40003', async () => {
    await boot(MANAGED_TOML);
    const { body } = await deleteJson<unknown>('/api/v1/providers/managed%3Akimi-code');
    expect(body?.code).toBe(40003);
    expect(body?.msg).toContain('/oauth/logout');

    const providers = await getJson<{ items: Array<{ id: string }> }>('/api/v1/providers');
    expect(providers.body.data.items.map((p) => p.id)).toEqual(['managed:kimi-code']);
  });

  it('maps an unknown provider id to 40412 on delete', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { body } = await deleteJson<unknown>('/api/v1/providers/missing');
    expect(body?.code).toBe(40412);
  });

  it('replaces a provider, keeping the stored api_key and rebuilding its aliases', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await putJson<{
      provider: Record<string, unknown>;
    }>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      models: [
        { ...REPLACE_BODY.models[0], protocol: 'openai' },
        REPLACE_BODY.models[1],
      ],
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.provider).toEqual({
      id: 'openai',
      type: 'openai',
      base_url: 'https://api.openai.example/v1',
      default_model: 'openai/gpt-4.1',
      has_api_key: true,
      status: 'connected',
      models: ['openai/gpt-4.1', 'openai/gpt-4o-mini'],
    });

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: {
        type: 'openai',
        api_key: 'sk-openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'openai/gpt-4.1',
      },
    });
    expect(onDisk['models']).toEqual({
      k2: { provider: 'kimi', model: 'kimi-k2', max_context_size: 131072 },
      'openai/gpt-4.1': {
        provider: 'openai',
        model: 'gpt-4.1',
        max_context_size: 1047576,
        display_name: 'GPT-4.1',
        protocol: 'openai',
      },
      'openai/gpt-4o-mini': {
        provider: 'openai',
        model: 'gpt-4o-mini',
        max_context_size: 128000,
      },
    });
    expect(onDisk['default_model']).toBe('k2');

    const models = await getJson<{ items: Array<{ model: string }> }>('/api/v1/models');
    expect(models.body.data.items.map((m) => m.model)).toEqual([
      'k2',
      'openai/gpt-4.1',
      'openai/gpt-4o-mini',
    ]);
  });

  it('sets a new api_key when a non-empty one is sent', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await putJson<{ provider: { has_api_key: boolean } }>(
      '/api/v1/providers/openai',
      { ...REPLACE_BODY, api_key: 'sk-new-openai' },
    );
    expect(status).toBe(200);
    expect(body.data.provider.has_api_key).toBe(true);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: {
        type: 'openai',
        api_key: 'sk-new-openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'openai/gpt-4.1',
      },
    });
  });

  it('clears the stored api_key when an empty string is sent', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await putJson<{
      provider: { has_api_key: boolean; status: string };
    }>('/api/v1/providers/openai', { ...REPLACE_BODY, api_key: '' });
    expect(status).toBe(200);
    expect(body.data.provider.has_api_key).toBe(false);
    expect(body.data.provider.status).toBe('unconfigured');

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: {
        type: 'openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'openai/gpt-4.1',
      },
    });
  });

  it('sets api_key_env and drops the inline key when only api_key_env is sent', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await putJson<{ provider: { has_api_key: boolean } }>(
      '/api/v1/providers/openai',
      { ...REPLACE_BODY, api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY' },
    );
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: {
        type: 'openai',
        api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY',
        base_url: 'https://api.openai.example/v1',
        default_model: 'openai/gpt-4.1',
      },
    });
    expect(body.data.provider.has_api_key).toBe(false);
  });

  it('keeps a hand-edited api_key_command on a credential-free replace and replaces it when a new credential is sent', async () => {
    const baseToml = KEEP_DEFAULT_TOML.replace(
      'api_key = "sk-openai"',
      'api_key_command = "pass show kimi"',
    );
    expect(baseToml).toContain('api_key_command');
    await boot(baseToml);
    const kept = await putJson<{ provider: { has_api_key: boolean } }>(
      '/api/v1/providers/openai',
      REPLACE_BODY,
    );
    expect(kept.status).toBe(200);
    expect(kept.body.data.provider.has_api_key).toBe(true);
    let onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({
      openai: { api_key_command: 'pass show kimi' },
    });
    expect((onDisk['providers'] as Record<string, Record<string, unknown>>)['openai']).not.toHaveProperty('api_key');

    const replaced = await putJson<{ provider: { has_api_key: boolean } }>(
      '/api/v1/providers/openai',
      { ...REPLACE_BODY, api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY' },
    );
    expect(replaced.status).toBe(200);
    onDisk = await readConfigToml();
    expect((onDisk['providers'] as Record<string, Record<string, unknown>>)['openai']).toMatchObject({
      api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY',
    });
    expect((onDisk['providers'] as Record<string, Record<string, unknown>>)['openai']).not.toHaveProperty('api_key_command');
  });

  it('rejects a replace that submits api_key and api_key_env together', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { body } = await putJson<unknown>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      api_key: 'sk-inline',
      api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY',
    });
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('mutually exclusive');

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({ openai: { api_key: 'sk-openai' } });
  });

  describe('for a provider that belongs to a provider registry', () => {
    const REGISTRY_TOML = [
      '[provider_registries.corp]',
      'url = "https://corp.example.test/api.json"',
      'api_key = "sk-old"',
      '',
      '[providers.corp-openai]',
      'type = "openai"',
      'base_url = "https://corp.example.test/v1"',
      'registry = "corp"',
      'api_key = "sk-old"',
      '',
      '[providers.corp-claude]',
      'type = "anthropic"',
      'base_url = "https://corp.example.test/anthropic"',
      'registry = "corp"',
      'api_key = "sk-old"',
      '',
      '[models."corp-openai/gpt"]',
      'provider = "corp-openai"',
      'model = "gpt"',
      'max_context_size = 1000',
      '',
    ].join('\n');
    const REGISTRY_REPLACE_BODY = {
      type: 'openai',
      base_url: 'https://corp.example.test/v1',
      models: [{ model: 'gpt', max_context_size: 1000 }],
    };

    it('returns the registry key so the edit form can prefill it', async () => {
      await boot(REGISTRY_TOML);
      const { body } = await getJson<{ api_key?: string; has_api_key: boolean }>(
        '/api/v1/providers/corp-openai',
      );
      expect(body.data).toMatchObject({ api_key: 'sk-old', has_api_key: true });
    });

    it('writes a new key onto the registry and copies it onto every provider of the registry', async () => {
      await boot(REGISTRY_TOML);
      const { status, body } = await putJson<{ provider: { has_api_key: boolean } }>(
        '/api/v1/providers/corp-openai',
        { ...REGISTRY_REPLACE_BODY, api_key: 'sk-new', display_name: 'Corp GPT' },
      );
      expect(status).toBe(200);
      expect(body.code).toBe(0);

      const onDisk = await readConfigToml();
      expect(onDisk['provider_registries']).toEqual({
        corp: { url: 'https://corp.example.test/api.json', api_key: 'sk-new' },
      });
      expect((onDisk['providers'] as Record<string, unknown>)['corp-openai']).toEqual({
        type: 'openai',
        base_url: 'https://corp.example.test/v1',
        registry: 'corp',
        api_key: 'sk-new',
        display_name: 'Corp GPT',
      });
      expect((onDisk['providers'] as Record<string, unknown>)['corp-claude']).toMatchObject({
        registry: 'corp',
        api_key: 'sk-new',
      });
      const sibling = await getJson<{ api_key?: string }>('/api/v1/providers/corp-claude');
      expect(sibling.body.data.api_key).toBe('sk-new');
    });

    it('points the provider default at the alias its model already has and keeps the stored key', async () => {
      await boot(REGISTRY_TOML.replace('[models."corp-openai/gpt"]', '[models.fast]'));
      const { body } = await putJson<unknown>('/api/v1/providers/corp-openai', { ...REGISTRY_REPLACE_BODY, default_model: 'gpt' });
      expect(body.code).toBe(0);
      const onDisk = await readConfigToml();
      expect(onDisk).toMatchObject({ providers: { 'corp-openai': { default_model: 'fast', api_key: 'sk-old' } } });
      expect(Object.keys(onDisk['models'] as object)).toEqual(['fast']);
    });

    it('refuses to edit a provider whose registry is no longer configured', async () => {
      await boot(REGISTRY_TOML.replace('[provider_registries.corp]', '[provider_registries.other]'));
      const before = await readConfigToml();
      const { body } = await putJson<unknown>('/api/v1/providers/corp-openai', { ...REGISTRY_REPLACE_BODY, api_key: 'sk-new' });
      expect(body).toMatchObject({
        code: 40001,
        msg: 'provider corp-openai references provider registry "corp", which is not configured',
      });
      expect(await readConfigToml()).toEqual(before);
    });

    it('switches the registry to api_key_env when only api_key_env is sent', async () => {
      await boot(REGISTRY_TOML);
      await putJson('/api/v1/providers/corp-openai', {
        ...REGISTRY_REPLACE_BODY,
        api_key_env: 'KIMI_TEST_CORP_REGISTRY_KEY',
      });
      const onDisk = await readConfigToml();
      expect(onDisk['provider_registries']).toEqual({
        corp: { url: 'https://corp.example.test/api.json', api_key_env: 'KIMI_TEST_CORP_REGISTRY_KEY' },
      });
      for (const provider of Object.values(onDisk['providers'] as Record<string, Record<string, unknown>>)) {
        expect(provider).toMatchObject({ api_key_env: 'KIMI_TEST_CORP_REGISTRY_KEY' });
        expect(provider).not.toHaveProperty('api_key');
      }
    });

    it('reports the registry a provider belongs to, with its excluded ids', async () => {
      await boot(REGISTRY_TOML.replace('api_key = "sk-old"', 'api_key = "sk-old"\nexclude = ["corp-gemini"]'));
      const { body } = await getJson<{ registry?: unknown }>('/api/v1/providers/corp-openai');
      expect(body.data.registry).toEqual({
        id: 'corp',
        url: 'https://corp.example.test/api.json',
        excluded: ['corp-gemini'],
      });
      const list = await getJson<{ items: Array<{ id: string; registry?: unknown }> }>('/api/v1/providers');
      expect(list.body.data.items.find((item) => item.id === 'corp-claude')?.registry).toMatchObject({ id: 'corp' });
    });

    it('deletes one provider of a registry and records it in the exclude list', async () => {
      await boot(REGISTRY_TOML);
      const { status } = await deleteJson('/api/v1/providers/corp-openai');
      expect(status).toBe(204);

      const onDisk = await readConfigToml();
      expect(Object.keys(onDisk['providers'] as Record<string, unknown>)).toEqual(['corp-claude']);
      expect((onDisk['models'] as Record<string, unknown> | undefined)?.['corp-openai/gpt']).toBeUndefined();
      expect(onDisk['provider_registries']).toEqual({
        corp: { url: 'https://corp.example.test/api.json', api_key: 'sk-old', exclude: ['corp-openai'] },
      });
    });

    it('removes the registry together with its last provider', async () => {
      await boot(REGISTRY_TOML);
      await deleteJson('/api/v1/providers/corp-openai');
      await deleteJson('/api/v1/providers/corp-claude');

      const onDisk = await readConfigToml();
      expect(onDisk['providers']).toBeUndefined();
      expect(onDisk['provider_registries']).toBeUndefined();
    });

    it('deletes a whole registry with its providers and models', async () => {
      await boot(`${REGISTRY_TOML}\n[providers.manual]\ntype = "openai"\napi_key = "sk-manual"\n`);
      const { status } = await deleteJson('/api/v1/provider_registries/corp');
      expect(status).toBe(204);

      const onDisk = await readConfigToml();
      expect(onDisk['providers']).toEqual({ manual: { type: 'openai', api_key: 'sk-manual' } });
      expect(onDisk['models']).toBeUndefined();
      expect(onDisk['provider_registries']).toBeUndefined();
    });

    it('answers 40412 for an unknown registry', async () => {
      await boot(REGISTRY_TOML);
      const { body } = await deleteJson<unknown>('/api/v1/provider_registries/missing');
      expect(body?.code).toBe(40412);
    });

    it.each([
      ['base_url', { base_url: 'https://elsewhere.example.test/v1' }],
      ['type', { type: 'anthropic' }],
      ['models', { models: [{ model: 'gpt', max_context_size: 1000 }, { model: 'extra', max_context_size: 1 }] }],
    ])('rejects a change to %s, which comes from the registry', async (field, change) => {
      await boot(REGISTRY_TOML);
      const before = await readConfigToml();
      const { body } = await putJson<unknown>('/api/v1/providers/corp-openai', {
        ...REGISTRY_REPLACE_BODY,
        ...change,
        api_key: 'sk-new',
      });
      expect(body.code).toBe(40001);
      expect(body.msg).toContain(`${field} comes from the registry`);
      expect(await readConfigToml()).toEqual(before);
    });
  });

  it('creates a provider with api_key_env', async () => {
    await boot('');
    const created = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      id: 'env-openai',
      api_key: undefined,
      api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY',
    });
    expect(created.status).toBe(201);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({
      'env-openai': { api_key_env: 'KIMI_TEST_REPLACE_ROUTE_KEY' },
    });
  });

  it('merges onto existing model records: unknown fields preserved, form fields authoritative', async () => {
    const RICH_TOML = [
      '[providers.openai]',
      'type = "openai"',
      'api_key = "sk-openai"',
      '',
      '[models."openai/gpt-4o"]',
      'provider = "openai"',
      'model = "gpt-4o"',
      'max_context_size = 128000',
      'beta_api = true',
      'default_effort = "high"',
      '',
    ].join('\n');
    await boot(RICH_TOML);
    const { status, body } = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      models: [
        {
          model: 'gpt-4o',
          max_context_size: 256000,
          capabilities: ['thinking', 'tool_use'],
          support_efforts: ['low', 'high', 'max'],
          adaptive_thinking: true,
        },
      ],
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toEqual({
      'openai/gpt-4o': {
        provider: 'openai',
        model: 'gpt-4o',
        max_context_size: 256000,
        beta_api: true,
        default_effort: 'high',
        capabilities: ['thinking', 'tool_use'],
        support_efforts: ['low', 'high', 'max'],
        adaptive_thinking: true,
      },
    });
  });

  it('saves a changed model name as an override and clears both when the name is omitted', async () => {
    await boot(
      [
        '[providers.openai]',
        'type = "openai"',
        'api_key = "sk-openai"',
        '',
        '[models."openai/gpt-4o"]',
        'provider = "openai"',
        'model = "gpt-4o"',
        'max_context_size = 128000',
        'display_name = "GPT-4o"',
        '',
        '[models."openai/gpt-4o".overrides]',
        'max_output_size = 4096',
        '',
      ].join('\n'),
    );
    const save = (display_name?: string) =>
      putJson<unknown>('/api/v1/providers/openai', {
        type: 'openai',
        models: [
          { model: 'gpt-4o', max_context_size: 128000, ...(display_name === undefined ? {} : { display_name }) },
        ],
      });
    const storedModel = async () =>
      ((await readConfigToml())['models'] as Record<string, Record<string, unknown>>)['openai/gpt-4o'];
    const listedName = async () =>
      (await getJson<{ items: Array<{ model: string; display_name?: string }> }>('/api/v1/models')).body.data.items.find(
        (m) => m.model === 'openai/gpt-4o',
      )?.display_name;

    expect((await save('My 4o')).body.code).toBe(0);
    expect(await storedModel()).toMatchObject({
      display_name: 'GPT-4o',
      overrides: { max_output_size: 4096, display_name: 'My 4o' },
    });
    expect(await listedName()).toBe('My 4o');
    const config = await getJson<{ models: Record<string, Record<string, unknown>> }>('/api/v1/config');
    expect(config.body.data.models['openai/gpt-4o']).toMatchObject({ overrides: { displayName: 'My 4o' } });

    expect((await save('GPT-4o')).body.code).toBe(0);
    expect(await storedModel()).toMatchObject({ display_name: 'GPT-4o', overrides: { max_output_size: 4096 } });
    expect(await storedModel()).not.toHaveProperty('overrides.display_name');
    expect(await listedName()).toBe('GPT-4o');

    expect((await save()).body.code).toBe(0);
    expect(await storedModel()).not.toHaveProperty('display_name');
    expect(await storedModel()).toMatchObject({ overrides: { max_output_size: 4096 } });
  });

  it('never touches default_model when the rebuild drops its alias (no rename)', async () => {
    await boot(DEFAULTED_TOML);
    const { status, body } = await putJson<unknown>(
      '/api/v1/providers/openai',
      { ...REPLACE_BODY, type: 'openai_responses' },
    );
    expect(status).toBe(200);
    expect(body.code).toBe(0);

    const onDisk = await readConfigToml();
    expect(onDisk['default_model']).toBe('gpt4o');
    expect(onDisk['default_provider']).toBe('openai');
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: {
        type: 'openai_responses',
        api_key: 'sk-openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'openai/gpt-4.1',
      },
    });
  });

  it('renames a provider: providers key, aliases, default_provider and default_model all migrate', async () => {
    await boot(DEFAULTED_TOML);
    const { status, body } = await putJson<{
      provider: Record<string, unknown>;
    }>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      new_id: 'my-openai',
      models: [
        { model: 'gpt-4o', max_context_size: 128000 },
        { model: 'gpt-4.1', max_context_size: 1047576 },
      ],
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.provider['id']).toBe('my-openai');

    const onDisk2 = await readConfigToml();
    expect(onDisk2['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      'my-openai': {
        type: 'openai',
        api_key: 'sk-openai',
        base_url: 'https://api.openai.example/v1',
        default_model: 'my-openai/gpt-4.1',
      },
    });
    expect(onDisk2['models']).toEqual({
      k2: { provider: 'kimi', model: 'kimi-k2', max_context_size: 131072 },
      'my-openai/gpt-4o': { provider: 'my-openai', model: 'gpt-4o', max_context_size: 128000 },
      'my-openai/gpt-4.1': { provider: 'my-openai', model: 'gpt-4.1', max_context_size: 1047576 },
    });
    expect(onDisk2['default_provider']).toBe('my-openai');
    expect(onDisk2['default_model']).toBe('my-openai/gpt-4o');
  });

  it('stores a display name on create and returns it with the provider', async () => {
    await boot();
    const { status, body } = await postJson<Record<string, unknown>>('/api/v1/providers', {
      ...CREATE_BODY,
      display_name: 'My Gateway',
    });
    expect(status).toBe(201);
    expect(body.code).toBe(0);
    expect(body.data['display_name']).toBe('My Gateway');
    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({ 'my-openai': { display_name: 'My Gateway' } });
  });

  it('changes only the display name when a provider is renamed by name, keeping keys and aliases', async () => {
    await boot(DEFAULTED_TOML);
    const rename = await putJson<{ provider: Record<string, unknown> }>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      display_name: 'My Gateway',
      models: [{ model: 'gpt-4o', max_context_size: 128000 }],
      default_model: 'gpt-4o',
    });
    expect(rename.body.code).toBe(0);
    expect(rename.body.data.provider).toMatchObject({ id: 'openai', display_name: 'My Gateway' });
    let onDisk = await readConfigToml();
    expect(onDisk['providers']).toMatchObject({ openai: { display_name: 'My Gateway' } });
    expect(onDisk['models']).toMatchObject({ gpt4o: { provider: 'openai', model: 'gpt-4o' } });
    expect(onDisk['default_provider']).toBe('openai');
    expect(onDisk['default_model']).toBe('gpt4o');

    const untouched = await putJson<{ provider: Record<string, unknown> }>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      models: [{ model: 'gpt-4o', max_context_size: 256000 }],
      default_model: 'gpt-4o',
    });
    expect(untouched.body.code).toBe(0);
    expect(untouched.body.data.provider['display_name']).toBe('My Gateway');

    const cleared = await putJson<{ provider: Record<string, unknown> }>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      display_name: '',
      models: [{ model: 'gpt-4o', max_context_size: 256000 }],
      default_model: 'gpt-4o',
    });
    expect(cleared.body.code).toBe(0);
    expect(cleared.body.data.provider).not.toHaveProperty('display_name');
    onDisk = await readConfigToml();
    expect(onDisk['providers']).not.toHaveProperty('openai.display_name');
  });

  it('rejects an edit that would give two models the same alias key, leaving config.toml untouched', async () => {
    await boot(
      `${DEFAULTED_TOML}\n[models."openai/foo"]\nprovider = "openai"\nmodel = "bar"\nmax_context_size = 1000\n`,
    );
    const before = await readConfigToml();
    const { body } = await putJson<unknown>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      default_model: 'bar',
      models: [
        { model: 'bar', max_context_size: 1000 },
        { model: 'foo', max_context_size: 1000 },
      ],
    });
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('openai/foo');
    expect(await readConfigToml()).toEqual(before);
  });

  it('rejects creating a provider whose model alias keys belong to another provider', async () => {
    await boot(
      `${DEFAULTED_TOML}\n[models."old/gpt"]\nprovider = "openai"\nmodel = "gpt-4.1"\nmax_context_size = 1000\n`,
    );
    const before = await readConfigToml();
    const { body } = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      id: 'old',
      default_model: 'gpt',
      models: [{ model: 'gpt', max_context_size: 1000 }],
    });
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('old/gpt');
    expect(await readConfigToml()).toEqual(before);
  });

  it('rewrites model upgrade targets when renaming a provider', async () => {
    await boot(
      `${DEFAULTED_TOML}\n[models."openai/replacement-key"]\nprovider = "openai"\nmodel = "gpt-4.1"\nmax_context_size = 1047576\n\n[models.gpt4o.upgrade]\nmodel = "openai/replacement-key"\nmigration_markdown = "Use next"\n`,
    );
    const { status } = await putJson('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      new_id: 'my-openai',
      models: [
        { model: 'gpt-4o', max_context_size: 128000 },
        { model: 'gpt-4.1', max_context_size: 1047576 },
      ],
    });
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toMatchObject({
      'my-openai/gpt-4o': {
        upgrade: { model: 'my-openai/gpt-4.1', migration_markdown: 'Use next' },
      },
    });
    const models = await getJson<{
      items: Array<{ model: string; upgrade?: { model: string } }>;
    }>('/api/v1/models');
    expect(models.body.data.items.find((item) => item.model === 'my-openai/gpt-4o')?.upgrade).toEqual({
      model: 'my-openai/gpt-4.1',
      migration_markdown: 'Use next',
    });
  });

  it('rewrites bare model upgrade targets on provider edit', async () => {
    await boot(
      `${DEFAULTED_TOML}\n[models."gpt-4.1"]\nprovider = "openai"\nmodel = "gpt-4.1"\nmax_context_size = 1047576\n\n[models.gpt4o.upgrade]\nmodel = "gpt-4.1"\nmigration_markdown = "Use next"\n`,
    );
    const { status } = await putJson('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      new_id: 'my-openai',
      models: [
        { model: 'gpt-4o', max_context_size: 128000 },
        { model: 'gpt-4.1', max_context_size: 1047576 },
      ],
    });
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toMatchObject({
      'my-openai/gpt-4o': {
        upgrade: { model: 'my-openai/gpt-4.1', migration_markdown: 'Use next' },
      },
    });
    const models = await getJson<{
      items: Array<{ model: string; upgrade?: { model: string } }>;
    }>('/api/v1/models');
    expect(models.body.data.items.find((item) => item.model === 'my-openai/gpt-4o')?.upgrade).toEqual({
      model: 'my-openai/gpt-4.1',
      migration_markdown: 'Use next',
    });
  });

  it('drops model upgrades whose target disappears on provider edit', async () => {
    await boot(
      `${DEFAULTED_TOML}\n[models."openai/replacement-key"]\nprovider = "openai"\nmodel = "gpt-4.1"\nmax_context_size = 1047576\n\n[models.gpt4o.upgrade]\nmodel = "openai/replacement-key"\nmigration_markdown = "Use next"\n`,
    );
    const { status, body } = await putJson('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      default_model: 'gpt-4o',
      new_id: 'my-openai',
      models: [{ model: 'gpt-4o', max_context_size: 128000 }],
    });
    expect(status).toBe(200);
    expect(body.code).toBe(0);

    const onDisk = await readConfigToml();
    expect(onDisk['models']).toHaveProperty(['my-openai/gpt-4o']);
    expect(onDisk['models']).not.toHaveProperty(['my-openai/gpt-4o', 'upgrade']);
    const models = await getJson<{
      items: Array<{ model: string; upgrade?: unknown }>;
    }>('/api/v1/models');
    const renamed = models.body.data.items.find((item) => item.model === 'my-openai/gpt-4o');
    expect(renamed).toBeDefined();
    expect(renamed?.upgrade).toBeUndefined();
  });

  it('migrates default_provider on rename but leaves default_model alone when its model was dropped', async () => {
    await boot(DEFAULTED_TOML);
    const { status, body } = await putJson<unknown>(
      '/api/v1/providers/openai',
      { ...REPLACE_BODY, new_id: 'my-openai' },
    );
    expect(status).toBe(200);
    expect(body.code).toBe(0);

    const onDisk = await readConfigToml();
    expect(onDisk['default_provider']).toBe('my-openai');
    expect(onDisk['default_model']).toBe('gpt4o');
  });

  it('leaves secondary_model pool entries alone on provider rename', async () => {
    await boot(POOL_TOML);
    const { status } = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      new_id: 'my-openai',
      models: [{ model: 'gpt-4o', max_context_size: 128000 }],
    });
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['secondary_model']).toEqual({
      models: { k2: 'fast', gpt4o: 'smart' },
    });
  });

  it('leaves secondary_model pool entries alone on provider edit', async () => {
    await boot(POOL_TOML);
    const { status } = await putJson<unknown>('/api/v1/providers/openai', REPLACE_BODY);
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['secondary_model']).toEqual({
      models: { k2: 'fast', gpt4o: 'smart' },
    });
  });

  it('keeps the secondary_model section even when a provider edit orphans its only entry', async () => {
    await boot(POOL_ONLY_DANGLING_TOML);
    const { status } = await putJson<unknown>('/api/v1/providers/openai', REPLACE_BODY);
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['secondary_model']).toEqual({
      models: { gpt4o: 'smart' },
    });
  });

  it('rejects a rename to an existing provider id with 40921', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await putJson<unknown>('/api/v1/providers/openai', {
      ...REPLACE_BODY,
      new_id: 'kimi',
    });
    expect(status).toBe(200);
    expect(body.code).toBe(40921);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      kimi: { type: 'kimi', api_key: 'sk-test' },
      openai: { type: 'openai', api_key: 'sk-openai' },
    });
  });

  it('rejects invalid replace bodies with 40001', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const cases: Array<{ name: string; body: unknown; path?: string }> = [
      { name: 'unknown wire type', body: { ...REPLACE_BODY, type: 'custom' }, path: 'type' },
      { name: 'empty models list', body: { ...REPLACE_BODY, models: [] }, path: 'models' },
      {
        name: 'default_model outside the models list',
        body: { ...REPLACE_BODY, default_model: 'gpt-5' },
        path: 'default_model',
      },
    ];
    for (const { name, body, path } of cases) {
      const { body: envelope } = await putJson('/api/v1/providers/openai', body);
      expect(envelope.code, name).toBe(40001);
      expect(envelope.data, name).toBeNull();
      if (path !== undefined) {
        expect(
          envelope.details?.some((detail) => detail.path === path),
          name,
        ).toBe(true);
      }
    }
  });

  it('rejects replacing an OAuth-managed provider with 40003', async () => {
    await boot(MANAGED_TOML);
    const { body } = await putJson<unknown>(
      '/api/v1/providers/managed%3Akimi-code',
      REPLACE_BODY,
    );
    expect(body.code).toBe(40003);
    expect(body.msg).toContain('/oauth/logout');

    const providers = await getJson<{ items: Array<{ id: string }> }>('/api/v1/providers');
    expect(providers.body.data.items.map((p) => p.id)).toEqual(['managed:kimi-code']);
    const models = await getJson<{ items: Array<{ model: string }> }>('/api/v1/models');
    expect(models.body.data.items.map((m) => m.model)).toEqual(['managed:kimi-code/kimi-k2']);
  });

  it('maps an unknown provider id to 40412 on replace', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { body } = await putJson<unknown>('/api/v1/providers/missing', REPLACE_BODY);
    expect(body.code).toBe(40412);
    expect(body.data).toBeNull();
  });

  it('clears omitted provider fields (base_url/default_model) from config.toml for real', async () => {
    const FULL_TOML = [
      '[providers.openai]',
      'type = "openai"',
      'api_key = "sk-openai"',
      'base_url = "https://api.openai.example/v1"',
      'default_model = "openai/gpt-4.1"',
      'custom_headers = { "X-Org" = "acme" }',
      '',
      '[models."openai/gpt-4.1"]',
      'provider = "openai"',
      'model = "gpt-4.1"',
      'max_context_size = 1047576',
      'display_name = "GPT-4.1"',
      'capabilities = ["tool_use"]',
      '',
    ].join('\n');
    await boot(FULL_TOML);
    const { status } = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      models: [{ model: 'gpt-4.1', max_context_size: 1047576 }],
    });
    expect(status).toBe(200);

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      openai: {
        type: 'openai',
        api_key: 'sk-openai',
        custom_headers: { 'X-Org': 'acme' },
      },
    });
    expect(onDisk['models']).toEqual({
      'openai/gpt-4.1': {
        provider: 'openai',
        model: 'gpt-4.1',
        max_context_size: 1047576,
      },
    });

    const single = await getJson<Record<string, unknown>>('/api/v1/providers/openai');
    expect(single.body.data).not.toHaveProperty('base_url');
    expect(single.body.data).not.toHaveProperty('default_model');
  });

  it('does not reveal an empty-string api_key on the single GET', async () => {
    await boot(KEEP_DEFAULT_TOML);
    await putJson<unknown>('/api/v1/providers/openai', { ...REPLACE_BODY, api_key: '' });
    const { body } = await getJson<Record<string, unknown>>('/api/v1/providers/openai');
    expect(body.data).not.toHaveProperty('api_key');
  });

  it('rejects duplicate model rows with 40001 on both create and replace', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const duplicate = {
      ...CREATE_BODY,
      models: [
        { model: 'gpt-4.1', max_context_size: 1047576 },
        { model: 'gpt-4.1', max_context_size: 128000 },
      ],
    };
    const created = await postJson<unknown>('/api/v1/providers', duplicate);
    expect(created.body.code).toBe(40001);
    expect(created.body.msg).toContain('duplicate model');

    const replaced = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      models: [
        { model: 'gpt-4.1', max_context_size: 1047576 },
        { model: 'gpt-4.1', max_context_size: 128000 },
      ],
    });
    expect(replaced.body.code).toBe(40001);
  });

  it('rejects a base_url containing an env placeholder with 40001', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { body } = await postJson<unknown>('/api/v1/providers', {
      ...CREATE_BODY,
      base_url: 'https://${HOST}/v1',
    });
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('base_url');
  });

  it('trims a padded base_url before persisting', async () => {
    await boot(KEEP_DEFAULT_TOML);
    const { status, body } = await postJson<{ base_url?: string }>('/api/v1/providers', {
      ...CREATE_BODY,
      base_url: '  https://api.openai.example/v1  ',
    });
    expect(status).toBe(201);
    expect(body.data.base_url).toBe('https://api.openai.example/v1');
  });

  it('rejects a rename/rebuild whose alias key is owned by another provider (40001, no writes)', async () => {
    const FOREIGN_TOML = [
      '[providers.openai]',
      'type = "openai"',
      'api_key = "sk-openai"',
      '',
      '[providers.other]',
      'type = ' + '"anthropic"',
      'api_key = "sk-other"',
      '',
      '[models."openai/gpt-4.1"]',
      'provider = "other"',
      'model = "claude-thing"',
      'max_context_size = 200000',
      '',
      '[models."other/claude-thing"]',
      'provider = "other"',
      'model = "claude-thing"',
      'max_context_size = 200000',
      '',
    ].join('\n');
    await boot(FOREIGN_TOML);
    const { status, body } = await putJson<unknown>('/api/v1/providers/openai', {
      type: 'openai',
      models: [{ model: 'gpt-4.1', max_context_size: 1047576 }],
    });
    expect(status).toBe(200);
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('openai/gpt-4.1');

    const onDisk = await readConfigToml();
    expect(onDisk['providers']).toEqual({
      openai: { type: 'openai', api_key: 'sk-openai' },
      other: { type: 'anthropic', api_key: 'sk-other' },
    });
    const models = onDisk['models'] as Record<string, Record<string, unknown>>;
    expect(models['openai/gpt-4.1']).toEqual({
      provider: 'other',
      model: 'claude-thing',
      max_context_size: 200000,
    });
  });
});
