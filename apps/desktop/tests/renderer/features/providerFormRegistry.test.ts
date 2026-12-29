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

describe('ProvidersPanel api.json source groups', () => {
  const openGroupMenu = async (root: HTMLElement) => {
    root.querySelector<HTMLButtonElement>('.pp-source-more')!.click();
    await nextTick();
    await nextTick();
    return root.querySelector<HTMLElement>('.pp-source-menu')!;
  };

  it('groups source providers under their host and hides an empty custom group', async () => {
    const corpA = provider('corp-a');
    const corpB = provider('corp-b');
    const { root } = await mount('panel', [corpA, corpB]);

    const head = root.querySelector<HTMLElement>('.pp-source-head')!;
    expect(head.textContent).toContain('llm.corp.example.test');
    expect(head.textContent).toContain('api.json');
    expect(root.querySelectorAll('.pp-source .pp-row')).toHaveLength(2);
    expect(root.textContent).not.toContain('Custom providers');
    expect(root.textContent).not.toContain('api.json · llm.corp.example.test');
  });

  it('keeps manual providers in the custom group ahead of source groups', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root } = await mount('panel', [manual, provider('corp-a')]);

    expect(root.textContent).toContain('Custom providers');
    const customSection = [...root.querySelectorAll<HTMLElement>('.settings-section')]
      .find((el) => el.textContent?.includes('Custom providers'))!;
    const customRows = [...customSection.querySelectorAll<HTMLElement>('.pp-row')];
    expect(customRows.map((r) => r.textContent)).toHaveLength(1);
    expect(customRows[0]!.textContent).toContain('manual');
  });

  it('restores deleted providers straight from the group menu without a dialog', async () => {
    const corpA = provider('corp-a', { registry: { ...REGISTRY, excluded: ['corp-b'] } });
    const { root, fake } = await mount('panel', [corpA]);
    fake.importCustomRegistry.mockImplementation(async () => {
      fake.providers.value = [provider('corp-a'), provider('corp-b')];
      return { providers: [], modelsImported: 0 };
    });

    const menu = await openGroupMenu(root);
    const restore = [...menu.querySelectorAll<HTMLButtonElement>('.ui-menu-item')][0]!;
    expect(restore.textContent?.trim()).toBe('Restore 1 deleted provider');
    restore.click();
    await nextTick();
    await nextTick();
    await nextTick();

    expect(fake.importCustomRegistry).toHaveBeenCalledWith({ url: REGISTRY.url });
    expect(useConfirmDialog().current.value).toBeNull();
    expect((await openGroupMenu(root)).textContent).not.toContain('Restore');
  });

  it('omits the restore item when nothing was deleted', async () => {
    const { root } = await mount('panel', [provider('corp-a')]);

    const menu = await openGroupMenu(root);
    expect(menu.textContent).not.toContain('Restore');
    expect(menu.textContent).toContain('Remove api.json source');
  });

  it('removes the whole source from the group menu after confirming', async () => {
    const { root, fake } = await mount('panel', [provider('corp-a'), provider('corp-b')]);
    const dialog = useConfirmDialog();

    const menu = await openGroupMenu(root);
    [...menu.querySelectorAll<HTMLButtonElement>('.ui-menu-item')]
      .find((item) => item.textContent?.includes('Remove api.json source'))!
      .click();
    await nextTick();

    expect(dialog.current.value?.message).toBe(
      'Removing “llm.corp.example.test” deletes its 2 providers and 2 models.',
    );
    dialog.settle(true);
    await vi.waitFor(() => expect(fake.deleteProviderRegistry).toHaveBeenCalledWith('corp'));
  });
});

describe('ProviderForm for a provider managed by an api.json source', () => {
  it('splits editable fields from a read-only source section without the old banner or remove button', async () => {
    const corpA = provider('corp-a');
    const { root, buttons } = await mount(corpA, [corpA, provider('corp-b')]);
    const text = root.textContent ?? '';

    expect(text).not.toContain('Managed by the api.json source');
    expect(text).not.toContain('api.json · llm.corp.example.test');
    expect(buttons().some((b) => b.textContent?.trim() === 'Remove api.json source')).toBe(false);
    expect(buttons().some((b) => b.textContent?.trim() === 'Fetch model list')).toBe(false);
    expect(text).toContain('After saving, all 2 providers under llm.corp.example.test will use the new API key');
    expect(text).toContain('From api.json source');
    expect(text).toContain('The following is provided by llm.corp.example.test and cannot be edited');
    expect(root.querySelector('.pf-source')?.textContent).toContain(corpA.baseUrl);
    expect([...root.querySelectorAll('.settings-model-chip')].map((el) => el.textContent)).toEqual(['m11000']);
  });

  it('collapses read-only model chips past ten behind an expand toggle', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `corp-a/m${i + 1}`);
    const corpA = provider('corp-a', { models: many });
    const { root, button } = await mount(corpA, [corpA]);
    client.current.config.value = {
      providers: {},
      models: Object.fromEntries(
        many.map((key, i) => [key, { provider: 'corp-a', model: `m${i + 1}`, maxContextSize: 128_000 }]),
      ),
    };
    await nextTick();
    await nextTick();

    expect(root.querySelectorAll('.settings-model-chip')).toHaveLength(10);
    button('Show all (12)').click();
    await nextTick();
    expect(root.querySelectorAll('.settings-model-chip')).toHaveLength(12);
  });

  it('omits the shared-key note when the provider is the only one of its source', async () => {
    const corpA = provider('corp-a');
    const { root } = await mount(corpA, [corpA]);

    expect(root.textContent).not.toContain('will use the new API key');
  });

  it('explains in the delete dialog that a source provider can be restored from the list', async () => {
    const corpA = provider('corp-a');
    const { fake, button } = await mount(corpA, [corpA, provider('corp-b')]);
    const dialog = useConfirmDialog();

    button('Delete provider').click();
    await nextTick();
    expect(dialog.current.value?.message).toBe(
      'Delete “corp-a” and its 1 models? You can restore it later from the “…” menu of “llm.corp.example.test” in the provider list.',
    );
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
    expect(useConfirmDialog().current.value?.message).toBe(
      '“corp-a” is the last provider of “llm.corp.example.test”. Deleting it removes the whole source, which cannot be undone — you will need to add it again.',
    );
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

});

describe('ProviderForm in edit mode', () => {
  async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await nextTick();
  }

  it('hides the immutable provider ID in edit mode', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, buttons } = await mount(manual, [manual]);

    expect(root.querySelector('.pid')).toBeNull();
    expect(buttons().some((b) => b.textContent?.trim() === 'Edit')).toBe(false);
  });

  it('focuses the model ID input of a newly added row', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, button } = await mount(manual, [manual]);

    button('Add model').click();
    await nextTick();
    await nextTick();

    const modelInputs = [...root.querySelectorAll<HTMLInputElement>('input[data-pmt-model]')];
    expect(modelInputs).toHaveLength(2);
    expect(document.activeElement).toBe(modelInputs[1]);
  });

  it('shows a model table error right under the failing row', async () => {
    const manual = provider('manual', { registry: undefined });
    const { root, button } = await mount(manual, [manual]);

    button('Add model').click();
    await nextTick();
    button('Save').click();
    await nextTick();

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
