// @vitest-environment jsdom
import { computed, createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { RevealInFolderKey, setProductTracker } from '../../../src/renderer/client/contracts';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import { DaemonApiError, type AppPluginSummary, type AppSkillEntriesQuery, type AppSkillEntry } from '../../../src/renderer/core/api';
import { initClientApi, onToast, resetClientApi, setKimiClientDeps } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { resolveSkillMarkdownLink, skillDirectoryOf, usePlugins, __resetPluginsForTests } from '../../../src/renderer/client/composables';

const fakes = vi.hoisted(() => ({
  workspaces: [
    { id: 'p-1', name: 'KC 项目 1', root: '/work/kimi-code' },
    { id: 'p-2', name: 'web-app', root: '/work/web-app' },
    { id: 'p-ssh', name: 'remote-box', root: '/srv/app', hostId: 'ssh-1' },
  ] as { id: string; name: string; root: string; hostId?: string }[],
  activeWorkspaceId: null as string | null,
  track: vi.fn(),
  toast: vi.fn(),
  macos: false,
}));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return {
    ...actual,
    get isMacosDesktop() {
      return fakes.macos;
    },
  };
});

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  return {
    ...actual,
    useKimiConnection: () => ({ connectEventsIfNeeded: vi.fn() }),
    useWorkspaceViews: () => ({
      workspacesView: computed(() => fakes.workspaces),
      visibleWorkspace: computed(() => fakes.workspaces.find((item) => item.id === fakes.activeWorkspaceId) ?? null),
    }),
  };
});

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/stores')>();
  return {
    ...actual,
    workspacesStore: () => ({ fsHome: null }),
    hostsStore: () => ({ hosts: [], unavailable: () => false }),
  };
});

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="mock-markdown">{{ text }}</div>' },
}));

import ExtensionsView from '../../../src/renderer/features/plugins/ExtensionsView.vue';
import { closeFileContextMenu, useFileContextMenuState } from '../../../src/renderer/features/chat/fileContextMenu';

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
  listSkillFiles: vi.fn(),
  readSkillFile: vi.fn(),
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
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')];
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

async function readTooltip(element: HTMLElement): Promise<string | undefined> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    vi.advanceTimersByTime(200);
  } finally {
    vi.useRealTimers();
  }
  await settle();
  return document.querySelector('.ui-tip__bubble')?.textContent ?? undefined;
}

let stopToastListener: (() => void) | undefined;

beforeEach(() => {
  setProductTracker({ track: (event, payload) => fakes.track(event, payload) });
  stopToastListener = onToast((event) => {
    if (event.type === 'show' && event.options !== undefined) {
      if (event.key === undefined) fakes.toast(event.options);
      else fakes.toast(event.options, event.key);
    }
  });
  vi.clearAllMocks();
  fakes.macos = false;
  fakes.activeWorkspaceId = null;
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
  let globalNotesEnabled = true;
  let globalNotesDeleted = false;
  apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      if (query.projectId === 'p-1') {
        return [
          skill({ name: 'project-notes', description: 'Project only', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', path: '/work/kimi-code/.kimi-code/skills/project-notes/SKILL.md' }),
          skill({ name: 'docs-notes', description: 'Docs folder', scope: 'project', projectId: 'p-1', projectDir: '/work/docs-site', path: '/work/docs-site/.kimi-code/skills/docs-notes/SKILL.md' }),
        ];
      }
      return globalNotesDeleted
        ? []
        : [skill({ name: 'global-notes', description: 'Global only', path: '/Users/me/.kimi-code/skills/global-notes/SKILL.md', enabled: globalNotesEnabled })];
    }
    return [
      skill({ name: 'acme-helper', description: 'From Acme', source: 'plugin', toggleable: false, path: '/plugins/acme/skills/acme-helper/SKILL.md', plugin: { id: 'acme', name: 'Acme Tools' } }),
      skill({ name: 'write-goal', description: 'Builtin goal helper', source: 'builtin', toggleable: false }),
    ];
  });
  apiMock.setSkillEntryEnabled.mockImplementation(async (path: string, enabled: boolean) => {
    if (path.includes('global-notes')) globalNotesEnabled = enabled;
    return skill({ name: path.includes('project-notes') ? 'project-notes' : 'global-notes', path, enabled });
  });
  apiMock.deleteSkillEntry.mockImplementation(async (path: string) => {
    if (path.includes('global-notes')) globalNotesDeleted = true;
    return { ok: true as const };
  });
  apiMock.listSkillFiles.mockImplementation(async (target: { path?: string; builtin?: string }) =>
    target.builtin !== undefined
      ? [{ path: 'SKILL.md', kind: 'file' }]
      : [
          { path: 'SKILL.md', kind: 'file' },
          { path: 'references', kind: 'directory' },
          { path: 'references/checklist.md', kind: 'file' },
        ],
  );
  apiMock.readSkillFile.mockImplementation(async (_target: unknown, file: string) => {
    const content = file === 'SKILL.md'
      ? '---\nname: global-notes\ndescription: Global only\n---\n\n# Global\n'
      : '# Checklist\n';
    return { path: file, content, encoding: 'utf-8', isBinary: false, size: content.length };
  });

  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  stopToastListener?.();
  setProductTracker({ track: () => {} });
  app?.unmount();
  app = null;
  resetClientApi();
  host.remove();
  document.body.innerHTML = '';
});

async function mountView(reveal?: (path: string) => Promise<boolean>): Promise<void> {
  app = createApp({ render: () => h(ExtensionsView) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  if (reveal !== undefined) app.provide(RevealInFolderKey, reveal);
  app.mount(host);
  await settle();
}

describe('ExtensionsView skills tab', () => {
  it('shows custom, plugin, and builtin groups with switches only on custom skills', async () => {
    installedPlugins.push({ ...pluginSummary('org-kit', 'Org Kit', true), managed: true });
    const defaultList = apiMock.listSkillEntries.getMockImplementation()!;
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      const entries = await defaultList(query);
      if (query?.sources?.includes('custom')) return entries;
      return [
        ...entries,
        skill({ name: 'org-helper', description: 'From Org', source: 'plugin', toggleable: false, path: '/plugins/org-kit/skills/org-helper/SKILL.md', plugin: { id: 'org-kit', name: 'Org Kit' } }),
      ];
    });
    await mountView();
    await openSkillsTab();

    const groupTitles = [...host.querySelectorAll('[data-skill-group] .ext-group-title')].map((el) => el.textContent?.trim());
    expect(groupTitles).toEqual(['自定义', '来自插件', '内置', '企业']);
    expect(group('custom')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('plugin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('builtin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('managed')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(rowByTitle('global-notes').querySelector('[role="switch"]')).not.toBeNull();
    expect(rowByTitle('acme-helper').querySelector('[role="switch"]')).toBeNull();
    expect(rowByTitle('write-goal').querySelector('[role="switch"]')).toBeNull();
  });

  it('collapses groups over five skills, keeps expansion across tabs and search, and resets after leaving the page', async () => {
    const customSkills = Array.from({ length: 5 }, (_, index) =>
      skill({ name: `custom-${index + 1}`, description: 'Custom', path: `/skills/custom-${index + 1}/SKILL.md` }),
    );
    const pluginSkills = Array.from({ length: 8 }, (_, index) =>
      skill({
        name: `plugin-skill-${index + 1}`,
        description: 'From Acme',
        source: 'plugin',
        toggleable: false,
        path: `/plugins/acme/skills/plugin-skill-${index + 1}/SKILL.md`,
        plugin: { id: 'acme', name: 'Acme Tools' },
      }),
    );
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) =>
      query?.sources?.includes('custom')
        ? customSkills
        : [...pluginSkills, skill({ name: 'write-goal', description: 'Builtin', source: 'builtin', toggleable: false })],
    );

    const active = ref(true);
    app = createApp({ render: () => h(ExtensionsView, { active: active.value }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();
    await openSkillsTab();

    const titles = (key: string) =>
      [...(group(key)?.querySelectorAll('.ext-item__name') ?? [])].map((el) => el.textContent?.trim());
    const toggle = () => group('plugin')!.querySelector<HTMLButtonElement>('.ext-toggle-row');

    expect(titles('custom')).toHaveLength(5);
    expect(group('custom')!.querySelector('.ext-toggle-row')).toBeNull();
    expect(titles('plugin')).toEqual(['plugin-skill-1', 'plugin-skill-2', 'plugin-skill-3', 'plugin-skill-4', 'plugin-skill-5']);
    expect(toggle()?.textContent?.trim()).toBe('展开更多（3）');

    toggle()!.click();
    await settle();
    expect(titles('plugin')).toHaveLength(8);
    expect(toggle()?.textContent?.trim()).toBe('收起');

    const clickKindTab = async (label: string) => {
      [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
        .find((tab) => tab.textContent?.includes(label))!
        .click();
      await settle();
    };
    await clickKindTab('MCP');
    await clickKindTab('技能');
    expect(titles('plugin')).toHaveLength(8);
    expect(toggle()?.textContent?.trim()).toBe('收起');

    const input = host.querySelector<HTMLInputElement>('.ext-search input')!;
    input.value = 'plugin-skill';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(titles('plugin')).toHaveLength(8);
    expect(toggle()).toBeNull();

    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(titles('plugin')).toHaveLength(8);
    expect(toggle()?.textContent?.trim()).toBe('收起');

    toggle()!.click();
    await settle();
    expect(titles('plugin')).toHaveLength(5);
    expect(toggle()?.textContent?.trim()).toBe('展开更多（3）');

    toggle()!.click();
    await settle();
    expect(titles('plugin')).toHaveLength(8);
    active.value = false;
    await settle();
    active.value = true;
    await settle();
    expect(titles('plugin')).toHaveLength(5);
    expect(toggle()?.textContent?.trim()).toBe('展开更多（3）');
  });

  it('shows scope-specific empty states for global and project custom skills', async () => {
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) =>
      query?.sources?.includes('custom')
        ? []
        : [skill({ name: 'write-goal', description: 'Builtin', source: 'builtin', toggleable: false })],
    );
    await mountView();
    await openSkillsTab();

    expect(group('custom')?.querySelector('.ext-inline-empty__title')?.textContent).toBe('暂无自定义技能');

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(group('custom')?.querySelector('.ext-group-title')?.textContent).toBe('KC 项目 1');
    expect(group('custom')?.querySelector('.ext-inline-empty__title')?.textContent).toBe('该项目暂无自定义技能');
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

    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project', 'global'], projectId: 'p-1' });
    expect(group('custom')?.textContent).toContain('project-notes');
    expect(group('custom')?.textContent).not.toContain('global-notes');
    expect(rowByTitle('project-notes').querySelector('.ext-source')?.textContent?.trim()).toBe('kimi-code');
    expect(rowByTitle('docs-notes').querySelector('.ext-source')?.textContent?.trim()).toBe('docs-site');
    expect(rowByTitle('docs-notes').querySelector('.ext-source')?.getAttribute('title')).toBe('/work/docs-site');

    rowByTitle('docs-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    expect(host.querySelector('.plugin-details__header')?.textContent).toBe('已安装 / 技能 / docs-notes');
    expect(host.querySelector('.skill-details__meta')?.textContent).toContain('项目 · KC 项目 1');
    expect(host.querySelector('.skill-details__meta')?.textContent).not.toContain('项目 · KC 项目 1 · docs-site');
    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();

    expect(group('plugin')?.textContent).toContain('acme-helper');
    expect(group('builtin')?.textContent).toContain('write-goal');
  });

  it('shows an error state instead of stale global skills when switching to a project whose skills fail to load', async () => {
    await mountView();
    await openSkillsTab();
    expect(rowByTitle('global-notes')).toBeDefined();

    const defaultList = apiMock.listSkillEntries.getMockImplementation()!;
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (query?.projectId === 'p-1') {
        throw new DaemonApiError({ code: 40001, msg: 'Invalid frontmatter in /work/kimi-code/.kimi-code/skills/notes/SKILL.md', requestId: 'req-9' });
      }
      return defaultList(query);
    });

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(host.querySelector('.ext-item__name')).toBeNull();
    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toContain('Invalid frontmatter in /work/kimi-code/.kimi-code/skills/notes/SKILL.md');

    apiMock.listSkillEntries.mockImplementation(defaultList);
    [...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')]
      .find((button) => button.textContent?.trim() === '重试')!
      .click();
    await settle();

    expect(rowByTitle('project-notes')).toBeDefined();
  });

  it('keeps skills and MCP project scopes independent', async () => {
    await mountView();
    await openSkillsTab();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('KC 项目 1');

    apiMock.listMcpEntries.mockClear();
    [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
      .find((tab) => tab.textContent?.includes('MCP'))!
      .click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('全局');
    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['global'] });

    [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
      .find((tab) => tab.textContent?.includes('技能'))!
      .click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent?.trim()).toBe('KC 项目 1');
  });

  it('toggles a custom skill by path and keeps it in the list', async () => {
    await mountView();
    await openSkillsTab();

    const toggle = rowByTitle('global-notes').querySelector<HTMLButtonElement>('[role="switch"]')!;
    toggle.click();
    await settle();

    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md', false);
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_item_action', {
      object_type: 'skill',
      target_id: 'global-notes',
      origin: 'custom',
      action: 'disable',
      outcome: 'ok',
    });
    const updated = rowByTitle('global-notes');
    expect(updated.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  });

  it('shows a retry toast when toggling fails', async () => {
    apiMock.setSkillEntryEnabled.mockRejectedValueOnce(new Error('disk full'));
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'danger',
      title: '停用失败，请稍后重试',
      actions: [expect.objectContaining({ label: '重试' })],
    }));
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

    expect((await openMenu('global-notes')).map((item) => item.textContent?.trim())).toEqual(['查看详情', '删除技能']);
    await closeMenu();

    const builtinItems = await openMenu('write-goal');
    expect(builtinItems.map((item) => item.textContent?.trim())).toEqual(['查看详情']);
    builtinItems[0]!.click();
    await settle();
    expect(host.querySelector('.skill-details__name')?.textContent).toBe('write-goal');
    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();

    const pluginItems = await openMenu('acme-helper');
    expect(pluginItems.map((item) => item.textContent?.trim())).toEqual(['查看详情', '管理所属插件']);
    expect(pluginItems.map((item) => item.querySelector('svg') !== null)).toEqual([true, true]);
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
    expect(host.querySelector('.skill-details__name')?.textContent).toBe('global-notes');

    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();

    const searchAfterClose = host.querySelector<HTMLInputElement>('.ext-search input')!;
    searchAfterClose.dispatchEvent(new Event('focus'));
    searchAfterClose.value = 'missing';
    searchAfterClose.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await settle();
    expect(host.querySelector('.ext-search__empty')?.textContent).toBe('没有找到相关结果');
    searchAfterClose.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();

    expect(host.querySelector('.ext-search-empty__title')?.textContent).toBe('没有匹配的技能');
  });

  it('opens full-page skill details with a file tree, markdown preview, read-failure retry, and source-specific chrome', async () => {
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();

    expect(host.querySelector('.plugin-details__header')?.textContent).toBe('已安装 / 技能 / global-notes');
    const details = host.querySelector<HTMLElement>('.skill-details')!;
    expect(details.querySelector('.skill-details__description')?.textContent).toBe('Global only');
    expect(details.querySelector('.skill-details__meta')?.textContent).toContain('全局');
    expect(details.querySelector('.skill-details__path')?.textContent).toBe('~/.kimi-code/skills/global-notes/SKILL.md');
    expect(details.querySelector('.skill-details [role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(details.querySelector('.skill-files__file-name')?.textContent).toBe('SKILL.md');
    expect(details.querySelector('.mock-markdown')?.textContent).toContain('name: global-notes');
    expect(details.textContent).not.toContain('checklist.md');

    [...details.querySelectorAll<HTMLButtonElement>('.skill-files__row-main')]
      .find((button) => button.textContent?.trim() === 'references')!
      .click();
    await settle();
    [...details.querySelectorAll<HTMLButtonElement>('.skill-files__row-main')]
      .find((button) => button.textContent?.trim() === 'checklist.md')!
      .click();
    await settle();
    expect(details.querySelector('.skill-files__file-name')?.textContent).toBe('checklist.md');
    expect(details.querySelector('.mock-markdown')?.textContent).toBe('# Checklist\n');

    apiMock.readSkillFile.mockRejectedValueOnce(new Error('EACCES'));
    [...details.querySelectorAll<HTMLButtonElement>('.skill-files__row-main')]
      .find((button) => button.textContent?.trim() === 'SKILL.md')!
      .click();
    await settle();
    expect(details.querySelector('.skill-files__error-title')?.textContent).toBe('无法读取 SKILL.md');
    expect(details.querySelector('.skill-files__bar-actions')).toBeNull();
    details.querySelector<HTMLButtonElement>('.skill-files__error button')!.click();
    await settle();
    expect(details.querySelector('.mock-markdown')?.textContent).toContain('# Global');

    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();
    rowByTitle('acme-helper').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    expect(host.querySelector('.skill-details__note')?.textContent).toBe('由插件 Acme Tools 提供，停用或删除请到插件详情');
    expect(host.querySelector('.skill-details__meta dd')?.textContent?.trim()).toBe('全局');
    expect(host.querySelector('.skill-details [role="switch"]')).toBeNull();
    expect(host.querySelector('.skill-details .ext-row-menu')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();
    rowByTitle('write-goal').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    expect(apiMock.listSkillFiles).toHaveBeenCalledWith({ builtin: 'write-goal' });
    expect(host.querySelector('.skill-details__meta dd')?.textContent?.trim()).toBe('全局');
    expect(host.querySelector('.skill-details__meta')?.textContent).not.toContain('文件路径');
    expect(host.querySelector('.skill-details .ext-row-menu')).toBeNull();
  });

  it('deletes a custom skill from its details page and returns to the list', async () => {
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    host.querySelector<HTMLButtonElement>('.skill-details .ext-row-menu .ui-icon-button')!.click();
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.skill-details .ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除技能')!
      .click();
    await settle();
    expect(document.body.querySelector('[role="dialog"] .confirm-dialog__message')?.textContent)
      .toBe('确定删除「global-notes」？将一并删除其本地文件，无法恢复');
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();

    expect(apiMock.deleteSkillEntry).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md');
    expect(host.querySelector('.skill-details')).toBeNull();
    expect(group('custom')?.querySelector('.ext-inline-empty__title')?.textContent).toBe('暂无自定义技能');
  });

  it('opens the owning plugin from a plugin skill details menu and hides the menu for builtin skills', async () => {
    await mountView();
    await openSkillsTab();

    rowByTitle('acme-helper').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    host.querySelector<HTMLButtonElement>('.skill-details .ext-row-menu .ui-icon-button')!.click();
    await settle();
    const items = [...host.querySelectorAll<HTMLButtonElement>('.skill-details .ext-row-menu__menu [role="menuitem"]')];
    expect(items.map((item) => item.textContent?.trim())).toEqual(['管理所属插件']);
    expect(items[0]!.querySelector('svg')).not.toBeNull();
    items[0]!.click();
    await settle();

    expect(host.querySelector('.skill-details')).toBeNull();
    expect(host.querySelector('.plugin-details')).not.toBeNull();
    expect(host.textContent).toContain('Acme Tools');

    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();
    await openSkillsTab();
    rowByTitle('write-goal').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    expect(host.querySelector('.skill-details .ext-row-menu')).toBeNull();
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
    expect([...document.body.querySelectorAll<HTMLElement>('.ext-row-menu__menu [role="menuitem"]')].map((item) => item.textContent?.trim())).not.toContain('删除技能');
    document.body.click();
    await settle();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    const deleteItem = [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除技能')!;
    expect(deleteItem).toBeDefined();
    deleteItem.click();
    await settle();

    const confirm = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(confirm.textContent).toContain('删除技能');
    expect(confirm.querySelector('.confirm-dialog__message')?.textContent)
      .toBe('确定删除「global-notes」？将一并删除其本地文件，无法恢复');

    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消')!.click();
    await settle();
    expect(apiMock.deleteSkillEntry).not.toHaveBeenCalled();
    expect(group('custom')?.textContent).toContain('global-notes');

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除技能')!
      .click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();

    expect(apiMock.deleteSkillEntry).toHaveBeenCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md');
    expect(group('custom')?.querySelector('.ext-inline-empty__title')?.textContent).toBe('暂无自定义技能');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已删除技能 global-notes' }));
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_item_action', {
      object_type: 'skill',
      target_id: 'global-notes',
      origin: 'custom',
      action: 'remove',
      outcome: 'ok',
    });
  });

  it('names the project in the delete confirmation for a project skill', async () => {
    await mountView();
    await openSkillsTab();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    rowByTitle('project-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除技能')!
      .click();
    await settle();

    const confirm = document.body.querySelector<HTMLElement>('.confirm-dialog__message')!.closest<HTMLElement>('[role="dialog"]')!;
    expect(confirm.textContent).toContain('删除技能');
    expect(confirm.querySelector('.confirm-dialog__message')?.textContent)
      .toBe('确定从项目「KC 项目 1」中删除「project-notes」？将一并删除其本地文件，无法恢复');

    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消')!.click();
    await settle();
    expect(apiMock.deleteSkillEntry).not.toHaveBeenCalled();
  });

  it('keeps the skill and shows an error toast when deletion fails', async () => {
    apiMock.deleteSkillEntry.mockRejectedValueOnce(new Error('permission denied'));
    await mountView();
    await openSkillsTab();

    rowByTitle('global-notes').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '删除技能')!
      .click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((item) => item.textContent?.trim() === '删除')!
      .click();
    await settle();

    expect(group('custom')?.textContent).toContain('global-notes');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'danger',
      title: '删除失败，文件可能被占用，请关闭后重试',
      actions: [expect.objectContaining({ label: '重试' })],
    }));
  });

  it('shows an info hint on a global skill shadowed by a plugin and keeps its switch usable in list and details', async () => {
    const globalPath = '/Users/me/.kimi-code/skills/deploy/SKILL.md';
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (query?.sources?.includes('custom')) {
        return [skill({
          name: 'deploy',
          description: 'Global deploy',
          path: globalPath,
          overriddenBy: { source: 'plugin', plugin: { id: 'acme', name: 'Acme Tools' } },
        })];
      }
      return [];
    });
    apiMock.setSkillEntryEnabled.mockResolvedValue(skill({ name: 'deploy', path: globalPath, enabled: false }));
    await mountView();
    await openSkillsTab();

    const row = rowByTitle('deploy');
    const info = row.querySelector<HTMLElement>('.ext-override-info')!;
    expect(info.getAttribute('aria-label')).toBe('插件 Acme Tools 里有同名技能，当前生效的是插件版本');
    expect(await readTooltip(info)).toBe('插件 Acme Tools 里有同名技能，当前生效的是插件版本');

    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    await settle();
    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith(globalPath, false);

    rowByTitle('deploy').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();
    expect(host.querySelector<HTMLElement>('.skill-details__name-line .ext-override-info')?.getAttribute('aria-label'))
      .toBe('插件 Acme Tools 里有同名技能，当前生效的是插件版本');
    expect(host.querySelector<HTMLButtonElement>('.skill-details__actions [role="switch"]')?.disabled).toBe(false);
  });

  it('shows an info hint on a global skill shadowed by the current project and keeps its switch usable', async () => {
    fakes.activeWorkspaceId = 'p-1';
    const globalPath = '/Users/me/.kimi-code/skills/deploy/SKILL.md';
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return [];
      return [skill({
        name: 'deploy',
        description: 'Global deploy',
        path: globalPath,
        overriddenBy: { source: 'custom', scope: 'project', projectId: 'p-1' },
      })];
    });
    apiMock.setSkillEntryEnabled.mockResolvedValue(skill({ name: 'deploy', path: globalPath, enabled: false }));
    await mountView();
    await openSkillsTab();

    const row = rowByTitle('deploy');
    const info = row.querySelector<HTMLElement>('.ext-override-info')!;
    expect(info.getAttribute('aria-label'))
      .toBe('「KC 项目 1」项目中存在同名 Skill，在该项目会话中当前同名全局 Skill 将被项目 Skill 覆盖');
    expect(await readTooltip(info))
      .toBe('「KC 项目 1」项目中存在同名 Skill，在该项目会话中当前同名全局 Skill 将被项目 Skill 覆盖');

    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    await settle();
    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith(globalPath, false);
  });

  it('shows an info hint after the source tag on a project skill overriding an enabled global one', async () => {
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return [];
      const global = skill({
        name: 'deploy',
        description: 'Global deploy',
        path: '/Users/me/.kimi-code/skills/deploy/SKILL.md',
      });
      if (query.projectId !== 'p-1') return [global];
      return [
        global,
        skill({
          name: 'deploy',
          description: 'Project deploy',
          scope: 'project',
          projectId: 'p-1',
          projectDir: '/work/kimi-code',
          path: '/work/kimi-code/.kimi-code/skills/deploy/SKILL.md',
        }),
      ];
    });
    await mountView();
    await openSkillsTab();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    const title = rowByTitle('deploy').querySelector<HTMLElement>('.ext-item__title')!;
    expect(
      [...title.querySelectorAll<HTMLElement>('.ext-item__name, .ext-source, .ext-override-info')]
        .map((item) => item.className),
    ).toEqual(['ext-item__name', 'ext-source', 'ext-override-info']);
    expect(await readTooltip(title.querySelector<HTMLElement>('.ext-override-info')!))
      .toBe('在该项目中会覆盖同名全局 Skill');

    rowByTitle('deploy').querySelector<HTMLElement>('.ext-item__main')!.click();
    await settle();
    const detailsInfo = host.querySelector<HTMLElement>('.skill-details__name-line .ext-override-info')!;
    expect(detailsInfo.getAttribute('aria-label')).toBe('在该项目中会覆盖同名全局 Skill');
    expect(host.querySelector<HTMLButtonElement>('.skill-details__actions [role="switch"]')!.disabled).toBe(false);
  });

  it('clears the override hint of a same-named extra skill after disabling the winning user skill', async () => {
    const userPath = '/Users/me/.kimi-code/skills/deploy/SKILL.md';
    const extraPath = '/Users/me/team-skills/deploy/SKILL.md';
    let userEnabled = true;
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return [];
      return [
        skill({ name: 'deploy', description: 'User deploy', path: userPath, enabled: userEnabled }),
        skill({
          name: 'deploy',
          description: 'Extra deploy',
          path: extraPath,
          ...(userEnabled ? { overriddenBy: { source: 'custom' as const, scope: 'global' as const } } : {}),
        }),
      ];
    });
    apiMock.setSkillEntryEnabled.mockImplementation(async (path: string, enabled: boolean) => {
      if (path === userPath) userEnabled = enabled;
      return skill({ name: 'deploy', path, enabled });
    });
    await mountView();
    await openSkillsTab();

    const rowByDesc = (desc: string) =>
      [...host.querySelectorAll<HTMLElement>('.ext-item')]
        .find((item) => item.querySelector('.ext-item__desc')?.textContent?.trim() === desc)!;
    const extraInfo = () => rowByDesc('Extra deploy').querySelector<HTMLElement>('.ext-override-info');
    expect(extraInfo()?.getAttribute('aria-label')).toBe('全局有同名技能，当前生效的是全局版本');
    expect(rowByDesc('Extra deploy').querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(false);

    rowByDesc('User deploy').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith(userPath, false);
    expect(extraInfo()).toBeNull();
    const extraToggle = rowByDesc('Extra deploy').querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(extraToggle.disabled).toBe(false);
    expect(extraToggle.getAttribute('aria-checked')).toBe('true');
  });

  it('hides project search for eight or fewer projects, echoes the selected project, and scopes fixed skills to it', async () => {
    await mountView();
    await openSkillsTab();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    const projectItem = [...host.querySelectorAll<HTMLButtonElement>('.ext-scope__menu .ui-menu-item')]
      .find((item) => item.textContent?.includes('项目'))!;
    projectItem.click();
    await settle();
    expect(host.querySelector('.ext-scope__submenu .ext-scope__search')).toBeNull();

    [...host.querySelectorAll<HTMLButtonElement>('.ext-scope__submenu .ui-menu-item')]
      .find((item) => item.textContent?.includes('KC 项目 1'))!
      .click();
    await settle();

    expect(host.querySelector('.ext-scope__trigger')?.textContent).toContain('KC 项目 1');
    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    expect(host.querySelector('.ext-scope__menu .ext-scope__meta')?.textContent).toBe('KC 项目 1');
    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['plugin', 'builtin'], projectId: 'p-1' });
  });

  it('highlights the matching part of project names when searching in the scope menu', async () => {
    const original = fakes.workspaces;
    fakes.workspaces = [
      { id: 'p-moon', name: 'moonsec-scanner', root: '/work/moonsec-scanner' },
      ...Array.from({ length: 8 }, (_, index) => ({ id: `p-${index}`, name: `project-${index}`, root: `/work/project-${index}` })),
    ];
    try {
      await mountView();
      await openSkillsTab();

      host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
      await settle();
      [...host.querySelectorAll<HTMLButtonElement>('.ext-scope__menu .ui-menu-item')]
        .find((item) => item.textContent?.includes('项目'))!
        .click();
      await settle();

      const input = host.querySelector<HTMLInputElement>('.ext-scope__submenu .ext-scope__search input')!;
      input.value = 'MOON';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();

      const items = [...host.querySelectorAll<HTMLElement>('.ext-scope__submenu .ext-scope__project-name')];
      expect(items.map((item) => item.textContent)).toEqual(['moonsec-scanner']);
      expect(items[0]!.querySelector('.ext-scope__match')?.textContent).toBe('moon');
    } finally {
      fakes.workspaces = original;
    }
  });

  it('routes skill markdown links: references open in preview, web links use the system browser, and other paths only open the file menu', async () => {
    const openExternal = vi.fn(async () => undefined);
    const desktopWindow = window as Window & { kimiDesktop?: { openExternal?: (url: string) => Promise<void> } };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    desktopWindow.kimiDesktop = { openExternal };
    const fileMenu = useFileContextMenuState();
    closeFileContextMenu();

    const renderLinks = (): Record<string, HTMLAnchorElement> => {
      const markdown = host.querySelector<HTMLElement>('.skill-files__markdown .mock-markdown')!;
      markdown.innerHTML = [
        '<a data-link="ref" href="references/checklist.md#step">ref</a>',
        '<a data-link="missing" href="references/missing.md">missing</a>',
        '<a data-link="escape" href="../../secret.md">escape</a>',
        '<a data-link="abs" href="/etc/hosts">abs</a>',
        '<a data-link="web" href="https://example.com/docs">web</a>',
        '<a data-link="mail" href="mailto:a@example.com">mail</a>',
      ].join('');
      return Object.fromEntries(
        [...markdown.querySelectorAll<HTMLAnchorElement>('a')].map((a) => [a.dataset.link!, a]),
      );
    };
    const click = (el: Element): boolean =>
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const rightClick = (el: Element): boolean =>
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 24 }));

    try {
      await mountView();
      await openSkillsTab();
      rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
      await settle();

      let links = renderLinks();
      expect(click(links.ref!)).toBe(false);
      await settle();
      expect(host.querySelector('.skill-files__file-name')?.textContent).toBe('checklist.md');
      expect(host.querySelector('.skill-files__row.is-selected')?.getAttribute('data-path')).toBe('references/checklist.md');

      [...host.querySelectorAll<HTMLButtonElement>('.skill-files__row-main')]
        .find((button) => button.textContent?.trim() === 'SKILL.md')!
        .click();
      await settle();

      links = renderLinks();
      expect(click(links.web!)).toBe(false);
      expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/docs');
      expect(openSpy).not.toHaveBeenCalled();

      delete desktopWindow.kimiDesktop;
      expect(click(links.web!)).toBe(false);
      expect(openSpy).toHaveBeenCalledExactlyOnceWith('https://example.com/docs', '_blank', 'noopener,noreferrer');

      expect(click(links.missing!)).toBe(false);
      expect(click(links.escape!)).toBe(false);
      expect(click(links.abs!)).toBe(false);
      expect(click(links.mail!)).toBe(false);
      expect(host.querySelector('.skill-files__file-name')?.textContent).toBe('SKILL.md');
      expect(openSpy).toHaveBeenCalledTimes(1);

      expect(rightClick(links.escape!)).toBe(false);
      expect(fileMenu.open).toBe(true);
      expect(fileMenu.path).toBe('/Users/me/.kimi-code/secret.md');
      expect(fileMenu.allowAddToChat).toBe(false);
      closeFileContextMenu();

      expect(rightClick(links.abs!)).toBe(false);
      expect(fileMenu.open).toBe(true);
      expect(fileMenu.path).toBe('/etc/hosts');
      closeFileContextMenu();

      expect(rightClick(links.ref!)).toBe(false);
      expect(fileMenu.open).toBe(true);
      expect(fileMenu.path).toBe('/Users/me/.kimi-code/skills/global-notes/references/checklist.md');
      closeFileContextMenu();

      expect(rightClick(links.mail!)).toBe(true);
      expect(fileMenu.open).toBe(false);
    } finally {
      closeFileContextMenu();
      delete desktopWindow.kimiDesktop;
      openSpy.mockRestore();
    }
  });

  it('reveals skill files in the folder from the preview header and tree rows on desktop', async () => {
    fakes.macos = true;
    const reveal = vi.fn(async () => true);
    await mountView(reveal);
    await openSkillsTab();
    rowByTitle('global-notes').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await settle();

    const details = host.querySelector<HTMLElement>('.skill-details')!;
    details.querySelector<HTMLButtonElement>('.skill-files__bar-actions [aria-label="在文件夹中显示"]')!.click();
    await settle();
    expect(reveal).toHaveBeenLastCalledWith('/Users/me/.kimi-code/skills/global-notes/SKILL.md');

    [...details.querySelectorAll<HTMLButtonElement>('.skill-files__row-main')]
      .find((button) => button.textContent?.trim() === 'references')!
      .click();
    await settle();
    details.querySelector<HTMLButtonElement>('[data-path="references/checklist.md"] .skill-files__row-action')!.click();
    await settle();
    expect(reveal).toHaveBeenLastCalledWith('/Users/me/.kimi-code/skills/global-notes/references/checklist.md');
    expect(details.querySelector('.skill-files__file-name')?.textContent).toBe('SKILL.md');

    reveal.mockResolvedValueOnce(false);
    details.querySelector<HTMLButtonElement>('.skill-files__bar-actions [aria-label="在文件夹中显示"]')!.click();
    await settle();
    expect(fakes.toast).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'danger', title: '无法打开所在文件夹' }));
  });
});

describe('resolveSkillMarkdownLink', () => {
  const posixDir = '/Users/me/.kimi-code/skills/demo';

  it('resolves relative links against the current file and keeps them inside the skill', () => {
    expect(resolveSkillMarkdownLink('./references/a%20b.md#top', 'SKILL.md', posixDir))
      .toEqual({ kind: 'skill-file', path: 'references/a b.md' });
    expect(resolveSkillMarkdownLink('../SKILL.md', 'references/guide.md', posixDir))
      .toEqual({ kind: 'skill-file', path: 'SKILL.md' });
    expect(resolveSkillMarkdownLink('references/', 'SKILL.md', posixDir))
      .toEqual({ kind: 'skill-file', path: 'references' });
    expect(resolveSkillMarkdownLink('../SKILL.md', 'references/guide.md'))
      .toEqual({ kind: 'skill-file', path: 'SKILL.md' });
  });

  it('turns escaping, absolute, tilde, and file URLs into local paths', () => {
    expect(resolveSkillMarkdownLink('../../shared/x.md', 'references/guide.md', posixDir))
      .toEqual({ kind: 'local-path', path: '/Users/me/.kimi-code/skills/shared/x.md' });
    expect(resolveSkillMarkdownLink('..\\..\\shared\\x.md', 'SKILL.md', 'C:\\Users\\me\\skills\\demo'))
      .toEqual({ kind: 'local-path', path: 'C:\\Users\\me\\shared\\x.md' });
    expect(resolveSkillMarkdownLink('/etc/./a/../hosts', 'SKILL.md', posixDir))
      .toEqual({ kind: 'local-path', path: '/etc/hosts' });
    expect(resolveSkillMarkdownLink('C:\\work\\a.md', 'SKILL.md', posixDir))
      .toEqual({ kind: 'local-path', path: 'C:\\work\\a.md' });
    expect(resolveSkillMarkdownLink('~\\notes\\a.md', 'SKILL.md', posixDir))
      .toEqual({ kind: 'local-path', path: '~/notes/a.md' });
    expect(resolveSkillMarkdownLink('file:///Users/me/a%20b.md', 'SKILL.md', posixDir))
      .toEqual({ kind: 'local-path', path: '/Users/me/a b.md' });
    expect(resolveSkillMarkdownLink('../outside.md', 'SKILL.md')).toEqual({ kind: 'blocked' });
  });

  it('classifies web links, anchors, and unsupported schemes', () => {
    expect(resolveSkillMarkdownLink('https://example.com/a', 'SKILL.md', posixDir))
      .toEqual({ kind: 'external', url: 'https://example.com/a' });
    expect(resolveSkillMarkdownLink('//example.com/a', 'SKILL.md', posixDir))
      .toEqual({ kind: 'external', url: 'https://example.com/a' });
    expect(resolveSkillMarkdownLink('#%E9%93%81%E5%BE%8B', 'SKILL.md', posixDir))
      .toEqual({ kind: 'anchor', id: '铁律' });
    expect(resolveSkillMarkdownLink('mailto:a@example.com', 'SKILL.md', posixDir)).toEqual({ kind: 'blocked' });
    expect(resolveSkillMarkdownLink('javascript:alert(1)', 'SKILL.md', posixDir)).toEqual({ kind: 'blocked' });
    expect(resolveSkillMarkdownLink('', 'SKILL.md', posixDir)).toEqual({ kind: 'blocked' });
    expect(skillDirectoryOf('C:\\Users\\me\\skills\\demo\\SKILL.md')).toBe('C:\\Users\\me\\skills\\demo');
    expect(skillDirectoryOf('/Users/me/skills/demo/SKILL.md')).toBe('/Users/me/skills/demo');
  });
});
