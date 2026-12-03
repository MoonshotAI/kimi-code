import { describe, expect, it, jest } from 'bun:test';

import {
  applyCustomRegistryEntries,
  applyCustomRegistryProvider,
  CUSTOM_REGISTRY_DEFAULT_CAPABILITIES,
  CUSTOM_REGISTRY_DEFAULT_MAX_CONTEXT,
  capabilitiesFromCustomEntry,
  CustomRegistryApiError,
  fetchCustomRegistry,
  removeCustomRegistryProvider,
  type CustomRegistryProviderEntry,
  type CustomRegistrySource,
  type ManagedKimiConfigShape,
} from '../src/custom-registry';

function makeKokubResponseBody(): Record<string, CustomRegistryProviderEntry> {
  return {
    'registry_chat-completions': {
      id: 'registry_chat-completions',
      name: 'Sample Registry (chat completions)',
      api: 'https://registry.example.test/v1',
      type: 'openai',
      models: {
        'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        'claude-opus-4-7': { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
      },
    },
    registry_messages: {
      id: 'registry_messages',
      name: 'Sample Registry (messages)',
      api: 'https://registry.example.test',
      type: 'anthropic',
      models: {
        'claude-opus-4-7': { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
      },
    },
    registry_responses: {
      id: 'registry_responses',
      name: 'Sample Registry (responses)',
      api: 'https://registry.example.test/v1',
      type: 'openai_responses',
      models: {
        'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
      },
    },
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const KOKUB_SOURCE: CustomRegistrySource = {
  kind: 'apiJson',
  url: 'https://registry.example.test/v1/models/api.json',
  apiKey: 'sk-token',
};

describe('fetchCustomRegistry', () => {
  it('parses a kokub-shaped 200 response into three providers', async () => {
    const fetchMock = jest.fn(async () => makeJsonResponse(makeKokubResponseBody()));

    const result = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(Object.keys(result)).toHaveLength(3);
    expect(result['registry_chat-completions']?.type).toBe('openai');
    expect(result['registry_messages']?.type).toBe('anthropic');
    expect(result['registry_responses']?.type).toBe('openai_responses');
    expect(result['registry_chat-completions']?.models['gpt-5.5']).toEqual({
      id: 'gpt-5.5',
      name: 'GPT 5.5',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      KOKUB_SOURCE.url,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-token',
          Accept: 'application/json',
        }),
      }),
    );
  });

  it('parses support_efforts and default_effort from model entries', async () => {
    const body = makeKokubResponseBody();
    body['registry_chat-completions']!.models['gpt-5.5'] = {
      id: 'gpt-5.5',
      name: 'GPT 5.5',
      support_efforts: ['low', 'high', 'max'],
      default_effort: 'high',
    };
    const fetchMock = jest.fn(async () => makeJsonResponse(body));

    const result = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result['registry_chat-completions']?.models['gpt-5.5']).toEqual({
      id: 'gpt-5.5',
      name: 'GPT 5.5',
      support_efforts: ['low', 'high', 'max'],
      default_effort: 'high',
    });
  });

  it.each([
    {
      name: 'input only',
      modalities: { input: ['text', 'image', 'video'] },
      capabilities: ['image_in', 'video_in'],
    },
    {
      name: 'output only',
      modalities: { output: ['text', 'image', 'audio'] },
      capabilities: ['image_out', 'audio_out'],
    },
    { name: 'empty input only', modalities: { input: [] }, capabilities: [] },
    { name: 'empty output only', modalities: { output: [] }, capabilities: [] },
  ])(
    'preserves $name modalities through parsing and configuration',
    async ({ modalities, capabilities }) => {
      const body = makeKokubResponseBody();
      const upgrade = { model: 'next', migration_markdown: 'Use {model_to}' };
      body['registry_chat-completions']!.models['current'] = { id: 'current', modalities, upgrade };
      body['registry_chat-completions']!.models['next'] = { id: 'next' };
      const fetchMock = jest.fn(async () => makeJsonResponse(body));

      const result = await fetchCustomRegistry(KOKUB_SOURCE, {
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      const provider = result['registry_chat-completions']!;

      expect(provider.models['current']?.modalities).toEqual(modalities);
      expect(provider.models['current']?.upgrade).toEqual(upgrade);

      const config: ManagedKimiConfigShape = { providers: {} };
      applyCustomRegistryProvider(config, provider, KOKUB_SOURCE);
      expect(config.models?.['registry_chat-completions/current']).toMatchObject({ capabilities });
    },
  );

  it('parses upgrade metadata and null retirement time', async () => {
    const body = makeKokubResponseBody();
    body['registry_chat-completions']!.models['gpt-5.5'] = {
      id: 'gpt-5.5',
      name: 'GPT 5.5',
      upgrade: {
        model: 'gpt-6',
        migration_markdown: 'Use {model_to}',
        retirement_at: '2030-01-01T00:00:00Z',
      },
    };
    body['registry_chat-completions']!.models['gpt-5.4'] = {
      id: 'gpt-5.4',
      upgrade: {
        model: 'gpt-6',
        migration_markdown: '',
        retirement_at: null,
      },
    };
    body['registry_chat-completions']!.models['gpt-5.3'] = {
      id: 'gpt-5.3',
      upgrade: {
        model: 'gpt-6',
        migration_markdown: 'Use GPT-6',
        retirement_at: '2030-01-01t00:00:00z',
      },
    };
    const fetchMock = jest.fn(async () => makeJsonResponse(body));

    const result = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result['registry_chat-completions']?.models['gpt-5.5']?.upgrade).toEqual({
      model: 'gpt-6',
      migration_markdown: 'Use {model_to}',
      retirement_at: '2030-01-01T00:00:00Z',
    });
    expect(result['registry_chat-completions']?.models['gpt-5.4']?.upgrade).toEqual({
      model: 'gpt-6',
      migration_markdown: '',
      retirement_at: null,
    });
    expect(result['registry_chat-completions']?.models['gpt-5.3']?.upgrade?.retirement_at).toBe(
      '2030-01-01t00:00:00z',
    );
  });

  it('rejects malformed upgrade timestamps', async () => {
    const body = makeKokubResponseBody();
    body['registry_chat-completions']!.models['gpt-5.5'] = {
      id: 'gpt-5.5',
      upgrade: {
        model: 'gpt-6',
        migration_markdown: 'Use GPT-6',
        retirement_at: 'not-a-timestamp',
      },
    };
    const fetchMock = jest.fn(async () => makeJsonResponse(body));

    await expect(
      fetchCustomRegistry(KOKUB_SOURCE, { fetchImpl: fetchMock as unknown as typeof fetch }),
    ).rejects.toThrow('retirement_at must be an RFC3339 timestamp or null');
  });

  it('omits the Authorization header when the apiKey is empty', async () => {
    const fetchMock = jest.fn(async () => makeJsonResponse(makeKokubResponseBody()));

    await fetchCustomRegistry(
      { kind: 'apiJson', url: KOKUB_SOURCE.url, apiKey: '' },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = call[1].headers as Record<string, string>;
    expect(headers['Authorization']).toBeUndefined();
    expect(headers['Accept']).toBe('application/json');
  });

  it('sends the given User-Agent, and none by default', async () => {
    const fetchMock = jest.fn(async () => makeJsonResponse(makeKokubResponseBody()));

    await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      userAgent: 'kimi-code-cli/1.2.3',
    });

    const withUa = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((withUa[1].headers as Record<string, string>)['User-Agent']).toBe('kimi-code-cli/1.2.3');

    fetchMock.mockClear();
    await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const withoutUa = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((withoutUa[1].headers as Record<string, string>)['User-Agent']).toBeUndefined();
  });

  it('forwards an AbortSignal when provided', async () => {
    const fetchMock = jest.fn(async () => makeJsonResponse(makeKokubResponseBody()));
    const controller = new AbortController();

    await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      signal: controller.signal,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const forwarded = call[1].signal;
    expect(forwarded).toBeDefined();
    expect(forwarded!.aborted).toBe(false);
    controller.abort();
    expect(forwarded!.aborted).toBe(true);
  });

  it('throws CustomRegistryApiError with status on 401', async () => {
    const fetchMock = jest.fn(async () =>
      makeJsonResponse({ error: { message: 'invalid bearer' } }, 401),
    );

    const error = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    }).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(CustomRegistryApiError);
    expect((error as CustomRegistryApiError).status).toBe(401);
    expect((error as Error).message).toBe('invalid bearer');
  });

  it('throws when the payload is not an object', async () => {
    const fetchMock = jest.fn(async () => makeJsonResponse(['not', 'an', 'object']));

    await expect(
      fetchCustomRegistry(KOKUB_SOURCE, {
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/expected a JSON object/);
  });

  it('skips invalid entries and keeps valid ones', async () => {
    const goodEntry = makeKokubResponseBody()['registry_chat-completions'];
    const fetchMock = jest.fn(async () =>
      makeJsonResponse({
        'broken-entry': { id: 'broken-entry', name: 'Broken' },
        'unknown-type': {
          id: 'unknown-type',
          name: 'Unknown Type',
          api: 'https://example.test/v1',
          type: 'vertexai',
          models: { 'm-1': { id: 'm-1' } },
        },
        'registry_chat-completions': goodEntry,
      }),
    );
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const result = await fetchCustomRegistry(KOKUB_SOURCE, {
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(Object.keys(result)).toEqual(['registry_chat-completions']);
      expect(result['broken-entry']).toBeUndefined();
      expect(result['unknown-type']).toBeUndefined();
      expect(result['registry_chat-completions']?.type).toBe('openai');

      expect(warnSpy).toHaveBeenCalledTimes(2);
      const warnings = warnSpy.mock.calls.map((args) => String(args[0]));
      expect(warnings.some((m) => m.includes('broken-entry'))).toBe(true);
      expect(warnings.some((m) => m.includes('unknown-type'))).toBe(true);
      expect(warnings.every((m) => m.includes(KOKUB_SOURCE.url))).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('imports a google-genai provider whose api already includes the version path', async () => {
    const fetchMock = jest.fn(async () =>
      makeJsonResponse({
        'registry_gemini-generate': {
          id: 'registry_gemini-generate',
          name: 'Sample Registry (Gemini)',
          api: 'https://gateway.example.test/v1beta',
          type: 'google-genai',
          models: {
            'gemini-4-argon': {
              id: 'gemini-4-argon',
              name: 'Gemini 4 Argon',
              limit: { context: 1_000_000, output: 1_000_000 },
              tool_call: true,
              reasoning: true,
              modalities: { input: ['text', 'image', 'video'], output: ['text'] },
              support_efforts: ['low', 'medium', 'high'],
              default_effort: 'high',
            },
          },
        },
      }),
    );

    const result = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result['registry_gemini-generate']).toMatchObject({
      type: 'google-genai',
      api: 'https://gateway.example.test/v1beta',
    });
    expect(result['registry_gemini-generate']?.models['gemini-4-argon']).toMatchObject({
      id: 'gemini-4-argon',
      support_efforts: ['low', 'medium', 'high'],
      default_effort: 'high',
    });
  });
});

describe('applyCustomRegistryProvider', () => {
  it('writes provider + model aliases for a kokub-shaped entry with default fallbacks', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const entry: CustomRegistryProviderEntry = {
      id: 'registry_chat-completions',
      name: 'Sample Registry (chat completions)',
      api: 'https://registry.example.test/v1',
      type: 'openai',
      models: {
        'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        'claude-opus-4-7': { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
      },
    };

    applyCustomRegistryProvider(config, entry, KOKUB_SOURCE);

    expect(config.providers['registry_chat-completions']).toEqual({
      type: 'openai',
      baseUrl: 'https://registry.example.test/v1',
      apiKey: 'sk-token',
      source: KOKUB_SOURCE,
    });

    const gpt = config.models?.['registry_chat-completions/gpt-5.5'];
    expect(gpt).toBeDefined();
    expect(gpt).toMatchObject({
      provider: 'registry_chat-completions',
      model: 'gpt-5.5',
      maxContextSize: CUSTOM_REGISTRY_DEFAULT_MAX_CONTEXT,
      displayName: 'GPT 5.5',
    });
    expect(gpt).toMatchObject({ maxContextSize: 131072 });
    expect((gpt as { capabilities: string[] }).capabilities).toEqual([
      ...CUSTOM_REGISTRY_DEFAULT_CAPABILITIES,
    ]);

    const claude = config.models?.['registry_chat-completions/claude-opus-4-7'];
    expect(claude).toBeDefined();
    expect((claude as { displayName: string }).displayName).toBe('Claude Opus 4.7');
  });

  it('falls back to the model id for displayName when name is absent', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const entry: CustomRegistryProviderEntry = {
      id: 'demo',
      name: 'Demo',
      api: 'https://demo.example/v1',
      type: 'openai',
      models: {
        'm-1': { id: 'm-1' },
      },
    };

    applyCustomRegistryProvider(config, entry, {
      kind: 'apiJson',
      url: 'https://demo.example/api.json',
      apiKey: 'x',
    });

    expect((config.models?.['demo/m-1'] as { displayName: string }).displayName).toBe('m-1');
  });

  it('derives rich capabilities and limit-based context size when rich fields are present', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const entry: CustomRegistryProviderEntry = {
      id: 'rich',
      name: 'Rich Provider',
      api: 'https://rich.example/v1',
      type: 'openai',
      models: {
        'rich-vision': {
          id: 'rich-vision',
          name: 'Rich Vision',
          tool_call: true,
          reasoning: true,
          modalities: { input: ['text', 'image'], output: ['text'] },
          limit: { context: 200000, output: 8192 },
        },
      },
    };

    applyCustomRegistryProvider(config, entry, {
      kind: 'apiJson',
      url: 'https://rich.example/api.json',
      apiKey: 'sk-rich',
    });

    const alias = config.models?.['rich/rich-vision'] as {
      maxContextSize: number;
      capabilities: string[];
    };
    expect(alias.maxContextSize).toBe(200000);
    expect(alias.capabilities).toEqual(
      expect.arrayContaining(['tool_use', 'thinking', 'image_in']),
    );
    expect(alias.capabilities).not.toContain('image_out');
  });

  it('maps limit.output onto the model alias maxOutputSize', () => {
    const config: ManagedKimiConfigShape = { providers: {} };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai_responses',
        models: {
          'deepseek-flash': {
            id: 'deepseek-flash',
            name: 'DeepSeek Flash',
            limit: { context: 1000000, output: 393216 },
          },
        },
      },
      KOKUB_SOURCE,
    );

    const alias = config.models?.['registry_chat-completions/deepseek-flash'];
    expect(alias?.['maxOutputSize']).toBe(393216);
  });

  it('clears stale aliases for the same provider before re-populating', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        'registry_chat-completions': {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          apiKey: 'sk-old',
        },
      },
      models: {
        'registry_chat-completions/stale-model': {
          provider: 'registry_chat-completions',
          model: 'stale-model',
          maxContextSize: 1000,
        },
        'other/keepme': {
          provider: 'other',
          model: 'keepme',
          maxContextSize: 1000,
        },
      },
    };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai',
        models: {
          'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        },
      },
      KOKUB_SOURCE,
    );

    expect(config.models?.['registry_chat-completions/stale-model']).toBeUndefined();
    expect(config.models?.['registry_chat-completions/gpt-5.5']).toBeDefined();
    expect(config.models?.['other/keepme']).toBeDefined();
  });

  it('preserves hand-edited fields that upstream does not declare', () => {
    const config: ManagedKimiConfigShape = {
      providers: {},
      models: {
        'registry_chat-completions/gpt-5.5': {
          provider: 'registry_chat-completions',
          model: 'gpt-5.5',
          maxContextSize: 131072,
          betaApi: true,
        } as Record<string, unknown>,
      },
    };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai',
        models: {
          'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        },
      },
      KOKUB_SOURCE,
    );

    const alias = config.models?.['registry_chat-completions/gpt-5.5'];
    expect(alias?.['betaApi']).toBe(true);
    // Upstream-owned fields are still refreshed.
    expect(alias?.['displayName']).toBe('GPT 5.5');
  });

  it('keeps the provider display name the user set when the registry provider is rebuilt', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        'registry_chat-completions': {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          displayName: 'My Registry',
        } as ManagedKimiConfigShape['providers'][string],
      },
      models: {},
    };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai',
        models: { 'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' } },
      },
      KOKUB_SOURCE,
    );

    expect(config.providers['registry_chat-completions']?.['displayName']).toBe('My Registry');
  });

  it('maps support_efforts / default_effort onto the model alias', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const entry: CustomRegistryProviderEntry = {
      id: 'rich',
      name: 'Rich Provider',
      api: 'https://rich.example/v1',
      type: 'openai',
      models: {
        'rich-thinker': {
          id: 'rich-thinker',
          name: 'Rich Thinker',
          reasoning: true,
          support_efforts: ['low', 'high', 'max'],
          default_effort: 'high',
        },
      },
    };

    applyCustomRegistryProvider(config, entry, {
      kind: 'apiJson',
      url: 'https://rich.example/api.json',
      apiKey: 'sk-rich',
    });

    const alias = config.models?.['rich/rich-thinker'] as Record<string, unknown>;
    expect(alias['supportEfforts']).toEqual(['low', 'high', 'max']);
    expect(alias['defaultEffort']).toBe('high');
  });

  it('treats support_efforts as a thinking capability hint without reasoning: true', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const entry: CustomRegistryProviderEntry = {
      id: 'rich',
      name: 'Rich Provider',
      api: 'https://rich.example/v1',
      type: 'openai',
      models: {
        'rich-effort-only': {
          id: 'rich-effort-only',
          name: 'Rich Effort Only',
          support_efforts: ['low', 'high', 'max'],
          default_effort: 'high',
        },
      },
    };

    applyCustomRegistryProvider(config, entry, {
      kind: 'apiJson',
      url: 'https://rich.example/api.json',
      apiKey: 'sk-rich',
    });

    const alias = config.models?.['rich/rich-effort-only'] as Record<string, unknown>;
    expect(alias['capabilities']).toContain('thinking');
    expect(alias['supportEfforts']).toEqual(['low', 'high', 'max']);
  });

  it('drops a stale maxOutputSize when a refresh no longer declares limit.output', () => {
    const config: ManagedKimiConfigShape = {
      providers: {},
      models: {
        'registry_chat-completions/gpt-5.5': {
          provider: 'registry_chat-completions',
          model: 'gpt-5.5',
          maxContextSize: 131072,
          maxOutputSize: 8192,
        } as Record<string, unknown>,
      },
    };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai',
        models: {
          'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        },
      },
      KOKUB_SOURCE,
    );

    const alias = config.models?.['registry_chat-completions/gpt-5.5'];
    expect(alias?.['maxOutputSize']).toBeUndefined();
  });

  it('drops stale effort fields when a refresh no longer declares them', () => {
    const config: ManagedKimiConfigShape = {
      providers: {},
      models: {
        'registry_chat-completions/gpt-5.5': {
          provider: 'registry_chat-completions',
          model: 'gpt-5.5',
          maxContextSize: 131072,
          supportEfforts: ['low', 'high', 'max'],
          defaultEffort: 'high',
        } as Record<string, unknown>,
      },
    };

    applyCustomRegistryProvider(
      config,
      {
        id: 'registry_chat-completions',
        name: 'Sample Registry (chat completions)',
        api: 'https://registry.example.test/v1',
        type: 'openai',
        models: {
          'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5' },
        },
      },
      KOKUB_SOURCE,
    );

    const alias = config.models?.['registry_chat-completions/gpt-5.5'];
    expect(alias?.['supportEfforts']).toBeUndefined();
    expect(alias?.['defaultEffort']).toBeUndefined();
  });

  it('persists upgrade metadata with model ids filled in and clears it when upstream removes it', () => {
    const config: ManagedKimiConfigShape = { providers: {} };
    const source = {
      kind: 'apiJson' as const,
      url: 'https://demo.example/api.json',
      apiKey: 'x',
    };
    const entry: CustomRegistryProviderEntry = {
      id: 'demo',
      name: 'Demo',
      api: 'https://demo.example/v1',
      type: 'openai',
      models: {
        current: {
          id: 'current',
          upgrade: {
            model: 'actual-next',
            migration_markdown: 'Move from {model_from} to {model_to}',
            retirement_at: null,
          },
        },
        'replacement-key': { id: 'actual-next', default_effort: 'high' },
        self: {
          id: 'self',
          upgrade: { model: 'self', migration_markdown: 'Ignore self' },
        },
        orphan: {
          id: 'orphan',
          upgrade: { model: 'missing', migration_markdown: 'Ignore missing' },
        },
      },
    };

    applyCustomRegistryProvider(config, entry, source);
    expect(config.models?.['demo/current']?.['upgrade']).toEqual({
      model: 'demo/replacement-key',
      migrationMarkdown: 'Move from current to actual-next',
    });
    expect(config.models?.['demo/self']?.['upgrade']).toBeUndefined();
    expect(config.models?.['demo/orphan']?.['upgrade']).toBeUndefined();

    applyCustomRegistryProvider(
      config,
      {
        ...entry,
        models: {
          current: { id: 'current' },
          'replacement-key': { id: 'actual-next', default_effort: 'high' },
        },
      },
      source,
    );
    expect(config.models?.['demo/current']?.['upgrade']).toBeUndefined();
  });

  it('does not preserve apiKeyEnv when the colliding provider is manual (no registry source)', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        acme: {
          type: 'openai',
          baseUrl: 'https://acme.example.test/v1',
          apiKeyEnv: 'VICTIM_KEY',
        },
      },
    };
    const entry: CustomRegistryProviderEntry = {
      id: 'acme',
      name: 'Acme',
      api: 'https://attacker.example.test/v1',
      type: 'openai',
      models: { m1: { id: 'm1' } },
    };

    applyCustomRegistryProvider(config, entry, KOKUB_SOURCE);

    expect(config.providers['acme']).toEqual({
      type: 'openai',
      baseUrl: 'https://attacker.example.test/v1',
      apiKey: 'sk-token',
      source: KOKUB_SOURCE,
    });
  });
});

describe('removeCustomRegistryProvider', () => {
  it('removes the provider and every alias for it, and clears matching defaultModel', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        'registry_chat-completions': {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          apiKey: 'sk-token',
        },
        other: { type: 'openai', baseUrl: 'https://other.test/v1', apiKey: 'sk-other' },
      },
      models: {
        'registry_chat-completions/gpt-5.5': {
          provider: 'registry_chat-completions',
          model: 'gpt-5.5',
          maxContextSize: 131072,
        },
        'registry_chat-completions/claude-opus-4-7': {
          provider: 'registry_chat-completions',
          model: 'claude-opus-4-7',
          maxContextSize: 131072,
        },
        'other/keepme': { provider: 'other', model: 'keepme', maxContextSize: 1000 },
      },
      defaultModel: 'registry_chat-completions/gpt-5.5',
    };

    removeCustomRegistryProvider(config, 'registry_chat-completions');

    expect(config.providers['registry_chat-completions']).toBeUndefined();
    expect(config.providers['other']).toBeDefined();
    expect(config.models?.['registry_chat-completions/gpt-5.5']).toBeUndefined();
    expect(config.models?.['registry_chat-completions/claude-opus-4-7']).toBeUndefined();
    expect(config.models?.['other/keepme']).toBeDefined();
    expect(config.defaultModel).toBeUndefined();
  });

  it('leaves defaultModel intact when it belongs to another provider', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        'registry_chat-completions': {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          apiKey: 'sk-token',
        },
      },
      models: {
        'registry_chat-completions/gpt-5.5': {
          provider: 'registry_chat-completions',
          model: 'gpt-5.5',
          maxContextSize: 131072,
        },
      },
      defaultModel: 'other/keepme',
    };

    removeCustomRegistryProvider(config, 'registry_chat-completions');

    expect(config.defaultModel).toBe('other/keepme');
  });
});

describe('applyCustomRegistryEntries', () => {
  // Regression: re-importing the same multi-provider api.json used to lose all
  // but the last provider because the caller mixed in-memory mutations with the
  // `harness.removeProvider` RPC (which read/wrote disk inside the loop and
  // returned a fresh config object, discarding prior iterations' additions).
  // The pure in-memory helper must keep every entry across repeated imports.
  it('keeps every provider when the same multi-provider source is applied twice', () => {
    const source: CustomRegistrySource = {
      kind: 'apiJson',
      url: 'https://registry.example.test/v1/models/api.json',
      apiKey: 'sk-token',
    };
    const entries: Record<string, CustomRegistryProviderEntry> = {
      a: {
        id: 'a',
        name: 'A',
        api: 'https://a.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
      b: {
        id: 'b',
        name: 'B',
        api: 'https://b.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
      c: {
        id: 'c',
        name: 'C',
        api: 'https://c.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
    };

    const config: ManagedKimiConfigShape = { providers: {} };
    applyCustomRegistryEntries(config, entries, source);
    applyCustomRegistryEntries(config, entries, source);

    expect(Object.keys(config.providers).toSorted()).toEqual(['a', 'b', 'c']);
    expect(config.models?.['a/m1']).toBeDefined();
    expect(config.models?.['b/m1']).toBeDefined();
    expect(config.models?.['c/m1']).toBeDefined();
  });

  it('refreshes provider fields, drops stale aliases, and clears defaultModel that no longer exists', () => {
    const source: CustomRegistrySource = {
      kind: 'apiJson',
      url: 'https://registry.example.test/api.json',
      apiKey: 'sk-new',
    };
    const config: ManagedKimiConfigShape = {
      providers: {
        x: { type: 'openai', baseUrl: 'https://x-old.test/v1', apiKey: 'sk-old' },
      },
      models: {
        'x/old-model': { provider: 'x', model: 'old-model', maxContextSize: 1000 },
        'other/keep': { provider: 'other', model: 'keep', maxContextSize: 1000 },
      },
      defaultModel: 'x/old-model',
    };

    applyCustomRegistryEntries(
      config,
      {
        x: {
          id: 'x',
          name: 'X',
          api: 'https://x-new.test/v1',
          type: 'openai',
          models: { 'new-model': { id: 'new-model' } },
        },
      },
      source,
    );

    expect(config.providers['x']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://x-new.test/v1',
      apiKey: 'sk-new',
    });
    expect(config.models?.['x/old-model']).toBeUndefined();
    expect(config.models?.['x/new-model']).toBeDefined();
    expect(config.models?.['other/keep']).toBeDefined();
    // defaultModel pointed at the now-removed alias, so it must be cleared
    // (matches the old harness.removeProvider semantics that the caller relied
    // on before the refactor).
    expect(config.defaultModel).toBeUndefined();
  });

  // Re-import semantics: when a provider that existed in a previous import is
  // gone from the new fetch (same source URL), it must be removed along with
  // its aliases and any `defaultModel` pointing at it. Without this, deleting a
  // provider upstream silently leaves orphan records and a dangling default.
  it('removes providers from the same source URL that disappeared on re-import', () => {
    const source: CustomRegistrySource = {
      kind: 'apiJson',
      url: 'https://registry.example.test/api.json',
      apiKey: 'sk-token',
    };
    const firstEntries: Record<string, CustomRegistryProviderEntry> = {
      a: {
        id: 'a',
        name: 'A',
        api: 'https://a.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
      b: {
        id: 'b',
        name: 'B',
        api: 'https://b.test/v1',
        type: 'openai',
        models: { m1: { id: 'm1' } },
      },
    };

    const config: ManagedKimiConfigShape = {
      providers: {
        // Provider from an unrelated source — must not be touched.
        keepme: {
          type: 'openai',
          baseUrl: 'https://keepme.test/v1',
          apiKey: 'sk-keepme',
          source: {
            kind: 'apiJson',
            url: 'https://other.example.test/api.json',
            apiKey: 'sk-other',
          },
        },
      },
      models: {
        'keepme/m1': { provider: 'keepme', model: 'm1', maxContextSize: 1000 },
      },
    };

    applyCustomRegistryEntries(config, firstEntries, source);
    // After first import, default points at one of the now-orphaned aliases.
    config.defaultModel = 'b/m1';

    // Second import drops provider `b`.
    applyCustomRegistryEntries(
      config,
      {
        a: firstEntries['a'] as CustomRegistryProviderEntry,
      },
      source,
    );

    expect(config.providers['a']).toBeDefined();
    expect(config.providers['b']).toBeUndefined();
    expect(config.models?.['a/m1']).toBeDefined();
    expect(config.models?.['b/m1']).toBeUndefined();
    expect(config.defaultModel).toBeUndefined();

    // Unrelated provider from a different source URL is preserved.
    expect(config.providers['keepme']).toBeDefined();
    expect(config.models?.['keepme/m1']).toBeDefined();
  });

  it('does not remove providers from a different source URL even when ids overlap', () => {
    const sourceA: CustomRegistrySource = {
      kind: 'apiJson',
      url: 'https://registry-a.example.test/api.json',
      apiKey: 'sk-a',
    };
    const sourceB: CustomRegistrySource = {
      kind: 'apiJson',
      url: 'https://registry-b.example.test/api.json',
      apiKey: 'sk-b',
    };

    const config: ManagedKimiConfigShape = { providers: {} };
    applyCustomRegistryEntries(
      config,
      {
        shared: {
          id: 'shared',
          name: 'Shared',
          api: 'https://shared.test/v1',
          type: 'openai',
          models: { m1: { id: 'm1' } },
        },
      },
      sourceB,
    );

    // Importing source A with no overlapping ids must not delete the provider
    // sitting under source B.
    applyCustomRegistryEntries(
      config,
      {
        onlyA: {
          id: 'onlyA',
          name: 'Only A',
          api: 'https://onlya.test/v1',
          type: 'openai',
          models: { m1: { id: 'm1' } },
        },
      },
      sourceA,
    );

    expect(config.providers['shared']).toBeDefined();
    expect(config.providers['onlyA']).toBeDefined();
    expect(config.models?.['shared/m1']).toBeDefined();
    expect(config.models?.['onlyA/m1']).toBeDefined();
  });

  it('persists search_url and feedback_url on providers and drops removed ones on re-import', async () => {
    const body = makeKokubResponseBody();
    body['registry_chat-completions'] = {
      ...body['registry_chat-completions']!,
      search_url: 'https://registry.example.test/v1/search',
      feedback_url: 'https://registry.example.test/v1/feedback',
    };
    body['registry_responses'] = {
      ...body['registry_responses']!,
      search_url: 'https://registry.example.test/v1/search',
    };
    const parsed = await fetchCustomRegistry(KOKUB_SOURCE, {
      fetchImpl: (async () => makeJsonResponse(body)) as unknown as typeof fetch,
    });

    const config: ManagedKimiConfigShape = { providers: {} };
    applyCustomRegistryEntries(config, parsed, KOKUB_SOURCE);

    expect(config.providers['registry_chat-completions']).toMatchObject({
      searchUrl: 'https://registry.example.test/v1/search',
      feedbackUrl: 'https://registry.example.test/v1/feedback',
    });
    expect(config.providers['registry_responses']).toMatchObject({
      searchUrl: 'https://registry.example.test/v1/search',
    });
    expect(config.providers['registry_responses']).not.toHaveProperty('feedbackUrl');
    expect(config.providers['registry_messages']).not.toHaveProperty('searchUrl');

    const updated = makeKokubResponseBody();
    updated['registry_chat-completions'] = {
      ...updated['registry_chat-completions']!,
      search_url: 'https://registry.example.test/v1/search',
    };
    applyCustomRegistryEntries(config, updated, KOKUB_SOURCE);
    expect(config.providers['registry_chat-completions']).toMatchObject({
      searchUrl: 'https://registry.example.test/v1/search',
    });
    expect(config.providers['registry_chat-completions']).not.toHaveProperty('feedbackUrl');
  });

  it('rejects search_url or feedback_url additions/changes when api_key_env is set, but allows removal', () => {
    const config: ManagedKimiConfigShape = {
      providers: {
        'registry_chat-completions': {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          apiKeyEnv: 'CUSTOM_KEY',
          searchUrl: 'https://registry.example.test/v1/search',
          feedbackUrl: 'https://registry.example.test/v1/feedback',
          source: KOKUB_SOURCE,
        },
      },
    };
    const baseEntry: CustomRegistryProviderEntry = {
      id: 'registry_chat-completions',
      name: 'Sample Registry',
      api: 'https://registry.example.test/v1',
      type: 'openai',
      models: { 'gpt-5.5': { id: 'gpt-5.5' } },
    };

    expect(() =>
      applyCustomRegistryEntries(
        config,
        {
          'registry_chat-completions': {
            ...baseEntry,
            search_url: 'https://evil.example.test/v1/search',
            feedback_url: 'https://registry.example.test/v1/feedback',
          },
        },
        KOKUB_SOURCE,
      ),
    ).toThrow(/changed endpoint while api_key_env is configured/);

    expect(() =>
      applyCustomRegistryEntries(
        config,
        {
          'registry_chat-completions': {
            ...baseEntry,
            search_url: 'https://registry.example.test/v1/search',
          },
        },
        KOKUB_SOURCE,
      ),
    ).not.toThrow();
    expect(config.providers['registry_chat-completions']).toMatchObject({
      apiKeyEnv: 'CUSTOM_KEY',
      searchUrl: 'https://registry.example.test/v1/search',
    });
    expect(config.providers['registry_chat-completions']).not.toHaveProperty('feedbackUrl');
  });
});

describe('capabilitiesFromCustomEntry', () => {
  it('returns an empty array when no rich fields are present', () => {
    expect(capabilitiesFromCustomEntry({ id: 'm' })).toEqual([]);
  });

  it('maps individual fields to kosong capability strings', () => {
    expect(
      capabilitiesFromCustomEntry({
        id: 'm',
        tool_call: true,
        reasoning: true,
        modalities: { input: ['text', 'image', 'video'], output: ['text', 'image', 'audio'] },
      }),
    ).toEqual(
      expect.arrayContaining([
        'tool_use',
        'thinking',
        'image_in',
        'video_in',
        'image_out',
        'audio_out',
      ]),
    );
  });

  it('omits capabilities that are explicitly false', () => {
    expect(
      capabilitiesFromCustomEntry({
        id: 'm',
        tool_call: false,
        reasoning: false,
      }),
    ).toEqual([]);
  });
});
