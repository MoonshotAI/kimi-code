import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { createModelCatalog, serviceError, type ModelCatalog, type ServiceFailure } from '@moonshot-ai/testkit/services';
import type { KimiConfig, KimiHarness } from '@moonshot-ai/kimi-code-sdk';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/modelsDevUpstream';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import {
  handleCatalogAdd,
  handleCatalogList,
  handleProviderAdd,
  handleProviderList,
  handleProviderRemove,
  registerProviderCommand,
  type ProviderDeps,
} from '#/cli/sub/provider';

const harnessRouting = vi.hoisted(() => ({
  kimiHarnessConstructor: vi.fn(),
  harness: undefined as unknown,
}));

vi.mock('@moonshot-ai/kimi-code-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/kimi-code-sdk')>();
  return {
    ...actual,
    createKimiHarness: (...args: unknown[]) => {
      harnessRouting.kimiHarnessConstructor(...args);
      return harnessRouting.harness;
    },
  };
});

class ExitCalled extends Error {
  constructor(public readonly code: number) {
    super(`exit(${code})`);
  }
}

interface FakeHarness {
  ensureConfigFile: () => Promise<void>;
  getConfig: () => Promise<KimiConfig>;
  setConfig: (patch: Partial<KimiConfig>) => Promise<KimiConfig>;
  removeProvider: (providerId: string) => Promise<KimiConfig>;
  close: () => Promise<void>;
}

function makeHarness(initial: KimiConfig): {
  harness: FakeHarness;
  current: () => KimiConfig;
  setConfigCalls: Array<Partial<KimiConfig>>;
  removeCalls: string[];
} {
  let persisted: KimiConfig = structuredClone(initial);
  const setConfigCalls: Array<Partial<KimiConfig>> = [];
  const removeCalls: string[] = [];
  const harness: FakeHarness = {
    ensureConfigFile: async () => {},
    getConfig: async () => structuredClone(persisted),
    setConfig: async (patch) => {
      setConfigCalls.push(structuredClone(patch));
      const next: Record<string, unknown> = { ...persisted };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        next[key] = value;
      }
      persisted = next as KimiConfig;
      return structuredClone(persisted);
    },
    removeProvider: async (providerId) => {
      removeCalls.push(providerId);
      const nextProviders = { ...persisted.providers };
      delete nextProviders[providerId];
      const nextModels = { ...persisted.models };
      let removedDefault = false;
      for (const [alias, model] of Object.entries(nextModels)) {
        if (model.provider === providerId) {
          delete nextModels[alias];
          if (persisted.defaultModel === alias) removedDefault = true;
        }
      }
      persisted = { ...persisted, providers: nextProviders, models: nextModels };
      if (removedDefault) persisted = { ...persisted, defaultModel: undefined };
      return structuredClone(persisted);
    },
    close: async () => {},
  };
  return {
    harness,
    current: () => persisted,
    setConfigCalls,
    removeCalls,
  };
}

function makeDeps(
  harness: FakeHarness,
  overrides: Partial<ProviderDeps> = {},
): {
  deps: ProviderDeps;
  stdout: string[];
  stderr: string[];
  exitCodes: number[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCodes: number[] = [];
  const deps: ProviderDeps = {
    getHarness: () => harness as unknown as ProviderDeps extends { getHarness: () => infer R }
      ? R
      : never,
    stdout: {
      write: (chunk: string) => {
        stdout.push(chunk);
        return true;
      },
    },
    stderr: {
      write: (chunk: string) => {
        stderr.push(chunk);
        return true;
      },
    },
    env: {},
    exit: ((code: number) => {
      exitCodes.push(code);
      throw new ExitCalled(code);
    }) as ProviderDeps['exit'],
    ...overrides,
  };
  return { deps, stdout, stderr, exitCodes };
}

async function tryRun<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ExitCalled) return undefined;
    throw error;
  }
}

const REGISTRY_PATH = '/v1/models/api.json';
const REGISTRY_URL = `https://registry.example.test${REGISTRY_PATH}`;
const REGISTRY_BODY = {
  kohub: {
    id: 'kohub',
    name: 'KoHub Anthropic',
    api: 'https://registry.example.test',
    type: 'anthropic',
    models: {
      'claude-opus-4-7': { id: 'claude-opus-4-7', name: 'Claude Opus 4-7', tool_call: true },
    },
  },
  'kohub-responses': {
    id: 'kohub-responses',
    name: 'KoHub Responses',
    api: 'https://registry.example.test/v1',
    type: 'openai_responses',
    models: {
      'gpt-5.5': { id: 'gpt-5.5', name: 'GPT 5.5', reasoning: true },
    },
  },
};

let originalFetch: typeof globalThis.fetch;
let catalog: ModelCatalog;
let requestedUrls: string[];

beforeEach(() => {
  originalFetch = globalThis.fetch;
  catalog = createModelCatalog();
  requestedUrls = [];
});

const registryHarnesses: KimiHarness[] = [];

async function makeRegistryHarness(initial: KimiConfig) {
  const { createKimiHarness } = await vi.importActual<typeof import('@moonshot-ai/kimi-code-sdk')>(
    '@moonshot-ai/kimi-code-sdk',
  );
  const homeDir = await mkdtemp(join(tmpdir(), 'registry-cli-'));
  const harness = createKimiHarness({
    homeDir,
    identity: { productName: 'registry-test', version: '0.0.0-test', platform: 'test' },
  });
  registryHarnesses.push(harness);
  await harness.setConfig(initial);
  return { harness, current: () => harness.getConfig({ reload: true }) };
}

afterEach(async () => {
  for (const harness of registryHarnesses.splice(0)) {
    await harness.close();
    await removeDirectory(harness.homeDir);
  }
  resetModelsDevUpstreamForTest();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  catalog.verify();
});

function routeFetchToCatalog(): void {
  const recordingFetch: typeof fetch = (input, init) => {
    requestedUrls.push(input instanceof Request ? input.url : String(input));
    return catalog.fetch(input, init);
  };
  globalThis.fetch = recordingFetch;
  setModelsDevUpstreamForTest({ fetchImpl: recordingFetch });
}

function serveCatalog(reply: Readonly<Record<string, unknown>> | ServiceFailure = REGISTRY_BODY): ModelCatalog {
  catalog.providers(reply);
  routeFetchToCatalog();
  return catalog;
}

const CATALOG_BODY = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    npm: '@ai-sdk/anthropic',
    api: 'https://api.anthropic.com',
    env: ['ANTHROPIC_API_KEY'],
    models: {
      'claude-opus-4-7': {
        id: 'claude-opus-4-7',
        name: 'Claude Opus 4.7',
        limit: { context: 200_000, output: 64_000 },
        tool_call: true,
        reasoning: true,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
      'claude-haiku-4-5': {
        id: 'claude-haiku-4-5',
        name: 'Claude Haiku 4.5',
        limit: { context: 200_000, output: 16_000 },
        tool_call: true,
        modalities: { input: ['text'], output: ['text'] },
      },
    },
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    npm: '@ai-sdk/openai',
    api: 'https://api.openai.com/v1',
    env: ['OPENAI_API_KEY'],
    models: {
      'gpt-5.5': {
        id: 'gpt-5.5',
        name: 'GPT 5.5',
        limit: { context: 1_048_576, output: 128_000 },
        tool_call: true,
        reasoning: true,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
    },
  },
};

describe('kimi provider add', () => {
  it('imports providers and models from a custom registry, storing the key on the provider registry with a copy on each provider', async () => {
    serveCatalog();
    const { harness, current } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleProviderAdd(deps, REGISTRY_URL, { apiKey: 'sk-test-token' }),
    );

    expect(exitCodes).toEqual([]);
    expect(stderr.join('')).toBe('');
    expect(requestedUrls).toEqual([REGISTRY_URL]);
    expect(catalog.requests()).toMatchObject([{ path: REGISTRY_PATH, authorization: 'Bearer sk-test-token' }]);

    const finalConfig = (await current());
    expect(Object.keys(finalConfig.providers).toSorted()).toEqual(['kohub', 'kohub-responses']);
    const kohub = finalConfig.providers['kohub']!;
    expect(kohub.type).toBe('anthropic');
    expect(kohub.baseUrl).toBe('https://registry.example.test');
    expect(kohub.apiKey).toBe('sk-test-token');
    expect(kohub.registry).toBe('registry-example-test');
    expect(finalConfig.providerRegistries).toEqual({
      'registry-example-test': { url: REGISTRY_URL, apiKey: 'sk-test-token' },
    });

    expect(finalConfig.models?.['kohub/claude-opus-4-7']).toMatchObject({
      provider: 'kohub',
      model: 'claude-opus-4-7',
    });
    expect(finalConfig.models?.['kohub-responses/gpt-5.5']).toMatchObject({
      provider: 'kohub-responses',
      model: 'gpt-5.5',
    });

    const output = stdout.join('');
    expect(output).toContain('Imported 2 providers (2 models)');
    expect(output).toContain('- kohub');
    expect(output).toContain('- kohub-responses');
  });

  it('persists registry removals and clears dangling defaults', async () => {
    serveCatalog();
    const initial: KimiConfig = {
      providerRegistries: { reg: { url: REGISTRY_URL, apiKey: 'old' } },
      providers: {
        kohub: {
          type: 'anthropic',
          baseUrl: 'https://registry.example.test',
          registry: 'reg',
        },
        gone: {
          type: 'openai',
          baseUrl: 'https://registry.example.test/gone',
          registry: 'reg',
        },
      },
      models: {
        'gone/m1': { provider: 'gone', model: 'm1', maxContextSize: 1024, capabilities: [] },
      },
      defaultModel: 'gone/m1',
      thinking: { enabled: false },
    } as unknown as KimiConfig;
    const { harness, current } = await makeRegistryHarness(initial);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, {}));

    expect(exitCodes).toEqual([]);
    expect((await current()).providers['gone']).toBeUndefined();
    expect((await current()).models?.['gone/m1']).toBeUndefined();
    expect((await current()).defaultModel).toBeUndefined();
    expect((await current()).thinking?.enabled).toBeUndefined();
  });

  it('reads the api key from KIMI_REGISTRY_API_KEY when --api-key is omitted', async () => {
    serveCatalog();
    const { harness } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes } = makeDeps(harness, {
      env: { KIMI_REGISTRY_API_KEY: 'sk-env-token' },
    });

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, {}));

    expect(exitCodes).toEqual([]);
    expect(requestedUrls).toEqual([REGISTRY_URL]);
    expect(catalog.requests()).toMatchObject([{ path: REGISTRY_PATH, authorization: 'Bearer sk-env-token' }]);
  });

  it('does not change the config when the registry has no usable providers', async () => {
    serveCatalog({});
    const initial: KimiConfig = {
      providerRegistries: { reg: { url: REGISTRY_URL, apiKey: 'sk-old' } },
      providers: {
        kohub: {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          registry: 'reg',
        },
      },
      models: {
        'kohub/m1': { provider: 'kohub', model: 'm1', maxContextSize: 1024 },
      },
      defaultModel: 'kohub/m1',
    } as unknown as KimiConfig;
    const { harness, current } = await makeRegistryHarness(initial);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, {}));

    expect(exitCodes).toEqual([1]);
    expect((await current())).toMatchObject(initial);
  });

  it('exits 1 when the registry fetch fails with an HTTP error', async () => {
    serveCatalog(serviceError(401, 'invalid token'));
    const { harness } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleProviderAdd(deps, REGISTRY_URL, { apiKey: 'sk-bad' }),
    );

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toMatch(/HTTP 401/);
  });

  it.each([
    { reply: 'asks for a key', status: 401, apiKey: undefined, hint: true },
    { reply: 'refuses the given key', status: 403, apiKey: 'sk-bad', hint: false },
    { reply: 'is out of order', status: 500, apiKey: undefined, hint: false },
  ])('says how to pass a key only when the registry $reply and none was given', async ({ status, apiKey, hint }) => {
    serveCatalog(serviceError(status, 'no access'));
    const { harness, current } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, { apiKey }));

    expect(exitCodes).toEqual([1]);
    expect(stdout).toEqual([]);
    expect(stderr[0]).toContain(`Failed to fetch registry (HTTP ${String(status)})`);
    expect(stderr.slice(1)).toEqual(
      hint ? ['This registry requires authentication — pass --api-key <key> or set KIMI_REGISTRY_API_KEY.\n'] : [],
    );
    expect((await current()).providers).toEqual({});
  });

  it('asks for the registry URL when it is blank and requests nothing', async () => {
    routeFetchToCatalog();
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, '  ', { apiKey: 'sk-test-token' }));

    expect(exitCodes).toEqual([1]);
    expect(stderr).toEqual(['Registry URL is required.\n']);
    expect(requestedUrls).toEqual([]);
  });

  it('names the environment variable a registry provider reads its key from', async () => {
    serveCatalog({ kohub: { ...REGISTRY_BODY.kohub, env: ['KOHUB_API_KEY'] } });
    const { harness } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, {}));

    expect(stdout.at(-1)).toBe(
      'provider "kohub" declares credential env var "KOHUB_API_KEY" — set api_key_env under [provider_registries] in config.toml to use it\n',
    );
  });

  it('reuses the stored registry key when a re-import passes no key', async () => {
    serveCatalog();
    const initial: KimiConfig = {
      providerRegistries: { reg: { url: REGISTRY_URL, apiKey: 'sk-stored' } },
      providers: {
        kohub: {
          type: 'anthropic',
          baseUrl: 'https://registry.example.test',
          registry: 'reg',
        },
      },
    } as unknown as KimiConfig;
    const { harness } = await makeRegistryHarness(initial);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderAdd(deps, REGISTRY_URL, {}));

    expect(exitCodes).toEqual([]);
    expect(stderr.join('')).toBe('');
    expect(requestedUrls).toEqual([REGISTRY_URL]);
    expect(catalog.requests()).toMatchObject([{ path: REGISTRY_PATH, authorization: 'Bearer sk-stored' }]);
  });
});

describe('kimi provider remove', () => {
  it('removes a provider and reports success', async () => {
    const initial: KimiConfig = {
      providers: {
        kohub: { type: 'anthropic', baseUrl: 'https://x', apiKey: 'k' },
      },
      models: {
        'kohub/m': {
          provider: 'kohub',
          model: 'm',
          maxContextSize: 1024,
          capabilities: [],
        },
      },
    } as unknown as KimiConfig;
    const { harness, removeCalls, current } = makeHarness(initial);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderRemove(deps, 'kohub'));

    expect(exitCodes).toEqual([]);
    expect(removeCalls).toEqual(['kohub']);
    expect(current().providers['kohub']).toBeUndefined();
    expect(stdout.join('')).toContain('Removed provider "kohub"');
  });

  it('exits 1 when the provider id does not exist', async () => {
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleProviderRemove(deps, 'nope'));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('Provider "nope" not found');
  });
});

describe('kimi provider list', () => {
  const config: KimiConfig = {
    providerRegistries: { reg: { url: REGISTRY_URL, apiKey: 'k' } },
    providers: {
      kohub: {
        type: 'anthropic',
        baseUrl: 'https://x',
        registry: 'reg',
      },
      'managed:kimi-code': {
        type: 'kimi',
        baseUrl: 'https://api.kimi.com/coding/v1',
        oauth: { storage: 'file', key: 'oauth/kimi-code' },
      },
      manual: { type: 'openai', baseUrl: 'https://y', apiKey: 'm' },
    },
    models: {
      'kohub/a': {
        provider: 'kohub',
        model: 'a',
        maxContextSize: 1024,
        capabilities: [],
      },
      'kohub/b': {
        provider: 'kohub',
        model: 'b',
        maxContextSize: 1024,
        capabilities: [],
      },
      'manual/x': {
        provider: 'manual',
        model: 'x',
        maxContextSize: 1024,
        capabilities: [],
      },
    },
    defaultModel: 'kohub/a',
  } as unknown as KimiConfig;

  it('renders one row per provider with counts and source labels', async () => {
    const { harness } = makeHarness(config);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleProviderList(deps, { json: false }));

    const out = stdout.join('');
    expect(out).toMatch(/kohub\s+type=anthropic\s+models=2\s+source=apiJson\(/);
    expect(out).toMatch(/managed:kimi-code\s+type=kimi\s+models=0\s+source=oauth/);
    expect(out).toMatch(/manual\s+type=openai\s+models=1\s+source=inline/);
    expect(out).toContain('Default model: kohub/a');
  });

  it('prints a friendly message when nothing is configured', async () => {
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleProviderList(deps, { json: false }));

    expect(stdout.join('')).toContain('No providers configured');
  });

  it('emits parseable JSON with --json', async () => {
    const { harness } = makeHarness(config);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleProviderList(deps, { json: true }));

    const parsed = JSON.parse(stdout.join('')) as {
      providers: Record<string, unknown>;
      models: Record<string, unknown>;
    };
    expect(Object.keys(parsed.providers).toSorted()).toEqual([
      'kohub',
      'managed:kimi-code',
      'manual',
    ]);
    expect(Object.keys(parsed.models)).toContain('kohub/a');
  });
});

describe('registerProviderCommand', () => {
  it('describes the user-facing subcommand and routes flags through commander', async () => {
    serveCatalog();
    const { harness, current } = await makeRegistryHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes, stdout } = makeDeps(harness);

    const program = new Command('kimi');
    registerProviderCommand(program, deps);

    const providerCmd = program.commands.find((c) => c.name() === 'provider');
    expect(providerCmd?.description()).toMatch(/Manage LLM providers/i);

    await tryRun(() =>
      program.parseAsync(
        ['node', 'kimi', 'provider', 'add', REGISTRY_URL, '--api-key', 'sk-cli'],
        { from: 'node' },
      ),
    );

    expect(exitCodes).toEqual([]);
    expect(requestedUrls).toEqual([REGISTRY_URL]);
    expect(catalog.requests()).toMatchObject([{ path: REGISTRY_PATH, authorization: 'Bearer sk-cli' }]);
    expect(Object.keys((await current()).providers).toSorted()).toEqual(['kohub', 'kohub-responses']);
    expect(stdout.join('')).toContain('Imported 2 providers');
  });

  it('passes the options of catalog list and catalog add on', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes, stdout } = makeDeps(harness);
    const run = async (...args: string[]): Promise<void> => {
      const program = new Command('kimi');
      registerProviderCommand(program, deps);
      await tryRun(() => program.parseAsync(['node', 'kimi', 'provider', 'catalog', ...args], { from: 'node' }));
    };

    await run('list', '--filter', 'OPENAI', '--json', '--url', 'https://example.test/list.json');
    expect(Object.keys(JSON.parse(stdout.splice(0).join('')) as object)).toEqual(['openai']);

    catalog.providers(CATALOG_BODY);
    await run(
      'add', 'openai', '--api-key', 'sk-cli', '--default-model', 'gpt-5.5',
      '--base-url', 'https://proxy.example.test/v1', '--url', 'https://example.test/add.json',
    );

    expect(exitCodes).toEqual([]);
    expect(requestedUrls).toEqual(['https://example.test/list.json', 'https://example.test/add.json']);
    expect(current().providers['openai']).toMatchObject({ apiKey: 'sk-cli', baseUrl: 'https://proxy.example.test/v1' });
    expect(current().defaultModel).toBe('openai/gpt-5.5');
  });

  it('reports write failures on stderr and exits 1 instead of crashing', async () => {
    const { harness } = makeHarness({
      providers: { kimi: { type: 'kimi' } },
    } as unknown as KimiConfig);
    harness.removeProvider = async () => {
      throw new Error(
        'Cannot change settings while config.toml is invalid — fix it first (run `kimi doctor` for details).',
      );
    };
    const { deps, stderr, exitCodes } = makeDeps(harness);

    const program = new Command('kimi');
    registerProviderCommand(program, deps);

    await tryRun(() =>
      program.parseAsync(['node', 'kimi', 'provider', 'remove', 'kimi'], { from: 'node' }),
    );

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('Cannot change settings');
    expect(stderr.join('')).not.toContain('    at ');
  });
});

describe('kimi provider catalog list', () => {
  it('lists catalog providers with wire/model counts, sorted by id', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, undefined, { json: false }));

    expect(exitCodes).toEqual([]);
    const out = stdout.join('');
    expect(out).toMatch(/^anthropic\s+wire=anthropic\s+models=2\s+Anthropic\n/);
    expect(out).toMatch(/openai\s+wire=openai\s+models=1\s+OpenAI/);
    expect(out.indexOf('anthropic')).toBeLessThan(out.indexOf('openai'));
  });

  it('filters case-insensitively by id and name substring', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, undefined, { json: false, filter: 'open' }));

    const out = stdout.join('');
    expect(out).toContain('openai');
    expect(out).not.toContain('anthropic');
  });

  it('drills into a specific providerId and lists its models with capabilities', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, 'anthropic', { json: false }));

    const out = stdout.join('');
    expect(out).toMatch(/^Anthropic \(anthropic\)/);
    expect(out).toMatch(/claude-opus-4-7\s+ctx=200000.*tool_use.*thinking.*image_in/);
    expect(out).toMatch(/claude-haiku-4-5\s+ctx=200000.*tool_use/);
  });

  it('exits 1 when the requested providerId is missing from the catalog', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, 'unknown', { json: false }));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('Provider "unknown" not found in catalog');
  });

  it('emits parseable JSON for the providerId view', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, 'openai', { json: true }));

    const parsed = JSON.parse(stdout.join('')) as {
      providerId: string;
      models: Array<{ id: string }>;
    };
    expect(parsed.providerId).toBe('openai');
    expect(parsed.models.map((m) => m.id)).toEqual(['gpt-5.5']);
  });

  it.each([
    { found: 'a provider without usable models', body: { bare: { id: 'bare', name: 'Bare' } }, providerId: 'bare', filter: undefined, text: 'Provider "bare" lists no usable models in this catalog.\n' },
    { found: 'nothing that matches the filter', body: CATALOG_BODY, providerId: undefined, filter: 'Nope', text: 'No providers in catalog match "nope".\n' },
    { found: 'an empty catalog', body: {}, providerId: undefined, filter: undefined, text: 'Catalog is empty.\n' },
  ])('says so instead of printing nothing for $found', async ({ body, providerId, filter, text }) => {
    serveCatalog(body);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, providerId, { json: false, filter }));

    expect(stdout.join('')).toBe(text);
    expect(exitCodes).toEqual([]);
  });

  it('exits 1 and names the address when a catalog given with --url cannot be loaded', async () => {
    serveCatalog(serviceError(503, 'maintenance'));
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogList(deps, undefined, { json: false, url: 'https://example.test/catalog.json' }));

    expect(exitCodes).toEqual([1]);
    expect(stdout).toEqual([]);
    expect(stderr.join('')).toMatch(/^Failed to fetch catalog from https:\/\/example\.test\/catalog\.json \(HTTP 503\): .+\n$/);
  });

  it('honors --url override when supplied', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogList(deps, undefined, { json: true, url: 'https://example.test/catalog.json' }),
    );

    expect(requestedUrls).toEqual(['https://example.test/catalog.json']);
    expect(catalog.requests().map((request) => request.path)).toEqual(['/catalog.json']);
  });
});

describe('kimi provider catalog add', () => {
  it('imports a provider from the catalog without changing the default model', async () => {
    serveCatalog(CATALOG_BODY);
    const initial: KimiConfig = {
      providers: {
        other: { type: 'kimi', baseUrl: 'https://x', apiKey: 'k' },
      },
      models: {
        'other/main': {
          provider: 'other',
          model: 'main',
          maxContextSize: 1024,
          capabilities: [],
        },
      },
      defaultModel: 'other/main',
      thinking: { enabled: true },
    } as unknown as KimiConfig;
    const { harness, current, setConfigCalls } = makeHarness(initial);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', { apiKey: 'sk-ant-token' }),
    );

    expect(exitCodes).toEqual([]);
    const finalConfig = current();
    expect(finalConfig.providers['anthropic']).toMatchObject({
      type: 'anthropic',
      apiKey: 'sk-ant-token',
    });
    expect(finalConfig.models?.['anthropic/claude-opus-4-7']).toMatchObject({
      provider: 'anthropic',
      model: 'claude-opus-4-7',
    });
    expect(finalConfig.models?.['anthropic/claude-haiku-4-5']).toBeDefined();
    expect(finalConfig.models?.['other/main']).toBeDefined();
    expect(finalConfig.defaultModel).toBe('other/main');
    expect(finalConfig.thinking?.enabled).toBe(true);
    expect(setConfigCalls[0]?.defaultModel).toBe('other/main');
    expect(stdout.join('')).toContain('Imported Anthropic (anthropic)');
  });

  it('sets default_model when --default-model is supplied and the model exists', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness, current, setConfigCalls } = makeHarness({
      providers: {},
    } as KimiConfig);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', {
        apiKey: 'sk-ant-token',
        defaultModel: 'claude-opus-4-7',
      }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().defaultModel).toBe('anthropic/claude-opus-4-7');
    expect(setConfigCalls[0]?.defaultModel).toBe('anthropic/claude-opus-4-7');
    expect(stdout.join('')).toContain('Default model set to anthropic/claude-opus-4-7');
  });

  it('rejects an unknown --default-model with a helpful hint', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', {
        apiKey: 'sk-ant-token',
        defaultModel: 'does-not-exist',
      }),
    );

    expect(exitCodes).toEqual([1]);
    const err = stderr.join('');
    expect(err).toContain('"does-not-exist" is not in provider "anthropic"');
    expect(err).toContain('kimi provider catalog list anthropic');
  });

  it('preserves an existing default_model when re-importing the same provider without --default-model', async () => {
    serveCatalog(CATALOG_BODY);
    const initial: KimiConfig = {
      providers: {
        anthropic: {
          type: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          apiKey: 'sk-old',
        },
      },
      models: {
        'anthropic/claude-opus-4-7': {
          provider: 'anthropic',
          model: 'claude-opus-4-7',
          maxContextSize: 200_000,
          capabilities: ['tool_use', 'thinking', 'image_in'],
        },
      },
      defaultModel: 'anthropic/claude-opus-4-7',
      thinking: { enabled: true },
    } as unknown as KimiConfig;
    const { harness, current } = makeHarness(initial);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', { apiKey: 'sk-rotated' }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().providers['anthropic']?.apiKey).toBe('sk-rotated');
    expect(current().defaultModel).toBe('anthropic/claude-opus-4-7');
    expect(current().thinking?.enabled).toBe(true);
  });

  it('preserves thinking.enabled when --default-model is supplied to a thinking-capable model', async () => {
    serveCatalog(CATALOG_BODY);
    const initial: KimiConfig = {
      providers: {},
      thinking: { enabled: true },
    } as unknown as KimiConfig;
    const { harness, current, setConfigCalls } = makeHarness(initial);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', {
        apiKey: 'sk-ant',
        defaultModel: 'claude-opus-4-7',
      }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().defaultModel).toBe('anthropic/claude-opus-4-7');
    expect(current().thinking?.enabled).toBe(true);
    expect(setConfigCalls[0]?.thinking?.enabled).toBe(true);
  });

  it('does not persist thinking.enabled=false for first-time setup with --default-model', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness, current, setConfigCalls } = makeHarness({
      providers: {},
    } as KimiConfig);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', {
        apiKey: 'sk-ant',
        defaultModel: 'claude-opus-4-7',
      }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().defaultModel).toBe('anthropic/claude-opus-4-7');
    expect(current().thinking?.enabled).toBeUndefined();
    expect(setConfigCalls[0]?.thinking?.enabled).toBeUndefined();
  });

  it('drops a stale default_model when the catalog refresh no longer contains it', async () => {
    serveCatalog(CATALOG_BODY);
    const initial: KimiConfig = {
      providers: {
        anthropic: {
          type: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          apiKey: 'sk-old',
        },
      },
      models: {
        'anthropic/legacy-claude': {
          provider: 'anthropic',
          model: 'legacy-claude',
          maxContextSize: 200_000,
          capabilities: [],
        },
      },
      defaultModel: 'anthropic/legacy-claude',
    } as unknown as KimiConfig;
    const { harness, current } = makeHarness(initial);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'anthropic', { apiKey: 'sk-rotated' }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().models?.['anthropic/legacy-claude']).toBeUndefined();
    expect(current().models?.['anthropic/claude-opus-4-7']).toBeDefined();
    expect(current().defaultModel).toBeUndefined();
  });

  it('falls back to KIMI_REGISTRY_API_KEY when --api-key is omitted', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes } = makeDeps(harness, {
      env: { KIMI_REGISTRY_API_KEY: 'sk-env' },
    });

    await tryRun(() => handleCatalogAdd(deps, 'openai', {}));

    expect(exitCodes).toEqual([]);
    expect(current().providers['openai']).toMatchObject({ apiKey: 'sk-env' });
  });

  it('lets --base-url override the catalog-declared endpoint', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'openai', {
        apiKey: 'sk-o',
        baseUrl: 'https://proxy.example.test/v1',
      }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().providers['openai']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://proxy.example.test/v1',
    });
  });

  it('strips a trailing /v1 from --base-url for Anthropic-wire imports', async () => {
    serveCatalog({
      'claude-gateway': {
        id: 'claude-gateway',
        name: 'Claude Gateway',
        npm: '@custom/claude-gateway',
        models: { 'claude-x': { id: 'claude-x', limit: { context: 1000 } } },
      },
    });
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'claude-gateway', {
        apiKey: 'sk-gw',
        baseUrl: 'https://claude-gateway.example.test/v1',
      }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().providers['claude-gateway']).toMatchObject({
      type: 'anthropic',
      baseUrl: 'https://claude-gateway.example.test',
    });
  });

  it('rejects an empty --base-url instead of persisting a blank endpoint', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'openai', { apiKey: 'sk-o', baseUrl: '   ' }));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('--base-url cannot be empty');
    await expect(harness.getConfig().then((c) => c.providers['openai'])).resolves.toBeUndefined();
  });

  it('requires --base-url for a non-official Anthropic-compatible vendor without one', async () => {
    serveCatalog({
      'claude-gateway': {
        id: 'claude-gateway',
        name: 'Claude Gateway',
        npm: '@custom/claude-gateway',
        models: { 'claude-x': { id: 'claude-x', limit: { context: 1000 } } },
      },
    });
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'claude-gateway', { apiKey: 'sk-gw' }));
    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('--base-url');

    await tryRun(() =>
      handleCatalogAdd(deps, 'claude-gateway', {
        apiKey: 'sk-gw',
        baseUrl: 'https://claude-gateway.example.test',
      }),
    );
    expect(current().providers['claude-gateway']).toMatchObject({
      type: 'anthropic',
      baseUrl: 'https://claude-gateway.example.test',
    });
  });

  it('exits 1 when the api key is missing and skips the network', async () => {
    routeFetchToCatalog();
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'anthropic', {}));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toMatch(/missing api key/i);
    expect(requestedUrls).toEqual([]);
    expect(catalog.requests()).toEqual([]);
  });

  it('exits 1 when the providerId is missing from the catalog', async () => {
    serveCatalog(CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'no-such-id', { apiKey: 'sk-x' }),
    );

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('Provider "no-such-id" not found in catalog');
  });

  const GUESS_CATALOG_BODY = {
    xai: {
      id: 'xai',
      name: 'xAI',
      npm: '@ai-sdk/xai',
      env: ['XAI_API_KEY'],
      models: {
        'grok-4': {
          id: 'grok-4',
          limit: { context: 256_000 },
          reasoning: true,
          reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high'] }],
        },
      },
    },
    bedrock: {
      id: 'amazon-bedrock',
      name: 'Amazon Bedrock',
      npm: '@ai-sdk/amazon-bedrock',
      models: { 'claude-x': { id: 'claude-x', limit: { context: 1000 } } },
    },
    azure: {
      id: 'azure',
      name: 'Azure',
      npm: '@ai-sdk/azure',
      env: ['AZURE_API_KEY'],
      models: { 'gpt-x': { id: 'gpt-x', limit: { context: 1000 } } },
    },
  };

  it('guesses openai for a vendor-specific SDK and requires --base-url', async () => {
    serveCatalog(GUESS_CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'xai', { apiKey: 'sk-xai' }));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('--base-url');
    await expect(harness.getConfig().then((c) => c.providers['xai'])).resolves.toBeUndefined();
  });

  it('imports a guessed vendor with --base-url, carrying off_effort and a guess note', async () => {
    serveCatalog(GUESS_CATALOG_BODY);
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, exitCodes } = makeDeps(harness);

    await tryRun(() =>
      handleCatalogAdd(deps, 'xai', { apiKey: 'sk-xai', baseUrl: 'https://api.x.ai/v1' }),
    );

    expect(exitCodes).toEqual([]);
    expect(current().providers['xai']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://api.x.ai/v1',
      apiKey: 'sk-xai',
    });
    expect(current().models?.['xai/grok-4']).toMatchObject({
      supportEfforts: ['low', 'medium', 'high'],
      offEffort: 'none',
    });
    expect(stdout.join('')).toContain('guessed "openai"');
  });

  it('refuses a proprietary SDK (bedrock) instead of guessing', async () => {
    serveCatalog(GUESS_CATALOG_BODY);
    const { harness } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'bedrock', { apiKey: 'sk-x' }));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('proprietary');
  });

  it.each<{ problem: string; entry: Record<string, unknown>; baseUrl?: string; message: string }>([
    {
      problem: 'speaks a protocol this version does not know',
      entry: { ...GUESS_CATALOG_BODY.xai, type: 'telepathy' },
      message: 'Provider "vendor" declares protocol "telepathy" in the catalog, which this client version does not support.\n',
    },
    {
      problem: 'is given an address with an unfilled placeholder',
      entry: GUESS_CATALOG_BODY.azure,
      baseUrl: 'https://${RESOURCE}.example.test/v1',
      message: 'Base URL "https://${RESOURCE}.example.test/v1" contains an env placeholder. Pass --base-url with the resolved value.\n',
    },
    {
      problem: 'lists no usable models',
      entry: { ...GUESS_CATALOG_BODY.xai, models: {} },
      baseUrl: 'https://api.example.test/v1',
      message: 'Provider "vendor" lists no usable models in this catalog.\n',
    },
  ])('adds nothing and exits 1 when the provider $problem', async ({ entry, baseUrl, message }) => {
    serveCatalog({ vendor: entry });
    const { harness, current, setConfigCalls } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stdout, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'vendor', { apiKey: 'sk-x', baseUrl }));

    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toBe(message);
    expect(stdout).toEqual([]);
    expect(setConfigCalls).toEqual([]);
    expect(current().providers).toEqual({});
  });

  it('requires --base-url for a vendor with no catalog endpoint (azure shape)', async () => {
    serveCatalog(GUESS_CATALOG_BODY);
    const { harness, current } = makeHarness({ providers: {} } as KimiConfig);
    const { deps, stderr, exitCodes } = makeDeps(harness);

    await tryRun(() => handleCatalogAdd(deps, 'azure', { apiKey: 'sk-az' }));
    expect(exitCodes).toEqual([1]);
    expect(stderr.join('')).toContain('--base-url');

    await tryRun(() =>
      handleCatalogAdd(deps, 'azure', { apiKey: 'sk-az', baseUrl: 'https://res.example.test/openai/v1' }),
    );
    expect(current().providers['azure']).toMatchObject({
      type: 'openai',
      baseUrl: 'https://res.example.test/openai/v1',
    });
  });
});

describe('kimi provider engine routing', () => {
  beforeEach(() => {
    harnessRouting.kimiHarnessConstructor.mockClear();
    harnessRouting.harness = makeHarness({ providers: {} } as KimiConfig).harness;
  });

  function registerWithDefaultHarness(program: Command): void {
    registerProviderCommand(program, {
      stdout: { write: () => true },
      stderr: { write: () => true },
      env: {},
      exit: ((code: number) => {
        throw new ExitCalled(code);
      }) as ProviderDeps['exit'],
    });
  }

  it('builds the harness through the SDK factory', async () => {
    const program = new Command('kimi');
    registerWithDefaultHarness(program);

    await program.parseAsync(['node', 'kimi', 'provider', 'list'], { from: 'node' });

    expect(harnessRouting.kimiHarnessConstructor).toHaveBeenCalledTimes(1);
  });
});
