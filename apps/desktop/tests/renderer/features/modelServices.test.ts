// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DaemonApiError,
  MANAGED_KIMI_CODE_PROVIDER_ID,
  type AddProviderInput,
  type AppCatalogProvider,
  type AppProvider,
  type KimiWebApi,
} from '../../../src/renderer/core/api';
import { initClientApi, onToast, resetClientApi, startKimiClient } from '../../../src/renderer/client/client';
import { authStore, configStore, modelsStore, warningsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import ProvidersPanel from '../../../src/renderer/features/settings/ProvidersPanel.vue';
import {
  cleanup,
  containing,
  getByRole,
  getByText,
  isHidden,
  msg,
  press,
  queryAllByText,
  queryByRole,
  queryByText,
  render,
  settle,
  textOf,
  typeInto,
} from './helpers/dom';

const catalogEntry = (id: string, name: string, over: Partial<AppCatalogProvider> = {}): AppCatalogProvider => ({
  id,
  name,
  wireType: 'openai',
  baseUrl: `https://${id}.example.test/v1`,
  guessed: false,
  needsBaseUrl: false,
  rejected: false,
  rejectReason: null,
  envKey: null,
  models: [
    { id: `${id}-large`, name: `${name} Large`, maxContextSize: 200_000, reasoning: true },
    { id: `${id}-small`, maxContextSize: 32_000, reasoning: false },
  ],
  ...over,
});

const saved = (id: string, over: Partial<AppProvider> = {}): AppProvider => ({
  id,
  type: 'openai',
  baseUrl: `https://${id}.example.test/v1`,
  hasApiKey: true,
  status: 'connected',
  ...over,
});

let providers: AppProvider[];
let models: Record<string, unknown>;
let host: HTMLElement;
let stopClient: (() => void) | undefined;
const login = vi.fn();

function keep(input: AddProviderInput): AppProvider {
  const added = saved(input.id!, { displayName: input.displayName, type: input.type, baseUrl: input.baseUrl });
  providers = [...providers.filter((item) => item.id !== added.id), added];
  for (const model of input.models ?? []) models[`${added.id}/${model.model}`] = { provider: added.id, ...model };
  return added;
}

const addProvider = vi.fn(async (input: AddProviderInput) => keep(input));
const importCatalogProvider = vi.fn<KimiWebApi['importCatalogProvider']>(async (input) => ({
  provider: keep({ id: input.id ?? input.catalogId, displayName: input.displayName, type: 'openai', models: [] }),
  modelsImported: 2,
}));
const updateProvider = vi.fn<KimiWebApi['updateProvider']>(async (id, input) => ({ provider: keep({ ...input, id }) }));
const deleteProvider = vi.fn(async (id: string) => {
  providers = providers.filter((item) => item.id !== id);
  return { deleted: id };
});
const fetchProviderModels = vi.fn<KimiWebApi['fetchProviderModels']>();
const listCatalogProviders = vi.fn<KimiWebApi['listCatalogProviders']>();

async function open(scripted: Partial<KimiWebApi> = {}): Promise<void> {
  initClientApi(
    createFakeKimiWebApi({
      listProviders: async () => providers,
      getConfig: async () => ({ providers: {}, models: { ...models } }),
      getProvider: async (id) => ({ ...saved(id), apiKey: `key-of-${id}` }),
      addProvider,
      importCatalogProvider,
      updateProvider,
      deleteProvider,
      fetchProviderModels,
      listCatalogProviders,
      ...scripted,
    }),
  );
  stopClient = startKimiClient();
  host = render(ProvidersPanel, { onLogin: login }).host;
  await settle(8);
  await vi.waitFor(() => getByText(host, msg('providers.groupCustom')));
}

const button = (name: string) => getByRole(host, 'button', { name }) as HTMLButtonElement;
const row = (name: string) => getByRole(host, 'button', { name: containing(name) });
async function click(name: string): Promise<void> {
  button(name).click();
  await settle(8);
}
const inputs = (placeholder: string): HTMLInputElement[] =>
  [...host.querySelectorAll('input')].filter((input) => !isHidden(input) && input.placeholder === placeholder);
function field(label: string): HTMLInputElement {
  const found = [...host.querySelectorAll('label')].filter(
    (item) => !isHidden(item) && textOf(item).replace(/ \*.*$/, '') === msg(label),
  );
  expect(found).toHaveLength(1);
  return found[0]!.parentElement!.querySelector('input')!;
}
async function fill(input: HTMLInputElement, value: string): Promise<void> {
  typeInto(input, value);
  await settle();
}
const modelIds = () => inputs(msg('providers.modelIdPlaceholder')).map((input) => input.value);
const contexts = () => inputs(msg('providers.modelContextPlaceholder')).map((input) => input.value);
let barToasts: [string, string | undefined, string | undefined][] = [];
let stopToasts: (() => void) | undefined;
const notices = () => [
  ...warningsStore().warnings.map(({ severity, title, message }) => [severity, title, message]),
  ...barToasts,
];
const listed = () => [...host.querySelectorAll('.pp-row')].slice(1).map(textOf);
const listRow = (name: string, type: string, count: number) =>
  `${name} ${type} ${msg('providers.modelCount', { count })}`;
const visibleForm = (): HTMLElement =>
  [...host.querySelectorAll<HTMLElement>('.pf')].find((el) => !isHidden(el))!;
const sourceSelect = () => getByRole(host, 'combobox', { name: msg('providers.fieldSource') });
async function chooseType(name: string): Promise<void> {
  getByRole(visibleForm(), 'combobox').click();
  await settle();
  getByRole(document.body, 'option', { name: msg(name) }).click();
  await settle();
}
async function chooseSource(label: string): Promise<void> {
  sourceSelect().click();
  await settle();
  getByRole(document.body, 'option', { name: label }).click();
  await settle(8);
}
async function sourceOptions(): Promise<string[]> {
  sourceSelect().click();
  await settle();
  const labels = [...document.body.querySelectorAll('[role="option"]')].map(textOf);
  press(sourceSelect(), 'Escape');
  await settle();
  return labels;
}
const idInput = (): HTMLInputElement => visibleForm().querySelector<HTMLInputElement>('.pid input')!;
const idValue = (): string | null | undefined => visibleForm().querySelector('.pid-value')?.textContent;
async function cancelIdEdit(): Promise<void> {
  getByRole(visibleForm().querySelector('.pid')!, 'button', { name: msg('common.cancel') }).click();
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  providers = [];
  models = {};
  listCatalogProviders.mockResolvedValue([]);
  warningsStore().resetWarnings();
  barToasts = [];
  stopToasts = onToast((event) => {
    if (event.type !== 'show' || event.options === undefined) return;
    const { tone = 'info', title, message } = event.options;
    barToasts.push([tone === 'danger' ? 'error' : tone, title, message]);
  });
  authStore().resetAuth();
  modelsStore().catalogProviders = [];
  modelsStore().catalogState = 'idle';
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopToasts?.();
  cleanup();
  stopClient?.();
  resetClientApi();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.restoreAllMocks();
});

describe('adding a model service by hand', () => {
  beforeEach(async () => {
    providers = [saved('My gateway')];
    await open();
    await click(msg('providers.addProvider'));
    await chooseSource(msg('providers.chipManual'));
  });

  it('asks for each missing piece, keeps the form when the server refuses and lists the service once added', async () => {
    const save = async (error: string) => {
      await click(msg('providers.save'));
      expect(queryAllByText(host, msg(`providers.error.${error}`))).toHaveLength(1);
    };
    await save('nameRequired');
    await fill(field('providers.fieldId'), 'My gateway!');
    getByText(host, 'My gateway-2');
    await save('apiKeyRequired');
    await fill(field('providers.fieldApiKey'), ' sk-1 ');
    await save('baseUrlRequired');
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test/v1');
    await save('modelRequired');
    await fill(inputs(msg('providers.modelIdPlaceholder'))[0]!, 'gate-1');
    await save('contextSizeRequired');
    await fill(inputs(msg('providers.modelContextPlaceholder'))[0]!, '12k');
    await save('contextSizeInvalid');
    await fill(inputs(msg('providers.modelContextPlaceholder'))[0]!, '12000');
    expect(addProvider).not.toHaveBeenCalled();

    addProvider.mockRejectedValueOnce(new Error('The key was rejected'));
    await click(msg('providers.save'));
    expect(notices()).toEqual([['error', 'The key was rejected', undefined]]);
    barToasts = [];
    expect(field('providers.fieldApiKey').value).toBe(' sk-1 ');

    await click(msg('providers.save'));
    expect(addProvider.mock.calls.at(-1)).toEqual([
      {
        id: 'My gateway-2',
        displayName: 'My gateway!',
        type: 'openai',
        apiKey: 'sk-1',
        baseUrl: 'https://gate.example.test/v1',
        models: [expect.objectContaining({ model: 'gate-1', maxContextSize: 12000, capabilities: ['tool_use', 'thinking'] })],
      },
    ]);
    expect(notices()).toEqual([['success', msg('providers.added'), undefined]]);
    expect(listed()).toEqual([listRow('My gateway', 'openai', 0), listRow('My gateway!', 'openai', 1)]);
  });

  it('keeps an ID the user typed when the name changes, and refuses one with a slash', async () => {
    await fill(field('providers.fieldId'), 'Team');
    await click(msg('providers.editProviderId'));
    const id = [...host.querySelectorAll('input')].find((input) => !isHidden(input) && input.value === 'Team' && input.placeholder === '')!;
    await fill(id, 'team/one');
    await fill(field('providers.fieldId'), 'Team two');
    expect(id.value).toBe('team/one');
    await click(msg('providers.save'));
    expect(queryAllByText(host, msg('providers.error.idInvalid'))).toHaveLength(1);
    await fill(id, 'team-one');
    await fill(field('providers.fieldApiKey'), 'sk-1');
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test');
    await fill(inputs(msg('providers.modelIdPlaceholder'))[0]!, 'gate-1');
    await fill(inputs(msg('providers.modelContextPlaceholder'))[0]!, '9');
    await click(msg('providers.save'));
    expect(addProvider.mock.calls.map(([input]) => [input.id, input.displayName])).toEqual([['team-one', 'Team two']]);
  });

  it('restores the generated ID on Cancel or Escape and follows the name again', async () => {
    await fill(field('providers.fieldId'), 'Team');
    expect(idValue()).toBe('Team');

    await click(msg('providers.editProviderId'));
    await fill(idInput(), 'team-custom');
    await fill(field('providers.fieldId'), 'Team two');
    expect(idInput().value).toBe('team-custom');
    await cancelIdEdit();
    expect(visibleForm().querySelector('.pid input')).toBeNull();
    expect(idValue()).toBe('Team two');

    await fill(field('providers.fieldId'), 'Team three');
    expect(idValue()).toBe('Team three');

    await click(msg('providers.editProviderId'));
    await fill(idInput(), 'team-escaped');
    press(idInput(), 'Escape');
    await settle();
    expect(visibleForm().querySelector('.pid input')).toBeNull();
    expect(idValue()).toBe('Team three');

    await fill(field('providers.fieldId'), 'Team four');
    expect(idValue()).toBe('Team four');
    expect(addProvider).not.toHaveBeenCalled();
  });

  it('puts an invalid ID error under the ID input and clears it when the edit is cancelled', async () => {
    await fill(field('providers.fieldId'), 'Team');
    await click(msg('providers.editProviderId'));
    await fill(idInput(), '-team');
    await click(msg('providers.save'));

    const inline = visibleForm().querySelector('.pid-edit-field .pid-error');
    expect(inline?.textContent).toBe(msg('providers.error.idInvalid'));
    await cancelIdEdit();
    expect(idValue()).toBe('Team');
    expect(queryAllByText(host, msg('providers.error.idInvalid'))).toEqual([]);
  });

  it('drops the /v1 of the address for Anthropic and cannot list the models of Vertex AI', async () => {
    expect(button(msg('providers.fetchModels.button')).disabled).toBe(true);
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test/v1/');
    expect(button(msg('providers.fetchModels.button')).disabled).toBe(false);
    await chooseType('providers.types.openai_responses');
    expect(field('providers.fieldBaseUrl').value).toBe('https://gate.example.test/v1/');
    await chooseType('providers.types.anthropic');
    expect(field('providers.fieldBaseUrl').value).toBe('https://gate.example.test');
    await chooseType('providers.types.vertexai');
    expect(button(msg('providers.fetchModels.button')).disabled).toBe(true);
    expect(button(msg('providers.fetchModels.button')).title).toBe(msg('providers.fetchModels.unsupportedType'));
  });

  it.each<[string, () => Promise<unknown>, [string, string, string | undefined]]>([
    [
      'the key is wrong',
      async () => ({ ok: false, kind: 'auth', detail: 'invalid key' }),
      ['error', msg('providers.fetchModels.error.auth'), 'invalid key'],
    ],
    [
      'the address has no model list',
      async () => ({ ok: false, kind: 'notFound' }),
      ['error', msg('providers.fetchModels.error.notFound'), undefined],
    ],
    [
      'the service answers with an error',
      async () => ({ ok: false, kind: 'http', status: 503 }),
      ['error', msg('providers.fetchModels.error.http', { status: 503 }), undefined],
    ],
    [
      'the service has no models',
      async () => ({ ok: true, models: [] }),
      ['info', msg('providers.fetchModels.empty'), undefined],
    ],
  ])('says so when %s and leaves the models alone', async (_case, answer, notice) => {
    fetchProviderModels.mockImplementationOnce(answer as KimiWebApi['fetchProviderModels']);
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test/v1');
    await fill(field('providers.fieldApiKey'), 'sk-secret');
    await click(msg('providers.fetchModels.button'));
    expect(fetchProviderModels.mock.calls).toEqual([
      [{ type: 'openai', baseUrl: 'https://gate.example.test/v1', apiKey: 'sk-secret' }],
    ]);
    expect(notices()).toEqual([notice]);
    expect(modelIds()).toEqual(['']);
  });

  it('hides the key when the server repeats it in its refusal', async () => {
    fetchProviderModels.mockRejectedValueOnce(
      new DaemonApiError({ code: 50001, msg: 'refused for sk-secret', requestId: 'r1' }),
    );
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test/v1');
    await fill(field('providers.fieldApiKey'), 'sk-secret');
    await click(msg('providers.fetchModels.button'));
    expect(notices()).toHaveLength(1);
    const [tone, title, detail] = notices()[0]!;
    expect([tone, title]).toEqual(['error', msg('providers.fetchModels.error.request')]);
    expect(detail).toContain('refused for');
    expect(detail).not.toContain('sk-secret');
  });

  it('fills in the models it finds and says when there is nothing new', async () => {
    fetchProviderModels.mockResolvedValue({ ok: true, models: [{ id: 'gate-1' }, { id: 'gate-2' }] });
    await fill(field('providers.fieldBaseUrl'), 'https://gate.example.test/v1');
    await fill(inputs(msg('providers.modelIdPlaceholder'))[0]!, 'gate-1');
    await fill(inputs(msg('providers.modelContextPlaceholder'))[0]!, '5000');
    await click(msg('providers.fetchModels.button'));
    expect(modelIds()).toEqual(['gate-1', 'gate-2']);
    expect(contexts()).toEqual(['5000', '256000']);
    await click(msg('providers.fetchModels.button'));
    expect(modelIds()).toEqual(['gate-1', 'gate-2']);
    expect(notices()).toEqual([
      ['success', msg('providers.fetchModels.done', { count: 1 }), undefined],
      ['info', msg('providers.fetchModels.noNew'), undefined],
    ]);
  });
});

describe('adding a well-known model service', () => {
  it('offers the services in the directory, fills one in and imports it with only a key', async () => {
    listCatalogProviders.mockResolvedValue([
      catalogEntry('deepseek', 'DeepSeek'),
      catalogEntry('minimax-coding-plan', 'MiniMax Token Plan (minimax.io)'),
    ]);
    await open();
    await click(msg('providers.addProvider'));
    expect(await sourceOptions()).toEqual([
      'DeepSeek',
      'MiniMax Token Plan (minimax.io)',
      msg('providers.catalog.sourceCatalog'),
      'api.json',
      msg('providers.chipManual'),
    ]);
    expect(field('providers.fieldId').value).toBe('DeepSeek');
    expect(field('providers.fieldBaseUrl').value).toBe('https://deepseek.example.test/v1');
    expect(modelIds()).toEqual(['deepseek-large', 'deepseek-small']);

    await chooseSource(msg('providers.chipManual'));
    expect(field('providers.fieldId').value).toBe('');
    await chooseSource('MiniMax Token Plan (minimax.io)');
    expect(field('providers.fieldId').value).toBe('MiniMax Token Plan (minimax.io)');
    expect(modelIds()).toEqual(['minimax-coding-plan-large', 'minimax-coding-plan-small']);
    getByText(host, 'MiniMax Token Plan');
    importCatalogProvider.mockRejectedValueOnce(new Error('No access to this plan'));
    await fill(field('providers.fieldApiKey'), 'sk-mm');
    await click(msg('providers.save'));
    expect(notices()).toEqual([['error', 'No access to this plan', undefined]]);
    barToasts = [];
    await click(msg('providers.save'));
    expect(importCatalogProvider.mock.calls.at(-1)).toEqual([
      {
        catalogId: 'minimax-coding-plan',
        apiKey: 'sk-mm',
        id: 'MiniMax Token Plan',
        displayName: 'MiniMax Token Plan (minimax.io)',
      },
    ]);
    expect(addProvider).not.toHaveBeenCalled();
    expect(notices()).toEqual([['success', msg('providers.added'), undefined]]);
    expect(listed()).toEqual([listRow('MiniMax Token Plan (minimax.io)', 'openai', 0)]);
  });

  it('changes the name of a service that is added again only when the user typed one', async () => {
    listCatalogProviders.mockResolvedValue([catalogEntry('minimax-coding-plan', 'MiniMax Token Plan (minimax.io)')]);
    providers = [saved('MiniMax Token Plan', { displayName: 'Work plan' })];
    await open();
    await click(msg('providers.addProvider'));
    await fill(field('providers.fieldApiKey'), 'sk-mm');
    await click(msg('providers.save'));
    expect(importCatalogProvider.mock.calls).toEqual([
      [{ catalogId: 'minimax-coding-plan', apiKey: 'sk-mm', id: 'MiniMax Token Plan' }],
    ]);
    for (const [name, sent] of [['Team plan', 'Team plan'], ['MiniMax Token Plan', '']] as const) {
      await click(msg('providers.addProvider'));
      await chooseSource('MiniMax Token Plan (minimax.io)');
      await fill(field('providers.fieldId'), name);
      await fill(field('providers.fieldApiKey'), 'sk-mm');
      await click(msg('providers.save'));
      expect(importCatalogProvider.mock.lastCall![0]).toMatchObject({ id: 'MiniMax Token Plan', displayName: sent });
    }
  });

  it('fills in the chosen service when the directory arrives late and keeps the name typed meanwhile', async () => {
    let arrive = (_items: AppCatalogProvider[]) => {};
    listCatalogProviders.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await open();
    await click(msg('providers.addProvider'));
    await chooseSource(msg('providers.presets.minimaxIntl.name'));
    await fill(field('providers.fieldId'), 'Team plan');
    arrive([
      catalogEntry('kimi-for-coding', 'Kimi For Coding'),
      catalogEntry('minimax-coding-plan', 'MiniMax Token Plan (minimax.io)', { wireType: 'anthropic' }),
    ]);
    await settle(8);
    expect(modelIds()).toEqual(['minimax-coding-plan-large', 'minimax-coding-plan-small']);
    expect(field('providers.fieldId').value).toBe('Team plan');
    expect(field('providers.fieldBaseUrl').value).toBe('https://minimax-coding-plan.example.test/v1');
    expect(textOf(getByRole(visibleForm(), 'combobox'))).toBe(msg('providers.types.anthropic'));
    await fill(field('providers.fieldApiKey'), 'sk-mm');
    await click(msg('providers.save'));
    expect(importCatalogProvider.mock.calls).toEqual([
      [{ catalogId: 'minimax-coding-plan', apiKey: 'sk-mm', id: 'MiniMax Token Plan', displayName: 'Team plan' }],
    ]);
  });

  it('takes the name from the directory when it arrives late and the user typed none', async () => {
    let arrive = (_items: AppCatalogProvider[]) => {};
    listCatalogProviders.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await open();
    await click(msg('providers.addProvider'));
    await chooseSource(msg('providers.presets.minimaxIntl.name'));
    expect(field('providers.fieldId').value).toBe(msg('providers.presets.minimaxIntl.name'));
    arrive([catalogEntry('minimax-coding-plan', 'MiniMax Token Plan (minimax.io)')]);
    await settle(8);
    expect(field('providers.fieldId').value).toBe('MiniMax Token Plan (minimax.io)');
    getByText(host, 'MiniMax Token Plan');
  });

  it('leaves the form alone when the directory arrives after the user typed an address', async () => {
    let arrive = (_items: AppCatalogProvider[]) => {};
    listCatalogProviders.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await open();
    await click(msg('providers.addProvider'));
    await fill(field('providers.fieldBaseUrl'), 'https://proxy.example.test');
    arrive([catalogEntry('kimi-for-coding', 'Kimi For Coding')]);
    await settle(8);
    expect(modelIds()).toEqual(['']);
    expect(field('providers.fieldBaseUrl').value).toBe('https://proxy.example.test');
  });

  it('connects the Kimi coding plan to its own address when the directory arrives late', async () => {
    let arrive = (_items: AppCatalogProvider[]) => {};
    listCatalogProviders.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await open();
    await click(msg('providers.addProvider'));
    arrive([catalogEntry('kimi-for-coding', 'Kimi For Coding')]);
    await settle(8);
    expect(modelIds()).toEqual(['kimi-for-coding-large', 'kimi-for-coding-small']);
    expect(field('providers.fieldId').value).toBe('Kimi For Coding');
    await fill(field('providers.fieldApiKey'), 'sk-kimi');
    await click(msg('providers.save'));
    expect(importCatalogProvider).not.toHaveBeenCalled();
    expect(addProvider.mock.calls).toEqual([
      [expect.objectContaining({ id: 'Kimi For Coding', type: 'kimi', baseUrl: 'https://api.kimi.com/coding/v1' })],
    ]);
  });

  it.each<[string, () => Promise<unknown>, object]>([
    ['type', () => chooseType('providers.types.openai_responses'), { type: 'openai_responses' }],
    [
      'ID',
      async () => {
        await click(msg('providers.editProviderId'));
        await fill([...host.querySelectorAll('input')].filter((input) => input.value === 'DeepSeek')[1]!, 'deepseek-work');
      },
      { id: 'deepseek-work' },
    ],
    [
      'context size of a model',
      () => fill(inputs(msg('providers.modelContextPlaceholder'))[0]!, '64000'),
      { models: [expect.objectContaining({ maxContextSize: 64_000 }), expect.anything()] },
    ],
    [
      'name of a model',
      () => fill(inputs(msg('providers.modelNamePlaceholder'))[0]!, 'Fast one'),
      { models: [expect.objectContaining({ displayName: 'Fast one' }), expect.anything()] },
    ],
  ])('sends the whole form once the user changed the %s', async (_what, change, sent) => {
    listCatalogProviders.mockResolvedValue([catalogEntry('deepseek', 'DeepSeek')]);
    await open();
    await click(msg('providers.addProvider'));
    await fill(field('providers.fieldApiKey'), 'sk-ds');
    await change();
    await click(msg('providers.save'));
    expect(importCatalogProvider).not.toHaveBeenCalled();
    expect(addProvider.mock.calls).toEqual([[expect.objectContaining({ id: 'DeepSeek', apiKey: 'sk-ds', ...sent })]]);
  });

  it('sends the whole form once the user changed the address', async () => {
    listCatalogProviders.mockResolvedValue([catalogEntry('deepseek', 'DeepSeek')]);
    await open();
    await click(msg('providers.addProvider'));
    await fill(field('providers.fieldApiKey'), 'sk-ds');
    await fill(field('providers.fieldBaseUrl'), 'https://proxy.example.test/v1');
    addProvider.mockRejectedValueOnce(new Error('Already exists'));
    await click(msg('providers.save'));
    expect(notices()).toEqual([['error', 'Already exists', undefined]]);
    barToasts = [];
    await click(msg('providers.save'));
    expect(importCatalogProvider).not.toHaveBeenCalled();
    expect(addProvider.mock.calls.at(-1)![0]).toMatchObject({
      id: 'DeepSeek',
      type: 'openai',
      apiKey: 'sk-ds',
      baseUrl: 'https://proxy.example.test/v1',
      models: [
        { model: 'deepseek-large', maxContextSize: 200_000 },
        { model: 'deepseek-small', maxContextSize: 32_000 },
      ],
    });
    expect(listed()).toEqual([listRow('DeepSeek', 'openai', 2)]);
  });

  it('lets the user retry the directory and falls back to a custom service when it knows none', async () => {
    listCatalogProviders.mockRejectedValue(new DaemonApiError({ code: 50001, msg: 'offline', requestId: 'r1' }));
    await open();
    await click(msg('providers.addProvider'));
    expect(await sourceOptions()).toHaveLength(12);
    getByText(host, msg('providers.catalog.loadError'));
    listCatalogProviders.mockResolvedValue([catalogEntry('acme', 'Acme AI')]);
    await click(msg('providers.catalog.retry'));
    expect(await sourceOptions()).toEqual([msg('providers.catalog.sourceCatalog'), 'api.json', msg('providers.chipManual')]);
    expect(field('providers.fieldId').value).toBe('');
    expect(modelIds()).toEqual(['']);

    await chooseSource(msg('providers.catalog.sourceCatalog'));
    getByText(host, msg('providers.catalog.loadError'));
    await click(msg('providers.catalog.retry'));
    getByText(host, 'Acme AI');
  });

  it('hides the directory when the server has none', async () => {
    listCatalogProviders.mockRejectedValue(new DaemonApiError({ code: undefined, msg: 'Not Found', requestId: 'r1' }));
    await open();
    await click(msg('providers.addProvider'));
    expect(await sourceOptions()).not.toContain(msg('providers.catalog.sourceCatalog'));
    expect(await sourceOptions()).toContain(msg('providers.chipManual'));
    await click(msg('settings.backTo', { page: msg('settings.tabs.providers') }));
    getByText(host, msg('providers.emptyCustom'));
    expect(addProvider).not.toHaveBeenCalled();
  });
});

describe('importing from the directory', () => {
  const search = () => inputs(msg('providers.catalog.searchPlaceholder'))[0]!;

  beforeEach(async () => {
    listCatalogProviders.mockResolvedValue([
      catalogEntry('acme', 'Acme AI', { baseUrl: null, needsBaseUrl: true }),
      catalogEntry('kimi-for-coding', 'Kimi For Coding'),
      catalogEntry('closed', 'Closed Cloud', { rejected: true, rejectReason: 'proprietary-sdk' }),
      catalogEntry('odd', 'Odd Cloud', { rejected: true, rejectReason: 'a-new-reason' }),
      catalogEntry('silent', 'Silent Cloud', { rejected: true }),
    ]);
    providers = [saved('acme', { displayName: 'My Acme' })];
    await open();
    await click(msg('providers.addProvider'));
    await chooseSource(msg('providers.catalog.sourceCatalog'));
  });

  it('finds services by name or ID, highlights matches and groups the ones that cannot be imported', async () => {
    const names = () => [...host.querySelectorAll('.ap-row')].map(textOf);
    expect(names()).toEqual([
      `Acme AI ${msg('providers.modelCount', { count: 2 })}`,
      `Kimi For Coding ${msg('providers.modelCount', { count: 2 })}`,
      `Closed Cloud ${msg('providers.catalog.rejectReason.proprietary-sdk')}`,
      `Odd Cloud ${msg('providers.catalog.rejected')}`,
      `Silent Cloud ${msg('providers.catalog.rejected')}`,
    ]);
    const rejected = host.querySelector('.ap-rejected')!;
    expect(textOf(rejected.querySelector('.ap-rejected-title'))).toBe(msg('providers.catalog.rejected'));
    const rejectedRows = [...rejected.querySelectorAll<HTMLElement>('.ap-row')];
    expect(rejectedRows.map(textOf)).toEqual([
      `Closed Cloud ${msg('providers.catalog.rejectReason.proprietary-sdk')}`,
      `Odd Cloud ${msg('providers.catalog.rejected')}`,
      `Silent Cloud ${msg('providers.catalog.rejected')}`,
    ]);
    for (const el of rejectedRows) expect(el.getAttribute('role')).toBeNull();
    rejectedRows[0]!.click();
    await settle();
    expect(queryByRole(host, 'button', { name: msg('providers.catalog.importAction') })).toBeNull();

    await fill(search(), ' ODD ');
    expect(names()).toHaveLength(1);
    expect(queryByRole(host, 'button', { name: containing('Odd Cloud') })).toBeNull();
    await fill(search(), 'cloud');
    expect(names()).toHaveLength(3);
    expect([...host.querySelectorAll('.ap-match')].map(textOf)).toEqual(['Cloud', 'Cloud', 'Cloud']);
    await fill(search(), 'for-coding');
    expect(names()).toEqual([expect.stringContaining('Kimi For Coding')]);
    await fill(search(), 'nothing like it');
    getByText(host, msg('providers.catalog.empty'));
    getByText(host, msg('providers.catalog.emptyHint'));
  });

  it('warns before replacing a service with the same ID and asks for the address it needs', async () => {
    row('Acme AI').click();
    await settle();
    expect(queryByText(host, containing('already uses this ID'))).toBeNull();
    await click(msg('providers.editProviderId'));
    const id = [...host.querySelectorAll('input')].filter((input) => !isHidden(input) && input.value === 'Acme AI')[1]!;
    await fill(id, 'acme');
    const warning = getByText(host, msg('providers.catalog.overwriteWarning', { name: 'My Acme' }));
    expect(warning.closest('.inline-notice--warning')).not.toBeNull();
    expect(warning.closest('.ap-field')).toBe(id.closest('.ap-field'));
    await fill(field('providers.fieldApiKey'), 'sk-acme');
    expect(field('providers.fieldApiKey').type).toBe('password');
    await click(msg('providers.showApiKey'));
    expect(field('providers.fieldApiKey').type).toBe('text');
    await click(msg('providers.catalog.importAction'));
    getByText(host, msg('providers.error.baseUrlRequired'));
    expect(importCatalogProvider).not.toHaveBeenCalled();

    await fill(field('providers.fieldBaseUrl'), 'https://acme.example.test');
    await click(msg('providers.catalog.importAction'));
    expect(importCatalogProvider.mock.calls).toEqual([
      [{ catalogId: 'acme', apiKey: 'sk-acme', baseUrl: 'https://acme.example.test' }],
    ]);
    expect(listed()).toEqual([listRow('acme', 'openai', 0)]);
  });

  it('goes back to the list without importing', async () => {
    row('Acme AI').click();
    await settle();
    await click(msg('providers.catalog.importAction'));
    getByText(host, msg('providers.error.apiKeyRequired'));
    await click(msg('providers.addProvider'));
    row('Kimi For Coding').click();
    await settle();
    expect(queryByText(host, msg('providers.error.apiKeyRequired'))).toBeNull();
    await click(msg('providers.catalog.importAction'));
    getByText(host, msg('providers.error.apiKeyRequired'));
    await click(msg('providers.addProvider'));
    expect(queryByRole(host, 'button', { name: msg('providers.catalog.importAction') })).toBeNull();
    row('Acme AI').click();
    await settle();
    expect(queryByText(host, msg('providers.error.apiKeyRequired'))).toBeNull();
    expect(importCatalogProvider).not.toHaveBeenCalled();
  });

  it('connects the Kimi coding plan to its own address', async () => {
    row('Kimi For Coding').click();
    await settle();
    expect(field('providers.fieldBaseUrl').value).toBe('https://api.kimi.com/coding/v1');
    await fill(field('providers.fieldApiKey'), 'sk-kimi');
    await fill(field('providers.fieldBaseUrl'), '');
    await click(msg('providers.catalog.importAction'));
    getByText(host, msg('providers.error.baseUrlRequired'));
    await fill(field('providers.fieldBaseUrl'), 'https://api.kimi.com/coding/v1');
    addProvider.mockRejectedValueOnce(new Error('Plan expired'));
    await click(msg('providers.catalog.importAction'));
    getByText(host, 'Plan expired');
    let refuse = (_error: Error): void => {};
    addProvider.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    await click(msg('providers.catalog.importAction'));
    expect(queryByText(host, 'Plan expired')).toBeNull();
    refuse(new Error('Plan expired'));
    await settle(8);
    getByText(host, 'Plan expired');
    await click(msg('providers.catalog.importAction'));
    expect(addProvider.mock.calls.at(-1)![0]).toMatchObject({
      id: 'Kimi For Coding',
      type: 'kimi',
      apiKey: 'sk-kimi',
      baseUrl: 'https://api.kimi.com/coding/v1',
      models: [{ model: 'kimi-for-coding-large' }, { model: 'kimi-for-coding-small' }],
    });
    expect(importCatalogProvider).not.toHaveBeenCalled();
    expect(notices()).toEqual([['success', msg('providers.added'), undefined]]);
    expect(listed()).toEqual([listRow('My Acme', 'openai', 0), listRow('Kimi For Coding', 'kimi', 2)]);
  });

  it('keeps the page open when the shortened model list cannot be saved', async () => {
    row('Acme AI').click();
    await settle();
    await fill(field('providers.fieldApiKey'), 'sk-acme');
    await fill(field('providers.fieldBaseUrl'), 'https://acme.example.test');
    [...host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${msg('providers.removeModel')}"]`)]
      .find((item) => !isHidden(item))!
      .click();
    await settle();
    updateProvider.mockRejectedValueOnce(new Error('Config is read-only'));
    await click(msg('providers.catalog.importAction'));
    getByText(host, 'Config is read-only');
    expect(updateProvider.mock.calls[0]).toEqual([
      'Acme AI',
      { type: 'openai', models: [expect.objectContaining({ model: 'acme-small' })] },
    ]);
    expect(notices()).toEqual([]);
  });
});

describe('changing a saved model service', () => {
  beforeEach(async () => {
    providers = [saved('zeta'), saved('alpha', { displayName: 'Alpha Cloud' }), saved('fresh', { hasApiKey: false })];
    models = {
      'alpha/a1': { provider: 'alpha', model: 'a1', maxContextSize: 8000 },
      'alpha/a2': { provider: 'alpha', model: 'a2', maxContextSize: 9000 },
      'zeta/z1': { provider: 'zeta', model: 'z1', maxContextSize: 7000 },
    };
    await open();
  });

  it('lists services by ID, opens the right one with its key hidden and saves the new key', async () => {
    expect(listed()).toEqual([
      listRow('Alpha Cloud', 'openai', 2),
      `fresh openai ${msg('providers.pendingConfig')}`,
      listRow('zeta', 'openai', 1),
    ]);
    row('Alpha Cloud').click();
    await settle();
    expect(modelIds()).toEqual(['a1', 'a2']);
    expect(queryByRole(host, 'button', { name: msg('providers.editProviderId') })).toBeNull();
    const key = field('providers.fieldApiKey');
    expect([key.value, key.type]).toEqual(['key-of-alpha', 'password']);
    await click(msg('providers.showApiKey'));
    expect(key.type).toBe('text');
    await click(msg('providers.hideApiKey'));
    expect(key.type).toBe('password');

    await fill(key, 'sk-new');
    updateProvider.mockRejectedValueOnce(new Error('Config is read-only'));
    await click(msg('providers.save'));
    expect(notices()).toEqual([['error', 'Config is read-only', undefined]]);
    barToasts = [];
    await click(msg('providers.save'));
    expect(updateProvider.mock.calls.at(-1)).toEqual([
      'alpha',
      expect.objectContaining({
        displayName: 'Alpha Cloud',
        apiKey: 'sk-new',
        baseUrl: 'https://alpha.example.test/v1',
        models: [
          expect.objectContaining({ model: 'a1', maxContextSize: 8000 }),
          expect.objectContaining({ model: 'a2', maxContextSize: 9000 }),
        ],
      }),
    ]);
    expect(notices()).toEqual([['success', msg('providers.saved'), undefined]]);
    expect(listed()).toHaveLength(3);
    row('Alpha Cloud');
  });

  it('leaves the service as it was on Cancel and on Back', async () => {
    for (const leave of [msg('common.cancel'), msg('settings.backTo', { page: msg('settings.tabs.providers') })]) {
      row('Alpha Cloud').click();
      await settle();
      expect(field('providers.fieldId').value).toBe('Alpha Cloud');
      await fill(field('providers.fieldId'), 'Changed');
      await click(leave);
      row('Alpha Cloud');
    }
    expect(updateProvider).not.toHaveBeenCalled();
  });

  it('asks before deleting, keeps the service when the server refuses and removes only that one', async () => {
    const confirmDialog = () => getByRole(document.body, 'dialog', { name: msg('providers.deleteProvider') });
    const pressConfirm = async (name: string) => {
      (getByRole(confirmDialog(), 'button', { name }) as HTMLButtonElement).click();
      await settle(8);
    };
    row('Alpha Cloud').click();
    await settle();
    await click(msg('providers.deleteProvider'));
    getByText(confirmDialog(), msg('providers.deleteConfirm', { id: 'Alpha Cloud', count: 2 }));
    await pressConfirm(msg('common.cancel'));
    expect(queryByRole(document.body, 'dialog', { name: msg('providers.deleteProvider') })).toBeNull();
    expect(deleteProvider).not.toHaveBeenCalled();

    deleteProvider.mockRejectedValueOnce(new DaemonApiError({ code: 40901, msg: 'In use by a running session', requestId: 'r1' }));
    await click(msg('providers.deleteProvider'));
    await pressConfirm(msg('providers.deleteConfirmYes'));
    expect(notices()).toEqual([['error', expect.any(String), expect.stringContaining('In use by a running session')]]);
    expect(queryByRole(document.body, 'dialog', { name: msg('providers.deleteProvider') })).toBeNull();
    expect(field('providers.fieldId').value).toBe('Alpha Cloud');

    await click(msg('providers.deleteProvider'));
    await pressConfirm(msg('providers.deleteConfirmYes'));
    expect(deleteProvider.mock.calls).toEqual([['alpha'], ['alpha']]);
    expect(queryByRole(host, 'button', { name: containing('Alpha Cloud') })).toBeNull();
    row('zeta');
    row('fresh');
  });

  it('fetches models with the stored key when it could not be shown', async () => {
    cleanup();
    fetchProviderModels.mockResolvedValue({ ok: true, models: [{ id: 'z2' }] });
    const getProvider = vi.fn<KimiWebApi['getProvider']>().mockRejectedValueOnce(new Error('busy'));
    getProvider.mockResolvedValue({ ...saved('zeta'), apiKey: 'key-of-zeta' });
    await open({ getProvider });
    row('zeta').click();
    await settle();
    expect(field('providers.fieldApiKey').value).toBe('');
    expect(field('providers.fieldApiKey').placeholder).toBe(msg('providers.apiKeySet'));
    await click(msg('providers.fetchModels.button'));
    expect(fetchProviderModels.mock.calls).toEqual([
      [{ type: 'openai', baseUrl: 'https://zeta.example.test/v1', apiKey: 'key-of-zeta', providerId: 'zeta' }],
    ]);
    expect(modelIds()).toEqual(['z1', 'z2']);
  });
});

it('asks for no models when the user leaves the service before its key arrived', async () => {
  providers = [saved('zeta')];
  let arrive = (_key: AppProvider & { apiKey: string }): void => {};
  const getProvider = vi.fn<KimiWebApi['getProvider']>().mockRejectedValueOnce(new Error('busy'));
  await open({ getProvider });
  row('zeta').click();
  await settle();
  getProvider.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
  await click(msg('providers.fetchModels.button'));
  expect(getProvider.mock.calls.map(([id]) => id)).toEqual(['zeta', 'zeta']);
  await click(msg('settings.backTo', { page: msg('settings.tabs.providers') }));
  row('zeta');
  arrive({ ...saved('zeta'), apiKey: 'key-of-zeta' });
  await settle(8);
  expect(fetchProviderModels).not.toHaveBeenCalled();
  expect(notices()).toEqual([]);
});

describe('the Kimi subscription', () => {
  const managed = saved(MANAGED_KIMI_CODE_PROVIDER_ID, { type: 'kimi' });
  const subscription = (...parts: string[]) => [msg('providers.kimiSubscription'), msg('providers.managedBuiltin'), ...parts].join(' ');

  it('starts sign-in from the list and is not one of the custom services', async () => {
    providers = [managed];
    await open();
    getByText(host, msg('providers.emptyCustom'));
    expect(textOf(row(msg('providers.kimiSubscription')))).toBe(subscription(msg('providers.loginAction')));
    row(msg('providers.kimiSubscription')).click();
    await settle();
    expect(login).toHaveBeenCalledOnce();
    getByText(host, msg('providers.groupCustom'));
  });

  it('shows the account and its models and refreshes them', async () => {
    providers = [managed];
    models = {
      'managed:kimi-code/k3': { provider: managed.id, model: 'k3', maxContextSize: 1048576 },
      'managed:kimi-code/k2': { provider: managed.id, model: 'k2', maxContextSize: 262144 },
      'managed:kimi-code/tiny': { provider: managed.id, model: 'tiny', maxContextSize: 500 },
      'managed:kimi-code/bare': { provider: managed.id, model: 'bare' },
    };
    const refreshOAuthProviderModels = vi.fn(async () => ({
      changed: [],
      unchanged: [],
      failed: [] as { provider: string; reason: string }[],
    }));
    await open({
      refreshOAuthProviderModels,
      getAuth: async () => ({
        modelsReady: true,
        providersCount: 1,
        managedProvider: { name: managed.id, status: 'authenticated' },
      }) as never,
      getUserInfo: async () => ({ kind: 'ok', userInfo: { email: 'kim@example.test', nickname: 'Kim' } }) as never,
      getUsage: async () => ({ kind: 'error' }) as never,
    });
    await authStore().checkAuth();
    await vi.waitFor(() => expect(authStore().managedUserInfo).not.toBeNull());
    await configStore().loadConfig();
    await settle();
    expect(textOf(row(msg('providers.kimiSubscription')))).toBe(
      subscription(msg('providers.managedBadge'), msg('providers.modelCount', { count: 4 })),
    );
    row(msg('providers.kimiSubscription')).click();
    await settle();
    expect(login).not.toHaveBeenCalled();
    getByText(host, msg('providers.managedBuiltin'));
    getByText(host, msg('providers.managedBadge'));
    getByText(host, 'Kim');
    authStore().managedUserInfo = { ...authStore().managedUserInfo!, nickname: '' };
    await settle();
    getByText(host, 'kim@example.test');
    expect([...host.querySelectorAll('.mpv-chip')].map(textOf)).toEqual(['k3 1M', 'k2 256k', 'tiny 500', 'bare']);

    let finish = () => {};
    refreshOAuthProviderModels.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      return { changed: [], unchanged: [], failed: [] };
    });
    await click(msg('providers.refreshModels'));
    expect(button(msg('providers.refreshModels')).disabled).toBe(true);
    finish();
    await vi.waitFor(() => expect(notices()).toEqual([['success', msg('providers.refreshModelsDone'), undefined]]));
    await settle();
    expect(button(msg('providers.refreshModels')).disabled).toBe(false);
    refreshOAuthProviderModels.mockResolvedValueOnce({
      changed: [],
      unchanged: [],
      failed: [{ provider: managed.id, reason: 'expired' }],
    });
    await click(msg('providers.refreshModels'));
    await vi.waitFor(() =>
      expect(notices().at(-1)).toEqual(['error', msg('providers.refreshModelsFailed'), undefined]),
    );

    authStore().resetAuth();
    await settle();
    getByText(host, msg('providers.loginToSeeModels'));
    expect(queryByText(host, msg('providers.managedBadge'))).toBeNull();
    await click(msg('providers.loginAction'));
    expect(login).toHaveBeenCalledOnce();
    await click(msg('settings.backTo', { page: msg('settings.tabs.providers') }));
    getByText(host, msg('providers.groupCustom'));
  });
});
