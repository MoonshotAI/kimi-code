// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { useContextInspector, useSessionInfoModuleLayout } from '../../src/renderer/core/composables';
import { STORAGE_KEYS, safeGetJson } from '../../src/renderer/core/lib/storage';
import {
  defaultSessionInfoModuleOrder,
  loadSessionInfoModuleLayout,
  mergeSessionInfoModuleOrder,
  moveSessionInfoModuleKey,
  type SessionInfoModuleLayout,
} from '../../src/renderer/core/lib/sessionInfoModules';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { UiPluginSessionCardEntry } from '../../src/renderer/client/plugins';
import type { PanelTab } from '../../src/renderer/client/composables';
import type { SessionFolderInfoRow } from '../../src/renderer/client/stores';
import type { PanelLauncherItem } from '../../src/renderer/lib/panelLauncher';

const fakes = vi.hoisted(() => ({
  rows: [] as SessionFolderInfoRow[],
  setSessionCards: (_cards: UiPluginSessionCardEntry[]) => {},
}));

vi.mock('../../src/renderer/client/stores', () => ({
  sessionsStore: () => ({ sessions: [], workspaceIdForSession: () => '' }),
  workspacesStore: () => ({ workspaceIdForSession: () => '' }),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const { toRef } = await import('vue');
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useSessionInfo: () => ({
      ...sessionInfoMock,
      rows: () => fakes.rows,
      foldersForSession: () => fakes.rows.map(row => ({ path: row.path, primary: row.primary })),
    }),
    useWorkspaceViews: () => ({ mergedWorkspaces: toRef(() => []) }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const { computed, ref } = await import('vue');
  const sessionCards = ref<UiPluginSessionCardEntry[]>([]);
  fakes.setSessionCards = (cards) => {
    sessionCards.value = cards;
  };
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    useUiPlugins: () => ({
      ...actual.useUiPlugins(),
      sessionCards: computed(() => sessionCards.value),
      panels: computed(() => []),
      ensureSessionCardFrame: vi.fn(),
      teardownSessionCardFrame: vi.fn(),
      registerSessionCardIframeWindow: vi.fn(),
    }),
  };
});

import SessionInfoPanel from '../../src/renderer/components/chat/SessionInfoPanel.vue';
import SessionInfoContext from '../../src/renderer/components/chat/SessionInfoContext.vue';
import SessionInfoFolder from '../../src/renderer/components/chat/SessionInfoFolder.vue';
import SessionInfoSidebarSetting from '../../src/renderer/features/settings/SessionInfoSidebarSetting.vue';

const sessionInfoMock = {
  contextState: () => undefined,
  observe: vi.fn(),
  unobserve: vi.fn(),
  observeContext: vi.fn(),
  unobserveContext: vi.fn(),
  refreshContext: vi.fn(),
  refresh: vi.fn(),
  refreshing: () => false,
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  localStorage.clear();
  useContextInspector().setContextInspectorEnabled(false);
  useSessionInfoModuleLayout().resetLayout();
  fakes.rows = [];
  fakes.setSessionCards([]);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  useContextInspector().setContextInspectorEnabled(false);
  useSessionInfoModuleLayout().resetLayout();
  localStorage.clear();
});

function folderRow(path = '/home/dev/acme-web', primary = true): SessionFolderInfoRow {
  return {
    path,
    primary,
    state: {
      status: 'ready',
      value: {
        branch: 'feat/checkout-flow',
        upstream: 'origin/feat/checkout-flow',
        detached: false,
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 0,
        deletions: 0,
        pullRequest: null,
      },
    },
  };
}

function card(key: string, title: string): UiPluginSessionCardEntry {
  return {
    key,
    pluginId: key.split(':')[0] ?? key,
    id: key.split(':')[1] ?? key,
    title,
    order: 1,
    data: { rows: [{ label: '状态', value: '正常' }] },
  };
}

const tabs: PanelTab[] = [
  { id: 't1', type: 'diff', title: '改动' },
  { id: 't2', type: 'file', title: 'src/components/SearchBar.tsx' },
];

const available: PanelLauncherItem[] = [
  { type: 'browser', icon: 'browser', label: '浏览器', keys: [], disabled: false },
  { type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false },
];

async function mountTogether(panelProps: Record<string, unknown> = {}): Promise<HTMLDivElement> {
  fakes.rows = [folderRow()];
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => [
      h(SessionInfoPanel, { sessionId: 's1', mode: 'sidebar', tabs, available, ...panelProps }),
      h(SessionInfoSidebarSetting),
    ],
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await nextTick();
  await nextTick();
  return host;
}

function renderedOrder(root: ParentNode): string[] {
  const body = root.querySelector('.si-body');
  if (!body) return [];
  return Array.from(body.children).flatMap((el) => {
    if (el.classList.contains('si-folders')) return ['folders'];
    if (el.classList.contains('si-context')) return ['context'];
    if (el.classList.contains('sipc')) {
      const cardKey = el.querySelector('[data-plugin-card]')?.getAttribute('data-plugin-card');
      return cardKey ? [`card:${cardKey}`] : [];
    }
    if (el.classList.contains('sit')) {
      return el.querySelector('.sit-label')?.textContent === '已打开标签页'
        ? ['opened-tabs']
        : ['available-tabs'];
    }
    return [`unknown:${el.className}`];
  });
}

function settingRow(root: ParentNode, key: string): HTMLElement {
  const row = root.querySelector<HTMLElement>(`[data-item-key="${key}"]`);
  if (!row) throw new Error(`Missing settings row ${key}`);
  return row;
}

async function clickSelector(root: ParentNode, selector: string): Promise<void> {
  const button = root.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`Missing button ${selector}`);
  button.click();
  await nextTick();
}

describe('sessionInfoModules model and storage', () => {
  it('merges empty, partial and stale stored order deterministically near default neighbors', () => {
    const defaults = defaultSessionInfoModuleOrder(['plugin-a:tasks', 'plugin-b:ci']);
    expect(defaults).toEqual([
      'folders',
      'context',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(mergeSessionInfoModuleOrder([], defaults)).toEqual(defaults);

    const partial = mergeSessionInfoModuleOrder(
      ['opened-tabs', 'card:plugin-a:tasks', 'card:removed:gone'],
      defaults,
    );
    expect(partial).toEqual([
      'opened-tabs',
      'available-tabs',
      'folders',
      'context',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
    ]);
    expect(partial.indexOf('opened-tabs')).toBeLessThan(partial.indexOf('card:plugin-a:tasks'));
    expect(mergeSessionInfoModuleOrder(partial, defaults)).toEqual(partial);

    expect(
      mergeSessionInfoModuleOrder(['folders', 'context'], defaults),
    ).toEqual(defaults);

    expect(moveSessionInfoModuleKey(['folders', 'context', 'opened-tabs'], 'folders', 'up')).toEqual([
      'folders',
      'context',
      'opened-tabs',
    ]);
    expect(moveSessionInfoModuleKey(['folders', 'context', 'opened-tabs'], 'opened-tabs', 'up')).toEqual([
      'folders',
      'opened-tabs',
      'context',
    ]);
  });

  it('round-trips layout, tolerates corrupt storage and keeps stale hidden keys on toggle', () => {
    const { setOrder, setItemHidden, resetLayout } = useSessionInfoModuleLayout();
    setItemHidden('card:uninstalled:tasks', true);
    setItemHidden('opened-tabs', true);
    setOrder(['opened-tabs', 'folders']);

    expect(STORAGE_KEYS.sessionInfoLayout).toBe('kimi-web.session-info-layout');
    expect(safeGetJson(STORAGE_KEYS.sessionInfoLayout)).toEqual({
      order: ['opened-tabs', 'folders'],
      hidden: ['card:uninstalled:tasks', 'opened-tabs'],
    });

    setItemHidden('opened-tabs', false);
    expect(loadSessionInfoModuleLayout().hidden).toEqual(['card:uninstalled:tasks']);

    resetLayout();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();

    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, '{broken');
    expect(loadSessionInfoModuleLayout()).toEqual({ order: [], hidden: [] });

    localStorage.setItem(
      STORAGE_KEYS.sessionInfoLayout,
      JSON.stringify({ order: ['folders', 7, 'folders'], hidden: ['context', 'card:kept:x', null] }),
    );
    expect(loadSessionInfoModuleLayout()).toEqual({
      order: ['folders'],
      hidden: ['card:kept:x'],
    });
  });
});

describe('SessionInfoPanel module order and visibility', () => {
  it('keeps default order and visibility unchanged without stored preferences', async () => {
    fakes.setSessionCards([card('plugin-a:tasks', '定时任务'), card('plugin-b:ci', '发布检查')]);
    const el = await mountTogether();
    expect(renderedOrder(el)).toEqual([
      'folders',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
      'opened-tabs',
      'available-tabs',
    ]);

    useContextInspector().setContextInspectorEnabled(true);
    await nextTick();
    expect(renderedOrder(el)).toEqual([
      'folders',
      'context',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(el.querySelectorAll('.si-body > *')).toHaveLength(6);
  });

  it('reorders and hides from settings immediately, persists across remount and resets cleanly', async () => {
    fakes.setSessionCards([card('plugin-a:tasks', '定时任务'), card('plugin-b:ci', '发布检查')]);
    const el = await mountTogether();

    expect(settingRow(el, 'context').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(el.querySelector('.si-context')).toBeNull();

    await clickSelector(el, '[data-testid="session-info-move-up-card:plugin-a:tasks"]');
    await clickSelector(el, '[data-testid="session-info-move-up-card:plugin-a:tasks"]');
    expect(renderedOrder(el)[0]).toBe('card:plugin-a:tasks');
    expect(el.querySelector('[data-plugin-card="plugin-a:tasks"]')).not.toBeNull();

    await clickSelector(el, '[data-testid="session-info-switch-opened-tabs"]');
    await clickSelector(el, '[data-testid="session-info-switch-card:plugin-b:ci"]');
    expect(renderedOrder(el)).toEqual([
      'card:plugin-a:tasks',
      'folders',
      'available-tabs',
    ]);
    expect(safeGetJson<SessionInfoModuleLayout>(STORAGE_KEYS.sessionInfoLayout)?.hidden).toEqual([
      'opened-tabs',
      'card:plugin-b:ci',
    ]);

    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;
    const remounted = await mountTogether();
    expect(renderedOrder(remounted)).toEqual([
      'card:plugin-a:tasks',
      'folders',
      'available-tabs',
    ]);

    await clickSelector(remounted, '[data-testid="session-info-layout-reset"]');
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(renderedOrder(remounted)).toEqual([
      'folders',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
      'opened-tabs',
      'available-tabs',
    ]);
  });

  it('syncs context visibility only through contextInspectorEnabled and leaves it on reset', async () => {
    fakes.setSessionCards([]);
    const el = await mountTogether();
    const { setItemHidden } = useSessionInfoModuleLayout();

    setItemHidden('context', true);
    expect(loadSessionInfoModuleLayout().hidden).not.toContain('context');

    await clickSelector(el, '[data-testid="session-info-switch-context"]');
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(el.querySelector('.si-context')).not.toBeNull();
    expect(loadSessionInfoModuleLayout().hidden).not.toContain('context');

    useContextInspector().setContextInspectorEnabled(false);
    await nextTick();
    expect(settingRow(el, 'context').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(el.querySelector('.si-context')).toBeNull();

    await clickSelector(el, '[data-testid="session-info-switch-context"]');
    await clickSelector(el, '[data-testid="session-info-switch-folders"]');
    expect(el.querySelector('.si-folders')).toBeNull();
    await clickSelector(el, '[data-testid="session-info-layout-reset"]');
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(el.querySelector('.si-context')).not.toBeNull();
    expect(el.querySelector('.si-folders')).not.toBeNull();
  });

  it('places newly installed plugin cards deterministically and ignores stale hidden keys', async () => {
    const { setOrder, setItemHidden, layout } = useSessionInfoModuleLayout();
    setOrder(['available-tabs', 'card:plugin-a:tasks', 'folders']);
    setItemHidden('card:gone:tasks', true);
    fakes.setSessionCards([
      card('plugin-a:tasks', '定时任务'),
      card('plugin-b:ci', '发布检查'),
    ]);
    const el = await mountTogether();
    const order = renderedOrder(el);
    expect(order.slice(0, 2)).toEqual(['available-tabs', 'card:plugin-a:tasks']);
    expect(order.indexOf('card:plugin-b:ci')).toBe(order.indexOf('card:plugin-a:tasks') + 1);
    expect(order.toSorted()).toEqual([
      'available-tabs',
      'card:plugin-a:tasks',
      'card:plugin-b:ci',
      'folders',
      'opened-tabs',
    ]);
    expect(loadSessionInfoModuleLayout().order).toEqual([
      'available-tabs',
      'card:plugin-a:tasks',
      'folders',
    ]);
    expect(layout.value.hidden).toEqual(['card:gone:tasks']);
  });
});

describe('SessionInfo collapse persistence', () => {
  it('remembers context expanded preference and falls back to expanded on missing or bad data', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const mountOne = async () => {
      const localApp = createApp(SessionInfoContext, { canCompact: true });
      localApp.use(createKimiI18n({ locale: 'zh' }));
      localApp.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
      localApp.mount(host!);
      await nextTick();
      return localApp;
    };

    let localApp = await mountOne();
    expect(host.querySelector('.sic-heading')?.getAttribute('aria-expanded')).toBe('true');
    await clickSelector(host, '.sic-heading');
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoContextExpanded)).toBe('false');
    localApp.unmount();

    localApp = await mountOne();
    expect(host.querySelector('.sic-heading')?.getAttribute('aria-expanded')).toBe('false');
    localApp.unmount();

    localStorage.setItem(STORAGE_KEYS.sessionInfoContextExpanded, '"yes"');
    localApp = await mountOne();
    expect(host.querySelector('.sic-heading')?.getAttribute('aria-expanded')).toBe('true');
    localApp.unmount();
  });

  it('remembers each folder path preference across remounts and path switches without overwriting defaults', async () => {
    const rowA = reactive(folderRow('/home/dev/acme-web', false));
    const mountFolder = async () => {
      const localApp = createApp({ render: () => h(SessionInfoFolder, { row: rowA }) });
      localApp.use(createKimiI18n({ locale: 'zh' }));
      localApp.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
      const localHost = document.createElement('div');
      document.body.append(localHost);
      localApp.mount(localHost);
      await nextTick();
      return { localApp, localHost };
    };

    const first = await mountFolder();
    expect(first.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('false');
    first.localHost.querySelector<HTMLButtonElement>('.sif-heading')!.click();
    await nextTick();
    expect(first.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('true');
    first.localApp.unmount();
    first.localHost.remove();

    const second = await mountFolder();
    expect(second.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('true');

    rowA.path = '/home/dev/acme-extra';
    await nextTick();
    expect(second.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('false');
    second.localHost.querySelector<HTMLButtonElement>('.sif-heading')!.click();
    await nextTick();
    rowA.path = '/home/dev/acme-web';
    await nextTick();
    expect(second.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('true');

    rowA.path = '/home/dev/acme-corrupt';
    rowA.primary = true;
    await nextTick();
    second.localApp.unmount();
    second.localHost.remove();
    localStorage.setItem(`${STORAGE_KEYS.sessionInfoFolderExpanded}:/home/dev/acme-corrupt`, '{bad');
    const third = await mountFolder();
    expect(third.localHost.querySelector('.sif-heading')?.getAttribute('aria-expanded')).toBe('true');
    third.localApp.unmount();
    third.localHost.remove();
  });
});
