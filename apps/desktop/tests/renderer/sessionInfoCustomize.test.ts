// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, nextTick, type App } from 'vue';
import { useContextInspector } from '../../src/renderer/core/composables';
import {
  STORAGE_KEYS,
  applyVisibleOrder,
  canMoveSessionInfoItem,
  clearSessionInfoLayout,
  defaultSessionInfoOrder,
  dropSessionInfoKey,
  loadSessionInfoLayout,
  mergeSessionInfoOrder,
  moveSessionInfoItem,
  parseSessionInfoLayout,
  saveSessionInfoLayout,
  sessionInfoDropIndex,
  sessionInfoIndicatorOrder,
} from '../../src/renderer/core/lib';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { SessionFolderInfoRow } from '../../src/renderer/client/stores';
import type { UiPluginSessionCardEntry } from '../../src/renderer/client/plugins';
import SessionInfoPanel from '../../src/renderer/components/chat/SessionInfoPanel.vue';
import SessionInfoPluginCards from '../../src/renderer/features/plugins/SessionInfoPluginCards.vue';
import SessionInfoTabs from '../../src/renderer/components/chat/SessionInfoTabs.vue';

const store = vi.hoisted(() => ({
  rows: vi.fn(),
  foldersForSession: vi.fn(),
  contextState: vi.fn(),
  observe: vi.fn(),
  observeContext: vi.fn(),
  refreshContext: vi.fn(),
  unobserve: vi.fn(),
  unobserveContext: vi.fn(),
  refresh: vi.fn(),
  refreshing: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
  sessions: [] as unknown[],
  mergedWorkspaces: [] as Array<{ id: string; name: string }>,
  workspaceIdForSession: () => '',
}));

const pluginFakes = vi.hoisted(() => ({
  sessionCards: [] as UiPluginSessionCardEntry[],
}));

vi.mock('../../src/renderer/client/stores', () => ({
  sessionsStore: () => sessionState,
  workspacesStore: () => sessionState,
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const { toRef } = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
    useSessionInfo: () => store,
    useWorkspaceViews: () => ({ mergedWorkspaces: toRef(() => sessionState.mergedWorkspaces) }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    useUiPlugins: () => ({
      ...actual.useUiPlugins(),
      sessionCards: computed(() => pluginFakes.sessionCards),
      panels: computed(() => []),
      ensureSessionCardFrame: vi.fn(),
      teardownSessionCardFrame: vi.fn(),
      registerSessionCardIframeWindow: vi.fn(),
    }),
  };
});

function folderRow(path = '/home/dev/acme-web'): SessionFolderInfoRow {
  return {
    path,
    primary: true,
    state: {
      status: 'ready',
      value: {
        branch: 'feat/checkout-flow',
        upstream: 'origin/feat/checkout-flow',
        detached: false,
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 12,
        deletions: 3,
        pullRequest: null,
      },
    },
  };
}

function pluginCard(key: string, title: string): UiPluginSessionCardEntry {
  return {
    key,
    pluginId: key.split(':')[0]!,
    id: key.split(':')[1]!,
    title,
    order: 1,
    collapsed: true,
    data: null,
  };
}

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  localStorage.clear();
  useContextInspector().setContextInspectorEnabled(false);
  const rows = [folderRow()];
  store.rows.mockReset().mockReturnValue(rows);
  store.foldersForSession.mockReset().mockReturnValue([{ path: '/home/dev/acme-web', primary: true }]);
  store.contextState.mockReset().mockReturnValue({ status: 'loading' });
  for (const fn of [store.observe, store.observeContext, store.refreshContext, store.unobserve, store.unobserveContext, store.refresh, store.refreshing]) {
    fn.mockReset();
  }
  store.refreshing.mockReturnValue(false);
  pluginFakes.sessionCards = [
    pluginCard('plugin-a:tasks', '定时任务'),
    pluginCard('plugin-b:release', '发布检查'),
  ];
  if (typeof HTMLElement.prototype.setPointerCapture !== 'function') {
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.hasPointerCapture = () => false;
  }
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
  useContextInspector().setContextInspectorEnabled(false);
});

function defaultPanelProps(): Record<string, unknown> {
  return {
    sessionId: 's1',
    mode: 'sidebar',
    tabs: [
      { id: 'tab-diff', type: 'diff', title: '改动' },
      { id: 'tab-file', type: 'file', title: 'SearchBar.tsx' },
    ],
    available: [{ type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false }],
  };
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
}

async function mountComponent(component: unknown, props: Record<string, unknown>): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(component as never, props);
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
  return host;
}

async function mountPanel(props: Record<string, unknown> = {}): Promise<HTMLDivElement> {
  return mountComponent(SessionInfoPanel, { ...defaultPanelProps(), ...props });
}

function visualKeys(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('[data-si-item-key]')]
    .map(node => ({ key: node.dataset['siItemKey'] ?? '', order: Number.parseInt(node.style.order || '0', 10) }))
    .toSorted((a, b) => a.order - b.order)
    .map(item => item.key);
}

function storedLayout(): { order?: string[]; hidden?: string[] } | null {
  const raw = localStorage.getItem(STORAGE_KEYS.sessionInfoLayout);
  return raw === null ? null : JSON.parse(raw) as { order?: string[]; hidden?: string[] };
}

function itemRoot(el: HTMLElement, key: string): HTMLElement {
  const node = [...el.querySelectorAll<HTMLElement>('[data-si-item-key]')]
    .find(candidate => candidate.dataset['siItemKey'] === key);
  if (!node) throw new Error(`Expected sidebar item ${key}`);
  return node;
}

function openElements<T extends HTMLElement = HTMLElement>(selector: string): T[] {
  return [...document.querySelectorAll<T>(selector)]
    .filter(el => el.closest('.ui-menu-pop-leave-active') === null);
}

function openMenuEl(selector: string): HTMLElement | null {
  return openElements(selector)[0] ?? null;
}

function menuItems(selector = '.panel-context-menu'): HTMLButtonElement[] {
  return openElements<HTMLButtonElement>(`${selector} .ui-menu-item`);
}

function menuLabels(selector = '.panel-context-menu'): string[] {
  return menuItems(selector).map(item => item.textContent?.trim() ?? '');
}

async function clickMenuItem(label: string, selector = '.panel-context-menu'): Promise<void> {
  const button = menuItems(selector).find(item => item.textContent?.trim() === label);
  if (!button) throw new Error(`Menu item not found: ${label}; got ${menuLabels(selector).join(', ')}`);
  expect(button.disabled).toBe(false);
  button.click();
  await settle();
}

async function rightClick(el: HTMLElement, selector: string): Promise<void> {
  const target = el.querySelector<HTMLElement>(selector)!;
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 }));
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 420, clientY: 160 }),
  );
  await settle();
}

describe('sessionInfoLayout model and persistence', () => {
  it('merges stored order with new plugin cards near default anchors and drops stale keys deterministically', () => {
    const defaults = defaultSessionInfoOrder(['card:a', 'card:b']);
    expect(mergeSessionInfoOrder([], defaults)).toEqual([
      'folders', 'context', 'card:a', 'card:b', 'opened-tabs', 'available-tabs',
    ]);

    const partial = ['available-tabs', 'folders', 'removed-plugin-card', 'available-tabs'];
    const merged = mergeSessionInfoOrder(partial, defaults);
    expect(merged.indexOf('available-tabs')).toBeLessThan(merged.indexOf('folders'));
    expect(merged).not.toContain('removed-plugin-card');
    expect(new Set(merged).size).toBe(defaults.length);
    expect(merged.filter(key => defaults.includes(key)).toSorted()).toEqual([...defaults].toSorted());
    expect(mergeSessionInfoOrder(merged, defaults)).toEqual(merged);
  });

  it('tolerates malformed storage and keeps context out of hidden', () => {
    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, '{broken json');
    expect(loadSessionInfoLayout()).toEqual({ order: [], hidden: [] });
    expect(parseSessionInfoLayout([1, 2, 3])).toEqual({ order: [], hidden: [] });
    expect(parseSessionInfoLayout({ order: ['folders', 7, 'folders'], hidden: ['context', 'opened-tabs', null] }))
      .toEqual({ order: ['folders'], hidden: ['opened-tabs'] });

    saveSessionInfoLayout({ order: ['opened-tabs', 'folders'], hidden: ['card:uninstalled:tasks', 'opened-tabs'] });
    expect(loadSessionInfoLayout()).toEqual({
      order: ['opened-tabs', 'folders'],
      hidden: ['card:uninstalled:tasks', 'opened-tabs'],
    });
    clearSessionInfoLayout();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
  });

  it('moves items among visible neighbors without moving hidden keys', () => {
    const ordered = ['a', 'hidden-b', 'c', 'd'];
    const visible = ['a', 'c', 'd'];
    expect(canMoveSessionInfoItem(visible, 'a', 'up')).toBe(false);
    expect(canMoveSessionInfoItem(visible, 'd', 'down')).toBe(false);
    expect(moveSessionInfoItem(ordered, visible, 'c', 'up')).toEqual(['c', 'hidden-b', 'a', 'd']);
    expect(moveSessionInfoItem(ordered, visible, 'a', 'up')).toEqual(ordered);
    expect(applyVisibleOrder(['a', 'x', 'b'], ['b', 'a'])).toEqual(['b', 'x', 'a']);
  });

  it('keeps the drop indicator at the exact slot where drop commits the item', () => {
    const visible = ['a', 'b', 'c', 'd'];
    const visibleOrders = visible.map((key, index) => ({ key, order: index * 10 }));
    for (const draggedKey of visible) {
      const remaining = visible.filter(key => key !== draggedKey);
      for (let dropIndex = 0; dropIndex <= remaining.length; dropIndex += 1) {
        const indicatorOrder = sessionInfoIndicatorOrder(visibleOrders, draggedKey, dropIndex);
        const placed = [
          ...remaining.map(key => ({ key, order: visibleOrders.find(item => item.key === key)!.order })),
          { key: 'INDICATOR', order: indicatorOrder },
        ].toSorted((a, b) => a.order - b.order).map(item => item.key);
        const nextVisible = dropSessionInfoKey(visible, draggedKey, dropIndex);
        expect(placed.filter(key => key !== 'INDICATOR')).toEqual(remaining);
        expect(placed.indexOf('INDICATOR')).toBe(dropIndex);
        const committed = placed.filter(key => key !== 'INDICATOR');
        committed.splice(dropIndex, 0, draggedKey);
        expect(committed).toEqual(nextVisible);
      }
    }
    const slots = [
      { key: 'a', top: 0, height: 100 },
      { key: 'b', top: 100, height: 100 },
      { key: 'c', top: 200, height: 100 },
    ];
    expect(sessionInfoDropIndex(slots, 'c', 120)).toBe(1);
    expect(sessionInfoDropIndex(slots, 'a', 260)).toBe(2);
  });
});

describe('SessionInfoPanel ordering and visibility', () => {
  it('matches main order and visibility by default without writing storage, with single hairline per boundary', async () => {
    const el = await mountPanel();
    expect(visualKeys(el)).toEqual([
      'folders', 'card:plugin-a:tasks', 'card:plugin-b:release', 'opened-tabs', 'available-tabs',
    ]);
    expect(el.querySelector('.si-context')).toBeNull();
    const items = [...el.querySelectorAll<HTMLElement>('[data-si-item-key]')];
    expect(items.filter(node => node.classList.contains('si-sep'))).toHaveLength(items.length - 1);
    expect(items.at(-1)!.classList.contains('si-sep')).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();
  });

  it('keeps exactly one separator on each item except the visually last one across hide and reorder', async () => {
    const el = await mountPanel();
    const assertSeparators = () => {
      const sorted = [...el.querySelectorAll<HTMLElement>('[data-si-item-key]')]
        .toSorted((a, b) => Number.parseInt(a.style.order, 10) - Number.parseInt(b.style.order, 10));
      expect(sorted).toHaveLength(visualKeys(el).length);
      for (const [index, node] of sorted.entries()) {
        expect(node.classList.contains('si-sep')).toBe(index < sorted.length - 1);
      }
    };
    assertSeparators();

    await rightClick(el, '[data-si-item-key="card:plugin-a:tasks"] .sipc-head-row');
    await clickMenuItem('隐藏此项', '.plugin-quick-menu');
    expect(visualKeys(el)).not.toContain('card:plugin-a:tasks');
    assertSeparators();

    for (let i = 0; i < 3; i += 1) {
      await rightClick(el, '[data-si-item-key="available-tabs"] .sit-label');
      await clickMenuItem('上移');
    }
    expect(visualKeys(el)[0]).toBe('available-tabs');
    assertSeparators();
  });

  it('reorders via right-click heading menu, disables boundary moves and keeps click-to-collapse intact', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    const el = await mountPanel();

    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    expect(openMenuEl('.panel-context-menu')).not.toBeNull();
    const up = menuItems().find(item => item.textContent?.trim() === '上移')!;
    const down = menuItems().find(item => item.textContent?.trim() === '下移')!;
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(false);
    await clickMenuItem('下移');

    expect(visualKeys(el)).toEqual([
      'context', 'folders', 'card:plugin-a:tasks', 'card:plugin-b:release', 'opened-tabs', 'available-tabs',
    ]);
    expect(storedLayout()?.order?.slice(0, 2)).toEqual(['context', 'folders']);

    await rightClick(el, '[data-si-item-key="available-tabs"] .sit-label');
    expect(menuItems().find(item => item.textContent?.trim() === '下移')!.disabled).toBe(true);
    await clickMenuItem('上移');
    expect(visualKeys(el).slice(-2)).toEqual(['available-tabs', 'opened-tabs']);

    const contextHeading = el.querySelector<HTMLButtonElement>('.sic-heading')!;
    contextHeading.click();
    await settle();
    expect(contextHeading.getAttribute('aria-expanded')).toBe('false');
    expect(openMenuEl('.panel-context-menu')).toBeNull();
  });

  it('hides items, restores them individually or all at once, and resets to default', async () => {
    const el = await mountPanel();

    await rightClick(el, '[data-si-item-key="available-tabs"] .sit-label');
    await clickMenuItem('隐藏此项');
    expect(visualKeys(el)).not.toContain('available-tabs');
    expect(storedLayout()?.hidden).toEqual(['available-tabs']);

    await rightClick(el, '[data-si-item-key="opened-tabs"] .sit-label');
    await clickMenuItem('隐藏此项');
    expect(visualKeys(el)).not.toContain('opened-tabs');

    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    expect(menuLabels()).toContain('显示：可打开');
    expect(menuLabels()).toContain('显示：已打开标签页');
    await clickMenuItem('显示：可打开');
    expect(visualKeys(el)).toContain('available-tabs');
    expect(visualKeys(el)).not.toContain('opened-tabs');

    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    await clickMenuItem('显示全部');
    expect(visualKeys(el)).toContain('opened-tabs');

    await rightClick(el, '[data-si-item-key="opened-tabs"] .sit-label');
    await clickMenuItem('下移');
    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    await clickMenuItem('恢复默认顺序与显示');
    expect(visualKeys(el)).toEqual([
      'folders', 'card:plugin-a:tasks', 'card:plugin-b:release', 'opened-tabs', 'available-tabs',
    ]);
    expect(storedLayout()).toBeNull();
  });

  it('extends the plugin card quick menu for right-click and ... without breaking its own items', async () => {
    const el = await mountPanel();
    const cardA = itemRoot(el, 'card:plugin-a:tasks');

    await rightClick(cardA, '.sipc-head-row');
    expect(openMenuEl('.plugin-quick-menu')).not.toBeNull();
    expect(openMenuEl('.panel-context-menu')).toBeNull();
    const labels = menuLabels('.plugin-quick-menu');
    expect(labels).toContain('插件设置与权限');
    expect(labels).toContain('管理所有插件');
    expect(labels).toContain('上移');
    expect(labels).toContain('下移');
    expect(labels).toContain('隐藏此项');
    expect(labels).toContain('恢复默认顺序与显示');

    openElements<HTMLButtonElement>('[data-testid="plugin-quick-card-move-down"]')[0]!.click();
    await settle();
    expect(visualKeys(el).indexOf('card:plugin-a:tasks')).toBeGreaterThan(visualKeys(el).indexOf('card:plugin-b:release'));

    await rightClick(itemRoot(el, 'card:plugin-b:release'), '.sipc-head-row');
    openElements<HTMLButtonElement>('[data-testid="plugin-quick-card-hide"]')[0]!.click();
    await settle();
    expect(el.querySelector('[data-plugin-card="plugin-b:release"]')).toBeNull();
    expect(storedLayout()?.hidden).toEqual(['card:plugin-b:release']);

    await rightClick(cardA, '.sipc-head-row');
    await clickMenuItem('显示：发布检查', '.plugin-quick-menu');
    expect(el.querySelector('[data-plugin-card="plugin-b:release"]')).not.toBeNull();

    app!.unmount();
    host!.remove();
    const standalone = await mountComponent(SessionInfoPluginCards, {});
    await rightClick(standalone, '.sipc-head-row');
    expect(openMenuEl('[data-testid="plugin-quick-card-hide"]')).toBeNull();
    expect(menuLabels('.plugin-quick-menu')).toContain('插件设置与权限');
  });

  it('maps context visibility to contextInspectorEnabled and never stores context in hidden', async () => {
    useContextInspector().setContextInspectorEnabled(true);
    const el = await mountPanel();
    expect(el.querySelector('.si-context')).not.toBeNull();

    await rightClick(el, '[data-si-item-key="context"] .sic-heading');
    expect(menuLabels()).toContain('隐藏上下文');
    await clickMenuItem('隐藏上下文');
    expect(el.querySelector('.si-context')).toBeNull();
    expect(useContextInspector().contextInspectorEnabled.value).toBe(false);
    expect(storedLayout()?.hidden ?? []).not.toContain('context');

    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    await clickMenuItem('显示：上下文');
    expect(useContextInspector().contextInspectorEnabled.value).toBe(true);
    expect(el.querySelector('.si-context')).not.toBeNull();

    await rightClick(el, '[data-si-item-key="context"] .sic-heading');
    await clickMenuItem('隐藏上下文');
    await rightClick(el, '[data-si-item-key="folders"] .sif-head');
    await clickMenuItem('恢复默认顺序与显示');
    expect(useContextInspector().contextInspectorEnabled.value).toBe(false);
  });

  it('restores persisted order and hidden state after remount and keeps unknown hidden keys', async () => {
    localStorage.setItem(STORAGE_KEYS.sessionInfoLayout, JSON.stringify({
      order: ['available-tabs', 'folders'],
      hidden: ['card:uninstalled:tasks', 'opened-tabs'],
    }));
    const first = await mountPanel();
    expect(visualKeys(first)).toEqual([
      'available-tabs', 'folders', 'card:plugin-a:tasks', 'card:plugin-b:release',
    ]);

    await rightClick(first, '[data-si-item-key="folders"] .sif-head');
    await clickMenuItem('下移');
    expect(storedLayout()?.hidden).toContain('card:uninstalled:tasks');

    const expectedAfterMove = visualKeys(first);
    app!.unmount();
    host!.remove();
    const second = await mountPanel();
    expect(visualKeys(second)).toEqual(expectedAfterMove);
    expect(visualKeys(second)).not.toContain('opened-tabs');
  });

  it('opens the layout menu with keyboard contextmenu on a focused heading and supports arrow selection', async () => {
    const el = await mountPanel();
    const heading = el.querySelector<HTMLButtonElement>('[data-si-item-key="folders"] .sif-heading')!;
    heading.focus();
    heading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }));
    await settle();
    expect(openMenuEl('.panel-context-menu')).not.toBeNull();
    expect(document.activeElement?.closest('.panel-context-menu')).not.toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe('下移');
    document.activeElement!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(visualKeys(el).slice(0, 2)).toEqual(['card:plugin-a:tasks', 'folders']);
  });

  it('shows insertion indicator and ghost during handle drag, cancels on Escape and persists on drop', async () => {
    const el = await mountPanel();
    const layoutOrderBefore = visualKeys(el);

    const assignRects = () => {
      const visual = visualKeys(el);
      for (const node of el.querySelectorAll<HTMLElement>('[data-si-item-key]')) {
        const index = visual.indexOf(node.dataset['siItemKey'] ?? '');
        node.getBoundingClientRect = () => ({
          top: index * 100, bottom: index * 100 + 100, height: 100, width: 280,
          left: 0, right: 280, x: 0, y: index * 100, toJSON: () => ({}),
        }) as DOMRect;
      }
    };

    const gripFor = (key: string) => itemRoot(el, key).querySelector<HTMLElement>('.si-grip')!;
    const firePointer = (type: string, target: EventTarget, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(event, {
        pointerId: { value: 1 },
        isPrimary: { value: true },
        pointerType: { value: 'mouse' },
      });
      target.dispatchEvent(event);
    };

    assignRects();
    firePointer('pointerdown', gripFor('available-tabs'), 8, 450);
    firePointer('pointermove', window, 9, 452);
    await settle();
    expect(el.querySelector('.si-drop-indicator')).toBeNull();
    firePointer('pointerup', window, 9, 452);
    await settle();
    expect(visualKeys(el)).toEqual(layoutOrderBefore);

    firePointer('pointerdown', gripFor('available-tabs'), 8, 450);
    firePointer('pointermove', window, 12, 20);
    await settle();
    expect(el.querySelector('.si-drop-indicator')).not.toBeNull();
    expect(el.querySelector('.si-body')?.classList.contains('is-dragging')).toBe(true);
    expect(itemRoot(el, 'available-tabs').classList.contains('is-drag-source')).toBe(true);
    expect(document.querySelector('.si-drag-ghost')).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sessionInfoLayout)).toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(el.querySelector('.si-drop-indicator')).toBeNull();
    expect(document.querySelector('.si-drag-ghost')).toBeNull();
    expect(visualKeys(el)).toEqual(layoutOrderBefore);

    assignRects();
    firePointer('pointerdown', gripFor('available-tabs'), 8, 450);
    firePointer('pointermove', window, 12, 20);
    await settle();
    const indicator = el.querySelector<HTMLElement>('.si-drop-indicator')!;
    const indicatorOrder = Number.parseInt(indicator.style.order, 10);
    const firstOrder = Number.parseInt(itemRoot(el, layoutOrderBefore[0]!).style.order, 10);
    expect(indicatorOrder).toBeLessThan(firstOrder);
    firePointer('pointerup', window, 12, 20);
    await settle();

    expect(visualKeys(el)[0]).toBe('available-tabs');
    expect(storedLayout()?.order?.[0]).toBe('available-tabs');
    expect(document.querySelector('.si-drag-ghost')).toBeNull();

    app!.unmount();
    host!.remove();
    const tabsEl = await mountComponent(SessionInfoTabs, {
      tabs: [{ id: 't1', type: 'file', title: 'cart.ts' }],
      available: [{ type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: false }],
      section: 'available',
    });
    expect(tabsEl.querySelector('.sit-opened')).toBeNull();
    expect(tabsEl.querySelector('.sit-available')).not.toBeNull();
  });
});
