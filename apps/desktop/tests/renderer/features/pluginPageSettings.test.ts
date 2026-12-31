// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type { AppPluginCapabilities, AppPluginSummary, AppPluginUiGovernance, AppPluginUiSetting, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { __resetPluginsForTests, onPluginsShelfMutated, usePlugins } from '../../../src/renderer/client/composables';
import { clientPinia, workspacesStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import AddPluginDialog from '../../../src/renderer/features/plugins/AddPluginDialog.vue';
import PluginUiGovernanceSection from '../../../src/renderer/features/plugins/PluginUiGovernanceSection.vue';
import { cleanup, getByRole, msg, render, screen, settle, textOf, typeInto } from './helpers/dom';

const settingsSchema: AppPluginUiSetting[] = [
  { key: 'sync', title: 'Sync', type: 'boolean', default: true },
  { key: 'region', title: 'Region', type: 'select', options: [{ label: 'Europe', value: 'eu' }, { label: 'Asia', value: 'as' }] },
  { key: 'view', title: 'View', type: 'select', default: 'board', options: [{ label: 'List', value: 'list' }, { label: 'Board', value: 'board' }] },
  { key: 'size', title: 'Page size', type: 'number', default: 20 },
  { key: 'team', title: 'Team', type: 'string', default: 'core' },
  { key: 'token', title: 'Access token', type: 'secret' },
];

function governance(over: Partial<AppPluginUiGovernance> = {}): AppPluginUiGovernance {
  return {
    pluginId: 'board',
    trustLevel: 'sandbox',
    localProcessTrusted: false,
    declaredPermissions: {},
    grantedPermissions: {},
    pendingPermissions: {},
    hasPendingPermissions: false,
    disabledCapabilities: [],
    effectivePermissions: {},
    scopeMode: 'all',
    enabledWorkspaceIds: [],
    settingsSchema,
    settings: {},
    secretSetKeys: [],
    dataDirBytes: 0,
    ...over,
  };
}

function plugin(id: string, over: Partial<AppPluginSummary> = {}): AppPluginSummary {
  return {
    id,
    displayName: `Plugin ${id}`,
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

let installed: AppPluginSummary[];
let stored: AppPluginUiGovernance;
let stopListening = (): void => {};
let held: Promise<void> | undefined;
function holdUpdates(): () => void {
  let release!: () => void;
  held = new Promise((resolve) => { release = resolve; });
  return release;
}
const shelfEvents: string[] = [];
const api = {
  listPluginMarketplace: vi.fn<KimiWebApi['listPluginMarketplace']>(),
  listPluginsState: vi.fn<KimiWebApi['listPluginsState']>(),
  listCapabilities: vi.fn<KimiWebApi['listCapabilities']>(),
  getPluginGovernance: vi.fn<KimiWebApi['getPluginGovernance']>(),
  updatePluginGovernance: vi.fn<KimiWebApi['updatePluginGovernance']>(),
  updatePluginSettings: vi.fn<KimiWebApi['updatePluginSettings']>(),
  installPlugin: vi.fn<KimiWebApi['installPlugin']>(),
  previewPlugin: vi.fn<KimiWebApi['previewPlugin']>(),
  removePlugin: vi.fn<KimiWebApi['removePlugin']>(),
};

beforeEach(() => {
  vi.resetAllMocks();
  shelfEvents.length = 0;
  held = undefined;
  stored = governance();
  installed = [plugin('board', { ui: {} as AppPluginSummary['ui'] }), plugin('notes', { ui: {} as AppPluginSummary['ui'], uiGovernance: governance({ pluginId: 'notes' }) })];
  api.listPluginMarketplace.mockResolvedValue([]);
  api.listPluginsState.mockImplementation(async () => ({ plugins: installed, uiPluginsEnabled: false }));
  api.listCapabilities.mockResolvedValue([]);
  api.getPluginGovernance.mockImplementation(async () => stored);
  api.updatePluginSettings.mockImplementation(async (_id, values) => {
    await held;
    const settings = { ...stored.settings };
    const secretSetKeys = new Set(stored.secretSetKeys);
    for (const [key, value] of Object.entries(values)) {
      if (key === 'token') {
        if (value === null) secretSetKeys.delete(key);
        else secretSetKeys.add(key);
      } else settings[key] = value;
    }
    stored = { ...stored, settings, secretSetKeys: [...secretSetKeys] };
    installed = installed.map((item) => (item.id === 'board' ? { ...item, uiGovernance: stored } : item));
    return stored;
  });
  api.updatePluginGovernance.mockImplementation(async (_id, patch) => {
    await held;
    stored = { ...stored, ...(patch as Partial<AppPluginUiGovernance>) };
    installed = installed.map((item) => (item.id === 'board' ? { ...item, uiGovernance: stored } : item));
    return stored;
  });
  initClientApi(createFakeKimiWebApi(api));
  workspacesStore().workspaces = ['beta', 'alpha'].map((name) => ({
    id: `ws-${name}`, name, root: `/work/${name}`, kind: 'managed' as const, additionalDirs: [], sessionCount: 0,
  }));
  workspacesStore().storedActiveWorkspaceId = 'ws-alpha';
  stopListening = onPluginsShelfMutated(({ kind, pluginId }) => shelfEvents.push(`${kind} ${pluginId ?? ''}`.trim()));
});

afterEach(() => {
  cleanup();
  stopListening();
  __resetPluginsForTests();
  workspacesStore().storedActiveWorkspaceId = null;
  workspacesStore().workspaces = [];
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('settings of one plugin', () => {
  const Page = defineComponent({
    setup() {
      const { installedRows } = usePlugins();
      return () => {
        const row = installedRows.value.find((item) => item.installedPlugin?.id === 'board');
        return row === undefined ? null : h(PluginUiGovernanceSection, { row });
      };
    },
  });
  const rowOf = (key: string) => document.querySelector<HTMLElement>(`[data-plugin-setting="${key}"]`)!;
  const input = (key: string) => rowOf(key).querySelector('input')!;
  const save = (key: string) =>
    getByRole(rowOf(key), 'button', { name: msg('settings.plugins.saveSettings') }) as HTMLButtonElement;
  const pick = async (trigger: HTMLElement, option: string) => {
    trigger.click();
    await settle();
    screen.getByRole('option', { name: option }).click();
    await settle(8);
  };
  const submit = async (key: string) => {
    save(key).click();
    await settle(8);
  };
  const isSaved = (key: string) => textOf(rowOf(key)).includes(msg('settings.plugins.settingsSaved'));

  async function open(): Promise<void> {
    await usePlugins().refresh(true);
    render(Page, {}, { plugins: [clientPinia] });
    await settle(8);
    api.listPluginsState.mockImplementation(() => new Promise(() => {}));
  }

  it('shows the defaults and saves each value on its own', async () => {
    await open();
    expect(api.getPluginGovernance.mock.calls).toEqual([['board']]);
    const toggle = () => getByRole(rowOf('sync'), 'switch', { name: 'Sync' });
    const region = () => getByRole(rowOf('region'), 'combobox');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(textOf(region())).toBe('Europe');
    expect(textOf(getByRole(rowOf('view'), 'combobox'))).toBe('Board');
    expect([input('size').value, input('team').value]).toEqual(['20', 'core']);
    expect([save('size').disabled, save('team').disabled]).toEqual([true, true]);

    toggle().click();
    await settle(8);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect([isSaved('sync'), isSaved('region')]).toEqual([true, false]);
    await pick(region(), 'Asia');
    expect(textOf(region())).toBe('Asia');
    expect([isSaved('sync'), isSaved('region')]).toEqual([false, true]);

    typeInto(input('size'), '');
    await settle();
    expect(save('size').disabled).toBe(true);
    typeInto(input('size'), '50');
    await settle();
    await submit('size');
    typeInto(input('team'), 'docs');
    await settle();
    const release = holdUpdates();
    await submit('team');
    const controls = [toggle(), region(), input('size'), input('team'), input('token')];
    expect(controls.map((control) => control.matches(':disabled'))).toEqual(controls.map(() => true));
    expect(isSaved('team')).toBe(false);
    release();
    await settle(8);
    expect(isSaved('team')).toBe(true);
    expect(save('team').disabled).toBe(true);
    expect(input('team').disabled).toBe(false);
    expect(api.updatePluginSettings.mock.calls).toEqual([
      ['board', { sync: false }],
      ['board', { region: 'as' }],
      ['board', { size: 50 }],
      ['board', { team: 'docs' }],
    ]);
    expect(shelfEvents.filter((event) => event.startsWith('settings'))).toEqual(Array.from({ length: 4 }, () => 'settings board'));
  });

  it('stores a secret without showing it again and can clear it', async () => {
    await open();
    expect(textOf(rowOf('token'))).toContain(msg('settings.plugins.secretNotConfigured'));
    typeInto(input('token'), '   ');
    await settle();
    expect(save('token').disabled).toBe(true);
    typeInto(input('token'), ' s3cret ');
    await settle();
    await submit('token');
    expect(textOf(rowOf('token'))).toContain(msg('settings.plugins.secretConfigured'));
    expect(input('token').value).toBe('');
    typeInto(input('token'), 'another');
    getByRole(rowOf('token'), 'button', { name: msg('settings.plugins.clearSecret') }).click();
    await settle(8);
    expect(input('token').value).toBe('');
    expect(textOf(rowOf('token'))).toContain(msg('settings.plugins.secretNotConfigured'));
    expect(api.updatePluginSettings.mock.calls).toEqual([['board', { token: 's3cret' }], ['board', { token: null }]]);
  });

  it('keeps the typed value and does not say it was saved when saving fails', async () => {
    await open();
    api.updatePluginSettings.mockRejectedValueOnce(new Error('disk full'));
    typeInto(input('team'), 'docs');
    await settle();
    await submit('team');
    expect(input('team').value).toBe('docs');
    expect(save('team').disabled).toBe(false);
    expect(isSaved('team')).toBe(false);
    expect(usePlugins().state.rowErrors['board']).toBe('disk full');
    expect(shelfEvents).not.toContain('settings board');
  });

  it('limits the plugin to the open project and back', async () => {
    await open();
    const scope = () => getByRole(document.querySelector<HTMLElement>('[data-testid="plugin-workspace-scope-row"]')!, 'combobox');
    expect(textOf(scope())).toBe(msg('settings.plugins.scopeAllWorkspaces'));
    const release = holdUpdates();
    await pick(scope(), msg('settings.plugins.scopeCurrentWorkspace'));
    expect(scope().matches(':disabled')).toBe(true);
    release();
    await settle(8);
    expect(scope().matches(':disabled')).toBe(false);
    expect(textOf(scope())).toBe(msg('settings.plugins.scopeCurrentWorkspace'));
    expect(shelfEvents).toContain('governance board');
    api.updatePluginGovernance.mockRejectedValueOnce(new Error('denied'));
    await pick(scope(), msg('settings.plugins.scopeAllWorkspaces'));
    expect(textOf(scope())).toBe(msg('settings.plugins.scopeCurrentWorkspace'));
    await pick(scope(), msg('settings.plugins.scopeAllWorkspaces'));
    expect(textOf(scope())).toBe(msg('settings.plugins.scopeAllWorkspaces'));
    expect(api.updatePluginGovernance.mock.calls).toEqual([
      ['board', { scopeMode: 'workspace', enabledWorkspaceIds: ['ws-alpha'] }],
      ['board', { scopeMode: 'all', enabledWorkspaceIds: [] }],
      ['board', { scopeMode: 'all', enabledWorkspaceIds: [] }],
    ]);
  });
});

describe('choosing the plugin to add', () => {
  const showOpenDialog = vi.fn();
  const source = () => screen.getByRole('textbox', { name: msg('settings.plugins.customInstall') }) as HTMLInputElement;
  const paths = new Map<File, string>();
  const dropped = (name: string, path: string, isDirectory: boolean) => {
    const file = new File(['x'], name);
    paths.set(file, path);
    return { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory }) };
  };
  const drop = async (...items: ReturnType<typeof dropped>[]) => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { items, files: items.map((item) => item.getAsFile()) } });
    source().dispatchEvent(event);
    await settle();
  };
  const press = async (name: string) => {
    screen.getByRole('button', { name }).click();
    await settle(8);
  };

  beforeEach(async () => {
    paths.clear();
    vi.stubGlobal('kimiDesktop', { showOpenDialog, getPathForFile: (file: File) => paths.get(file) });
    await usePlugins().refresh(true);
  });

  it('takes a picked folder, a dropped folder or a dropped zip file', async () => {
    render(AddPluginDialog, { open: true }, { plugins: [clientPinia] });
    await settle();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/plugins/board'] });
    await press(msg('settings.plugins.browseFolder'));
    expect(showOpenDialog).toHaveBeenCalledWith({
      title: msg('settings.plugins.customInstall'),
      properties: ['openDirectory'],
    });
    expect(source().value).toBe('/plugins/board');
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await press(msg('settings.plugins.browseFolder'));
    expect(source().value).toBe('/plugins/board');

    await drop(dropped('notes', '/plugins/notes', true));
    expect(source().value).toBe('/plugins/notes');
    await drop(dropped('board', '/plugins/board', true), dropped('Pack.zip', '/plugins/Pack.zip', false));
    expect(source().value).toBe('/plugins/board');
    await drop();
    await drop(dropped('notes', '/plugins/notes', true));
    await drop(dropped('readme.txt', '/plugins/readme.txt', false));
    expect(source().value).toBe('/plugins/notes');
    await drop(dropped('Pack.ZIP', '/plugins/Pack.ZIP', false));
    expect(source().value).toBe('/plugins/Pack.ZIP');
    expect(api.installPlugin).not.toHaveBeenCalled();
  });

  it('shows the drop overlay only while files are held over the form', async () => {
    render(AddPluginDialog, { open: true }, { plugins: [clientPinia] });
    await settle();
    const overlay = () => source().closest('form')!.querySelector('.ui-drop-overlay')!;
    const active = () => overlay().classList.contains('ui-drop-overlay--active');
    const hold = async (type: 'dragenter' | 'dragover' | 'dragleave', types: string[] = ['Files']) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer: { types } });
      source().dispatchEvent(event);
      await settle();
    };
    expect(active()).toBe(false);
    expect(overlay().textContent!.trim()).toBe(msg('settings.plugins.dropToInstall'));
    await hold('dragenter', ['text/plain']);
    expect(active()).toBe(false);
    await hold('dragenter');
    expect(active()).toBe(true);
    await hold('dragleave');
    expect(active()).toBe(false);
    await hold('dragover');
    expect(active()).toBe(true);
    await drop(dropped('notes', '/plugins/notes', true));
    expect(active()).toBe(false);
    expect(source().value).toBe('/plugins/notes');
  });

  it('renders the folder picker as a 32px icon button with a matching tooltip', async () => {
    render(AddPluginDialog, { open: true }, { plugins: [clientPinia] });
    await settle();
    const dialog = screen.getByRole('dialog');
    expect(dialog.classList.contains('ui-dialog--md')).toBe(true);
    expect(dialog.style.width).toBe('');
    expect(source().closest('.ui-input')!.classList.contains('ui-input--sm')).toBe(true);
    const browse = screen.getByRole('button', { name: msg('settings.plugins.browseFolder') });
    expect(browse.getAttribute('aria-label')).toBe('Choose folder');
    expect(browse.classList.contains('ui-icon-button--md')).toBe(true);
    expect(browse.querySelector('svg[data-icon="folder-jump"]')).not.toBeNull();
    expect(browse.parentElement).toBe(source().closest('.pp-input-row'));

    vi.useFakeTimers();
    try {
      document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      browse.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
      await vi.advanceTimersByTimeAsync(1000);
      const tooltip = screen.getByRole('tooltip');
      expect(textOf(tooltip)).toBe('Choose folder');
      expect(tooltip.classList.contains('ui-tip__bubble--arrow')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why the install failed until the address changes', async () => {
    let refuse = (_error: Error): void => {};
    api.installPlugin.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    render(AddPluginDialog, { open: true }, { plugins: [clientPinia] });
    await settle();
    typeInto(source(), '/plugins/empty');
    await settle();
    await press(msg('settings.plugins.install'));
    source().dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    await settle();
    expect(screen.getByRole('dialog').querySelector('.ui-drop-overlay')?.classList.contains('ui-drop-overlay--active')).toBe(false);
    await drop(dropped('board', '/plugins/board', true));
    expect(source().value).toBe('/plugins/empty');
    refuse(new Error('Plugin root does not exist: /plugins/empty'));
    await settle(8);
    expect(textOf(screen.getByRole('alert'))).toBe(msg('plugins.addPluginErrorNotFound'));
    typeInto(source(), '/plugins/other');
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    screen.getByText('Supports Git repos (including subdirectories), zip links, or local folders; select or drag a folder');
  });

  it('explains the accepted plugin sources in Chinese without a trailing period', async () => {
    render(AddPluginDialog, { open: true }, { locale: 'zh', plugins: [clientPinia] });
    await settle();
    expect(textOf(screen.getByRole('dialog').querySelector('.pp-custom-hint')!))
      .toBe('支持 Git 仓库（含子目录）、zip 链接或本地目录；可选择或拖拽目录');
  });

  it('asks before replacing a plugin that the user changed, and only then', async () => {
    installed = [plugin('board', { locallyModified: true }), plugin('notes')];
    await usePlugins().refresh(true);
    const target = (id: string): AppPluginCapabilities => ({ skills: [], mcpServers: [], target: { id, displayName: `New ${id}`, version: '1.0.0', hookCount: 0 } });
    api.installPlugin.mockImplementation(async (input) => plugin(typeof input === 'string' && input.endsWith('notes') ? 'notes' : 'board'));
    const onInstalled = vi.fn();
    render(AddPluginDialog, { open: true, onInstalled }, { plugins: [clientPinia] });
    await settle();

    api.previewPlugin.mockResolvedValueOnce(target('board'));
    typeInto(source(), '/plugins/board');
    await settle();
    await press(msg('settings.plugins.install'));
    expect(api.previewPlugin).toHaveBeenLastCalledWith({ source: '/plugins/board' });
    const warning = screen.getAllByRole('dialog').at(-1)!;
    expect(textOf(warning)).toContain('New board');
    expect(textOf(warning)).toContain(msg('settings.plugins.overwriteLocalWarningDesc'));
    expect(api.installPlugin).not.toHaveBeenCalled();
    getByRole(warning, 'button', { name: msg('common.cancel') }).click();
    await settle(8);
    expect(source().value).toBe('/plugins/board');
    expect(api.installPlugin).not.toHaveBeenCalled();

    let answer = (_answer: AppPluginCapabilities): void => {};
    api.previewPlugin.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    typeInto(source(), '/plugins/notes');
    await settle();
    await press(msg('settings.plugins.install'));
    expect(screen.getByRole('button', { name: msg('settings.plugins.browseFolder') }).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: msg('settings.plugins.install') })).toBeNull();
    answer(target('notes'));
    await settle(8);
    expect(api.installPlugin.mock.calls).toEqual([['/plugins/notes']]);
    expect(onInstalled).toHaveBeenCalledExactlyOnceWith('Plugin notes');
  });

  describe('while plugins may have pages of their own', () => {
    const lastDialog = () => screen.getAllByRole('dialog').at(-1)!;
    const runsOnComputer = msg('settings.plugins.localProcessWarningTitle');
    const waiting = (id: string, over: Partial<AppPluginSummary> = {}) =>
      plugin(id, { uiGovernance: governance({ pluginId: id, hasPendingPermissions: true, pendingPermissions: { sandbox: ['downloads'] } }), ...over });
    const onInstalled = vi.fn();
    const add = async (address: string) => {
      typeInto(source(), address);
      await settle();
      await press(msg('settings.plugins.install'));
    };

    beforeEach(async () => {
      api.listPluginsState.mockImplementation(async () => ({ plugins: installed, uiPluginsEnabled: true }));
      api.installPlugin.mockImplementation(async (input) => {
        const id = (typeof input === 'string' ? input : 'source' in input ? input.source : '').split('/').at(-1)!;
        const added = waiting(id);
        installed = [...installed.filter((item) => item.id !== id), added];
        return added;
      });
      api.removePlugin.mockImplementation(async (id) => {
        installed = installed.filter((item) => item.id !== id);
        return { ok: true };
      });
      render(AddPluginDialog, { open: true, onInstalled }, { plugins: [clientPinia] });
      await settle();
    });

    it('removes a new plugin again when the user refuses its permissions, but keeps one that was there before', async () => {
      installed = [plugin('board')];
      api.previewPlugin.mockResolvedValue({ skills: [], mcpServers: [] });
      await usePlugins().refresh(true);
      await add('/plugins/notes');
      expect(textOf(lastDialog())).toContain('Plugin notes');
      expect(onInstalled).not.toHaveBeenCalled();
      getByRole(lastDialog(), 'button', { name: msg('common.cancel') }).click();
      await settle(8);
      expect(api.removePlugin.mock.calls).toEqual([['notes']]);
      expect(usePlugins().state.installed.map(({ id }) => id)).toEqual(['board']);
      expect(onInstalled).not.toHaveBeenCalled();
      expect(source().value).toBe('/plugins/notes');

      await add('/plugins/board');
      expect(textOf(lastDialog())).toContain('Plugin board');
      getByRole(lastDialog(), 'button', { name: msg('common.cancel') }).click();
      await settle(8);
      expect(api.removePlugin).toHaveBeenCalledOnce();
      expect(usePlugins().state.installed.map(({ id }) => id)).toEqual(['board']);
      expect(onInstalled).toHaveBeenCalledExactlyOnceWith('Plugin board');
    });

    it.each<[string, Partial<AppPluginCapabilities>]>([
      ['the plugin', { trustLevel: 'local-process' }],
      ['its pages', { ui: { trustLevel: 'local-process' } as AppPluginCapabilities['ui'] }],
    ])('replaces a changed plugin that runs programs only after the user trusts it when %s asks for that', async (_who, asks) => {
      installed = [plugin('board', { locallyModified: true, uiGovernance: governance() })];
      await usePlugins().refresh(true);
      api.previewPlugin.mockResolvedValue({
        skills: [], mcpServers: [], target: { id: 'board', displayName: 'New board', version: '1.0.0', hookCount: 0 }, ...asks,
      });
      await add('/plugins/board');
      expect(textOf(lastDialog())).toContain(runsOnComputer);
      const agree = () => getByRole(lastDialog(), 'button', { name: msg('settings.plugins.permissionConfirmAction') });
      expect(agree().matches(':disabled')).toBe(true);
      getByRole(lastDialog(), 'checkbox').click();
      await settle();
      agree().click();
      await settle(8);
      expect(api.installPlugin.mock.calls).toEqual([
        [{ source: '/plugins/board', grantPermissions: true, trustLocalProcess: true }, { overwrite: true }],
      ]);
    });
  });
});
