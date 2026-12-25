// @vitest-environment jsdom
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCatalogProvider, AppProvider } from '../../../src/renderer/core/api';

const client = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('../../../src/renderer/client/client/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/client/toast')>()),
  showBarToast: (options: { tone?: string; title?: string }) => {
    (client.current as { notify: (notice: { severity: string; title?: string }) => void }).notify({
      severity: options.tone === 'danger' ? 'error' : (options.tone ?? 'info'),
      title: options.title,
    });
  },
}));
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    warningsStore: () => vue.reactive({ pushWarning: client.current.notify }),
    configStore: () => vue.reactive({ config: client.current.config }),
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
  useProviderRegistryActions: () => ({ deleteProviderRegistry: vi.fn() }),
  useConversationStatus: () => ({ status: client.current.status }),
  useModelProvider: () => ({
      providers: client.current.providers,
      addProvider: client.current.addProvider,
      updateProvider: client.current.updateProvider,
      fetchProviderModels: client.current.fetchProviderModels,
      models: client.current.models,
      loadCatalogProviders: client.current.loadCatalogProviders,
      getProvider: client.current.getProvider,
      importCustomRegistry: client.current.importCustomRegistry,
      importCatalogProvider: client.current.importCatalogProvider,
    }),
}));

import AddProviderPage from '../../../src/renderer/features/settings/AddProviderPage.vue';
import ProviderForm from '../../../src/renderer/features/settings/ProviderForm.vue';
import { cleanup, containing, getByRole, getByText, isHidden, msg, press, queryAllByText, render, settle, typeInto } from './helpers/dom';

const acme: AppCatalogProvider = {
  id: 'acme',
  name: 'Acme AI',
  wireType: 'openai',
  baseUrl: 'https://api.acme.example.test/v1',
  guessed: false,
  needsBaseUrl: false,
  rejected: false,
  rejectReason: null,
  envKey: null,
  models: [
    { id: 'acme-large', name: 'Acme Large', maxContextSize: 200_000 },
    { id: 'acme-small', name: 'Acme Small', maxContextSize: 32_000 },
  ] as AppCatalogProvider['models'],
};

function makeClient() {
  return {
    providers: ref<AppProvider[]>([]),
    config: ref({ providers: {}, models: {} }),
    presetCatalogProviders: ref([]),
    presetCatalogState: ref('idle'),
    loadPresetCatalog: vi.fn(),
    loadCatalogProviders: vi.fn(async () => ({ kind: 'ok', items: [acme] })),
    importCatalogProvider: vi.fn<(input: Record<string, unknown>) => Promise<string | null>>(async () => null),
    importCustomRegistry: vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(async () => ({
      providers: [{ id: 'corp-a' }, { id: 'corp-b' }],
      modelsImported: 2,
    })),
    addProvider: vi.fn(async () => null),
    updateProvider: vi.fn<(id: string, input: { models?: { model: string }[] }) => Promise<string | null>>(async () => null),
    getProvider: vi.fn(async () => ({ id: 'mine', apiKey: 'sk-saved' })),
    fetchProviderModels: vi.fn(),
    managedProviderStatus: ref('unauthenticated'),
    notify: vi.fn<(notice: { severity: string; title: string }) => void>(),
  };
}

let fake: ReturnType<typeof makeClient>;
let host: HTMLElement;
const added = vi.fn<(id: string) => void>();
const cancel = vi.fn<() => void>();

const visible = <T extends HTMLElement>(selector: string): T[] =>
  [...host.querySelectorAll<T>(selector)].filter((el) => !isHidden(el));
const click = async (name: string): Promise<void> => {
  getByRole(host, 'button', { name }).click();
  await settle();
};
const field = (placeholder: string): HTMLInputElement => {
  const found = visible<HTMLInputElement>('input').filter((input) => input.placeholder === placeholder);
  if (found.length !== 1) throw new Error(`Found ${found.length} fields with the placeholder ${placeholder}`);
  return found[0]!;
};
const fill = async (placeholder: string, value: string): Promise<void> => {
  typeInto(field(placeholder), value);
  await nextTick();
};
const notices = (): [string, string][] => fake.notify.mock.calls.map(([notice]) => [notice.severity, notice.title]);
const chooseSource = async (label: string): Promise<void> => {
  getByRole(host, 'combobox', { name: msg('providers.fieldSource') }).click();
  await settle();
  getByRole(document.body, 'option', { name: label }).click();
  await settle();
};
const idInput = (): HTMLInputElement => {
  const found = visible<HTMLInputElement>('.pid input');
  if (found.length !== 1) throw new Error(`Found ${found.length} provider ID inputs`);
  return found[0]!;
};
const idValue = (): string | null | undefined => visible<HTMLElement>('.pid-value')[0]?.textContent;

beforeEach(() => {
  added.mockReset();
  cancel.mockReset();
  fake = makeClient();
  client.current = fake;
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

describe('adding a provider from the catalog', () => {
  beforeEach(async () => {
    host = render(AddProviderPage, { onAdded: added, onCancel: cancel }).host;
    await settle();
    await chooseSource(msg('providers.catalog.sourceCatalog'));
    getByRole(host, 'button', { name: containing('Acme AI') }).click();
    await settle();
  });
  const importIt = (): Promise<void> => click(msg('providers.catalog.importAction'));

  it('imports the chosen provider with the entered key and reports it added', async () => {
    await fill('sk-…', ' sk-acme ');
    await importIt();

    expect(fake.importCatalogProvider).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ catalogId: 'acme', apiKey: 'sk-acme', baseUrl: 'https://api.acme.example.test/v1' }),
    );
    expect(fake.updateProvider).not.toHaveBeenCalled();
    expect(notices()).toEqual([['success', msg('providers.added')]]);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it('asks for the key instead of importing without one', async () => {
    await importIt();

    getByText(host, msg('providers.error.apiKeyRequired'));
    expect(fake.importCatalogProvider).not.toHaveBeenCalled();
    expect(added).not.toHaveBeenCalled();
  });

  it('shows why the import failed and lets the user try again', async () => {
    fake.importCatalogProvider.mockResolvedValueOnce('The key was rejected');
    await fill('sk-…', 'sk-wrong');
    await importIt();

    getByText(host, 'The key was rejected');
    expect(notices()).toEqual([]);
    expect(added).not.toHaveBeenCalled();

    await fill('sk-…', 'sk-acme');
    await importIt();
    expect(fake.importCatalogProvider).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: 'sk-acme' }));
    expect(added).toHaveBeenCalledTimes(1);
    expect(queryAllByText(host, 'The key was rejected')).toEqual([]);
  });

  it('keeps only the models left in the list', async () => {
    await fill('sk-…', 'sk-acme');
    const remove = visible<HTMLButtonElement>(`button[aria-label="${msg('providers.removeModel')}"]`);
    expect(remove).toHaveLength(2);
    remove[0]!.click();
    await settle();
    await importIt();

    expect(fake.updateProvider).toHaveBeenCalledTimes(1);
    expect(fake.updateProvider.mock.calls[0]![1].models?.map((model) => model.model)).toEqual(['acme-small']);
    expect(added).toHaveBeenCalledTimes(1);
  });
});

describe('moving between the directory and the import form', () => {
  beforeEach(async () => {
    host = render(AddProviderPage, { onAdded: added, onCancel: cancel }).host;
    await settle();
    await chooseSource(msg('providers.catalog.sourceCatalog'));
  });

  it('keeps the search term when returning from the import form', async () => {
    await fill(msg('providers.catalog.searchPlaceholder'), 'acme');
    getByRole(host, 'button', { name: containing('Acme AI') }).click();
    await settle();
    await click(msg('providers.addProvider'));

    expect(field(msg('providers.catalog.searchPlaceholder')).value).toBe('acme');
    getByRole(host, 'button', { name: containing('Acme AI') });
  });

  it('restores the directory ID when the ID edit is cancelled or escaped', async () => {
    getByRole(host, 'button', { name: containing('Acme AI') }).click();
    await settle();
    expect(idValue()).toBe('Acme AI');

    await click(msg('providers.editProviderId'));
    typeInto(idInput(), 'acme-edited');
    await nextTick();
    await click(msg('common.cancel'));
    expect(visible('.pid input')).toEqual([]);
    expect(idValue()).toBe('Acme AI');

    await click(msg('providers.editProviderId'));
    typeInto(idInput(), 'acme-escaped');
    await nextTick();
    press(idInput(), 'Escape');
    await settle();
    expect(visible('.pid input')).toEqual([]);
    expect(idValue()).toBe('Acme AI');
    getByRole(host, 'button', { name: msg('providers.catalog.importAction') });
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('adding providers from an api.json address', () => {
  const ADDRESS = 'https://example.com/api.json';

  beforeEach(async () => {
    host = render(AddProviderPage, { onAdded: added, onCancel: cancel }).host;
    await settle();
    await chooseSource('api.json');
  });
  const importIt = (): Promise<void> => click(msg('providers.catalog.importAction'));

  it('imports the address with its key and reports how many providers it added', async () => {
    await fill(ADDRESS, ' https://llm.corp.example.test/api.json ');
    await fill(msg('providers.modelNamePlaceholder'), ' sk-corp ');
    await importIt();

    expect(fake.importCustomRegistry).toHaveBeenCalledExactlyOnceWith({
      url: 'https://llm.corp.example.test/api.json',
      apiKey: 'sk-corp',
    });
    expect(notices()).toEqual([['success', msg('providers.catalog.registryImported', { count: 2 })]]);
    expect(added).toHaveBeenCalledExactlyOnceWith('corp-a');
  });

  it('asks for the address instead of importing without one', async () => {
    await importIt();

    getByText(host, msg('providers.error.registryUrlRequired'));
    expect(fake.importCustomRegistry).not.toHaveBeenCalled();
  });

  it('stays on the page with the reason when the address cannot be imported', async () => {
    fake.importCustomRegistry.mockResolvedValue('api.json could not be read');
    await fill(ADDRESS, 'https://llm.corp.example.test/api.json');
    await importIt();

    getByText(host, 'api.json could not be read');
    expect(field(ADDRESS).value).toBe('https://llm.corp.example.test/api.json');
    expect(notices()).toEqual([]);
    expect(added).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('fetching the model list of a provider', () => {
  const mine: AppProvider = {
    id: 'mine',
    type: 'openai',
    baseUrl: 'https://old.example.test/v1',
    hasApiKey: true,
    status: 'connected',
    models: ['mine/kept'],
  };
  const baseUrl = (): HTMLInputElement => {
    const found = visible<HTMLInputElement>('input').find((input) => input.value.startsWith('https://'));
    if (found === undefined) throw new Error('The Base URL field is missing');
    return found;
  };
  const modelIds = (): string[] =>
    visible<HTMLInputElement>('input')
      .filter((input) => input.placeholder === msg('providers.modelIdPlaceholder'))
      .map((input) => input.value);
  const fetchModels = (): Promise<void> => click(msg('providers.fetchModels.button'));

  beforeEach(async () => {
    fake.providers.value = [mine];
    fake.config.value = {
      providers: {},
      models: { 'mine/kept': { provider: 'mine', model: 'kept', maxContextSize: 64_000 } },
    };
    host = render(ProviderForm, { mode: 'edit', provider: mine }).host;
    await settle();
  });

  it('adds the models that are not listed yet and keeps the listed ones', async () => {
    fake.fetchProviderModels.mockResolvedValue({ ok: true, models: [{ id: 'kept' }, { id: 'new-1' }, { id: 'new-2' }] });
    await fetchModels();

    expect(fake.fetchProviderModels).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ providerId: 'mine', baseUrl: 'https://old.example.test/v1' }),
    );
    expect(modelIds()).toEqual(['kept', 'new-1', 'new-2']);
    expect(notices()).toEqual([['success', msg('providers.fetchModels.done', { count: 2 })]]);
  });

  it('says why the list could not be fetched and leaves the models as they were', async () => {
    fake.fetchProviderModels.mockResolvedValue({ ok: false, kind: 'auth' });
    await fetchModels();

    expect(notices()).toEqual([['error', msg('providers.fetchModels.error.auth')]]);
    expect(modelIds()).toEqual(['kept']);
  });

  it('ignores the list of an address the user has since replaced', async () => {
    let answer!: (value: unknown) => void;
    fake.fetchProviderModels.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await fetchModels();
    typeInto(baseUrl(), 'https://new.example.test/v1');
    await settle();
    answer({ ok: true, models: [{ id: 'from-the-old-address' }] });
    await settle();

    expect(modelIds()).toEqual(['kept']);
    expect(notices()).toEqual([]);
  });
});
