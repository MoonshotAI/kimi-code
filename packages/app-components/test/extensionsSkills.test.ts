// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type { AppPluginSummary, AppSkillEntriesQuery, AppSkillEntry } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { usePlugins, __resetPluginsForTests } from '@moonshot-ai/app-client/composables';
import { RevealInFolderKey } from '@moonshot-ai/app-client/contracts';

const fakes = vi.hoisted(() => ({
  workspaces: [
    { id: 'p-1', name: 'KC 项目 1', root: '/work/kimi-code' },
    { id: 'p-2', name: 'web-app', root: '/work/web-app' },
    { id: 'p-ssh', name: 'remote-box', root: '/srv/app', hostId: 'ssh-1' },
  ],
  track: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@moonshot-ai/app-client/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/stores')>();
  return {
    ...actual,
    workspacesStore: () => ({ workspacesView: fakes.workspaces }),
    hostsStore: () => ({ hosts: [], unavailable: () => false }),
  };
});

vi.mock('@moonshot-ai/app-client/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/contracts')>();
  return {
    ...actual,
    track: (event: string, payload?: Record<string, unknown>) => fakes.track(event, payload),
  };
});

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    connectEventsIfNeeded: vi.fn(),
    toast: (options: unknown) => fakes.toast(options),
  };
});

import ExtensionsView from '../src/extensions/ExtensionsView.vue';

const apiMock = {
  listPluginMarketplace: vi.fn(),
  listPlugins: vi.fn(),
  listCapabilities: vi.fn(),
  getPluginInfo: vi.fn(),
  inspectMcpAuthStatuses: vi.fn(),
  listMcpEntries: vi.fn(),
  listSkillEntries: vi.fn(),
  setSkillEntryEnabled: vi.fn(),
  deleteSkillEntry: vi.fn(),
};

setKimiClientDeps({ t: (key) => key });

let app: App | null = null;
let host: HTMLDivElement;
let installedPlugins: AppPluginSummary[];

function pluginSummary(id: string, displayName: string, enabled: boolean, skillCount = 1): AppPluginSummary {
  return {
    id,
    displayName,
    enabled,
    state: 'ok',
    skillCount,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'marketplace',
    installedAt: '2026-01-01T00:00:00Z',
  };
}

function skill(overrides: Partial<AppSkillEntry>): AppSkillEntry {
  return {
    name: 'skill',
    description: 'A skill',
    source: 'custom',
    scope: 'global',
    enabled: true,
    toggleable: true,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await nextTick();
}

async function openSkillsTab(): Promise<void> {
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('.ext-page-tab')];
  tabs.find((tab) => tab.textContent?.trim() === '已安装')!.click();
  await settle();
  const kindTabs = [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')];
  kindTabs.find((tab) => tab.textContent?.includes('技能'))!.click();
  await settle();
}

function group(key: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-skill-group="${key}"]`);
}

function rowByTitle(title: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>('.ext-item')]
    .find((item) => item.querySelector('.ext-item__name')?.textContent?.trim() === title);
  expect(row, title).toBeDefined();
  return row!;
}

beforeEach(() => {
  vi.clearAllMocks();
  initClientApi(createFakeKimiWebApi(apiMock as never));
  fakes.track.mockReset();
  fakes.toast.mockReset();
  __resetPluginsForTests();
  const plugins = usePlugins();
  plugins.state.installed = [];
  plugins.state.entries = [];
  plugins.state.capabilities = [];
  plugins.state.loaded = false;
  plugins.state.unsupported = false;
  plugins.state.capabilitiesUnsupported = false;

  installedPlugins = [pluginSummary('acme', 'Acme Tools', true)];
  apiMock.listPluginMarketplace.mockResolvedValue([]);
  apiMock.listPlugins.mockImplementation(async () => installedPlugins);
  apiMock.listCapabilities.mockResolvedValue([]);
  apiMock.inspectMcpAuthStatuses.mockResolvedValue([]);
  apiMock.listMcpEntries.mockResolvedValue([]);
  apiMock.getPluginInfo.mockImplementation(async (id: string) => ({
    skills: [{ name: `${id}-skill`, description: 'Declared skill' }],
    mcpServers: [],
  }));
  apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      if (query.projectId === 'p-1') {
        return [
          skill({ name: 'project-notes', description: 'Project only', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', path: '/work/kimi-code/.kimi-code/skills/project-notes/SKILL.md' }),
          skill({ name: 'docs-notes', description: 'Docs folder', scope: 'project', projectId: 'p-1', projectDir: '/work/docs-site', path: '/work/docs-site/.kimi-code/skills/docs-notes/SKILL.md' }),
        ];
      }
      return [
        skill({ name: 'global-notes', description: 'Global only', path: '/Users/me/.kimi-code/skills/global-notes/SKILL.md' }),
      ];
    }
    return [
      skill({ name: 'acme-helper', description: 'From Acme', source: 'plugin', toggleable: false, path: '/plugins/acme/skills/acme-helper/SKILL.md', plugin: { id: 'acme', name: 'Acme Tools' } }),
      skill({ name: 'write-goal', description: 'Builtin goal helper', source: 'builtin', toggleable: false }),
    ];
  });
  apiMock.setSkillEntryEnabled.mockImplementation(async (path: string, enabled: boolean) =>
    skill({ name: path.includes('project-notes') ? 'project-notes' : 'global-notes', path, enabled }),
  );
  apiMock.deleteSkillEntry.mockResolvedValue({ ok: true });

  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  resetClientApi();
  host.remove();
  document.body.innerHTML = '';
});

async function mountView(options: { revealInFolder?: (path: string) => Promise<boolean> } = {}): Promise<void> {
  app = createApp({ render: () => h(ExtensionsView) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  if (options.revealInFolder !== undefined) {
    app.provide(RevealInFolderKey, options.revealInFolder);
  }
  app.mount(host);
  await settle();
}

describe('ExtensionsView skills tab', () => {
  it('shows custom, plugin, and builtin groups without counts or an add-skill action', async () => {
    await mountView();
    await openSkillsTab();

    expect(host.querySelector('.ext-add-btn')).toBeNull();
    expect(host.textContent).not.toContain('添加技能');
    expect(host.querySelector('.ext-group-title__count')).toBeNull();
    expect(group('custom')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('plugin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('builtin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(rowByTitle('global-notes').querySelector('[role="switch"]')).not.toBeNull();
    expect(rowByTitle('acme-helper').querySelector('[role="switch"]')).toBeNull();
    expect(rowByTitle('write-goal').querySelector('[role="switch"]')).toBeNull();
    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('全局');
  });

  it('shows an empty custom section without any upload action', async () => {
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) =>
      query?.sources?.includes('custom') ? [] : [],
    );
    await mountView();
    await openSkillsTab();

    expect(group('custom')?.textContent).toContain('还没有自定义技能');
    expect(host.textContent).not.toContain('添加技能');
  });

  it('switches between global and one local project while keeping plugin and builtin groups', async () => {
    await mountView();
    await openSkillsTab();
    apiMock.listSkillEntries.mockClear();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();

    const projectLabels = [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')]
      .map((item) => item.textContent?.trim());
    expect(projectLabels).toEqual(['KC 项目 1', 'web-app']);

    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project'], projectId: 'p-1' });
    expect(group('custom')?.textContent).toContain('project-notes');
    expect(group('custom')?.textContent).not.toContain('global-notes');
    expect(rowByTitle('project-notes').querySelector('.ext-tag')?.textContent?.trim()).toBe('kimi-code');
    expect(rowByTitle('docs-notes').querySelector('.ext-tag')?.textContent?.trim()).toBe('docs-site');
    expect(rowByTitle('docs-notes').querySelector('.ext-tag')?.getAttribute('title')).toBe('/work/docs-site');

    rowByTitle('docs-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    const dialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    expect(dialog.textContent).toContain('项目 · KC 项目 1');
    expect(dialog.textContent).not.toContain('项目 · KC 项目 1 · docs-site');
    dialog.querySelector<HTMLButtonElement>('.ui-dialog__close')!.click();
    await settle();

    expect(group('plugin')?.textContent).toContain('acme-helper');
    expect(group('builtin')?.textContent).toContain('write-goal');
  });

  it('shows only Global in the scope menu when there are no local projects', async () => {
    const saved = fakes.workspaces.splice(0);
    try {
      await mountView();
      await openSkillsTab();

      host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
      await settle();

      const items = [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')]
        .map((item) => item.textContent?.trim());
      expect(items).toEqual(['全局']);
    } finally {
      fakes.workspaces.push(...saved);
    }
  });

  it('titles the custom group with the selected project and keeps skills and MCP scopes independent', async () => {
    await mountView();
    await openSkillsTab();

    expect(group('custom')?.querySelector('.ext-group-title')?.textContent?.trim()).toBe('自定义');

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('KC 项目 1');
    expect(group('custom')?.querySelector('.ext-group-title')?.textContent?.trim()).toBe('KC 项目 1');

    apiMock.listMcpEntries.mockClear();
    [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
      .find((tab) => tab.textContent?.includes('MCP'))!
      .click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('全局');
    expect(host.querySelector('[data-mcp-group="custom"] .ext-group-title')?.textContent?.trim()).toBe('自定义服务器');
    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['global'] });

    [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
      .find((tab) => tab.textContent?.includes('技能'))!
      .click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('KC 项目 1');
    expect(group('custom')?.querySelector('.ext-group-title')?.textContent?.trim()).toBe('KC 项目 1');
  });

  it('toggles a custom skill by path, dims the row, and keeps it in the list', async () => {
    await mountView();
    await openSkillsTab();

    const toggle = rowByTitle('global-notes').querySelector<HTMLButtonElement>('[role="switch"]')!;
    toggle.click();
    await settle();

    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md', false);
    const updated = rowByTitle('global-notes');
    expect(updated.classList.contains('ext-item--dimmed')).toBe(true);
    expect(updated.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(fakes.track).toHaveBeenCalledWith('extensions_manage_action', {
      object_type: 'skill',
      origin: 'custom',
      scope: 'global',
      action: 'disable',
    });
  });

  it('shows a toast when toggling fails', async () => {
    apiMock.setSkillEntryEnabled.mockRejectedValue(new Error('disk full'));
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger', message: 'disk full' }));
  });

  it('offers details and path actions for custom skills, and jumps to plugin details from a plugin skill', async () => {
    await mountView();
    await openSkillsTab();

    const closeMenu = async () => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await settle();
    };
    const openMenu = async (title: string) => {
      const row = rowByTitle(title);
      row.querySelector<HTMLButtonElement>('.ext-row-menu .ui-icon-button')!.click();
      await settle();
      return [...row.querySelectorAll<HTMLElement>('.ext-row-menu__menu .ui-menu-item')];
    };

    expect((await openMenu('global-notes')).map((item) => item.textContent?.trim())).toEqual(['查看详情', '复制路径', '删除']);
    await closeMenu();

    expect((await openMenu('write-goal')).map((item) => item.textContent?.trim())).toEqual(['查看详情']);
    await closeMenu();

    const pluginItems = await openMenu('acme-helper');
    expect(pluginItems.map((item) => item.textContent?.trim())).toEqual(['查看详情', '管理所属插件']);
    pluginItems[1]!.click();
    await settle();

    expect(host.querySelector('.plugin-details')).not.toBeNull();
    expect(host.textContent).toContain('Acme Tools');
  });

  it('shows skill suggestions while typing, opens details on pick, and filters on Enter', async () => {
    await mountView();
    await openSkillsTab();

    const input = host.querySelector<HTMLInputElement>('.ext-search input')!;
    input.value = 'global';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    expect(host.querySelector('.ext-search__suggestion-title')?.textContent).toBe('global-notes');
    host.querySelector<HTMLButtonElement>('.ext-search__suggestion')!.click();
    await settle();
    expect(document.querySelector('.ui-dialog__title')?.textContent).toBe('global-notes');

    document.querySelector<HTMLButtonElement>('.ui-dialog__close')!.click();
    await settle();

    const searchAfterClose = host.querySelector<HTMLInputElement>('.ext-search input')!;
    searchAfterClose.dispatchEvent(new Event('focus'));
    searchAfterClose.value = 'missing';
    searchAfterClose.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await settle();
    expect(host.querySelector('.ext-search__menu')).toBeNull();
    searchAfterClose.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();

    expect(host.querySelector('.ext-search-empty__title')?.textContent).toBe('没有找到「missing」相关的技能');
  });

  it('shows skill details with selectable path on web and a reveal-in-folder button on desktop', async () => {
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();

    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Global only');
    expect(dialog.textContent).toContain('全局');
    expect(dialog.textContent).toContain('已启用');
    expect(dialog.textContent).toContain('/Users/me/.kimi-code/skills/global-notes/SKILL.md');
    expect(dialog.querySelector('[aria-label="在文件夹中显示"]')).toBeNull();

    app?.unmount();
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.append(host);

    const revealInFolder = vi.fn(async () => true);
    await mountView({ revealInFolder });
    await openSkillsTab();
    rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();

    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.querySelector<HTMLButtonElement>('[aria-label="在文件夹中显示"]')!.click();
    await settle();
    expect(revealInFolder).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md');

    dialog.querySelector<HTMLElement>('.ui-dialog__close')?.click();
    await settle();
    rowByTitle('write-goal').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    const builtinDialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(builtinDialog.textContent).not.toContain('文件路径');
  });

  it('hides skills of a disabled plugin from the list', async () => {
    installedPlugins = [pluginSummary('acme', 'Acme Tools', false, 1)];
    await mountView();
    await openSkillsTab();

    expect(host.textContent).not.toContain('acme-helper');
    expect(host.textContent).not.toContain('插件已停用');
  });

  it('deletes a custom skill after confirmation and keeps non-custom skills without a delete action', async () => {
    await mountView();
    await openSkillsTab();

    rowByTitle('acme-helper').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    expect([...document.body.querySelectorAll<HTMLElement>('.ext-row-menu__menu [role="menuitem"]')].map((item) => item.textContent?.trim())).not.toContain('删除');
    document.body.click();
    await settle();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    const deleteItem = [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除')!;
    expect(deleteItem).toBeDefined();
    deleteItem.click();
    await settle();

    const confirm = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(confirm.textContent).toContain('删除技能');
    expect(confirm.textContent).toContain('将从全局删除「global-notes」，并移除 ~/.kimi-code/skills/global-notes，无法恢复。');

    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消')!.click();
    await settle();
    expect(apiMock.deleteSkillEntry).not.toHaveBeenCalled();
    expect(group('custom')?.textContent).toContain('global-notes');

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();

    expect(apiMock.deleteSkillEntry).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md');
    expect(group('custom')?.textContent).not.toContain('global-notes');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '删除成功' }));
    expect(fakes.track).toHaveBeenCalledWith('extensions_manage_action', {
      object_type: 'skill',
      origin: 'custom',
      scope: 'global',
      action: 'delete',
    });
  });

  it('keeps the skill and shows an error toast when deletion fails', async () => {
    apiMock.deleteSkillEntry.mockRejectedValueOnce(new Error('permission denied'));
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();

    expect(group('custom')?.textContent).toContain('global-notes');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger', title: '删除失败', message: 'permission denied' }));
  });
});
