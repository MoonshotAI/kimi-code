// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppProvider } from '@moonshot-ai/app-core/api';

const client = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('@moonshot-ai/app-client/client', () => ({
  useKimiWebClient: () => client.current,
}));

import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

import ProviderForm from '../src/settings/ProviderForm.vue';
import ProvidersPanel from '../src/settings/ProvidersPanel.vue';

const REGISTRY = { id: 'corp', url: 'https://llm.corp.example.test/api.json', excluded: [] as string[] };

function provider(id: string, overrides: Partial<AppProvider> = {}): AppProvider {
  return {
    id,
    type: 'openai',
    baseUrl: `https://llm.corp.example.test/${id}`,
    hasApiKey: true,
    status: 'connected',
    models: [`${id}/m1`],
    registry: REGISTRY,
    ...overrides,
  };
}

function makeClient(providers: AppProvider[]) {
  return {
    providers: ref(providers),
    config: ref({
      providers: {},
      models: Object.fromEntries(
        providers.map((p) => [`${p.id}/m1`, { provider: p.id, model: 'm1', maxContextSize: 1000 }]),
      ),
    }),
    presetCatalogProviders: ref([]),
    presetCatalogState: ref('idle'),
    loadPresetCatalog: vi.fn(),
    getProvider: vi.fn(async (id: string) => ({ ...providers.find((p) => p.id === id)!, apiKey: 'sk-old' })),
    fetchProviderModels: vi.fn(),
    updateProvider: vi.fn(async () => null),
    deleteProvider: vi.fn(async (id: string) => ({ deleted: id })),
    deleteProviderRegistry: vi.fn(async () => true),
    importCustomRegistry: vi.fn(async () => ({ providers: [], modelsImported: 0 })),
    notify: vi.fn(),
    managedProviderStatus: ref('unauthenticated'),
    loadProviders: vi.fn(async () => {}),
    loadModels: vi.fn(async () => {}),
    loadConfig: vi.fn(async () => {}),
  };
}

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

async function mount(editing: AppProvider | 'panel', all: AppProvider[]) {
  const fake = makeClient(all);
  client.current = fake;
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => (editing === 'panel' ? h(ProvidersPanel) : h(ProviderForm, { mode: 'edit', provider: editing })),
  });
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();
  await nextTick();
  const root = host;
  const buttons = (): HTMLButtonElement[] => [...root.querySelectorAll('button')];
  const button = (label: string): HTMLButtonElement => {
    const found = buttons().find((b) => b.textContent?.trim() === label);
    if (found === undefined) throw new Error(`button "${label}" not found in: ${buttons().map((b) => b.textContent?.trim()).join(' | ')}`);
    return found;
  };
  return { root, fake, button, buttons };
}

describe('ProviderForm for a provider managed by an api.json source', () => {
  it('shows the source, locks the registry-owned fields and names every provider the key applies to', async () => {
    const corpA = provider('corp-a');
    const { root, buttons } = await mount(corpA, [corpA, provider('corp-b')]);
    const text = root.textContent ?? '';

    expect(text).toContain('api.json · llm.corp.example.test');
    expect(text).toContain('Managed by the api.json source llm.corp.example.test');
    expect(text).toContain('Applies to all 2 providers of this source: corp-a and corp-b');
    const baseUrl = [...root.querySelectorAll('input')].find((input) => input.value === corpA.baseUrl);
    expect(baseUrl?.disabled).toBe(true);
    expect(buttons().some((b) => b.textContent?.trim() === 'Fetch model list')).toBe(false);
  });

  it('restores hidden providers by re-importing the source URL', async () => {
    const corpA = provider('corp-a', { registry: { ...REGISTRY, excluded: ['corp-b'] } });
    const { root, fake, button } = await mount(corpA, [corpA]);

    expect(root.textContent).toContain('1 hidden providers: corp-b');
    button('Restore all').click();
    await nextTick();
    expect(fake.importCustomRegistry).toHaveBeenCalledWith({ url: REGISTRY.url });
  });

  it('warns that deleting a provider keeps it out of later refreshes', async () => {
    const corpA = provider('corp-a');
    const { root, fake, button } = await mount(corpA, [corpA, provider('corp-b')]);

    button('Delete provider').click();
    await nextTick();
    expect(root.textContent).toContain('Refreshes will not add it back');
    button('Delete').click();
    await nextTick();
    expect(fake.deleteProvider).toHaveBeenCalledWith('corp-a');
  });

  it('warns that deleting the last provider removes the whole source', async () => {
    const corpA = provider('corp-a');
    const { root, button } = await mount(corpA, [corpA]);

    button('Delete provider').click();
    await nextTick();
    expect(root.textContent).toContain('This is the last provider of llm.corp.example.test');
  });

  it('removes the whole source after confirming', async () => {
    const corpA = provider('corp-a');
    const { root, fake, button } = await mount(corpA, [corpA, provider('corp-b')]);

    button('Remove api.json source').click();
    await nextTick();
    expect(root.textContent).toContain('This also deletes corp-a and corp-b (2 providers) and their 2 models');
    button('Remove').click();
    await nextTick();
    expect(fake.deleteProviderRegistry).toHaveBeenCalledWith('corp');
  });

  it('keeps the regular form for a provider outside any source', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, buttons } = await mount(manual, [manual]);

    expect(root.textContent).not.toContain('api.json');
    expect(buttons().some((b) => b.textContent?.trim() === 'Remove api.json source')).toBe(false);
    expect(buttons().some((b) => b.textContent?.trim() === 'Fetch model list')).toBe(true);
  });

  it('drops the hidden-providers notice once restoring brings them back', async () => {
    const corpA = provider('corp-a', { registry: { ...REGISTRY, excluded: ['corp-b'] } });
    const { root, fake, buttons, button } = await mount('panel', [corpA]);
    fake.importCustomRegistry.mockImplementation(async () => {
      fake.providers.value = [provider('corp-a'), provider('corp-b')];
      return { providers: [], modelsImported: 0 };
    });

    buttons().find((b) => b.textContent?.includes('corp-a'))!.click();
    await nextTick();
    expect(root.textContent).toContain('1 hidden providers: corp-b');
    button('Restore all').click();
    await nextTick();
    await nextTick();
    expect(root.textContent).not.toContain('hidden providers');
    expect(root.textContent).toContain('Applies to all 2 providers of this source: corp-a and corp-b');
  });
});
