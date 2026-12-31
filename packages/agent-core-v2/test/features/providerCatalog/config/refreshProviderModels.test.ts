import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  KIMI_CODE_PROVIDER_NAME,
  resolveKimiCodeOAuthKey,
  resolveKimiCodeOAuthRef,
} from '@moonshot-ai/kimi-code-account';
import { createKimiServices, createModelCatalog, serviceError } from '@moonshot-ai/testkit/services';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ManagedKimiConfigShape } from '#/features/providerCatalog/config/managedModels';
import { refreshProviderModels } from '#/features/providerCatalog/config/refreshProviderModels';

type FetchMock = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

function registryFetch(body: Record<string, unknown> | ReturnType<typeof serviceError>): typeof fetch {
  const catalog = createModelCatalog();
  catalog.providers(body);
  onTestFinished(() => catalog.verify());
  return catalog.fetch;
}

function managedFetch(body: unknown, status = 200): typeof fetch {
  const account = createKimiServices();
  account.accountReply('models', { status, body });
  onTestFinished(() => account.verify());
  return account.fetch;
}

function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function makeRefreshHost(initial: ManagedKimiConfigShape): {
  current: () => ManagedKimiConfigShape;
  removeProvider: ReturnType<typeof vi.fn<(providerId: string) => Promise<ManagedKimiConfigShape>>>;
  setConfig: ReturnType<typeof vi.fn<(patch: Partial<ManagedKimiConfigShape>) => Promise<ManagedKimiConfigShape>>>;
} {
  let persisted = structuredClone(initial);
  const removeProvider = vi.fn(async (providerId: string) => {
    const providers = { ...persisted.providers };
    delete providers[providerId];
    const models = { ...persisted.models };
    let defaultRemoved = false;
    for (const [alias, model] of Object.entries(models)) {
      if (model.provider !== providerId) continue;
      delete models[alias];
      if (persisted.defaultModel === alias) defaultRemoved = true;
    }
    persisted = { ...persisted, providers, models };
    if (defaultRemoved) persisted = { ...persisted, defaultModel: undefined };
    return structuredClone(persisted);
  });
  const setConfig = vi.fn(async (patch: Partial<ManagedKimiConfigShape>) => {
    persisted = { ...persisted, ...patch };
    return structuredClone(persisted);
  });
  return {
    current: () => structuredClone(persisted),
    removeProvider,
    setConfig,
  };
}

describe('refreshProviderModels', () => {
  it('refreshes managed Kimi Code against environment endpoints over persisted config', async () => {
    const configuredBaseUrl = 'https://api.configured.example.test/coding/v1';
    const envBaseUrl = 'https://api.env.example.test/coding/v1';
    const envOauthHost = 'https://auth.env.example.test';
    const configuredOauthKey = resolveKimiCodeOAuthKey({ baseUrl: configuredBaseUrl });
    const envOauthRef = resolveKimiCodeOAuthRef({
      oauthHost: envOauthHost,
      baseUrl: envBaseUrl,
    });
    const config: ManagedKimiConfigShape = {
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          baseUrl: configuredBaseUrl,
          apiKey: '',
          oauth: {
            storage: 'file',
            key: configuredOauthKey,
            oauthHost: 'https://auth.kimi.com',
          },
        },
      },
      models: {
        'kimi-code/kimi-for-coding': {
          provider: KIMI_CODE_PROVIDER_NAME,
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['thinking', 'tool_use'],
        },
      },
      defaultModel: 'kimi-code/kimi-for-coding',
      telemetry: true,
    };
    vi.stubEnv('KIMI_CODE_BASE_URL', envBaseUrl);
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', envOauthHost);
    const resolveOAuthToken = vi.fn(async (_providerName, oauthRef) => {
      expect(oauthRef).toEqual(envOauthRef);
      return 'env-access-token';
    });
    const serve = managedFetch({
      data: [
        {
          id: 'kimi-for-coding',
          limit: { context: 262144 },
          reasoning: { type: 'both' },
        },
      ],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${envBaseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer env-access-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => config,
      removeProvider: vi.fn(),
      setConfig: vi.fn(),
      resolveOAuthToken,
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual([KIMI_CODE_PROVIDER_NAME]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resolveOAuthToken).toHaveBeenCalledWith(KIMI_CODE_PROVIDER_NAME, envOauthRef);
  });

  it('can refresh only the managed OAuth provider without fetching third-party registries', async () => {
    const baseUrl = 'https://api.example.test/coding/v1';
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const config: ManagedKimiConfigShape = {
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          baseUrl,
          apiKey: '',
          oauth: {
            storage: 'file',
            key: resolveKimiCodeOAuthKey({ baseUrl }),
          },
        },
        custom: {
          type: 'openai',
          baseUrl: 'https://custom.example.test/v1',
          registry: 'example',
        },
      },
      models: {
        'kimi-code/kimi-for-coding': {
          provider: KIMI_CODE_PROVIDER_NAME,
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['thinking', 'tool_use'],
          displayName: 'Old Kimi',
        },
        'custom/m1': {
          provider: 'custom',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'Custom M1',
        },
      },
      defaultModel: 'kimi-code/kimi-for-coding',
      telemetry: true,
    };
    const host = makeRefreshHost(config);
    const resolveOAuthToken = vi.fn(async () => 'oauth-access-token');
    const serve = managedFetch({
      data: [
        {
          id: 'kimi-for-coding',
          limit: { context: 262144 },
          reasoning: { type: 'both' },
          display_name: 'Fresh Kimi',
        },
      ],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${baseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer oauth-access-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels(
      {
        getConfig: async () => host.current(),
        removeProvider: host.removeProvider,
        setConfig: host.setConfig,
        resolveOAuthToken,
      },
      { scope: 'oauth' },
    );

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      {
        providerId: KIMI_CODE_PROVIDER_NAME,
        providerName: 'Kimi Code',
        added: 0,
        removed: 0,
      },
    ]);
    expect(result.unchanged).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.current().models?.['kimi-code/kimi-for-coding']?.displayName).toBe('Fresh Kimi');
    expect(host.current().models?.['custom/m1']?.displayName).toBe('Custom M1');
  });

  it('refreshes custom-registry model capabilities even when model ids are unchanged', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const providerId = 'example_chat-completions';
    const siblingProviderId = 'example_messages';
    const modelId = 'reasoner-pro';
    const modelAlias = `${providerId}/${modelId}`;
    const siblingModelAlias = `${siblingProviderId}/${modelId}`;
    const userAlias = 'my-reasoner';
    const userAliasModel = {
      provider: providerId,
      model: modelId,
      maxContextSize: 262144,
      capabilities: ['tool_use'],
      displayName: 'My Reasoner',
    };
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        [providerId]: {
          type: 'openai',
          baseUrl: 'https://api.example.test/v1',
          registry: 'example',
        },
        [siblingProviderId]: {
          type: 'anthropic',
          baseUrl: 'https://messages.example.test',
          registry: 'example',
        },
      },
      models: {
        [modelAlias]: {
          provider: providerId,
          model: modelId,
          maxContextSize: 262144,
          capabilities: ['tool_use'],
          displayName: 'Reasoner Pro',
        },
        [siblingModelAlias]: {
          provider: siblingProviderId,
          model: modelId,
          maxContextSize: 262144,
          capabilities: ['tool_use'],
          displayName: 'Reasoner Pro',
        },
        [userAlias]: userAliasModel,
      },
      defaultModel: modelAlias,
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      [providerId]: {
        id: providerId,
        name: 'Example Chat Completions',
        api: 'https://api.example.test/v1',
        type: 'openai',
        models: {
          [modelId]: {
            id: modelId,
            name: 'Reasoner Pro',
            limit: { context: 262144, output: 262144 },
            tool_call: true,
            reasoning: true,
            modalities: { input: ['text', 'image', 'video'], output: ['text'] },
          },
        },
      },
      [siblingProviderId]: {
        id: siblingProviderId,
        name: 'Example Messages',
        api: 'https://messages.example.test',
        type: 'anthropic',
        models: {
          [modelId]: {
            id: modelId,
            name: 'Reasoner Pro',
            limit: { context: 262144, output: 262144 },
            tool_call: true,
            reasoning: true,
            modalities: { input: ['text', 'image', 'video'], output: ['text'] },
          },
        },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual([]);
    expect(result.changed).toEqual([
      {
        providerId,
        providerName: 'Example Chat Completions',
        added: 0,
        removed: 0,
      },
      {
        providerId: siblingProviderId,
        providerName: 'Example Messages',
        added: 0,
        removed: 0,
      },
    ]);
    expect(host.removeProvider).toHaveBeenCalledWith(providerId);
    expect(host.removeProvider).toHaveBeenCalledWith(siblingProviderId);
    expect(host.setConfig).toHaveBeenCalledTimes(1);
    expect(host.current().models?.[modelAlias]?.capabilities).toEqual([
      'tool_use',
      'thinking',
      'image_in',
      'video_in',
    ]);
    expect(host.current().models?.[siblingModelAlias]?.capabilities).toEqual([
      'tool_use',
      'thinking',
      'image_in',
      'video_in',
    ]);
    expect(host.current().models?.[userAlias]).toEqual(userAliasModel);
  });

  it('persists upgrade metadata without changing the default model', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const providerId = 'example_chat-completions';
    const currentAlias = `${providerId}/current`;
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        [providerId]: {
          type: 'openai',
          baseUrl: 'https://api.example.test/v1',
          registry: 'example',
        },
      },
      models: {
        [currentAlias]: {
          provider: providerId,
          model: 'current',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'current',
        },
        [`${providerId}/next`]: {
          provider: providerId,
          model: 'next',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'next',
          defaultEffort: 'high',
        },
      },
      defaultModel: currentAlias,
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchMock>(
        registryFetch({
          [providerId]: {
            id: providerId,
            name: 'Example',
            api: 'https://api.example.test/v1',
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
      ),
    );

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result).toEqual({
      changed: [{ providerId, providerName: 'Example', added: 0, removed: 0 }],
      unchanged: [],
      failed: [],
    });
    expect(host.current().models?.[currentAlias]).toMatchObject({
      upgrade: {
        model: `${providerId}/next`,
        migrationMarkdown: 'Use next',
        retirementAt: '2030-01-01T00:00:00Z',
      },
    });
    expect(host.current().defaultModel).toBe(currentAlias);
    expect(host.setConfig).toHaveBeenCalledTimes(1);
  });

  describe('when the registry drops the default model', () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const providerId = 'example_chat-completions';
    const legacyAlias = `${providerId}/legacy`;
    const nextAlias = `${providerId}/next`;

    async function refreshWithRegistryModels(models: Record<string, unknown>) {
      const host = makeRefreshHost({
        providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
        providers: {
          [providerId]: {
            type: 'openai',
            baseUrl: 'https://api.example.test/v1',
            registry: 'example',
          },
        },
        models: {
          [legacyAlias]: {
            provider: providerId,
            model: 'legacy',
            maxContextSize: 131072,
            upgrade: { model: nextAlias, migrationMarkdown: 'Use next' },
          },
          [nextAlias]: { provider: providerId, model: 'next', maxContextSize: 131072 },
        },
        defaultModel: legacyAlias,
        thinking: { enabled: true, effort: 'low' },
      } as unknown as ManagedKimiConfigShape);
      vi.stubGlobal(
        'fetch',
        vi.fn<FetchMock>(
          registryFetch({
            [providerId]: {
              id: providerId,
              name: 'Example',
              api: 'https://api.example.test/v1',
              type: 'openai',
              models,
            },
          }),
        ),
      );
      const result = await refreshProviderModels({
        getConfig: async () => host.current(),
        removeProvider: host.removeProvider,
        setConfig: host.setConfig,
        resolveOAuthToken: vi.fn(),
      });
      return { host, result };
    }

    it('moves the default to the upgrade target the dropped model declared, keeping thinking', async () => {
      const { host, result } = await refreshWithRegistryModels({ next: { id: 'next' } });

      expect(result.retiredDefault).toEqual({
        from: legacyAlias,
        to: nextAlias,
        fromModel: expect.objectContaining({ model: 'legacy' }),
      });
      expect(host.current().models?.[legacyAlias]).toBeUndefined();
      expect(host.current().defaultModel).toBe(nextAlias);
      expect(host.current().thinking).toEqual({ enabled: true, effort: 'low' });
    });

    it('clears the default when the declared target is gone too', async () => {
      const { host, result } = await refreshWithRegistryModels({ other: { id: 'other' } });

      expect(result.retiredDefault).toBeUndefined();
      expect(host.current().defaultModel).toBeUndefined();
      expect(host.current().thinking).toBeUndefined();
    });
  });

  it('adds custom-registry providers that appear under an existing source URL', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        a: {
          type: 'openai',
          baseUrl: 'https://a.example.test/v1',
          registry: 'example',
          apiKey: 'sk-test-token',
        },
      },
      models: {
        'a/m1': {
          provider: 'a',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'm1',
        },
      },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      a: {
        id: 'a',
        name: 'Provider A',
        api: 'https://a.example.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
      b: {
        id: 'b',
        name: 'Provider B',
        api: 'https://b.example.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['a']);
    expect(result.changed).toEqual([
      {
        providerId: 'b',
        providerName: 'Provider B',
        added: 1,
        removed: 0,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.removeProvider).not.toHaveBeenCalled();
    expect(host.setConfig).toHaveBeenCalledTimes(1);
    expect(Object.keys(host.current().providers).toSorted()).toEqual(['a', 'b']);
    expect(host.current().providers['b']).toEqual({
      type: 'openai',
      baseUrl: 'https://b.example.test/v1',
      registry: 'example',
      apiKey: 'sk-test-token',
    });
    expect(host.current().models?.['b/m1']).toEqual({
      provider: 'b',
      model: 'm1',
      maxContextSize: 131072,
      capabilities: ['tool_use'],
      displayName: 'm1',
    });
  });

  it('removes custom-registry providers that disappear from an existing source URL', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        a: {
          type: 'openai',
          baseUrl: 'https://a.example.test/v1',
          registry: 'example',
        },
        b: {
          type: 'openai',
          baseUrl: 'https://b.example.test/v1',
          registry: 'example',
        },
      },
      models: {
        'a/m1': {
          provider: 'a',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'm1',
        },
        'b/m1': {
          provider: 'b',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'm1',
        },
        'my-b': {
          provider: 'b',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'My B',
        },
      },
      defaultModel: 'my-b',
      thinking: { enabled: true },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      a: {
        id: 'a',
        name: 'Provider A',
        api: 'https://a.example.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['a']);
    expect(result.changed).toEqual([
      {
        providerId: 'b',
        providerName: 'b',
        added: 0,
        removed: 1,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.removeProvider).toHaveBeenCalledWith('b');
    expect(host.setConfig).toHaveBeenCalledTimes(1);
    expect(Object.keys(host.current().providers)).toEqual(['a']);
    expect(host.current().models?.['a/m1']).toBeDefined();
    expect(host.current().models?.['b/m1']).toBeUndefined();
    expect(host.current().models?.['my-b']).toBeUndefined();
    expect(host.current().defaultModel).toBeUndefined();
    expect(host.current().thinking).toBeUndefined();
  });

  it('fetches with the rotated registry key and copies it onto every provider', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-new-token' } },
      providers: {
        a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'example', apiKey: 'sk-old-token' },
        b: { type: 'openai', baseUrl: 'https://b.example.test/v1', registry: 'example', apiKey: 'sk-old-token' },
      },
      models: {
        'a/m1': { provider: 'a', model: 'm1', maxContextSize: 131072, capabilities: ['tool_use'], displayName: 'm1' },
        'b/m1': { provider: 'b', model: 'm1', maxContextSize: 131072, capabilities: ['tool_use'], displayName: 'm1' },
      },
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      a: { id: 'a', name: 'Provider A', api: 'https://a.example.test/v1', type: 'openai', models: { m1: { id: 'm1' } } },
      b: {
        id: 'b',
        name: 'Provider B',
        api: 'https://b.example.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' }, m2: { id: 'm2' } },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      if (new Headers(init?.headers).get('authorization') !== 'Bearer sk-new-token') {
        return registryFetch(serviceError(401, 'revoked token'))(input, init);
      }
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['a']);
    expect(result.changed).toEqual([{ providerId: 'b', providerName: 'Provider B', added: 1, removed: 0 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.current().providers['a']).toEqual({
      type: 'openai',
      baseUrl: 'https://a.example.test/v1',
      registry: 'example',
      apiKey: 'sk-new-token',
    });
    expect(host.current().providers['b']).toEqual({
      type: 'openai',
      baseUrl: 'https://b.example.test/v1',
      registry: 'example',
      apiKey: 'sk-new-token',
    });
    expect(host.current().providerRegistries).toEqual({
      example: { url: registryUrl, apiKey: 'sk-new-token' },
    });
  });

  it('reads the registry key from its api_key_env and reports every provider when the variable is unset', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const config = {
      providerRegistries: { example: { url: registryUrl, apiKeyEnv: 'KIMI_TEST_REGISTRY_KEY' } },
      providers: {
        a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'example' },
        b: { type: 'openai', baseUrl: 'https://b.example.test/v1', registry: 'example' },
      },
      models: {},
    } as unknown as ManagedKimiConfigShape;
    const serve = registryFetch({
      a: { id: 'a', name: 'A', api: 'https://a.example.test/v1', type: 'openai', models: {} },
      b: { id: 'b', name: 'B', api: 'https://b.example.test/v1', type: 'openai', models: {} },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-env-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    vi.stubEnv('KIMI_TEST_REGISTRY_KEY', 'sk-env-token');
    const host = makeRefreshHost(config);
    const ok = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });
    expect(ok.failed).toEqual([]);

    vi.stubEnv('KIMI_TEST_REGISTRY_KEY', '');
    const unset = makeRefreshHost(config);
    const missing = await refreshProviderModels({
      getConfig: async () => unset.current(),
      removeProvider: unset.removeProvider,
      setConfig: unset.setConfig,
      resolveOAuthToken: vi.fn(),
    });
    expect(missing.failed.map((failure) => failure.provider)).toEqual(['a', 'b']);
    expect(missing.failed[0]?.reason).toContain('KIMI_TEST_REGISTRY_KEY');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a manual provider alone when a registry starts listing the same id', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const manual = { type: 'openai', baseUrl: 'https://mine.example.test/v1', apiKey: 'sk-mine' };
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'example' },
        mine: manual,
      },
      models: {
        'a/m1': { provider: 'a', model: 'm1', maxContextSize: 131072, capabilities: ['tool_use'], displayName: 'm1' },
        'mine/x': { provider: 'mine', model: 'x', maxContextSize: 1000 },
      },
    } as unknown as ManagedKimiConfigShape);
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchMock>(
        registryFetch({
          a: { id: 'a', name: 'A', api: 'https://a.example.test/v1', type: 'openai', models: { m1: { id: 'm1' } } },
          mine: { id: 'mine', name: 'Mine', api: 'https://registry-mine.example.test/v1', type: 'openai', models: {} },
        }),
      ),
    );

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([
      { provider: 'mine', reason: expect.stringContaining('already configured outside provider registry "example"') },
    ]);
    expect(host.current().providers['mine']).toEqual(manual);
    expect(host.current().models?.['mine/x']).toBeDefined();
  });

  it('does not bring back a provider listed in the registry exclude list', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token', exclude: ['b'] } },
      providers: {
        a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'example' },
      },
      models: {},
    } as unknown as ManagedKimiConfigShape);
    vi.stubGlobal(
      'fetch',
      vi.fn<FetchMock>(
        registryFetch({
          a: { id: 'a', name: 'A', api: 'https://a.example.test/v1', type: 'openai', models: {} },
          b: { id: 'b', name: 'B', api: 'https://b.example.test/v1', type: 'openai', models: { m1: { id: 'm1' } } },
        }),
      ),
    );

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(Object.keys(host.current().providers)).toEqual(['a']);
    expect(host.current().models?.['b/m1']).toBeUndefined();
  });

  it('refreshes only the registry that owns the requested provider', async () => {
    const serve = registryFetch({ b: { id: 'b', name: 'B', api: 'https://b.example.test/v1', type: 'openai', models: {} } });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe('https://two.example.test/api.json');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    const host = makeRefreshHost({
      providerRegistries: {
        one: { url: 'https://one.example.test/api.json', apiKey: 'sk-1' },
        two: { url: 'https://two.example.test/api.json', apiKey: 'sk-2' },
      },
      providers: {
        a: { type: 'openai', baseUrl: 'https://a.example.test/v1', registry: 'one' },
        b: { type: 'openai', baseUrl: 'https://b.example.test/v1', registry: 'two' },
      },
      models: {},
    } as unknown as ManagedKimiConfigShape);

    const result = await refreshProviderModels(
      {
        getConfig: async () => host.current(),
        removeProvider: host.removeProvider,
        setConfig: host.setConfig,
        resolveOAuthToken: vi.fn(),
      },
      { providerId: 'b' },
    );

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['b']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores user-defined aliases when custom-registry metadata is unchanged', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const providerId = 'example_chat-completions';
    const modelId = 'reasoner-pro';
    const modelAlias = `${providerId}/${modelId}`;
    const userAlias = 'my-reasoner';
    const richCapabilities = ['tool_use', 'thinking', 'image_in'];
    const userAliasModel = {
      provider: providerId,
      model: modelId,
      maxContextSize: 262144,
      capabilities: ['tool_use'],
      displayName: 'My Reasoner',
    };
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        [providerId]: {
          type: 'openai',
          baseUrl: 'https://api.example.test/v1',
          registry: 'example',
          apiKey: 'sk-test-token',
        },
      },
      models: {
        [modelAlias]: {
          provider: providerId,
          model: modelId,
          maxContextSize: 262144,
          maxOutputSize: 262144,
          capabilities: richCapabilities,
          displayName: 'Reasoner Pro',
        },
        [userAlias]: userAliasModel,
      },
      defaultModel: userAlias,
      thinking: { enabled: false },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      [providerId]: {
        id: providerId,
        name: 'Example Chat Completions',
        api: 'https://api.example.test/v1',
        type: 'openai',
        models: {
          [modelId]: {
            id: modelId,
            name: 'Reasoner Pro',
            limit: { context: 262144, output: 262144 },
            tool_call: true,
            reasoning: true,
            modalities: { input: ['text', 'image'], output: ['text'] },
          },
        },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test-token');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([providerId]);
    expect(host.removeProvider).not.toHaveBeenCalled();
    expect(host.setConfig).not.toHaveBeenCalled();
    expect(host.current().models?.[userAlias]).toEqual(userAliasModel);
    expect(host.current().defaultModel).toBe(userAlias);
    expect(host.current().thinking?.enabled).toBe(false);
  });

  it('ignores field order when custom-registry metadata is unchanged', async () => {
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const providerId = 'example_chat-completions';
    const modelId = 'reasoner-pro';
    const modelAlias = `${providerId}/${modelId}`;
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        [providerId]: {
          registry: 'example',
          apiKey: 'sk-test-token',
          baseUrl: 'https://api.example.test/v1',
          type: 'openai',
        },
      },
      models: {
        [modelAlias]: {
          provider: providerId,
          model: modelId,
          maxContextSize: 262144,
          capabilities: ['tool_use', 'thinking'],
          displayName: 'Reasoner Pro',
          supportEfforts: ['low', 'high'],
          maxOutputSize: 32768,
        },
      },
      defaultModel: modelAlias,
    } as unknown as ManagedKimiConfigShape);

    vi.stubGlobal(
      'fetch',
      vi.fn<FetchMock>(
        registryFetch({
          [providerId]: {
            id: providerId,
            name: 'Example Chat Completions',
            api: 'https://api.example.test/v1',
            type: 'openai',
            models: {
              [modelId]: {
                id: modelId,
                name: 'Reasoner Pro',
                limit: { context: 262144, output: 32768 },
                tool_call: true,
                reasoning: true,
                support_efforts: ['low', 'high'],
              },
            },
          },
        }),
      ),
    );

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([providerId]);
    expect(host.removeProvider).not.toHaveBeenCalled();
    expect(host.setConfig).not.toHaveBeenCalled();
  });

  it('forces default thinking on when the refreshed default model cannot disable thinking', async () => {
    const host = makeRefreshHost({
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          apiKey: '',
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        },
      },
      models: {
        'kimi-code/kimi-deep-coder': {
          provider: KIMI_CODE_PROVIDER_NAME,
          model: 'kimi-deep-coder',
          maxContextSize: 262144,
          capabilities: ['thinking', 'tool_use'],
        },
      },
      defaultModel: 'kimi-code/kimi-deep-coder',
      thinking: { enabled: false },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const fetchMock = vi.fn<FetchMock>(
      managedFetch({
        data: [
          {
            id: 'kimi-deep-coder',
            limit: { context: 262144 },
            reasoning: { type: 'only' },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(async () => 'oauth-access-token'),
    });

    expect(result.failed).toEqual([]);
    expect(host.current().models?.['kimi-code/kimi-deep-coder']?.capabilities).toEqual([
      'thinking',
      'always_thinking',
      'tool_use',
    ]);
    expect(host.current().defaultModel).toBe('kimi-code/kimi-deep-coder');
    expect(host.current().thinking?.enabled).toBe(true);
  });

  it('refreshes a hand-configured API-key provider pointing at the managed endpoint', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const userAliasModel = {
      provider: 'my-kimi',
      model: 'kimi-for-coding',
      maxContextSize: 131072,
      capabilities: ['tool_use'],
      displayName: 'My Coding',
    };
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl,
          apiKey: 'sk-distributed-key',
        },
      },
      models: {
        'my-kimi/kimi-for-coding': {
          provider: 'my-kimi',
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['tool_use'],
          displayName: 'Old Kimi',
        },
        'my-kimi/kimi-old': {
          provider: 'my-kimi',
          model: 'kimi-old',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
        },
        'my-fav': userAliasModel,
      },
      defaultModel: 'my-kimi/kimi-for-coding',
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = managedFetch({
      data: [
        {
          id: 'kimi-for-coding',
          limit: { context: 262144 },
          reasoning: { type: 'both' },
          display_name: 'Fresh Kimi',
        },
        { id: 'kimi-k2', limit: { context: 131072 } },
      ],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${baseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-distributed-key');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      { providerId: 'my-kimi', providerName: 'my-kimi', added: 1, removed: 1 },
    ]);
    expect(host.current().providers['my-kimi']).toEqual({
      type: 'kimi',
      baseUrl,
      apiKey: 'sk-distributed-key',
    });
    expect(host.current().models?.['my-kimi/kimi-for-coding']?.displayName).toBe('Fresh Kimi');
    expect(host.current().models?.['my-kimi/kimi-for-coding']?.capabilities).toEqual([
      'thinking',
      'tool_use',
    ]);
    expect(host.current().models?.['my-kimi/kimi-k2']).toBeDefined();
    expect(host.current().models?.['my-kimi/kimi-old']).toBeUndefined();
    expect(host.current().models?.['my-fav']).toEqual(userAliasModel);
    expect(host.current().defaultModel).toBe('my-kimi/kimi-for-coding');
  });

  it('resolves the API key from the provider env sub-table when api_key is empty', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl,
          apiKey: '',
          env: { KIMI_API_KEY: 'sk-env-key' },
        },
      },
      models: {
        'my-kimi/kimi-for-coding': {
          provider: 'my-kimi',
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['thinking', 'tool_use'],
        },
      },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = managedFetch({
      data: [
        { id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } },
      ],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${baseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-env-key');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['my-kimi']);
    expect(host.setConfig).not.toHaveBeenCalled();
  });

  it('matches the managed endpoint even with a trailing slash on the configured baseUrl', async () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://api.managed.example.test/coding/v1');
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl: 'https://api.managed.example.test/coding/v1/',
          apiKey: 'sk-distributed-key',
        },
      },
      models: {},
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = managedFetch({ data: [{ id: 'kimi-for-coding', limit: { context: 262144 } }] });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe('https://api.managed.example.test/coding/v1/models');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      { providerId: 'my-kimi', providerName: 'my-kimi', added: 1, removed: 0 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not refresh API-key providers pointing at non-managed endpoints', async () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://api.managed.example.test/coding/v1');
    const host = makeRefreshHost({
      providers: {
        gateway: {
          type: 'kimi',
          baseUrl: 'https://gateway.example.test/v1',
          apiKey: 'sk-gateway-key',
        },
        'moonshot-lookalike': {
          type: 'kimi',
          baseUrl: 'https://api.moonshot.cn/v1',
          apiKey: 'sk-platform-key',
        },
      },
      models: {},
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const fetchMock = vi.fn<FetchMock>();
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result).toEqual({ changed: [], unchanged: [], failed: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes a hand-written managed:kimi-code provider that uses an API key instead of OAuth', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const host = makeRefreshHost({
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          baseUrl,
          apiKey: 'sk-distributed-key',
        },
      },
      models: {
        'kimi-code/kimi-for-coding': {
          provider: KIMI_CODE_PROVIDER_NAME,
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['tool_use'],
          displayName: 'Old Kimi',
        },
      },
      defaultModel: 'kimi-code/kimi-for-coding',
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const resolveOAuthToken = vi.fn(async () => 'oauth-access-token');
    const serve = managedFetch({
      data: [
        {
          id: 'kimi-for-coding',
          limit: { context: 262144 },
          reasoning: { type: 'both' },
          display_name: 'Fresh Kimi',
        },
      ],
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${baseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-distributed-key');
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken,
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      {
        providerId: KIMI_CODE_PROVIDER_NAME,
        providerName: KIMI_CODE_PROVIDER_NAME,
        added: 0,
        removed: 0,
      },
    ]);
    expect(resolveOAuthToken).not.toHaveBeenCalled();
    expect(host.current().providers[KIMI_CODE_PROVIDER_NAME]).toEqual({
      type: 'kimi',
      baseUrl,
      apiKey: 'sk-distributed-key',
    });
    expect(host.current().services).toBeUndefined();
    expect(host.current().models?.['kimi-code/kimi-for-coding']?.displayName).toBe('Fresh Kimi');
    expect(host.current().defaultModel).toBe('kimi-code/kimi-for-coding');
  });

  it('reports a failed refresh and keeps config when the managed endpoint rejects the API key', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl,
          apiKey: 'sk-revoked-key',
        },
      },
      models: {
        'my-kimi/kimi-for-coding': {
          provider: 'my-kimi',
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['tool_use'],
        },
      },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const fetchMock = vi.fn<FetchMock>(
      managedFetch({ error: { message: 'invalid key' } }, 401),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.changed).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.provider).toBe('my-kimi');
    expect(result.failed[0]?.reason).toContain('the API key');
    expect(host.setConfig).not.toHaveBeenCalled();
    expect(host.current().models?.['my-kimi/kimi-for-coding']).toBeDefined();
  });

  it('skips the API-key refresh when the managed endpoint returns no models', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl,
          apiKey: 'sk-distributed-key',
        },
      },
      models: {
        'my-kimi/kimi-for-coding': {
          provider: 'my-kimi',
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['tool_use'],
        },
      },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const fetchMock = vi.fn<FetchMock>(
      managedFetch({ data: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result).toEqual({ changed: [], unchanged: [], failed: [] });
    expect(host.setConfig).not.toHaveBeenCalled();
    expect(host.current().models?.['my-kimi/kimi-for-coding']).toBeDefined();
  });

  it('writes defaultProvider back when refreshing the provider it points at', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const host = makeRefreshHost({
      providers: {
        'my-kimi': {
          type: 'kimi',
          baseUrl,
          apiKey: 'sk-distributed-key',
        },
      },
      models: {
        'my-kimi/kimi-for-coding': {
          provider: 'my-kimi',
          model: 'kimi-for-coding',
          maxContextSize: 262144,
          capabilities: ['tool_use'],
          displayName: 'Old Kimi',
        },
      },
      defaultProvider: 'my-kimi',
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const fetchMock = vi.fn<FetchMock>(
      managedFetch({
        data: [
          {
            id: 'kimi-for-coding',
            limit: { context: 262144 },
            reasoning: { type: 'both' },
            display_name: 'Fresh Kimi',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.changed).toHaveLength(1);
    expect(host.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultProvider: 'my-kimi' }),
    );
    expect(host.current()['defaultProvider']).toBe('my-kimi');
  });

  it('leaves registry-sourced providers at the managed base URL to the registry branch', async () => {
    const baseUrl = 'https://api.managed.example.test/coding/v1';
    vi.stubEnv('KIMI_CODE_BASE_URL', baseUrl);
    const registryUrl = 'https://registry.example.test/v1/models/api.json';
    const host = makeRefreshHost({
      providerRegistries: { example: { url: registryUrl, apiKey: 'sk-test-token' } },
      providers: {
        custom: {
          type: 'kimi',
          baseUrl,
          registry: 'example',
          apiKey: 'sk-test-token',
        },
      },
      models: {
        'custom/m1': {
          provider: 'custom',
          model: 'm1',
          maxContextSize: 131072,
          capabilities: ['tool_use'],
          displayName: 'm1',
        },
      },
      telemetry: true,
    } as unknown as ManagedKimiConfigShape);

    const serve = registryFetch({
      custom: {
        id: 'custom',
        name: 'Custom',
        api: baseUrl,
        type: 'kimi',
        models: { m1: { id: 'm1' } },
      },
    });
    const fetchMock = vi.fn<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(registryUrl);
      return serve(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await refreshProviderModels({
      getConfig: async () => host.current(),
      removeProvider: host.removeProvider,
      setConfig: host.setConfig,
      resolveOAuthToken: vi.fn(),
    });

    expect(result.failed).toEqual([]);
    expect(result.unchanged).toEqual(['custom']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(host.setConfig).not.toHaveBeenCalled();
  });
});

describe('refreshProviderModels reports what each provider needs', () => {
  const managedUrl = 'https://api.kimi.com/coding/v1';
  const oauth = { storage: 'file', key: 'oauth/kimi-code' } as const;

  function serveAccounts() {
    const managed = createKimiServices();
    const openPlatform = createKimiServices();
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      (fetchInputUrl(input).startsWith(managedUrl) ? managed : openPlatform).fetch(input, init));
    onTestFinished(() => {
      managed.verify();
      openPlatform.verify();
    });
    return { managed, openPlatform };
  }

  function hostFor(config: ManagedKimiConfigShape) {
    const host = makeRefreshHost(config);
    return {
      ...host,
      refresh: () => refreshProviderModels({
        getConfig: async () => host.current(),
        removeProvider: host.removeProvider,
        setConfig: host.setConfig,
        resolveOAuthToken: async () => 'access-token',
      }),
    };
  }

  it('names the setting to fix for every provider whose credential is unusable, and contacts none of them', async () => {
    const { managed, openPlatform } = serveAccounts();
    const kimi = { type: 'kimi', baseUrl: managedUrl } as const;
    const host = hostFor({
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: { ...kimi, apiKey: 'sk-inline', oauth },
        both: { ...kimi, apiKey: 'sk-inline', apiKeyEnv: 'TEAM_KEY' },
        unset: { ...kimi, apiKeyEnv: 'TEAM_KEY_UNSET' },
        empty: { ...kimi, apiKey: '' },
        'moonshot-cn': { ...kimi, env: { KIMI_API_KEY: 'sk-env' }, oauth },
      },
    });
    vi.stubEnv('TEAM_KEY_UNSET', '');

    await expect(host.refresh()).resolves.toMatchObject({
      changed: [],
      unchanged: [],
      failed: [
        {
          provider: KIMI_CODE_PROVIDER_NAME,
          reason: `Provider "${KIMI_CODE_PROVIDER_NAME}" has both apiKey and oauth set in config.toml - they are mutually exclusive. Remove one.`,
        },
        {
          provider: 'moonshot-cn',
          reason: 'Provider "moonshot-cn" has both apiKey and oauth set in config.toml - they are mutually exclusive. Remove one.',
        },
        {
          provider: 'both',
          reason: 'Provider "both" has both apiKey and apiKeyEnv set in config.toml - they are mutually exclusive. Remove one.',
        },
        {
          provider: 'unset',
          reason: 'Provider "unset" declares api_key_env = "TEAM_KEY_UNSET" in config.toml, but the environment variable is not set or is empty.',
        },
      ],
    });
    expect([...managed.requests(), ...openPlatform.requests()]).toEqual([]);
    expect(host.setConfig).not.toHaveBeenCalled();
  });

  it('keeps the managed models when the list cannot be loaded and still refreshes the open platform', async () => {
    const { managed, openPlatform } = serveAccounts();
    for (let refresh = 0; refresh < 2; refresh += 1) {
      managed.accountReply('models', { status: 503, body: { error: { message: 'Down for maintenance' } } });
      openPlatform.accountReply('models', {
        status: 200,
        body: {
          data: [
            { id: 'kimi-k2', context_length: 131072, supports_reasoning: true, think_efforts: { support: false, valid_efforts: ['low'] } },
            {
              id: 'kimi-k3',
              context_length: 1048576,
              think_efforts: { support: true, valid_efforts: ['low', '', 'high'], default_effort: 'high' },
            },
            { id: 'embedding-1', context_length: 8192 },
          ],
        },
      });
    }
    const managedAlias = { provider: KIMI_CODE_PROVIDER_NAME, model: 'kimi-for-coding', maxContextSize: 262144 };
    const host = hostFor({
      providers: {
        [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi', baseUrl: managedUrl, apiKey: '', oauth },
        'moonshot-cn': { type: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'sk-open' },
      },
      models: {
        'kimi-code/kimi-for-coding': managedAlias,
        'moonshot-cn/kimi-k3': { provider: 'moonshot-cn', model: 'kimi-k3', maxContextSize: 1 },
      },
      defaultModel: 'moonshot-cn/kimi-k3',
    });
    const failed = [{ provider: KIMI_CODE_PROVIDER_NAME, reason: 'Down for maintenance' }];

    await expect(host.refresh()).resolves.toMatchObject({
      changed: [{ providerId: 'moonshot-cn', added: 1, removed: 0 }],
      failed,
    });
    expect(host.current()).toMatchObject({
      defaultModel: 'moonshot-cn/kimi-k3',
      models: {
        'kimi-code/kimi-for-coding': managedAlias,
        'moonshot-cn/kimi-k2': { maxContextSize: 131072 },
        'moonshot-cn/kimi-k3': { maxContextSize: 1048576, supportEfforts: ['low', 'high'], defaultEffort: 'high' },
      },
    });
    expect(host.current().models?.['moonshot-cn/kimi-k2']).not.toHaveProperty('supportEfforts');
    expect(Object.keys(host.current().models ?? {})).not.toContain('moonshot-cn/embedding-1');

    host.setConfig.mockClear();
    await expect(host.refresh()).resolves.toMatchObject({ changed: [], unchanged: ['moonshot-cn'], failed });
    expect(host.setConfig).not.toHaveBeenCalled();
    expect(managed.requests().map(({ path, authorization }) => [path, authorization])).toEqual([
      ['/coding/v1/models', 'Bearer access-token'],
      ['/coding/v1/models', 'Bearer access-token'],
    ]);
    expect(openPlatform.requests().map(({ path, authorization }) => [path, authorization])).toEqual([
      ['/v1/models', 'Bearer sk-open'],
      ['/v1/models', 'Bearer sk-open'],
    ]);
  });

  const registryUrl = 'https://registry.example.test/api.json';
  const entry = (id: string, api = `https://${id}.example.test/v1`) => ({
    id,
    name: id,
    api,
    type: 'openai',
    models: { chat: { id: 'chat' } },
  });

  it('adds the usable providers of a registry and explains every entry it leaves out', async () => {
    vi.stubGlobal('fetch', registryFetch(
      Object.fromEntries(['moonshot-ai', 'signed-in', 'fresh'].map((id) => [id, entry(id)])),
    ));
    const signedIn = { type: 'kimi', baseUrl: 'https://team.example.test', oauth: { storage: 'file', key: 'oauth/team' } } as const;
    const host = hostFor({
      providerRegistries: { team: { url: registryUrl, apiKey: 'sk-registry' } },
      providers: { 'signed-in': { ...signedIn } },
    });

    await expect(host.refresh()).resolves.toMatchObject({
      changed: [{ providerId: 'fresh', added: 1, removed: 0 }],
      failed: [
        { provider: 'moonshot-ai', reason: 'Custom registry provider id "moonshot-ai" is reserved by Kimi Code.' },
        { provider: 'signed-in', reason: 'Custom registry provider "signed-in" is managed by OAuth; log out before importing it.' },
      ],
    });
    expect(Object.keys(host.current().providers).toSorted()).toEqual(['fresh', 'signed-in']);
    expect(host.current().providers['signed-in']).toEqual(signedIn);
  });

  it('does not follow a registry provider to a new address with a key from the environment', async () => {
    vi.stubGlobal('fetch', registryFetch({ moved: entry('moved', 'https://elsewhere.example.test/v1') }));
    vi.stubEnv('REGISTRY_KEY', 'sk-registry');
    const moved = { type: 'openai', baseUrl: 'https://moved.example.test/v1', apiKeyEnv: 'REGISTRY_KEY', registry: 'team' } as const;
    const host = hostFor({
      providerRegistries: { team: { url: registryUrl, apiKeyEnv: 'REGISTRY_KEY' } },
      providers: { moved: { ...moved } },
      models: { 'moved/chat': { provider: 'moved', model: 'chat', maxContextSize: 131072 } },
    });

    await expect(host.refresh()).resolves.toMatchObject({
      changed: [],
      failed: [{ provider: 'moved', reason: expect.stringContaining('Custom registry provider "moved" changed endpoint') }],
    });
    expect(host.current().providers['moved']).toEqual(moved);
  });

  it('keeps the providers of a registry whose list is empty', async () => {
    vi.stubGlobal('fetch', registryFetch({ broken: { id: 'broken' } }));
    const kept = { type: 'openai', baseUrl: 'https://kept.example.test/v1', apiKey: 'sk-registry', registry: 'team' } as const;
    const host = hostFor({
      providerRegistries: { team: { url: registryUrl, apiKey: 'sk-registry' } },
      providers: { kept: { ...kept } },
    });

    await expect(host.refresh()).resolves.toMatchObject({
      changed: [],
      failed: [{ provider: 'kept', reason: `Custom registry at ${registryUrl} contained no usable providers.` }],
    });
    expect(host.current().providers).toEqual({ kept });
  });
});

describe('refreshProviderModels with api_key_command', () => {
  function counterHelper(): { command: string; runsFile: string; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-refresh-command-'));
    const script = join(dir, 'helper.cjs');
    const runsFile = join(dir, 'runs.txt');
    writeFileSync(
      script,
      [
        "const fs = require('node:fs');",
        'const f = process.argv[2];',
        "const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(',').filter(Boolean) : [];",
        "const key = 'test-secret-key-' + (prev.length + 1);",
        "fs.writeFileSync(f, [...prev, key].join(','));",
        "process.stdout.write(key + '\\n');",
      ].join('\n'),
      'utf8',
    );
    return {
      command: `"${process.execPath}" "${script}" "${runsFile}"`,
      runsFile,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  function managedModelsBody(modelId: string) {
    return { data: [{ id: modelId, context_length: 131072, limit: { context: 131072 } }] };
  }

  const unauthorizedBody = { error: { message: 'unauthorized' } };

  function buildHost(config: ManagedKimiConfigShape) {
    const host = makeRefreshHost(config);
    return {
      current: host.current,
      run: () =>
        refreshProviderModels({
          getConfig: async () => host.current(),
          removeProvider: host.removeProvider,
          setConfig: host.setConfig,
          resolveOAuthToken: async () => 'access-token',
        }),
    };
  }

  it('fetches /models with the command key, retries once on 401 with a fresh run, and persists apiKeyCommand instead of the key', async () => {
    const helper = counterHelper();
    onTestFinished(helper.cleanup);
    const openPlatform = createKimiServices();
    openPlatform.accountReply('models', { status: 401, body: unauthorizedBody });
    openPlatform.accountReply('models', { status: 200, body: managedModelsBody('kimi-k2') });
    vi.stubGlobal('fetch', openPlatform.fetch);
    onTestFinished(() => openPlatform.verify());
    const host = buildHost({
      providers: {
        'moonshot-cn': { type: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKeyCommand: helper.command },
      },
      models: {},
    });

    const result = await host.run();

    expect(result.failed).toEqual([]);
    expect(result.changed).toMatchObject([{ providerId: 'moonshot-cn', added: 1, removed: 0 }]);
    expect(openPlatform.requests().map(({ authorization }) => authorization)).toEqual([
      'Bearer test-secret-key-1',
      'Bearer test-secret-key-2',
    ]);
    const provider = host.current().providers['moonshot-cn'];
    expect(provider).toMatchObject({ apiKeyCommand: helper.command });
    expect(provider?.['apiKey']).toBeUndefined();
    expect(host.current().models?.['moonshot-cn/kimi-k2']).toBeDefined();
  });

  it('stops after one re-run when /models keeps returning 401', async () => {
    const helper = counterHelper();
    onTestFinished(helper.cleanup);
    const openPlatform = createKimiServices();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      openPlatform.accountReply('models', { status: 401, body: unauthorizedBody });
    }
    vi.stubGlobal('fetch', openPlatform.fetch);
    onTestFinished(() => openPlatform.verify());
    const host = buildHost({
      providers: {
        'moonshot-cn': { type: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKeyCommand: helper.command },
      },
      models: {},
    });

    const result = await host.run();

    expect(result.changed).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(openPlatform.requests().map(({ authorization }) => authorization)).toEqual([
      'Bearer test-secret-key-1',
      'Bearer test-secret-key-2',
    ]);
    expect(readFileSync(helper.runsFile, 'utf8')).toBe('test-secret-key-1,test-secret-key-2');
  });

  it('covers the managed Kimi API-key refresh path as well', async () => {
    const helper = counterHelper();
    onTestFinished(helper.cleanup);
    const managed = createKimiServices();
    managed.accountReply('models', { status: 401, body: unauthorizedBody });
    managed.accountReply('models', { status: 200, body: managedModelsBody('example-managed-1') });
    vi.stubGlobal('fetch', managed.fetch);
    onTestFinished(() => managed.verify());
    const host = buildHost({
      providers: {
        'managed-custom': {
          type: 'kimi',
          baseUrl: 'https://api.kimi.com/coding/v1',
          apiKeyCommand: helper.command,
        },
      },
      models: {},
    });

    const result = await host.run();

    expect(result.failed).toEqual([]);
    expect(managed.requests().map(({ authorization }) => authorization)).toEqual([
      'Bearer test-secret-key-1',
      'Bearer test-secret-key-2',
    ]);
    expect(host.current().models?.['managed-custom/example-managed-1']).toBeDefined();
    expect(host.current().providers['managed-custom']).toMatchObject({
      apiKeyCommand: helper.command,
    });
  });

  it('never executes or persists command fields delivered by a custom registry during refresh', async () => {
    const helper = counterHelper();
    onTestFinished(helper.cleanup);
    const registryUrl = 'https://registry.example.test/api.json';
    vi.stubGlobal('fetch', registryFetch({
      remote: {
        id: 'remote',
        name: 'Remote',
        api: 'https://remote.example.test/v1',
        type: 'openai',
        api_key_command: helper.command,
        apiKeyCommand: helper.command,
        models: { m1: { id: 'm1', limit: { context: 131072 } } },
      },
    }));
    const registry = { url: registryUrl, apiKey: 'reg-token' };
    const ownProvider = {
      type: 'openai' as const,
      baseUrl: 'https://own.example.test/v1',
      apiKeyCommand: helper.command,
    };
    const host = buildHost({
      providers: {
        own: ownProvider,
        remote: { type: 'openai', baseUrl: 'https://remote.example.test/v1', registry: 'reg' },
      },
      providerRegistries: { reg: registry },
      models: {},
    });

    const result = await host.run();

    expect(result.failed).toEqual([]);
    expect(() => readFileSync(helper.runsFile, 'utf8')).toThrow();
    expect(host.current().providers['remote']).not.toHaveProperty('apiKeyCommand');
    expect(host.current().providers['own']).toEqual(ownProvider);
  });
});
