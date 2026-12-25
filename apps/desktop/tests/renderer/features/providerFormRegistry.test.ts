// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppProvider } from '../../../src/renderer/core/api';

const client = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ loadConfig: client.current.loadConfig, config: client.current.config }),
    warningsStore: () => vue.reactive({ pushWarning: client.current.notify }),
    modelsStore: () => vue.reactive({
      catalogProviders: client.current.presetCatalogProviders,
      loadCatalogProviders: client.current.loadPresetCatalog,
      catalogState: client.current.presetCatalogState,
    }),
    authStore: () => vue.reactive({ managedProviderStatus: client.current.managedProviderStatus }),
  };
});

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
  useProviderRegistryActions: () => ({
    deleteProviderRegistry: (id: string) =>
      (client.current as { deleteProviderRegistry: (id: string) => Promise<boolean> }).deleteProviderRegistry(id),
  }),
  useConversationStatus: () => ({ status: client.current.status }),
  useModelProvider: () => ({
      providers: client.current.providers,
      loadModels: client.current.loadModels,
      updateProvider: client.current.updateProvider,
      fetchProviderModels: client.current.fetchProviderModels,
      models: client.current.models,
      loadCatalogProviders: client.current.loadCatalogProviders,
      loadProviders: client.current.loadProviders,
      deleteProvider: client.current.deleteProvider,
      getProvider: client.current.getProvider,
      importCustomRegistry: client.current.importCustomRegistry,
    }),
}));

import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';

import ProviderForm from '../../../src/renderer/features/settings/ProviderForm.vue';
import ProvidersPanel from '../../../src/renderer/features/settings/ProvidersPanel.vue';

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
    loadCatalogProviders: vi.fn(async () => ({ kind: 'ok', items: [] })),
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
  useConfirmDialog().settle(false);
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

async function mount(editing: AppProvider | 'panel', all: AppProvider[]) {
  const fake = makeClient(all);
  client.current = fake;
  Element.prototype.scrollIntoView = vi.fn();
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
  const row = (text: string): HTMLElement => {
    const found = [...root.querySelectorAll<HTMLElement>('.pp-row')].find((el) => el.textContent?.includes(text));
    if (found === undefined) throw new Error(`provider row "${text}" not found`);
    return found;
  };
  return { root, fake, button, buttons, row };
}

describe('ProviderForm for a provider managed by an api.json source', () => {
  it('shows the source, locks the registry-owned fields and names every provider the key applies to', async () => {
    const corpA = provider('corp-a');
    const { root, buttons } = await mount(corpA, [corpA, provider('corp-b')]);
    const text = root.textContent ?? '';

    expect(text).toContain('api.json · llm.corp.example.test');
    expect(text).toContain('Managed by the api.json source llm.corp.example.test.');
    expect(text).toContain('Changing the API key also applies to the other providers of this api.json source');
    const baseUrl = [...root.querySelectorAll('input')].find((input) => input.value === corpA.baseUrl);
    expect(baseUrl?.disabled).toBe(true);
    expect(buttons().some((b) => b.textContent?.trim() === 'Fetch model list')).toBe(false);
  });

  it('omits the shared-key note when the provider is the only one of its source', async () => {
    const corpA = provider('corp-a');
    const { root } = await mount(corpA, [corpA]);

    expect(root.textContent).not.toContain('Changing the API key also applies');
  });

  it('lists hidden providers on demand and restores them by re-importing the source URL', async () => {
    const corpA = provider('corp-a', { registry: { ...REGISTRY, excluded: ['corp-b'] } });
    const { root, fake, button } = await mount(corpA, [corpA]);

    expect(root.textContent).not.toContain('corp-b');
    button('Show hidden providers (1)').click();
    await nextTick();
    expect(root.textContent).toContain('corp-b');
    button('Restore all').click();
    await nextTick();
    expect(fake.importCustomRegistry).toHaveBeenCalledWith({ url: REGISTRY.url });
  });

  it('asks in a dialog before deleting a provider of a source', async () => {
    const corpA = provider('corp-a');
    const { fake, button } = await mount(corpA, [corpA, provider('corp-b')]);
    const dialog = useConfirmDialog();

    button('Delete provider').click();
    await nextTick();
    expect(dialog.current.value?.message).toBe('Delete the provider “corp-a”?');
    dialog.settle(true);
    await vi.waitFor(() => expect(fake.deleteProvider).toHaveBeenCalledWith('corp-a'));
  });

  it('keeps the provider when the delete dialog is dismissed', async () => {
    const corpA = provider('corp-a');
    const { fake, button } = await mount(corpA, [corpA, provider('corp-b')]);

    button('Delete provider').click();
    await nextTick();
    useConfirmDialog().settle(false);
    await nextTick();
    expect(fake.deleteProvider).not.toHaveBeenCalled();
  });

  it('warns in the dialog that deleting the last provider removes the whole source', async () => {
    const corpA = provider('corp-a');
    const { button } = await mount(corpA, [corpA]);

    button('Delete provider').click();
    await nextTick();
    expect(useConfirmDialog().current.value?.message).toContain('It is the last provider of its api.json source');
  });

  it('removes the whole source after confirming the dialog', async () => {
    const corpA = provider('corp-a');
    const { fake, button } = await mount(corpA, [corpA, provider('corp-b')]);
    const dialog = useConfirmDialog();

    button('Remove api.json source').click();
    await nextTick();
    expect(dialog.current.value?.message).toBe(
      'Delete the api.json source this provider belongs to? This deletes its 2 providers and their 2 models.',
    );
    dialog.settle(true);
    await vi.waitFor(() => expect(fake.deleteProviderRegistry).toHaveBeenCalledWith('corp'));
  });

  it('saves the source-owned fields the source currently has after it changed while the form was open', async () => {
    const corpA = provider('corp-a');
    const { fake, row, button } = await mount('panel', [corpA]);

    row('corp-a').click();
    await nextTick();
    fake.providers.value = [provider('corp-a', { baseUrl: 'https://llm.corp.example.test/v2', models: ['corp-a/m2'] })];
    fake.config.value = {
      providers: {},
      models: { 'corp-a/m2': { provider: 'corp-a', model: 'm2', maxContextSize: 2000 } },
    };
    await nextTick();
    button('Save').click();
    await vi.waitFor(() => expect(fake.updateProvider).toHaveBeenCalledOnce());

    expect(fake.updateProvider).toHaveBeenCalledWith(
      'corp-a',
      expect.objectContaining({
        baseUrl: 'https://llm.corp.example.test/v2',
        models: [expect.objectContaining({ model: 'm2', maxContextSize: 2000 })],
      }),
    );
  });

  it('keeps the regular form for a provider outside any source', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, buttons } = await mount(manual, [manual]);

    expect(root.textContent).not.toContain('api.json');
    expect(buttons().some((b) => b.textContent?.trim() === 'Remove api.json source')).toBe(false);
    expect(buttons().some((b) => b.textContent?.trim() === 'Fetch model list')).toBe(true);
  });

  it('asks in its own dialog before deleting a provider outside any source', async () => {
    const manual = provider('manual', { registry: undefined });
    const { fake, button } = await mount(manual, [manual]);

    button('Delete provider').click();
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    const confirm = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Delete provider"]');
    expect(confirm?.textContent).toContain('Delete manual and its 1 models?');
    const yes = [...(confirm?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Delete');
    yes!.click();
    await vi.waitFor(() => expect(fake.deleteProvider).toHaveBeenCalledWith('manual'));
  });

  it('drops the hidden-providers notice once restoring brings them back', async () => {
    const corpA = provider('corp-a', { registry: { ...REGISTRY, excluded: ['corp-b'] } });
    const { root, fake, row, button } = await mount('panel', [corpA]);
    fake.importCustomRegistry.mockImplementation(async () => {
      fake.providers.value = [provider('corp-a'), provider('corp-b')];
      return { providers: [], modelsImported: 0 };
    });

    row('corp-a').click();
    await nextTick();
    button('Show hidden providers (1)').click();
    await nextTick();
    button('Restore all').click();
    await nextTick();
    await nextTick();
    expect(root.textContent).not.toContain('Show hidden providers');
    expect(root.textContent).toContain('Changing the API key also applies to the other providers of this api.json source');
  });
});

describe('ProviderForm in edit mode', () => {
  async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await nextTick();
  }

  it('shows the provider ID read-only without an edit button', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, buttons } = await mount(manual, [manual]);

    expect(root.querySelector('.pid-value')?.textContent).toBe('manual');
    expect(root.querySelector('.pid input')).toBeNull();
    expect(buttons().some((b) => b.textContent?.trim() === 'Edit')).toBe(false);
    expect(root.querySelector('.pid [data-icon="pencil"]')).toBeNull();
  });

  it('shows a model table error both in the top banner and right under the failing row', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, button } = await mount(manual, [manual]);

    button('Add model').click();
    await nextTick();
    button('Save').click();
    await nextTick();

    expect(root.querySelector('.pf [role="status"]')?.textContent).toContain('Model ID cannot be empty');
    const rows = [...root.querySelectorAll<HTMLElement>('.pmt-row')];
    expect(rows[0]!.querySelector('.pmt-error')).toBeNull();
    expect(rows[1]!.querySelector('.pmt-grid')?.nextElementSibling?.textContent).toBe('Model ID cannot be empty');
    expect(rows[1]!.nextElementSibling?.textContent).toContain('Add model');
  });

  it('shows only the first error when several model rows are invalid', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, button } = await mount(manual, [manual]);

    button('Add model').click();
    await nextTick();
    button('Add model').click();
    await nextTick();
    const grids = [...root.querySelectorAll<HTMLElement>('.pmt-grid:not(.pmt-head)')];
    const thirdRowInputs = [...grids[2]!.querySelectorAll('input')];
    await typeInto(thirdRowInputs[0]!, 'm3');
    await typeInto(thirdRowInputs[1]!, 'not-a-number');
    button('Save').click();
    await nextTick();

    const errors = [...root.querySelectorAll<HTMLElement>('.pmt-error')];
    expect(errors).toHaveLength(1);
    expect(errors[0]!.textContent).toBe('Model ID cannot be empty');
    expect(errors[0]!.closest('.pmt-row')).toBe(root.querySelectorAll('.pmt-row')[1]);
  });
});
