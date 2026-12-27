import { startModelCatalog, type ModelCatalog } from '@moonshot-ai/testkit/services';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEY, openCommandTerminal, type CommandTerminal } from './command-terminal';

useKimiServices();

let catalog: ModelCatalog;

beforeEach(async () => {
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
const acme = { id: 'acme', name: 'Acme AI', npm: '@ai-sdk/openai', api: 'https://api.acme.example/v1', models: { swift } };

async function replaceKey(terminal: CommandTerminal, key: string): Promise<void> {
  terminal.enter('/provider');
  await terminal.answer('Add New Platform', KEY.down, KEY.enter);
  await terminal.answer('Known third-party provider', KEY.enter);
  await terminal.answer('Acme AI', KEY.enter);
  await terminal.answer('API key', key, KEY.enter);
  await terminal.shows('Provider added: Acme AI');
  await terminal.answer('Swift', KEY.escape);
}

function configWithDefault(model: string) {
  return {
    defaultModel: `acme/${model}`,
    providers: { acme: { type: 'openai', baseUrl: 'https://api.acme.example/v1', apiKey: 'OLD_KEY' } },
    models: { [`acme/${model}`]: { provider: 'acme', model, maxContextSize: 128_000 } },
  };
}

describe('entering a new key for a provider that is already there', () => {
  it('keeps the default model when Esc leaves the model choice', async () => {
    catalog.providers({ acme });
    const terminal = await openCommandTerminal(configWithDefault('swift'));

    await replaceKey(terminal, 'NEW_KEY');

    expect(await terminal.savedConfig()).toMatchObject({
      default_model: 'acme/swift',
      providers: { acme: { api_key: 'NEW_KEY' } },
    });
    expect(terminal.state.appState.model).toBe('acme/swift');
  });

  it('drops the default model when the provider no longer offers it', async () => {
    catalog.providers({ acme });
    const terminal = await openCommandTerminal(configWithDefault('retired'));

    await replaceKey(terminal, 'NEW_KEY');

    const saved = await terminal.savedConfig();
    expect(saved).toMatchObject({ providers: { acme: { api_key: 'NEW_KEY' } } });
    expect(saved).not.toHaveProperty('default_model');
  });
});
