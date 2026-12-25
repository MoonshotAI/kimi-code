import { say, startFakeModel } from '@moonshot-ai/testkit/model';
import { serviceError, startModelCatalog, type ModelCatalog } from '@moonshot-ai/testkit/services';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { eventually, KEY, openCommandTerminal, type CommandTerminal } from './command-terminal';

const release = vi.hoisted(() => ({ catalog: undefined as string | undefined }));

vi.mock('#/built-in-catalog', () => ({
  get BUILT_IN_CATALOG_JSON() {
    return release.catalog;
  },
}));

useKimiServices();

let catalog: ModelCatalog;

beforeEach(async () => {
  release.catalog = undefined;
  catalog = await startModelCatalog();
  const online = globalThis.fetch;
  vi.stubGlobal('fetch', ((input, init) =>
    String(input instanceof Request ? input.url : input).startsWith('https://models.dev/')
      ? catalog.fetch(input, init)
      : online(input, init)) satisfies typeof fetch);
});

afterEach(async () => {
  catalog.verify();
  await catalog.close();
});

const swift = { id: 'swift', name: 'Swift', tool_call: true, limit: { context: 128_000, output: 8_000 } };
const deep = { id: 'deep', name: 'Deep', tool_call: true, limit: { context: 256_000, output: 8_000 } };
const acme = { id: 'acme', name: 'Acme AI', npm: '@ai-sdk/openai', api: 'https://api.acme.example/v1', models: { swift } };
const gateway = { id: 'gateway', name: 'Gateway', npm: '@gateway/ai', models: { swift } };
const bedrock = { id: 'bedrock', name: 'Bedrock', npm: '@ai-sdk/amazon-bedrock', models: { deep } };

const twoProviders = {
  defaultModel: 'acme/old',
  providers: {
    acme: { type: 'openai', baseUrl: 'https://old.acme.example/v1', apiKey: 'OLD_KEY' },
    other: { type: 'openai', baseUrl: 'https://other.example/v1', apiKey: 'OTHER_KEY' },
  },
  models: {
    'acme/old': { provider: 'acme', model: 'old', maxContextSize: 1_000 },
    'other/plain': { provider: 'other', model: 'plain', maxContextSize: 2_000 },
  },
};
const otherProvider = { type: 'openai', base_url: 'https://other.example/v1', api_key: 'OTHER_KEY' };

async function addPlatform(terminal: CommandTerminal, ...moves: string[]): Promise<void> {
  terminal.enter('/provider');
  await terminal.answer('Add New Platform', ...moves, KEY.enter);
}

async function addKnown(terminal: CommandTerminal, name: string, ...moves: string[]): Promise<void> {
  await addPlatform(terminal, ...moves);
  await terminal.answer('Known third-party provider', KEY.enter);
  await terminal.answer(name, KEY.enter);
}

async function importRegistry(terminal: CommandTerminal, token: string): Promise<void> {
  await addPlatform(terminal, KEY.down, KEY.down);
  await terminal.answer('Custom registry', KEY.down, KEY.enter);
  await terminal.answer('Registry URL', catalog.url, KEY.enter, token, KEY.enter);
}

describe('adding a known provider from /provider', () => {
  it('saves the key, asks for a default model and answers the next question with it', async () => {
    const model = await startFakeModel({ apiKey: 'ACME_KEY' });
    onTestFinished(() => model.close());
    model.script(say('Hello from Acme.'));
    catalog.providers({ bedrock, acme: { ...acme, api: model.baseUrl } });
    const terminal = await openCommandTerminal();

    await addPlatform(terminal);
    await terminal.answer('Known third-party provider', KEY.enter);
    await terminal.answer('Acme AI');
    expect(terminal.dialog()).not.toContain('Bedrock');
    await terminal.answer('Acme AI', KEY.enter);
    await terminal.answer('API key', 'ACME_KEY', KEY.enter);
    await terminal.answer('Swift', KEY.enter);
    await terminal.shows('Catalog loaded.', 'Provider added: Acme AI', 'Default model set to acme/swift with thinking off.');

    expect(terminal.screen()).not.toContain('Protocol guessed');
    expect(await terminal.savedConfig()).toMatchObject({
      default_model: 'acme/swift',
      providers: { acme: { type: 'openai', base_url: model.baseUrl, api_key: 'ACME_KEY' } },
      models: { 'acme/swift': { provider: 'acme', model: 'swift', max_context_size: 128_000, display_name: 'Swift' } },
    });

    terminal.enter('Who are you?');
    await terminal.shows('Hello from Acme.');
    expect(model.requests('main')[0]?.body).toMatchObject({ model: 'swift' });
    model.verify();
  });

  it('replaces the old address, key and models of a provider that is already there', async () => {
    catalog.providers({ acme });
    const terminal = await openCommandTerminal(twoProviders);

    await addKnown(terminal, 'Acme AI', KEY.down, KEY.down);
    await terminal.answer('API key', 'NEW_KEY', KEY.enter);
    await terminal.answer('Swift', KEY.enter);
    await terminal.shows('Default model set to acme/swift');

    const { providers, models, default_model } = await terminal.savedConfig();
    expect(providers).toEqual({
      acme: { type: 'openai', base_url: 'https://api.acme.example/v1', api_key: 'NEW_KEY' },
      other: otherProvider,
    });
    expect(Object.keys(models as object).toSorted()).toEqual(['acme/swift', 'other/plain']);
    expect(default_model).toBe('acme/swift');
  });

  it('asks for the address when the catalog has none and says the protocol is a guess', async () => {
    catalog.providers({ gateway });
    const terminal = await openCommandTerminal();

    await addKnown(terminal, 'Gateway');
    await terminal.answer('base URL', ' https://gateway.example/v1 ', KEY.enter);
    await terminal.answer('API key', 'GATEWAY_KEY', KEY.enter);
    await terminal.answer('Swift', KEY.escape);

    expect(terminal.dialog()).toBe('');
    expect(terminal.screen()).toContain('Protocol guessed as "openai" for gateway');
    expect((await terminal.savedConfig())['providers']).toEqual({
      gateway: { type: 'openai', base_url: 'https://gateway.example/v1', api_key: 'GATEWAY_KEY' },
    });
  });

  it('uses the catalog that ships with the release when models.dev cannot be reached', async () => {
    release.catalog = JSON.stringify({ acme });
    catalog.providers(serviceError(503, 'offline'));
    const terminal = await openCommandTerminal();

    await addKnown(terminal, 'Acme AI');
    await terminal.answer('API key', 'ACME_KEY', KEY.enter);
    await terminal.shows('Catalog loaded from built-in snapshot (models.dev unreachable).', 'Provider added: Acme AI');

    expect(await terminal.savedConfig()).toMatchObject({
      providers: { acme: { api_key: 'ACME_KEY' } },
      models: { 'acme/swift': { provider: 'acme', model: 'swift' } },
    });
  });

  it.each([
    { name: 'the catalog cannot be loaded', reply: serviceError(503, 'offline'), message: 'Failed to fetch catalog (HTTP 503)' },
    { name: 'the catalog has no provider it can talk to', reply: { bedrock }, message: 'Catalog has no providers with supported wire types.' },
  ])('says so and saves nothing when $name', async ({ reply, message }) => {
    catalog.providers(reply);
    const terminal = await openCommandTerminal();

    await addPlatform(terminal);
    await terminal.answer('Known third-party provider', KEY.enter);
    await terminal.shows(message);

    expect(terminal.dialog()).toBe('');
    expect(await terminal.savedConfig()).toEqual({});
  });

  it.each([
    { name: 'the picked provider lists no model', provider: { ...acme, models: {} }, answers: [], message: 'Provider "acme" has no usable models in this catalog.' },
    { name: 'the entered address still has a placeholder', provider: { ...gateway, id: 'acme', name: 'Acme AI' }, answers: ['https://${HOST}/v1', KEY.enter], message: 'Base URL contains an env placeholder or is empty.' },
  ])('refuses the import when $name', async ({ provider, answers, message }) => {
    catalog.providers({ acme: provider });
    const terminal = await openCommandTerminal();

    await addKnown(terminal, 'Acme AI');
    if (answers.length > 0) await terminal.answer('base URL', ...answers);
    await terminal.shows(message);

    expect(terminal.dialog()).toBe('');
    expect(await terminal.savedConfig()).toEqual({});
  });

  it('saves nothing when Esc leaves any of the questions', async () => {
    catalog.providers({ gateway });
    const terminal = await openCommandTerminal();
    const leave = async (question: string) => {
      await terminal.answer(question, KEY.escape);
      await eventually(() => { expect(terminal.dialog()).not.toContain(question); });
      expect(await terminal.savedConfig()).toEqual({});
    };

    await addPlatform(terminal);
    await leave('Known third-party provider');
    expect(terminal.dialog()).toContain('Add New Platform');
    await terminal.answer('Add New Platform', KEY.escape);

    await addPlatform(terminal);
    await terminal.answer('Known third-party provider', KEY.enter);
    await leave('Gateway');
    expect(terminal.dialog()).toBe('');

    await addKnown(terminal, 'Gateway');
    await leave('base URL');
    expect(terminal.dialog()).toBe('');

    await addKnown(terminal, 'Gateway');
    await terminal.answer('base URL', 'https://gateway.example/v1', KEY.enter);
    await leave('API key');
    expect(terminal.dialog()).toBe('');
  });

  it('stops loading the catalog on Ctrl-C', async () => {
    vi.stubGlobal('fetch', ((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(init.signal?.reason as Error); });
      })) satisfies typeof fetch);
    const terminal = await openCommandTerminal();

    await addPlatform(terminal);
    await terminal.answer('Known third-party provider', KEY.enter);
    await eventually(() => { expect(terminal.state.editorReplacementMounted).toBe(false); });
    terminal.press(KEY.ctrlC);
    await terminal.shows('Aborted.');

    expect(terminal.screen()).not.toContain('Failed to fetch catalog');
    expect(terminal.dialog()).toBe('');
  });

  it('says why the provider or the default model could not be saved', async () => {
    catalog.providers({ acme });
    const terminal = await openCommandTerminal();
    const save = vi.spyOn(terminal.harness, 'setConfig');

    save.mockRejectedValueOnce(new Error('disk is full'));
    await addKnown(terminal, 'Acme AI');
    await terminal.answer('API key', 'ACME_KEY', KEY.enter);
    await terminal.shows('Add provider failed: disk is full');
    expect(await terminal.savedConfig()).toEqual({});

    await addKnown(terminal, 'Acme AI');
    await terminal.answer('API key', 'ACME_KEY', KEY.enter);
    await terminal.answer('Swift');
    save.mockRejectedValueOnce(new Error('disk is still full'));
    await terminal.answer('Swift', KEY.enter);
    await terminal.shows('Set default model failed: disk is still full');
    expect(terminal.screen()).not.toContain('Default model set to');
  });
});

describe('importing a registry from /provider', () => {
  const alpha = { ...acme, id: 'alpha', name: 'Alpha', type: 'openai', env: ['ALPHA_KEY'] };
  const beta = { ...acme, id: 'beta', name: 'Beta', type: 'openai', models: { deep } };

  it('adds every provider of the registry with the token and offers its models as the default', async () => {
    catalog.providers({ alpha, beta });
    const terminal = await openCommandTerminal(twoProviders);

    await importRegistry(terminal, 'REGISTRY_TOKEN');
    await terminal.answer('Swift', KEY.enter);
    await terminal.shows(
      'Imported 2 providers from registry.',
      'provider "alpha" declares credential env var "ALPHA_KEY"',
      'Default model set to alpha/swift',
    );

    expect(catalog.requests()[0]?.authorization).toBe('Bearer REGISTRY_TOKEN');
    const { providers, models, default_model } = await terminal.savedConfig();
    expect(providers).toMatchObject({ alpha: { type: 'openai' }, beta: { type: 'openai' }, other: otherProvider });
    expect(Object.keys(models as object).toSorted()).toEqual(['acme/old', 'alpha/swift', 'beta/deep', 'other/plain']);
    expect(default_model).toBe('alpha/swift');
  });

  it('keeps the default model when a single provider was imported and Esc leaves the choice', async () => {
    catalog.providers({ beta });
    const terminal = await openCommandTerminal(twoProviders);

    await importRegistry(terminal, '');
    await terminal.answer('Deep', KEY.escape);

    expect(terminal.screen()).toContain('Imported 1 provider from registry.');
    expect(terminal.dialog()).toBe('');
    expect((await terminal.savedConfig())['default_model']).toBe('acme/old');
  });

  it('returns to the provider list, explains and changes nothing when the registry cannot be used', async () => {
    const terminal = await openCommandTerminal(twoProviders);
    const before = await terminal.savedConfig();
    const refusals = [
      { reply: {}, token: '', message: 'Registry contained no providers.', asksForToken: false },
      { reply: serviceError(401, 'who are you'), token: '', message: 'Failed to import registry:', asksForToken: true },
      { reply: serviceError(403, 'members only'), token: '', message: 'members only', asksForToken: true },
      { reply: serviceError(401, 'expired token'), token: 'OLD_TOKEN', message: 'expired token', asksForToken: false },
      { reply: serviceError(500, 'try later'), token: '', message: 'try later', asksForToken: false },
    ];

    for (const { reply, token, message, asksForToken } of refusals) {
      catalog.providers(reply);
      terminal.state.transcriptContainer.clear();
      await importRegistry(terminal, token);
      await terminal.shows(message);
      await terminal.answer('Add New Platform', KEY.escape);

      expect(terminal.screen().includes('This registry requires authentication'), message).toBe(asksForToken);
      expect(await terminal.savedConfig(), message).toEqual(before);
    }

    await addPlatform(terminal, KEY.down, KEY.down);
    await terminal.answer('Custom registry', KEY.down, KEY.enter);
    await terminal.answer('Registry URL', KEY.escape);
    await terminal.answer('Add New Platform', KEY.escape);
    expect(terminal.dialog()).toBe('');
    expect(await terminal.savedConfig()).toEqual(before);
  });
});

describe('deleting a provider from /provider', () => {
  it('removes the provider in use and its models, and asks for a model before the next question', async () => {
    const terminal = await openCommandTerminal(twoProviders);

    terminal.enter('/provider');
    await terminal.answer('old.acme.example', 'd', 'y');
    await eventually(() => { expect(terminal.dialog()).not.toContain('old.acme.example'); });

    expect(terminal.dialog()).toContain('other.example');
    expect(await terminal.savedConfig()).toEqual({
      providers: { other: otherProvider },
      models: { 'other/plain': { provider: 'other', model: 'plain', max_context_size: 2_000 } },
    });
    await terminal.answer('other', KEY.escape);
    terminal.enter('Are you there?');
    await terminal.shows('LLM not set');
  });

  it('keeps the current model when another provider goes', async () => {
    const terminal = await openCommandTerminal(twoProviders);

    terminal.enter('/provider');
    await terminal.answer('other.example', KEY.down, 'd', 'y');
    await eventually(() => { expect(terminal.dialog()).not.toContain('other.example'); });

    expect(terminal.state.appState.model).toBe('acme/old');
    expect(Object.keys(terminal.state.appState.availableModels)).toEqual(['acme/old']);
    expect(await terminal.savedConfig()).toMatchObject({ default_model: 'acme/old' });
    expect(Object.keys((await terminal.savedConfig())['providers'] as object)).toEqual(['acme']);
  });

  it('goes on with the other providers of a registry when one cannot be removed', async () => {
    catalog.providers(serviceError(503, 'offline'));
    const registry = { registry: 'team' };
    const terminal = await openCommandTerminal({
      providers: {
        alpha: { type: 'openai', baseUrl: 'https://alpha.example/v1', extra: registry },
        beta: { type: 'openai', baseUrl: 'https://beta.example/v1', extra: registry },
      },
      extra: { provider_registries: { team: { url: catalog.url } } },
    });
    vi.spyOn(terminal.harness, 'removeProvider').mockRejectedValueOnce(new Error('disk is full'));

    terminal.enter('/provider');
    await terminal.answer('team', 'd', 'y');
    await terminal.shows('Failed to delete provider alpha: disk is full');

    await eventually(async () => {
      expect(Object.keys((await terminal.savedConfig())['providers'] as object)).toEqual(['alpha']);
    });
    await terminal.answer('team', KEY.escape);
  });
});
