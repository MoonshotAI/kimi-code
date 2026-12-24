// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { useContextInspector } from '../../src/renderer/core/composables';
import { useSessionInfoItemLayout } from '../../src/renderer/core/composables/useSessionInfoItemLayout';
import {
  canMoveSessionInfoItem,
  defaultSessionInfoOrder,
  mergeSessionInfoOrder,
  moveSessionInfoItem,
  normalizeSessionInfoLayout,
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

function cleanLayout(): void {
  useSessionInfoItemLayout().reloadLayoutFromStorage();
}

beforeEach(() => {
  localStorage.clear();
  cleanLayout();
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

function panelItemKeys(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.si-body > [data-session-info-item]'))
    .map(node => node.getAttribute('data-session-info-item') ?? '');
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
    expect(document.querySelector('[data-session-info-layout-trigger]')).toBeNull();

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

  it('drives context visibility through contextInspectorEnabled without duplicating hidden state', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();

    rowSwitch('context').click();
    await nextTick();
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(root.querySelector('.si-context')).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.contextInspector)).toBe('true');
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { hidden?: string[] };
    expect(saved.hidden ?? []).not.toContain('context');

    useContextInspector().setContextInspectorEnabled(false);
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('.si-context')).toBeNull();

    rowSwitch('context').click();
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
  });

  it('restores default order and hidden items on reset while keeping the context toggle state unchanged', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(5));
    useContextInspector().setContextInspectorEnabled(true);

    await openFromContextMenu();
    clickMove('folders', 'down');
    clickMove('folders', 'down');
    rowSwitch('available-tabs').click();
    rowSwitch('card:sched-demo:tasks').click();
    await nextTick();
    expect(root.querySelector('.si-folders')?.previousElementSibling).not.toBeNull();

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
    const root = mountIntegratedPanel();
    useContextInspector().setContextInspectorEnabled(true);
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));

    await openFromContextMenu();
    rowSwitch('context').click();
    rowSwitch('card:sched-demo:tasks').click();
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
    expect(sessionInfoPanelSource).toContain('.si-body > *:has(+ *)::after');
    expect(sessionInfoPanelSource).not.toContain(':has(+ .');
  });
});
