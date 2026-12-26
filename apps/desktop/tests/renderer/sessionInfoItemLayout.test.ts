// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { useContextInspector } from '../../src/renderer/core/composables';
import { useSessionInfoItemLayout } from '../../src/renderer/core/composables/useSessionInfoItemLayout';
import {
  canMoveSessionInfoItem,
  defaultSessionInfoOrder,
  mergeSessionInfoOrder,
  moveKeyToIndex,
  moveSessionInfoItem,
  normalizeSessionInfoLayout,
  resolveDropIndex,
} from '../../src/renderer/core/lib/sessionInfoLayout';
import {
  loadSessionInfoLayout,
  safeRemove,
  saveSessionInfoLayout,
  STORAGE_KEYS,
} from '../../src/renderer/core/lib/storage';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../src/renderer/client/testing/worktreeFixtures';
import { sessionsStore } from '../../src/renderer/client/stores/sessions';
import { configStore } from '../../src/renderer/client/stores';
import type { AppConfig, AppConfigPatch, ServerExperimentalFeature, ServerMeta } from '../../src/renderer/core/api';
import { clientPinia } from '../../src/renderer/client/stores/pinia';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
} from '../../src/renderer/client/plugins/uiPluginHost';
import type { PanelTab } from '../../src/renderer/client/composables';
import type { PanelLauncherItem } from '../../src/renderer/lib/panelLauncher';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import SessionInfoPanel from '../../src/renderer/components/chat/SessionInfoPanel.vue';
import SessionInfoLayoutMenu from '../../src/renderer/components/chat/SessionInfoLayoutMenu.vue';
import conversationPaneSource from '../../src/renderer/components/chat/ConversationPane.vue?raw';
import sessionInfoPanelSource from '../../src/renderer/components/chat/SessionInfoPanel.vue?raw';

const ROOT = '/home/dev/acme-web';
const PANEL_TABS: PanelTab[] = [
  { id: 'tab-diff', type: 'diff', title: '改动' },
  { id: 'tab-files', type: 'file', title: '文件' },
  { id: 'tab-term', type: 'term', title: '终端' },
];
const AVAILABLE_TABS: PanelLauncherItem[] = [
  { type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false },
  { type: 'browser', icon: 'globe', label: '浏览器', keys: [], disabled: false },
];

let app: App | undefined;
let host: HTMLDivElement | undefined;
const portsToClose: MessagePort[] = [];
let rpcSeq = 0;
let metaContextFeature: ServerExperimentalFeature = {
  id: 'context_inspector',
  title: 'Context usage',
  description: 'Context inspector',
  env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR',
  stage: 'beta',
  effectTiming: 'immediate',
  enabled: false,
  active: false,
  source: 'default',
  configValue: false,
};

function buildServerMeta(): ServerMeta {
  return {
    protocolVersion: '1',
    serverVersion: '1.0.0',
    serverId: 'srv-test',
    startedAt: '2026-12-26T00:00:00.000Z',
    homeDir: '/home/dev',
    capabilities: {},
    openInApps: [],
    dangerousBypassAuth: false,
    experimentalFlags: { context_inspector: metaContextFeature.enabled },
    experimentalBeta: { profile: 'desktop', enabled: false, source: 'default', env: 'KIMI_CODE_EXPERIMENTAL_FLAG' },
    experimentalFeatures: [metaContextFeature],
    backend: 'v2',
    webTitle: 'Kimi Code',
  };
}

const setConfigMock = vi.fn(async (patch: AppConfigPatch): Promise<AppConfig> => {
  const desktopExp = (patch.experimental as Record<string, Record<string, boolean>> | undefined)?.desktop;
  if (desktopExp && typeof desktopExp['context_inspector'] === 'boolean') {
    const on = desktopExp['context_inspector'];
    metaContextFeature = { ...metaContextFeature, enabled: on, active: on, source: 'config', configValue: on };
  }
  return { providers: {} } as AppConfig;
});

const getMetaMock = vi.fn(async (): Promise<ServerMeta> => buildServerMeta());

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 24; i++) await Promise.resolve();
  await nextTick();
}

function cleanLayout(): void {
  useSessionInfoItemLayout().reloadLayoutFromStorage();
}

beforeEach(() => {
  localStorage.clear();
  cleanLayout();
  configStore().resetConfig();
  metaContextFeature = {
    id: 'context_inspector',
    title: 'Context usage',
    description: 'Context inspector',
    env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR',
    stage: 'beta',
    effectTiming: 'immediate',
    enabled: false,
    active: false,
    source: 'default',
    configValue: false,
  };
  configStore().experimentalBeta = { profile: 'desktop', enabled: false, source: 'default', env: 'KIMI_CODE_EXPERIMENTAL_FLAG' };
  configStore().experimentalFeatures = [metaContextFeature];
  setConfigMock.mockClear();
  getMetaMock.mockClear();
  useContextInspector().setContextInspectorEnabled(false);
  sessionsStore().setSessions([
    appSession({ id: 's1', title: 'Checkout flow', cwd: ROOT, model: 'Kimi K2.5' }),
  ]);
  sessionsStore().setActiveSessionId('s1');
  initClientApi(createFakeKimiWebApi({
    getGitStatusBatch: async () => ({
      results: {
        [ROOT]: {
          branch: 'feat/checkout-flow',
          upstream: 'origin/feat/checkout-flow',
          ahead: 1,
          behind: 0,
          entries: { 'src/stores/cart.ts': 'M' },
          additions: 36,
          deletions: 8,
          pullRequest: null,
        },
      },
      errors: {},
    }),
    getPullRequestBatch: async () => ({
      results: { [ROOT]: { number: 42, state: 'open', url: 'https://github.com/acme/acme-web/pull/42' } },
      statuses: {},
      errors: {},
    }),
    getSessionContextSummary: async (sessionId) => ({
      session_id: sessionId,
      agent_id: 'main',
      captured_at: 1,
      model: 'Kimi K2.5',
      tokens: { used: 32000, max: 128000 },
      groups: [
        { role: 'system', count: 1, tokens: 8000 },
        { role: 'user', count: 3, tokens: 24000 },
      ],
    }),
    setConfig: setConfigMock,
    getMeta: getMetaMock,
  }));
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  for (const port of portsToClose.splice(0)) port.close();
  __resetUiPluginHostForTests();
  resetClientApi();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  useContextInspector().setContextInspectorEnabled(false);
  configStore().resetConfig();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
  cleanLayout();
});

async function pluginRpc(port: MessagePort, method: string, params: Record<string, unknown>): Promise<void> {
  const id = `rpc-${++rpcSeq}`;
  await new Promise<void>((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as { type?: unknown; id?: unknown; ok?: unknown } | null;
      if (!msg || msg.type !== 'rpc.response' || msg.id !== id) return;
      port.removeEventListener('message', onMessage);
      if (msg.ok === true) resolve();
      else reject(new Error(`Plugin RPC failed: ${method}`));
    };
    port.addEventListener('message', onMessage);
    port.postMessage({ type: 'rpc.request', id, method, params });
  });
}

async function seedPluginCards(): Promise<void> {
  const specs = [
    {
      pluginId: 'sched-demo',
      id: 'tasks',
      title: '定时任务',
      order: 1,
      badge: '3 个运行中',
      rows: [
        { label: '下次运行', value: '18:30' },
        { label: '今日完成', value: '12' },
      ],
    },
    {
      pluginId: 'ship-check',
      id: 'checks',
      title: '发布检查',
      order: 2,
      badge: '全部通过',
      rows: [
        { label: '构建', value: '通过' },
        { label: '产物校验', value: '通过' },
      ],
    },
  ];
  for (const spec of specs) {
    const channel = new MessageChannel();
    portsToClose.push(channel.port1, channel.port2);
    attachUiPluginPort(
      { pluginId: spec.pluginId, displayName: spec.title, version: '1.0.0' },
      channel.port1,
    );
    await pluginRpc(channel.port2, 'ui.registerSessionCard', {
      id: spec.id,
      title: spec.title,
      order: spec.order,
      collapsed: false,
    });
    await pluginRpc(channel.port2, 'ui.updateSessionCard', {
      id: spec.id,
      data: {
        badge: spec.badge,
        tone: 'success',
        rows: spec.rows,
      },
    });
  }
}

function mountIntegratedPanel(): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  const Root = defineComponent({
    setup() {
      const layoutMenuRef = ref<InstanceType<typeof SessionInfoLayoutMenu> | null>(null);
      return () => h('div', [
        h(ChatHeader, {
          sessionInfoEnabled: true,
          onCustomizeSessionInfo: (anchor?: HTMLElement, returnFocus?: HTMLElement) => {
            void layoutMenuRef.value?.openMenu({ anchor, returnFocus });
          },
        }),
        h(SessionInfoPanel, {
          sessionId: 's1',
          mode: 'sidebar',
          ctxUsed: 32000,
          ctxMax: 128000,
          modelId: 'Kimi K2.5',
          tabs: PANEL_TABS,
          available: AVAILABLE_TABS,
        }),
        h(SessionInfoLayoutMenu, { ref: layoutMenuRef }),
      ]);
    },
  });
  app = createApp(Root);
  app.use(clientPinia);
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  return host;
}

function menuEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="session-info-layout-menu"]');
}

function rowEl(key: string): HTMLElement {
  const row = menuEl()?.querySelector<HTMLElement>(`[data-session-info-key="${key}"]`);
  if (!row) throw new Error(`Expected layout menu row ${key}`);
  return row;
}

function rowSwitch(key: string): HTMLButtonElement {
  return rowEl(key).querySelector<HTMLButtonElement>('[role="switch"]')!;
}

function clickMove(key: string, direction: 'up' | 'down'): void {
  const btn = rowEl(key).querySelector<HTMLButtonElement>(
    direction === 'up' ? '.sil-move-up' : '.sil-move-down',
  )!;
  btn.click();
}

function panelDomKeys(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.si-body > [data-session-info-item]'))
    .map(node => node.getAttribute('data-session-info-item') ?? '');
}

function panelItemKeys(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.si-body > [data-session-info-item]'))
    .map((node, domIndex) => ({
      key: node.getAttribute('data-session-info-item') ?? '',
      order: parseFloat(node.style.order || '0'),
      domIndex,
    }))
    .toSorted((a, b) => a.order - b.order || a.domIndex - b.domIndex)
    .map(entry => entry.key);
}

async function openFromKebab(): Promise<HTMLElement> {
  document.querySelector<HTMLButtonElement>('.ch-act-more')!.click();
  await nextTick();
  const trigger = document.querySelector<HTMLButtonElement>('[data-session-info-layout-trigger]');
  expect(trigger).not.toBeNull();
  expect(trigger!.textContent).toContain('自定义侧栏…');
  trigger!.click();
  await vi.waitFor(() => expect(menuEl()).not.toBeNull());
  return menuEl()!;
}

async function openFromContextMenu(): Promise<HTMLElement> {
  document.querySelector<HTMLButtonElement>('.ch-session-info')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(menuEl()).not.toBeNull());
  return menuEl()!;
}

describe('session info layout order and storage rules', () => {
  it('keeps the exact main default order when nothing is stored', () => {
    const defaultOrder = defaultSessionInfoOrder(['sched-demo:tasks', 'ship-check:checks']);
    expect(defaultOrder).toEqual([
      'folders',
      'context',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(mergeSessionInfoOrder([], defaultOrder)).toEqual(defaultOrder);
    expect(loadSessionInfoLayout()).toEqual({ order: [], hidden: [] });
    expect(canMoveSessionInfoItem(defaultOrder, 'folders', 'up')).toBe(false);
    expect(canMoveSessionInfoItem(defaultOrder, 'available-tabs', 'down')).toBe(false);
    expect(moveSessionInfoItem(defaultOrder, 'available-tabs', 'down')).toEqual(defaultOrder);
  });

  it('merges stored order, inserts new plugin cards after their default neighbor and ignores stale keys', () => {
    const defaults = defaultSessionInfoOrder(['p:old', 'p:new1', 'p:new2']);
    const stored = ['opened-tabs', 'card:p:old', 'card:p:gone', 'folders', 'context', 'available-tabs'];
    const merged = mergeSessionInfoOrder(stored, defaults);
    expect(merged).toEqual([
      'opened-tabs',
      'card:p:old',
      'card:p:new1',
      'card:p:new2',
      'folders',
      'context',
      'available-tabs',
    ]);
    expect(mergeSessionInfoOrder(merged, defaults)).toEqual(merged);
  });

  it('recovers from corrupt JSON, non-object payloads and mixed element types without throwing', () => {
    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, '{broken json');
    expect(loadSessionInfoLayout()).toEqual({ order: [], hidden: [] });
    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, JSON.stringify(['folders']));
    expect(loadSessionInfoLayout()).toEqual({ order: [], hidden: [] });
    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, JSON.stringify({
      order: ['folders', 42, 'folders', '', 'context', null],
      hidden: ['context', 'opened-tabs', 'opened-tabs', false],
    }));
    expect(loadSessionInfoLayout()).toEqual({
      order: ['folders', 'context'],
      hidden: ['opened-tabs'],
    });
    expect(normalizeSessionInfoLayout('nope')).toEqual({ order: [], hidden: [] });
  });

  it('persists moves and hidden keys to localStorage and restores them on reload', () => {
    const itemLayout = useSessionInfoItemLayout();
    const cardKeys = ['p:a', 'p:b'];
    for (let i = 0; i < 5; i += 1) itemLayout.moveItem('available-tabs', 'up', cardKeys);
    itemLayout.setItemHidden('folders', true);
    const storedRaw = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as {
      order: string[];
      hidden: string[];
    };
    expect(storedRaw.order.slice(0, 3)).toEqual(['available-tabs', 'folders', 'context']);
    expect(storedRaw.hidden).toEqual(['folders']);

    saveSessionInfoLayout({ order: [], hidden: [] });
    cleanLayout();
    expect(itemLayout.isItemHidden('folders')).toBe(false);

    saveSessionInfoLayout({ order: storedRaw.order, hidden: storedRaw.hidden });
    cleanLayout();
    expect(itemLayout.orderedKeys(cardKeys).value.slice(0, 3)).toEqual([
      'available-tabs',
      'folders',
      'context',
    ]);
    expect(itemLayout.isItemHidden('folders')).toBe(true);
    itemLayout.resetLayout();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(itemLayout.isItemHidden('folders')).toBe(false);
  });

  it('keeps context out of the hidden list even if persisted data or callers ask for it', () => {
    saveSessionInfoLayout({ order: [], hidden: ['context', 'folders'] });
    expect(loadSessionInfoLayout().hidden).toEqual(['folders']);
    const itemLayout = useSessionInfoItemLayout();
    itemLayout.setItemHidden('context', true);
    expect(itemLayout.isItemHidden('context')).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}')).toEqual({
      order: [],
      hidden: [],
    });
    safeRemove(STORAGE_KEYS.sessionInfoLayout);
  });
});

describe('session info layout menu and panel behavior', () => {
  it('renders main order by default, splits tabs sections and lists builtins plus plugin cards in the menu', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => {
      expect(panelItemKeys(root)).toEqual([
        'folders',
        'card:sched-demo:tasks',
        'card:ship-check:checks',
        'opened-tabs',
        'available-tabs',
      ]);
    });
    expect(conversationPaneSource).toContain('@customize-session-info="onCustomizeSessionInfo"');
    expect(conversationPaneSource).toContain('<SessionInfoLayoutMenu ref="sessionInfoLayoutMenuRef"');

    const menu = await openFromContextMenu();
    const keys = Array.from(menu.querySelectorAll('.sil-row')).map(node =>
      node.getAttribute('data-session-info-key'),
    );
    expect(keys).toEqual([
      'folders',
      'context',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(rowEl('context').querySelector('.sil-row-name')?.textContent).toBe('上下文');
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');
    expect(rowEl('card:sched-demo:tasks').querySelector('.sil-row-name')?.textContent).toBe('定时任务');
    expect(rowEl('card:ship-check:checks').querySelector('.sil-row-name')?.textContent).toBe('发布检查');
    expect(rowEl('folders').querySelector<HTMLButtonElement>('.sil-move-up')?.disabled).toBe(true);
    expect(rowEl('available-tabs').querySelector<HTMLButtonElement>('.sil-move-down')?.disabled).toBe(true);
  });

  it('opens from the kebab menu and applies two consecutive moves live to both menu and panel', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(root.querySelectorAll('.sipc-section')).toHaveLength(2));

    const menu = await openFromKebab();
    expect(menuEl()).toBe(menu);
    await vi.waitFor(() => expect(document.querySelector('[data-session-info-layout-trigger]')).toBeNull());

    clickMove('folders', 'down');
    await nextTick();
    expect(menuEl()).not.toBeNull();
    clickMove('folders', 'down');
    await nextTick();
    expect(menuEl()).not.toBeNull();

    const expected = [
      'context',
      'card:sched-demo:tasks',
      'folders',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ];
    expect(Array.from(menu.querySelectorAll('.sil-row')).map(n => n.getAttribute('data-session-info-key')))
      .toEqual(expected);
    expect(panelItemKeys(root)).toEqual(expected.filter(key => key !== 'context'));
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { order: string[] };
    expect(saved.order.slice(0, 6)).toEqual(expected);
  });

  it('hides and restores items from switches and labels without closing the menu, and keeps other card DOM intact', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(5));

    await openFromContextMenu();
    const firstCardBefore = root.querySelector('[data-plugin-card="sched-demo:tasks"]')!;

    rowSwitch('available-tabs').click();
    rowSwitch('card:ship-check:checks').click();
    await nextTick();
    expect(menuEl()).not.toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'card:sched-demo:tasks', 'opened-tabs']);
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');
    expect(rowSwitch('card:ship-check:checks').getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('[data-plugin-card="sched-demo:tasks"]')).toBe(firstCardBefore);

    rowSwitch('available-tabs').click();
    rowSwitch('card:ship-check:checks').click();
    await nextTick();
    expect(panelItemKeys(root)).toEqual([
      'folders',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await nextTick();
    expect(root.querySelector('.si-folders')).toBeNull();
    expect(menuEl()).not.toBeNull();

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await nextTick();
    expect(root.querySelector('.si-folders')).not.toBeNull();
    expect(panelItemKeys(root)[0]).toBe('folders');
  });

  it('moves opened-tabs and available-tabs independently and renders one inner section per tabs block', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(3));
    await openFromContextMenu();

    for (let i = 0; i < 3; i += 1) {
      clickMove('available-tabs', 'up');
      await nextTick();
    }
    expect(panelItemKeys(root)).toEqual(['available-tabs', 'folders', 'opened-tabs']);
    const tabBlocks = root.querySelectorAll('.si-body > .sit');
    expect(tabBlocks).toHaveLength(2);
    for (const block of tabBlocks) {
      expect(block.querySelectorAll('.sit-section')).toHaveLength(1);
    }
    expect(root.querySelectorAll('.sit-section + .sit-section')).toHaveLength(0);
  });

  it('persists context Switch and row label through setExperimentalFlag without legacy storage writes', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    const legacySetItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    await openFromContextMenu();
    expect(rowSwitch('context').disabled).toBe(false);

    rowSwitch('context').click();
    await flushAsync();
    expect(setConfigMock).toHaveBeenCalled();
    const firstPatch = setConfigMock.mock.calls[0]?.[0] as { experimental?: { desktop?: { context_inspector?: boolean } } };
    expect(firstPatch.experimental?.desktop?.context_inspector).toBe(true);
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(metaContextFeature.enabled).toBe(true);
    expect(root.querySelector('.si-context')).not.toBeNull();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');

    await configStore().refreshServerMeta();
    await flushAsync();
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');

    rowEl('context').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await flushAsync();
    const lastPatch = setConfigMock.mock.calls.at(-1)?.[0] as { experimental?: { desktop?: { context_inspector?: boolean } } };
    expect(lastPatch.experimental?.desktop?.context_inspector).toBe(false);
    expect(useContextInspector().contextInspectorEnabled.value).toBe(false);
    expect(root.querySelector('.si-context')).toBeNull();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');

    const legacyWrites = legacySetItemSpy.mock.calls.filter(([key]) => key === STORAGE_KEYS.contextInspector);
    expect(legacyWrites).toHaveLength(0);
    expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBeNull();
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { hidden?: string[] };
    expect(saved.hidden ?? []).not.toContain('context');
    expect(menuEl()).not.toBeNull();
  });

  it('disables context Switch under env lock and blocks row label from bypassing lock', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    metaContextFeature = { ...metaContextFeature, enabled: true, active: true, source: 'env', configValue: undefined };
    configStore().experimentalFeatures = [metaContextFeature];
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toContain('context'));
    await openFromContextMenu();
    await nextTick();

    expect(rowSwitch('context').disabled).toBe(true);
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    rowSwitch('context').click();
    rowEl('context').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await flushAsync();
    expect(setConfigMock).not.toHaveBeenCalled();
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(root.querySelector('.si-context')).not.toBeNull();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    expect(setItemSpy.mock.calls.filter(([key]) => key === STORAGE_KEYS.contextInspector)).toHaveLength(0);

    metaContextFeature = { ...metaContextFeature, source: 'default' };
    configStore().experimentalFeatures = [metaContextFeature];
    configStore().experimentalBeta = { profile: 'desktop', enabled: false, source: 'env', env: 'KIMI_CODE_EXPERIMENTAL_FLAG' };
    await nextTick();
    expect(rowSwitch('context').disabled).toBe(true);
    rowEl('context').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await flushAsync();
    expect(setConfigMock).not.toHaveBeenCalled();

    configStore().experimentalBeta = { profile: 'desktop', enabled: false, source: 'default', env: 'KIMI_CODE_EXPERIMENTAL_FLAG' };
    await nextTick();
    expect(rowSwitch('context').disabled).toBe(false);
    rowEl('context').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await flushAsync();
    expect(setConfigMock).toHaveBeenCalledTimes(1);
  });

  it('restores default order and hidden items on reset while keeping the context toggle state unchanged', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(5));
    await openFromContextMenu();
    rowSwitch('context').click();
    await flushAsync();
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    clickMove('folders', 'down');
    clickMove('folders', 'down');
    rowSwitch('available-tabs').click();
    rowSwitch('card:sched-demo:tasks').click();
    await nextTick();
    expect(panelItemKeys(root)[0]).not.toBe('folders');

    const resetBtn = document.querySelector<HTMLButtonElement>('[data-testid="session-info-reset-layout"]')!;
    resetBtn.click();
    await nextTick();
    expect(menuEl()).not.toBeNull();
    expect(panelItemKeys(root)).toEqual([
      'folders',
      'context',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();

    resetBtn.click();
    await nextTick();
    expect(panelItemKeys(root)).toHaveLength(6);
  });

  it('closes on Escape restoring trigger focus and on outside mousedown, and reopens with persisted state', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(3));

    const sessionInfoBtn = document.querySelector<HTMLButtonElement>('.ch-session-info')!;
    await openFromContextMenu();
    clickMove('opened-tabs', 'up');
    await nextTick();
    clickMove('opened-tabs', 'up');
    await nextTick();
    rowSwitch('available-tabs').click();
    await nextTick();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(menuEl()).toBeNull());
    expect(document.activeElement).toBe(sessionInfoBtn);
    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders']);

    await openFromKebab();
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');
    const keysInMenu = Array.from(menuEl()!.querySelectorAll('.sil-row'))
      .map(node => node.getAttribute('data-session-info-key'));
    expect(keysInMenu.indexOf('opened-tabs')).toBeLessThan(keysInMenu.indexOf('folders'));

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await vi.waitFor(() => expect(menuEl()).toBeNull());
  });

  it('renders only real adjacent visible blocks so generic sibling rules draw single hairlines', async () => {
    await seedPluginCards();
    metaContextFeature = { ...metaContextFeature, enabled: true, active: true };
    configStore().experimentalFeatures = [metaContextFeature];
    useContextInspector().setContextInspectorEnabled(true);
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));

    await openFromContextMenu();
    rowSwitch('context').click();
    rowSwitch('card:sched-demo:tasks').click();
    await flushAsync();
    await nextTick();

    const body = root.querySelector('.si-body')!;
    const elementChildren = Array.from(body.children);
    expect(elementChildren).toHaveLength(4);
    expect(panelItemKeys(root)).toEqual([
      'folders',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);
    for (const child of elementChildren) {
      expect(child.hasAttribute('data-session-info-item')).toBe(true);
    }
    const visualEls = Array.from(body.children).map(el => el as HTMLElement)
      .toSorted((a, b) => parseFloat(a.style.order || '0') - parseFloat(b.style.order || '0'));
    expect(visualEls.slice(0, -1).every(el => el.classList.contains('si-item-sep'))).toBe(true);
    expect(visualEls.at(-1)?.classList.contains('si-item-sep')).toBe(false);
    expect(sessionInfoPanelSource).toContain('.si-body > .si-item-sep::after');
    expect(sessionInfoPanelSource).not.toContain('nth-child');
    expect(sessionInfoPanelSource).not.toContain(':last-child');
  });
});

describe('session info drop target pure rules', () => {
  const slots = [
    { key: 'folders', top: 100, height: 34 },
    { key: 'context', top: 136, height: 34 },
    { key: 'card:a', top: 172, height: 34 },
    { key: 'card:b', top: 208, height: 34 },
    { key: 'opened-tabs', top: 244, height: 34 },
    { key: 'available-tabs', top: 280, height: 34 },
  ];
  const bounds = { top: 100, bottom: 436, left: 800, right: 1084 };

  it('computes midpoint drop index over all rows including hidden ones and rejects x or y out of bounds', () => {
    expect(resolveDropIndex(slots, 'available-tabs', { x: 900, y: 104 }, bounds)).toBe(0);
    expect(resolveDropIndex(slots, 'available-tabs', { x: 900, y: 150 }, bounds)).toBe(1);
    expect(resolveDropIndex(slots, 'available-tabs', { x: 900, y: 180 }, bounds)).toBe(2);
    expect(resolveDropIndex(slots, 'folders', { x: 900, y: 400 }, bounds)).toBe(5);
    expect(resolveDropIndex(slots, 'card:a', { x: 900, y: 180 }, bounds)).toBe(2);
    expect(resolveDropIndex(slots, 'card:a', { x: 900, y: 110 }, bounds)).toBe(0);
    expect(resolveDropIndex(slots, 'folders', { x: 900, y: 99 }, bounds)).toBeNull();
    expect(resolveDropIndex(slots, 'folders', { x: 900, y: 437 }, bounds)).toBeNull();
    expect(resolveDropIndex(slots, 'folders', { x: 799, y: 150 }, bounds)).toBeNull();
    expect(resolveDropIndex(slots, 'folders', { x: 1085, y: 150 }, bounds)).toBeNull();
    expect(resolveDropIndex(slots, 'folders', { x: 800, y: 150 }, bounds)).not.toBeNull();
    expect(resolveDropIndex(slots, 'folders', { x: 1084, y: 150 }, bounds)).not.toBeNull();
    expect(resolveDropIndex([], 'folders', { x: 900, y: 200 }, bounds)).toBeNull();
  });

  it('reorders full order keys including hidden keys and clamps target index without mutating input', () => {
    const order = ['folders', 'context', 'card:a', 'card:b', 'opened-tabs', 'available-tabs'];
    expect(moveKeyToIndex(order, 'available-tabs', 0)).toEqual([
      'available-tabs', 'folders', 'context', 'card:a', 'card:b', 'opened-tabs',
    ]);
    expect(moveKeyToIndex(order, 'card:a', 4)).toEqual([
      'folders', 'context', 'card:b', 'opened-tabs', 'card:a', 'available-tabs',
    ]);
    expect(moveKeyToIndex(order, 'folders', 99)).toEqual([
      'context', 'card:a', 'card:b', 'opened-tabs', 'available-tabs', 'folders',
    ]);
    expect(moveKeyToIndex(order, 'missing', 0)).toEqual(order);
    expect(order).toEqual(['folders', 'context', 'card:a', 'card:b', 'opened-tabs', 'available-tabs']);
  });
});

describe('session info layout drag interactions', () => {
  const ROW_H = 34;
  const ROW_STEP = 36;
  const cleanups: Array<() => void> = [];
  const captured = new Map<number, HTMLElement>();
  let setCaptureCalls: number[] = [];

  afterEach(() => {
    window.dispatchEvent(pointerEvent('pointercancel', 900, 200));
    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;
    for (const fn of cleanups.splice(0)) fn();
  });

  function rectFor(top: number, height: number, left: number, width: number): DOMRect {
    return {
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON() { return { left, top, width, height }; },
    };
  }

  function installPointerEnv(options: { top?: number; height?: number; contentHeight?: number } = {}): { scrollTop: () => number } {
    setCaptureCalls = [];
    captured.clear();
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const origSet = proto.setPointerCapture;
    const origHas = proto.hasPointerCapture;
    const origRelease = proto.releasePointerCapture;
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, id: number) { setCaptureCalls.push(id); captured.set(id, this); },
    });
    Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
      configurable: true,
      writable: true,
      value(id: number) { return captured.get(id) !== undefined; },
    });
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
      configurable: true,
      writable: true,
      value(id: number) { captured.delete(id); },
    });
    cleanups.push(() => {
      const restore = (key: string, value: unknown) => {
        if (value === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
        else Object.defineProperty(HTMLElement.prototype, key, { configurable: true, writable: true, value });
      };
      restore('setPointerCapture', origSet);
      restore('hasPointerCapture', origHas);
      restore('releasePointerCapture', origRelease);
    });

    const listTop = options.top ?? 100;
    const listHeight = options.height ?? 336;
    let scroll = 0;
    const baseGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('sil-list')) return rectFor(listTop, listHeight, 800, 284);
      if (this.classList.contains('sil-row') && this.parentElement) {
        const rows = Array.from(this.parentElement.querySelectorAll('.sil-row'));
        const index = rows.indexOf(this);
        return rectFor(listTop - scroll + Math.max(0, index) * ROW_STEP, ROW_H, 804, 276);
      }
      return baseGetRect.call(this);
    });

    const listEl = document.querySelector<HTMLElement>('.sil-list');
    if (listEl && options.contentHeight !== undefined) {
      const contentHeight = options.contentHeight;
      Object.defineProperty(listEl, 'scrollTop', {
        configurable: true,
        get: () => scroll,
        set: (value: number) => { scroll = Math.max(0, Math.min(contentHeight - listHeight, value)); },
      });
      Object.defineProperty(listEl, 'scrollHeight', { configurable: true, get: () => contentHeight });
      Object.defineProperty(listEl, 'clientHeight', { configurable: true, get: () => listHeight });
    }
    return { scrollTop: () => scroll };
  }

  function pointerEvent(type: string, x: number, y: number, pointerId = 1): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.assign(event, { pointerId, isPrimary: true, pointerType: 'mouse' });
    return event;
  }

  function downOnGrip(key: string): { x: number; y: number } {
    const row = rowEl(key);
    const grip = row.querySelector<HTMLButtonElement>('.sil-grip')!;
    const r = row.getBoundingClientRect();
    const point = { x: r.left + 10, y: r.top + ROW_H / 2 };
    grip.dispatchEvent(pointerEvent('pointerdown', point.x, point.y));
    return point;
  }

  function moveTo(x: number, y: number): void {
    window.dispatchEvent(pointerEvent('pointermove', x, y));
  }

  function upAt(x: number, y: number): void {
    window.dispatchEvent(pointerEvent('pointerup', x, y));
  }

  function menuRowKeys(): string[] {
    return Array.from(menuEl()!.querySelectorAll('.sil-row')).map(n => n.getAttribute('data-session-info-key') ?? '');
  }

  it('requires moving past 4px and ignores plain grip clicks without touching storage or visibility', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    const start = downOnGrip('folders');
    moveTo(start.x, start.y + 3);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    upAt(start.x, start.y + 3);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-grip')!.click();
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(rowSwitch('folders').getAttribute('aria-checked')).toBe('true');
    expect(menuEl()).not.toBeNull();
  });

  it('commits drop once on release with hidden rows in order and reorders panel without rebuilding other cards', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(5));
    await openFromContextMenu();
    rowSwitch('card:sched-demo:tasks').click();
    await nextTick();
    const storageBeforeDrag = localStorage.getItem(STORAGE_KEYS.sessionInfoLayout);
    const otherCardBefore = root.querySelector('[data-plugin-card="ship-check:checks"]')!;
    installPointerEnv();

    const start = downOnGrip('opened-tabs');
    moveTo(start.x, start.y - 8);
    await nextTick();
    expect(setCaptureCalls).toContain(1);
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')?.textContent).toContain('已打开标签页');
    expect(rowEl('opened-tabs').classList.contains('is-drag-source')).toBe(true);

    moveTo(start.x, 104);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBe(storageBeforeDrag);
    expect(panelItemKeys(root)).toEqual(['folders', 'card:ship-check:checks', 'opened-tabs', 'available-tabs']);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    upAt(start.x, 104);
    await nextTick();

    const writes = setItemSpy.mock.calls.filter(([key]) => key === STORAGE_KEYS.sessionInfoLayout);
    expect(writes).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { order: string[]; hidden: string[] };
    expect(saved.order).toEqual([
      'opened-tabs', 'folders', 'context', 'card:sched-demo:tasks', 'card:ship-check:checks', 'available-tabs',
    ]);
    expect(saved.hidden).toEqual(['card:sched-demo:tasks']);
    expect(saved.hidden).not.toContain('context');
    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders', 'card:ship-check:checks', 'available-tabs']);
    expect(menuRowKeys()).toEqual(saved.order);
    expect(menuEl()).not.toBeNull();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    expect(root.querySelector('[data-plugin-card="ship-check:checks"]')).toBe(otherCardBefore);
  });

  it('skips storage writes for in-place drops and cancels on Escape without closing popover', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    const start = downOnGrip('folders');
    moveTo(start.x, start.y - 6);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).not.toBeNull();
    upAt(start.x, start.y - 6);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);

    const second = downOnGrip('opened-tabs');
    moveTo(second.x, 104);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    expect(menuEl()!.querySelector('.is-drag-source')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);
    expect(menuEl()).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(menuEl()).toBeNull());
  });

  it('cancels drops outside list bounds and blocks outside mousedown from closing popover mid-drag', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    const start = downOnGrip('folders');
    moveTo(start.x, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).not.toBeNull();

    moveTo(start.x, 70);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(menuEl()).not.toBeNull();

    upAt(start.x, 70);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);
    expect(menuEl()).not.toBeNull();
  });

  it('drags a hidden row to a new position and unhides it there without storing context in hidden', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    rowSwitch('available-tabs').click();
    await nextTick();
    expect(rowEl('available-tabs').classList.contains('is-hidden-item')).toBe(true);
    installPointerEnv();

    const start = downOnGrip('available-tabs');
    moveTo(start.x, 104);
    await nextTick();
    upAt(start.x, 104);
    await nextTick();

    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { order: string[]; hidden: string[] };
    expect(saved.order).toEqual(['available-tabs', 'folders', 'context', 'opened-tabs']);
    expect(saved.hidden).toEqual(['available-tabs']);
    expect(saved.hidden).not.toContain('context');
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs']);
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');

    rowSwitch('available-tabs').click();
    await nextTick();
    expect(panelItemKeys(root)).toEqual(['available-tabs', 'folders', 'opened-tabs']);
    expect(menuEl()).not.toBeNull();
  });

  it('moves rows with ArrowUp and ArrowDown on focused drag handles', async () => {
    mountIntegratedPanel();
    await openFromContextMenu();
    const grip = rowEl('available-tabs').querySelector<HTMLButtonElement>('.sil-grip')!;
    grip.focus();
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'available-tabs', 'opened-tabs']);
    expect(document.activeElement?.classList.contains('sil-grip')).toBe(true);
    expect(document.activeElement?.closest('.sil-row')?.getAttribute('data-session-info-key')).toBe('available-tabs');
    expect(menuEl()).not.toBeNull();

    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
  });

  it('cancels drop when released left or right of list while y stays inside, and commits when x is inside', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    downOnGrip('opened-tabs');
    moveTo(760, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    upAt(760, 230);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);

    downOnGrip('opened-tabs');
    moveTo(1120, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    upAt(1120, 230);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);

    downOnGrip('opened-tabs');
    moveTo(900, 104);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).not.toBeNull();
    upAt(900, 104);
    await nextTick();
    expect(menuRowKeys()[0]).toBe('opened-tabs');
    expect(menuEl()).not.toBeNull();
  });

  it('auto-scrolls an overflowing list near its edge during drag and still cancels cleanly on Escape', async () => {
    mountIntegratedPanel();
    await openFromContextMenu();
    const env = installPointerEnv({ top: 100, height: 240, contentHeight: 600 });
    const listEl = document.querySelector<HTMLElement>('.sil-list')!;
    listEl.scrollTop = 30;

    const start = downOnGrip('folders');
    moveTo(start.x, 335);
    await vi.waitFor(() => expect(env.scrollTop()).toBeGreaterThan(30));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuEl()).not.toBeNull();
  });
});

describe('session info CSS order visual layout stability', () => {
  it('reorders visual blocks via CSS order without moving existing DOM elements or their order', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(5));
    const domBefore = panelDomKeys(root);
    const refsBefore = new Map(domBefore.map(key => [key, root.querySelector(`[data-session-info-item="${key}"]`)]));

    const itemLayout = useSessionInfoItemLayout();
    itemLayout.moveItemToIndex('opened-tabs', 0, ['sched-demo:tasks', 'ship-check:checks']);
    await nextTick();
    itemLayout.setItemHidden('available-tabs', true);
    await nextTick();

    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders', 'card:sched-demo:tasks', 'card:ship-check:checks']);
    expect(panelDomKeys(root)).toEqual(domBefore.filter(key => key !== 'available-tabs'));
    for (const key of panelDomKeys(root)) {
      expect(root.querySelector(`[data-session-info-item="${key}"]`)).toBe(refsBefore.get(key));
    }

    itemLayout.setItemHidden('available-tabs', false);
    await nextTick();
    expect(panelItemKeys(root)).toEqual([
      'opened-tabs', 'folders', 'card:sched-demo:tasks', 'card:ship-check:checks', 'available-tabs',
    ]);
    for (const key of panelDomKeys(root)) {
      if (key === 'available-tabs') continue;
      expect(root.querySelector(`[data-session-info-item="${key}"]`)).toBe(refsBefore.get(key));
    }
  });
});
