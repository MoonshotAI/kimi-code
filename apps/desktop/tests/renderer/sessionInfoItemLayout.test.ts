// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { useSessionInfoItemLayout } from '../../src/renderer/core/composables/useSessionInfoItemLayout';
import {
  buildSessionInfoMenuItems,
  SESSION_INFO_MENU_INLINE_MAX_ITEMS,
} from '../../src/renderer/core/composables/useSessionInfoLayoutItems';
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
import SessionInfoLayoutDialog from '../../src/renderer/components/chat/SessionInfoLayoutDialog.vue';
import SessionInfoMenuButton from '../../src/renderer/components/chat/SessionInfoMenuButton.vue';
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

function mountIntegratedPanel(
  sessionId = 's1',
  options: { visible?: Ref<boolean>; onToggleVisibility?: () => void } = {},
): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  const visibleRef = options.visible ?? ref(true);
  const Root = defineComponent({
    setup() {
      const layoutDialogRef = ref<InstanceType<typeof SessionInfoLayoutDialog> | null>(null);
      async function openLayout(returnFocus?: HTMLElement): Promise<void> {
        await nextTick();
        await nextTick();
        await layoutDialogRef.value?.openDialog({ returnFocus });
      }
      function toggleVisibility(): void {
        visibleRef.value = !visibleRef.value;
        options.onToggleVisibility?.();
      }
      return () => h('div', [
        h(ChatHeader, {
          sessionInfoEnabled: visibleRef.value,
          onToggleSessionInfo: toggleVisibility,
        }, {
          sessionInfoMenu: () => h(SessionInfoMenuButton, {
            visible: visibleRef.value,
            onToggleVisibility: toggleVisibility,
            onCustomize: (returnFocus?: HTMLElement) => { void openLayout(returnFocus); },
          }),
        }),
        visibleRef.value ? h(SessionInfoPanel, {
          sessionId,
          mode: 'sidebar',
          ctxUsed: 32000,
          ctxMax: 128000,
          modelId: 'Kimi K2.5',
          tabs: PANEL_TABS,
          available: AVAILABLE_TABS,
          onCustomize: openLayout,
          onToggleVisibility: toggleVisibility,
        }) : null,
        h(SessionInfoLayoutDialog, { ref: layoutDialogRef }),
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

function dialogEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.ui-dialog.sil-dialog');
}

function rowEl(key: string): HTMLElement {
  const row = dialogEl()?.querySelector<HTMLElement>(`[data-session-info-key="${key}"]`);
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

async function openSidebarContextMenu(): Promise<HTMLElement> {
  const aside = document.querySelector<HTMLElement>('aside.session-info')!;
  aside.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1000, clientY: 200 }));
  await vi.waitFor(() => expect(document.querySelector('.panel-context-menu')).not.toBeNull());
  return document.querySelector<HTMLElement>('.panel-context-menu')!;
}

function findMenuItem(menu: HTMLElement, label: string): HTMLButtonElement {
  const item = Array.from(menu.querySelectorAll<HTMLButtonElement>('.ui-menu-item'))
    .find(node => node.textContent?.includes(label));
  expect(item, `menu item ${label}`).toBeDefined();
  return item!;
}

async function openFromContextMenu(): Promise<HTMLElement> {
  const menu = await openSidebarContextMenu();
  findMenuItem(menu, '自定义侧栏…').click();
  await vi.waitFor(() => expect(dialogEl()).not.toBeNull());
  return dialogEl()!;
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
      hidden: ['context', 'opened-tabs'],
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

  it('persists and reloads context in the hidden list like other builtin items', () => {
    const itemLayout = useSessionInfoItemLayout();
    expect(itemLayout.isItemHidden('context')).toBe(false);

    itemLayout.setItemHidden('context', true);
    expect(itemLayout.isItemHidden('context')).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}')).toEqual({
      order: [],
      hidden: ['context'],
    });

    itemLayout.setItemHidden('context', false);
    cleanLayout();
    expect(itemLayout.isItemHidden('context')).toBe(false);

    saveSessionInfoLayout({ order: [], hidden: ['context', 'folders'] });
    cleanLayout();
    expect(loadSessionInfoLayout().hidden).toEqual(['context', 'folders']);
    expect(itemLayout.isItemHidden('context')).toBe(true);

    itemLayout.resetLayout();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(itemLayout.isItemHidden('context')).toBe(false);
  });
});

describe('session info layout menu and panel behavior', () => {
  it('renders main order by default, splits tabs sections and lists builtins plus plugin cards in the menu', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => {
      expect(panelItemKeys(root)).toEqual([
        'folders',
        'context',
        'card:sched-demo:tasks',
        'card:ship-check:checks',
        'opened-tabs',
        'available-tabs',
      ]);
    });
    expect(conversationPaneSource).toContain('@customize="onCustomizeSessionInfo"');
    expect(conversationPaneSource).toContain('<SessionInfoLayoutDialog ref="sessionInfoLayoutDialogRef"');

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
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    expect(rowEl('card:sched-demo:tasks').querySelector('.sil-row-name')?.textContent).toBe('定时任务');
    expect(rowEl('card:ship-check:checks').querySelector('.sil-row-name')?.textContent).toBe('发布检查');
    expect(rowEl('folders').querySelector<HTMLButtonElement>('.sil-move-up')?.disabled).toBe(true);
    expect(rowEl('available-tabs').querySelector<HTMLButtonElement>('.sil-move-down')?.disabled).toBe(true);
  });

  it('renders no sidebar body when sessionId is empty while the layout menu still opens and toggles safely', async () => {
    const root = mountIntegratedPanel('');
    await nextTick();
    expect(root.querySelector('aside.session-info')).not.toBeNull();
    expect(root.querySelector('.si-body')).toBeNull();
    expect(panelItemKeys(root)).toEqual([]);

    const caret = document.querySelector<HTMLButtonElement>('[data-session-info-menu-trigger]')!;
    caret.click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="session-info-header-menu"]')).not.toBeNull());
    findMenuItem(document.querySelector<HTMLElement>('[data-testid="session-info-header-menu"]')!, '上下文').click();
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('[data-testid="session-info-header-menu"]')).toBeNull());
    useSessionInfoItemLayout().resetLayout();
    cleanLayout();
    await nextTick();

    await openFromContextMenu();
    const keys = Array.from(dialogEl()!.querySelectorAll('.sil-row')).map(node =>
      node.getAttribute('data-session-info-key'),
    );
    expect(keys).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    rowSwitch('context').click();
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('.si-body')).toBeNull();
    rowSwitch('context').click();
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.si-body')).toBeNull();
  });

  it('opens from the sidebar context menu and applies two consecutive moves live to both dialog and panel', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(root.querySelectorAll('.sipc-section')).toHaveLength(2));

    const menu = await openFromContextMenu();
    expect(dialogEl()).toBe(menu);
    await vi.waitFor(() => expect(document.querySelector('.panel-context-menu')).toBeNull());

    clickMove('folders', 'down');
    await nextTick();
    expect(dialogEl()).not.toBeNull();
    clickMove('folders', 'down');
    await nextTick();
    expect(dialogEl()).not.toBeNull();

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
    expect(panelItemKeys(root)).toEqual(expected);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { order: string[] };
    expect(saved.order.slice(0, 6)).toEqual(expected);
  });

  it('hides and restores items from switches and labels without closing the menu, and keeps other card DOM intact', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));

    await openFromContextMenu();
    const firstCardBefore = root.querySelector('[data-plugin-card="sched-demo:tasks"]')!;

    rowSwitch('available-tabs').click();
    rowSwitch('card:ship-check:checks').click();
    await nextTick();
    expect(dialogEl()).not.toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'card:sched-demo:tasks', 'opened-tabs']);
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');
    expect(rowSwitch('card:ship-check:checks').getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('[data-plugin-card="sched-demo:tasks"]')).toBe(firstCardBefore);

    rowSwitch('available-tabs').click();
    rowSwitch('card:ship-check:checks').click();
    await nextTick();
    expect(panelItemKeys(root)).toEqual([
      'folders',
      'context',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await nextTick();
    expect(root.querySelector('.si-folders')).toBeNull();
    expect(dialogEl()).not.toBeNull();

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await nextTick();
    expect(root.querySelector('.si-folders')).not.toBeNull();
    expect(panelItemKeys(root)[0]).toBe('folders');
  });

  it('moves opened-tabs and available-tabs independently and renders one inner section per tabs block', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(4));
    await openFromContextMenu();

    for (let i = 0; i < 3; i += 1) {
      clickMove('available-tabs', 'up');
      await nextTick();
    }
    expect(panelItemKeys(root)).toEqual(['available-tabs', 'folders', 'context', 'opened-tabs']);
    const tabBlocks = root.querySelectorAll('.si-body > .sit');
    expect(tabBlocks).toHaveLength(2);
    for (const block of tabBlocks) {
      expect(block.querySelectorAll('.sit-section')).toHaveLength(1);
    }
    expect(root.querySelectorAll('.sit-section + .sit-section')).toHaveLength(0);
  });

  it('toggles context via Switch and row label, writes layout storage and keeps state after reload', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
    expect(root.querySelector('.si-context')).not.toBeNull();
    await openFromContextMenu();
    expect(rowSwitch('context').disabled).toBe(false);
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');

    rowSwitch('context').click();
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');
    expect(rowEl('context').classList.contains('is-hidden-item')).toBe(true);
    expect(root.querySelector('.si-context')).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);
    const savedHidden = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { hidden?: string[] };
    expect(savedHidden.hidden).toEqual(['context']);
    expect(dialogEl()).not.toBeNull();

    cleanLayout();
    await nextTick();
    expect(useSessionInfoItemLayout().isItemHidden('context')).toBe(true);
    expect(panelItemKeys(root)).toEqual(['folders', 'opened-tabs', 'available-tabs']);

    rowEl('context').querySelector<HTMLButtonElement>('.sil-row-main')!.click();
    await nextTick();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.si-context')).not.toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    const savedAfterShow = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { hidden?: string[] };
    expect(savedAfterShow.hidden ?? []).not.toContain('context');
    expect(dialogEl()).not.toBeNull();
  });

  it('restores default order and all hidden items including context on reset', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));
    await openFromContextMenu();
    rowSwitch('context').click();
    await nextTick();
    expect(root.querySelector('.si-context')).toBeNull();
    clickMove('folders', 'down');
    clickMove('folders', 'down');
    clickMove('folders', 'down');
    rowSwitch('available-tabs').click();
    rowSwitch('card:sched-demo:tasks').click();
    await nextTick();
    expect(panelItemKeys(root)).toEqual(['card:ship-check:checks', 'folders', 'opened-tabs']);
    const savedBeforeReset = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}') as { hidden?: string[] };
    expect(savedBeforeReset.hidden).toContain('context');

    const resetBtn = document.querySelector<HTMLButtonElement>('[data-testid="session-info-reset-layout"]')!;
    resetBtn.click();
    await nextTick();
    expect(dialogEl()).not.toBeNull();
    expect(panelItemKeys(root)).toEqual([
      'folders',
      'context',
      'card:sched-demo:tasks',
      'card:ship-check:checks',
      'opened-tabs',
      'available-tabs',
    ]);
    expect(root.querySelector('.si-context')).not.toBeNull();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();

    resetBtn.click();
    await nextTick();
    expect(panelItemKeys(root)).toHaveLength(6);
  });

  it('closes on Escape restoring trigger focus and on outside mousedown, and reopens with persisted state', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(4));

    const aside = document.querySelector<HTMLElement>('aside.session-info')!;

    // Escape on the context menu itself closes only the menu and focuses the sidebar.
    const ctxMenu = await openSidebarContextMenu();
    ctxMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('.panel-context-menu')).toBeNull());
    expect(dialogEl()).toBeNull();
    expect(document.activeElement).toBe(aside);

    await openFromContextMenu();
    expect(dialogEl()!.contains(document.activeElement)).toBe(true);
    clickMove('opened-tabs', 'up');
    await nextTick();
    clickMove('opened-tabs', 'up');
    await nextTick();
    rowSwitch('available-tabs').click();
    await nextTick();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dialogEl()).toBeNull());
    expect(document.activeElement).toBe(aside);
    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders', 'context']);

    await openFromContextMenu();
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');
    const keysInMenu = Array.from(dialogEl()!.querySelectorAll('.sil-row'))
      .map(node => node.getAttribute('data-session-info-key'));
    expect(keysInMenu.indexOf('opened-tabs')).toBeLessThan(keysInMenu.indexOf('folders'));

    const overlay = document.querySelector<HTMLElement>('.ui-dialog__overlay')!;
    overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dialogEl()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(aside));

    await openFromContextMenu();
    document.querySelector<HTMLButtonElement>('[data-testid="session-info-layout-done"]')!.click();
    await vi.waitFor(() => expect(dialogEl()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(aside));
  });

  it('renders only real adjacent visible blocks so generic sibling rules draw single hairlines', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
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
    const visualEls = Array.from(body.children).map(el => el as HTMLElement)
      .toSorted((a, b) => parseFloat(a.style.order || '0') - parseFloat(b.style.order || '0'));
    expect(visualEls.slice(0, -1).every(el => el.classList.contains('si-item-sep'))).toBe(true);
    expect(visualEls.at(-1)?.classList.contains('si-item-sep')).toBe(false);
    expect(sessionInfoPanelSource).toContain('.si-body > .si-item-sep::after');
    expect(sessionInfoPanelSource).not.toContain('nth-child');
    expect(sessionInfoPanelSource).not.toContain(':last-child');
  });
});

describe('session info header dropdown and sidebar menus', () => {
  function headerMenuEl(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-testid="session-info-header-menu"]');
  }

  it('opens from the header caret, lists shared visibility items and restores focus on Escape with arrow navigation', async () => {
    await seedPluginCards();
    mountIntegratedPanel();
    const caret = document.querySelector<HTMLButtonElement>('[data-session-info-menu-trigger]')!;
    expect(caret.getAttribute('aria-haspopup')).toBe('menu');
    expect(caret.getAttribute('aria-expanded')).toBe('false');
    caret.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(headerMenuEl()).not.toBeNull());
    expect(caret.getAttribute('aria-expanded')).toBe('true');

    const menu = headerMenuEl()!;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('.ui-menu-item'));
    expect(items.map(item => item.getAttribute('data-session-info-menu-item'))).toEqual([
      'sidebar:toggle',
      'section:folders',
      'section:context',
      'section:opened-tabs',
      'section:available-tabs',
      'customize-layout',
    ]);
    // Compact single-line menu rows matching existing menus: no wrapped description lines,
    // no plugin cards inline past the item budget, trailing check marks for checked rows.
    expect(menu.querySelectorAll('.ui-menu-item__description')).toHaveLength(0);
    expect(items.at(-1)?.textContent?.trim()).toBe('自定义侧栏…');
    expect(items[0]?.getAttribute('role')).toBe('menuitemcheckbox');
    expect(items[1]?.querySelectorAll('.ch-si-menu-check svg').length).toBe(1);
    // Header stays plain icon buttons (caret sits beside the toggle with no pill divider).
    expect(document.querySelector('.ch-si-sep')).toBeNull();
    expect(document.querySelector('.ch-si-group')?.classList.contains('has-menu')).toBe(false);
    expect(items[0]?.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(items[0]);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[1]);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(headerMenuEl()).toBeNull());
    expect(document.activeElement).toBe(caret);
  });

  it('toggles sections from the header menu while keeping it open, syncing panel and dialog', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toContain('context'));
    document.querySelector<HTMLButtonElement>('[data-session-info-menu-trigger]')!.click();
    await vi.waitFor(() => expect(headerMenuEl()).not.toBeNull());

    const contextItem = headerMenuEl()!.querySelector<HTMLButtonElement>('[data-session-info-menu-item="section:context"]')!;
    expect(contextItem.getAttribute('aria-checked')).toBe('true');
    contextItem.click();
    await nextTick();
    expect(headerMenuEl()).not.toBeNull();
    expect(contextItem.getAttribute('aria-checked')).toBe('false');
    expect(panelItemKeys(root)).not.toContain('context');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout) ?? '{}').hidden).toEqual(['context']);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(headerMenuEl()).toBeNull());
    await openFromContextMenu();
    expect(rowSwitch('context').getAttribute('aria-checked')).toBe('false');
  });

  it('hides the sidebar from the header menu item and hides sections without force-showing the sidebar', async () => {
    const visible = ref(true);
    const root = mountIntegratedPanel('s1', { visible });
    await vi.waitFor(() => expect(panelItemKeys(root)).toContain('folders'));
    const caret = document.querySelector<HTMLButtonElement>('[data-session-info-menu-trigger]')!;
    caret.click();
    await vi.waitFor(() => expect(headerMenuEl()).not.toBeNull());
    headerMenuEl()!.querySelector<HTMLButtonElement>('[data-session-info-menu-item="sidebar:toggle"]')!.click();
    await nextTick();
    expect(visible.value).toBe(false);
    expect(root.querySelector('aside.session-info')).toBeNull();
    await vi.waitFor(() => expect(headerMenuEl()).toBeNull());

    caret.click();
    await vi.waitFor(() => expect(headerMenuEl()).not.toBeNull());
    expect(headerMenuEl()!.querySelector('[data-session-info-menu-item="sidebar:toggle"]')?.getAttribute('aria-checked')).toBe('false');
    headerMenuEl()!.querySelector<HTMLButtonElement>('[data-session-info-menu-item="section:context"]')!.click();
    await nextTick();
    expect(visible.value).toBe(false);
    expect(root.querySelector('aside.session-info')).toBeNull();
    expect(useSessionInfoItemLayout().isItemHidden('context')).toBe(true);
  });

  it('opens the dialog from the header menu restoring caret focus, and right-click sidebar menu shares the full item list', async () => {
    await seedPluginCards();
    let toggles = 0;
    mountIntegratedPanel('s1', { visible: ref(true), onToggleVisibility: () => { toggles += 1; } });
    const caret = document.querySelector<HTMLButtonElement>('[data-session-info-menu-trigger]')!;
    caret.click();
    await vi.waitFor(() => expect(headerMenuEl()).not.toBeNull());
    const rowState = (item: HTMLButtonElement) => ({
      text: (item.querySelector('.ui-menu-item__label') ?? item.querySelector('.panel-menu-label, .ch-si-menu-label') ?? item).textContent?.trim(),
      checked: item.getAttribute('aria-checked'),
    });
    const headerRows = Array.from(headerMenuEl()!.querySelectorAll<HTMLButtonElement>('.ui-menu-item')).map(rowState);
    findMenuItem(headerMenuEl()!, '自定义侧栏…').click();
    await vi.waitFor(() => expect(dialogEl()).not.toBeNull());
    expect(headerMenuEl()).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dialogEl()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(caret));

    const ctxMenu = await openSidebarContextMenu();
    const sideRows = Array.from(ctxMenu.querySelectorAll<HTMLButtonElement>('.ui-menu-item')).map(rowState);
    expect(sideRows.length).toBeGreaterThan(1);
    expect(sideRows).toEqual(headerRows);
    expect(ctxMenu.querySelectorAll('.ui-menu-item__description')).toHaveLength(0);
    // Rows sit on a single horizontal line (icon, label, trailing check).
    const firstCheckRow = ctxMenu.querySelectorAll<HTMLElement>('.ui-menu-item')[1]!;
    expect(Array.from(firstCheckRow.children).map(el => el.tagName)).toEqual(['svg', 'SPAN', 'SPAN']);
    findMenuItem(ctxMenu, '上下文').click();
    await nextTick();
    expect(useSessionInfoItemLayout().isItemHidden('context')).toBe(true);

    const reopened = await openSidebarContextMenu();
    const toggleItem = Array.from(reopened.querySelectorAll<HTMLButtonElement>('.ui-menu-item'))[0]!;
    expect(toggleItem.getAttribute('aria-checked')).toBe('true');
    toggleItem.click();
    await nextTick();
    expect(toggles).toBe(1);
  });
});

describe('session info menu inline budget', () => {
  it('inlines all rows within the item budget and folds plugin cards into Customize beyond it', () => {
    const t = (key: string) => key;
    const builtins = ['folders', 'context', 'opened-tabs', 'available-tabs'].map(key => ({ key, label: key, shown: true }));
    const withOneCard = buildSessionInfoMenuItems({
      t,
      visible: true,
      rows: [...builtins, { key: 'card:a', label: 'A', shown: true }],
    });
    const oneCardItems = withOneCard.filter(item => item.kind !== 'separator');
    expect(oneCardItems).toHaveLength(SESSION_INFO_MENU_INLINE_MAX_ITEMS);
    expect(oneCardItems.map(item => item.id)).toContain('section:card:a');
    expect(oneCardItems.every(item => !('description' in item))).toBe(true);

    const withTwoCards = buildSessionInfoMenuItems({
      t,
      visible: false,
      rows: [...builtins, { key: 'card:a', label: 'A', shown: true }, { key: 'card:b', label: 'B', shown: false }],
    });
    const twoCardItems = withTwoCards.filter(item => item.kind !== 'separator');
    expect(twoCardItems.some(item => item.id.startsWith('section:card:'))).toBe(false);
    expect(twoCardItems[0]?.selected).toBe(false);
    expect(twoCardItems.every(item => !('description' in item))).toBe(true);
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
    return Array.from(dialogEl()!.querySelectorAll('.sil-row')).map(n => n.getAttribute('data-session-info-key') ?? '');
  }

  it('requires moving past 4px and ignores plain grip clicks without touching storage or visibility', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    const start = downOnGrip('folders');
    moveTo(start.x, start.y + 3);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    upAt(start.x, start.y + 3);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);

    rowEl('folders').querySelector<HTMLButtonElement>('.sil-grip')!.click();
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(rowSwitch('folders').getAttribute('aria-checked')).toBe('true');
    expect(dialogEl()).not.toBeNull();
  });

  it('commits drop once on release with hidden rows in order and reorders panel without rebuilding other cards', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));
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
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'card:ship-check:checks', 'opened-tabs', 'available-tabs']);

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
    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders', 'context', 'card:ship-check:checks', 'available-tabs']);
    expect(menuRowKeys()).toEqual(saved.order);
    expect(dialogEl()).not.toBeNull();
    expect(document.querySelector('[data-testid="session-info-drag-ghost"]')).toBeNull();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    expect(root.querySelector('[data-plugin-card="ship-check:checks"]')).toBe(otherCardBefore);
  });

  it('skips storage writes for in-place drops and cancels drag on Escape without closing the dialog', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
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
    expect(dialogEl()!.querySelector('.is-drag-source')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(dialogEl()).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dialogEl()).toBeNull());
  });

  it('cancels drops released over the dialog overlay without closing the dialog', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    const start = downOnGrip('folders');
    moveTo(start.x, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).not.toBeNull();

    moveTo(start.x, 70);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    const overlay = document.querySelector<HTMLElement>('.ui-dialog__overlay')!;
    overlay.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(dialogEl()).not.toBeNull();

    upAt(start.x, 70);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
    expect(dialogEl()).not.toBeNull();
  });

  it('drags a hidden row to a new position and unhides it there', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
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
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs']);
    expect(rowSwitch('available-tabs').getAttribute('aria-checked')).toBe('false');

    rowSwitch('available-tabs').click();
    await nextTick();
    expect(panelItemKeys(root)).toEqual(['available-tabs', 'folders', 'context', 'opened-tabs']);
    expect(dialogEl()).not.toBeNull();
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
    expect(dialogEl()).not.toBeNull();

    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    expect(menuRowKeys()).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);
  });

  it('cancels drop when released left or right of list while y stays inside, and commits when x is inside', async () => {
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']));
    await openFromContextMenu();
    installPointerEnv();

    downOnGrip('opened-tabs');
    moveTo(760, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    upAt(760, 230);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);

    downOnGrip('opened-tabs');
    moveTo(1120, 230);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).toBeNull();
    upAt(1120, 230);
    await nextTick();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
    expect(panelItemKeys(root)).toEqual(['folders', 'context', 'opened-tabs', 'available-tabs']);

    downOnGrip('opened-tabs');
    moveTo(900, 104);
    await nextTick();
    expect(document.querySelector('[data-testid="session-info-drop-indicator"]')).not.toBeNull();
    upAt(900, 104);
    await nextTick();
    expect(menuRowKeys()[0]).toBe('opened-tabs');
    expect(dialogEl()).not.toBeNull();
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
    expect(dialogEl()).not.toBeNull();
  });
});

describe('session info CSS order visual layout stability', () => {
  it('reorders visual blocks via CSS order without moving existing DOM elements or their order', async () => {
    await seedPluginCards();
    const root = mountIntegratedPanel();
    await vi.waitFor(() => expect(panelItemKeys(root)).toHaveLength(6));
    const domBefore = panelDomKeys(root);
    const refsBefore = new Map(domBefore.map(key => [key, root.querySelector(`[data-session-info-item="${key}"]`)]));

    const itemLayout = useSessionInfoItemLayout();
    itemLayout.moveItemToIndex('opened-tabs', 0, ['sched-demo:tasks', 'ship-check:checks']);
    await nextTick();
    itemLayout.setItemHidden('available-tabs', true);
    await nextTick();

    expect(panelItemKeys(root)).toEqual(['opened-tabs', 'folders', 'context', 'card:sched-demo:tasks', 'card:ship-check:checks']);
    expect(panelDomKeys(root)).toEqual(domBefore.filter(key => key !== 'available-tabs'));
    for (const key of panelDomKeys(root)) {
      expect(root.querySelector(`[data-session-info-item="${key}"]`)).toBe(refsBefore.get(key));
    }

    itemLayout.setItemHidden('available-tabs', false);
    await nextTick();
    expect(panelItemKeys(root)).toEqual([
      'opened-tabs', 'folders', 'context', 'card:sched-demo:tasks', 'card:ship-check:checks', 'available-tabs',
    ]);
    for (const key of panelDomKeys(root)) {
      if (key === 'available-tabs') continue;
      expect(root.querySelector(`[data-session-info-item="${key}"]`)).toBe(refsBefore.get(key));
    }
  });
});
