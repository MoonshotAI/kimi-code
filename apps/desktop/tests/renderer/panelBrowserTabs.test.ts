// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessionId: { value: 's1' as string | null },
  workspaceId: { value: 'w1' as string | null },
  mobile: { value: false },
  forkSession: vi.fn(async (_id: string) => {}),
  pushOperationFailure: vi.fn(),
  bridge: null as unknown,
  dialog: { options: null as unknown as { onConfirm: (value?: string) => void; onCancel: () => void }, show: vi.fn(), close: vi.fn(), dispose: vi.fn() },
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
  useActiveSession: () => ({ activeSessionId: mocks.sessionId }),
  useWorkspaceViews: () => ({ activeWorkspaceId: mocks.workspaceId }),
  useSessionActions: () => ({ forkSession: mocks.forkSession }),
  useWarningActions: () => ({ pushOperationFailure: mocks.pushOperationFailure }),
  useIsMobile: () => mocks.mobile,
}));
vi.mock('../../src/renderer/lib/nativeBrowser', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getNativeBrowserBridge: () => mocks.bridge,
}));
vi.mock('../../src/renderer/lib/browserOverlayDialog', () => ({
  registerBrowserOverlayDialog: (options: typeof mocks.dialog.options) => { mocks.dialog.options = options; return mocks.dialog; },
}));

import { __resetBrowserUserMuteStateForTests } from '../../src/renderer/lib/browserUserMuteState';
import { usePanelBrowserTabs } from '../../src/renderer/composables/usePanelBrowserTabs';

type Tab = {
  id: string;
  type: string;
  title: string;
  payload?: { browserId: string; customTitle?: string; pluginTabKey?: string; pluginOwnerId?: string };
};
type Options = Parameters<typeof usePanelBrowserTabs>[0];

let app: App | undefined;

function open(titles: string[]) {
  const panelTabs = ref<Tab[]>(titles.map((title, index) => ({ id: `t${index}`, type: 'browser', title, payload: { browserId: `b${index}` } })));
  const activeTabId = ref<string | null>(panelTabs.value[0]?.id ?? null);
  const panel = {
    panelTabs,
    activeTab: computed(() => panelTabs.value.find((tab) => tab.id === activeTabId.value) ?? null),
    panelVisible: ref(true),
    panelInteractionVersion: ref(0),
    openTab: vi.fn((type: string, payload: Tab['payload']) => {
      const tab = panel.addTabInBackground(type, payload);
      activeTabId.value = tab.id;
      return tab;
    }),
    addTabInBackground: vi.fn((type: string, payload: Tab['payload']) => {
      const tab: Tab = { id: `t${panelTabs.value.length}`, type, title: payload?.customTitle || 'New', payload };
      panelTabs.value = [...panelTabs.value, tab];
      return tab;
    }),
    updateTabPayload: vi.fn((id: string, payload: Tab['payload']) => {
      panelTabs.value = panelTabs.value.map((tab) =>
        tab.id === id ? { ...tab, payload, title: payload?.customTitle || tab.title } : tab,
      );
    }),
    moveTabAfter: vi.fn(),
    activateTab: vi.fn((id: string) => {
      activeTabId.value = id;
    }),
    renameBrowserTab: vi.fn(),
    closeTab: vi.fn((id: string) => { panelTabs.value = panelTabs.value.filter((tab) => tab.id !== id); }),
  };
  const page = { navigateTo: vi.fn(async (_url: string) => {}), focusAddress: vi.fn(async () => {}), reload: vi.fn(async () => {}) };
  const canOpen = ref(true);
  const host = {
    browserPanel: vi.fn((_id: string): typeof page | undefined => page),
    requestClose: vi.fn(async () => {}),
    focusTab: vi.fn(),
    focusAfterClose: vi.fn(),
  };
  let tabs!: ReturnType<typeof usePanelBrowserTabs>;
  app = createApp(defineComponent({
    setup() {
      tabs = usePanelBrowserTabs({ panel: panel as unknown as Options['panel'], t: ((key: string) => key) as Options['t'], canOpenBrowser: () => canOpen.value, ...host });
      return () => h('div');
    },
  }));
  app.mount(document.createElement('div'));
  return { tabs, panel, page, host, canOpen };
}

function browserHost() {
  const bridge = {
    browserClone: vi.fn(async (_from: string, _to: string): Promise<unknown> => ({ url: 'https://example.test/', title: 'Copy' })),
    browserClose: vi.fn(),
    browserTabCommand: vi.fn(async (_request: unknown): Promise<unknown> => ({ muted: true })),
  };
  mocks.bridge = bridge;
  return bridge;
}

beforeEach(() => {
  setActivePinia(createPinia());
  __resetBrowserUserMuteStateForTests();
  mocks.sessionId.value = 's1';
  mocks.workspaceId.value = 'w1';
  mocks.mobile.value = false;
  mocks.bridge = null;
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.clearAllMocks();
});

it('sends the page to the address it was opened for', async () => {
  const { tabs, panel, page, host } = open([]);
  await tabs.openBrowserUrl('https://example.test/');
  expect(host.browserPanel).toHaveBeenCalledExactlyOnceWith(panel.panelTabs.value[0]!.id);
  expect(page.navigateTo).toHaveBeenCalledExactlyOnceWith('https://example.test/');
});

it('forgets the state of a tab once it is closed', async () => {
  const { tabs, panel } = open(['A', 'B']);
  tabs.onBrowserStateChange('t0', { title: 'A' } as never);
  tabs.onBrowserStateChange('t1', { title: 'B' } as never);
  panel.closeTab('t0');
  await nextTick();
  expect(Object.keys(tabs.browserStates.value)).toEqual(['t1']);
  expect(tabs.browserBindings.value).toEqual([{ tabId: 't1', browserId: 'b1' }]);
});

it.each([
  ['the session changes', (rig: ReturnType<typeof open>) => { mocks.sessionId.value = 's2'; return rig; }],
  ['the project changes', (rig: ReturnType<typeof open>) => { mocks.workspaceId.value = 'w2'; return rig; }],
  ['the tab is closed', (rig: ReturnType<typeof open>) => { rig.panel.closeTab('t0'); return rig; }],
])('throws away a copy that arrives after %s', async (_name, change) => {
  const bridge = browserHost();
  let finish!: (state: unknown) => void;
  bridge.browserClone.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const rig = open(['A']);
  rig.tabs.onBrowserTabAction('t0', 'duplicate');
  change(rig);
  finish({ url: '', title: '' });
  await vi.waitFor(() => { expect(bridge.browserClose).toHaveBeenCalledExactlyOnceWith(bridge.browserClone.mock.calls[0]![1]); });
  expect(rig.panel.openTab).not.toHaveBeenCalled();
  expect(rig.panel.addTabInBackground).not.toHaveBeenCalled();
});

it('puts a copy in the background when the panel was used meanwhile', async () => {
  const bridge = browserHost();
  const { tabs, panel } = open(['A']);
  tabs.onBrowserTabAction('t0', 'duplicate');
  panel.panelInteractionVersion.value += 1;
  await vi.waitFor(() => { expect(panel.moveTabAfter).toHaveBeenCalledExactlyOnceWith('t1', 't0'); });
  expect(panel.openTab).not.toHaveBeenCalled();
  expect(bridge.browserClose).not.toHaveBeenCalled();
});

it('says so when a command fails', async () => {
  const failure = new Error('gone');
  browserHost().browserTabCommand.mockRejectedValueOnce(failure);
  open(['A']).tabs.onBrowserTabAction('t0', 'mute');
  await vi.waitFor(() => { expect(mocks.pushOperationFailure).toHaveBeenCalledExactlyOnceWith('browser-tab-action', failure, { title: 'browser.tabMenu.actionFailed' }); });
});

it('renames only the tab that was asked about, and nothing after cancelling', () => {
  const { tabs, panel } = open(['A', 'B']);
  tabs.onBrowserTabAction('t1', 'rename');
  expect(mocks.dialog.show.mock.calls[0]![0]).toMatchObject({ input: { value: 'B' } });
  mocks.dialog.options.onConfirm('Docs');
  expect(panel.renameBrowserTab).toHaveBeenCalledExactlyOnceWith('t1', 'Docs');
  tabs.onBrowserTabAction('t0', 'rename');
  mocks.dialog.options.onCancel();
  mocks.dialog.options.onConfirm('Late');
  expect(panel.renameBrowserTab).toHaveBeenCalledOnce();
  app!.unmount();
  app = undefined;
  expect(mocks.dialog.dispose).toHaveBeenCalledOnce();
});

it('asks before closing the others and returns to the tab', async () => {
  const { tabs, host } = open(['A', 'B']);
  tabs.onBrowserTabAction('t1', 'close-others');
  await vi.waitFor(() => { expect(host.focusTab).toHaveBeenCalledExactlyOnceWith('t1'); });
  expect(host.requestClose).toHaveBeenCalledExactlyOnceWith('others', 't1');
});

it('leaves a shortcut alone where there is no browser to act on', async () => {
  const { tabs, panel, page, host, canOpen } = open(['A']);
  expect(await tabs.browserShortcut('reload')).toBe(true);
  expect(page.reload).toHaveBeenCalledOnce();
  host.browserPanel.mockReturnValueOnce(undefined);
  expect(await tabs.browserShortcut('focus-address')).toBe(true);
  expect(page.focusAddress).not.toHaveBeenCalled();
  panel.panelVisible.value = false;
  expect(await tabs.browserShortcut('reload')).toBe(false);
  expect(await tabs.browserShortcut('new-tab')).toBe(true);
  mocks.mobile.value = true;
  expect(await tabs.browserShortcut('new-tab')).toBe(false);
  mocks.mobile.value = false;
  canOpen.value = false;
  expect(await tabs.browserShortcut('new-tab')).toBe(false);
  expect(panel.openTab).toHaveBeenCalledOnce();
});

it('reuses a keyed plugin browser tab, updates customTitle, supports background open, and applies single-tab unmute override', async () => {
  const bridge = browserHost();
  bridge.browserTabCommand.mockImplementation(async (req: unknown) => ({
    url: 'http://127.0.0.1:49750/s/tok',
    title: 'Studio',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    muted: (req as { action: string }).action === 'mute',
  }));
  const { tabs, panel, page } = open([]);

  await tabs.openBrowserUrl('http://127.0.0.1:49750/s/tok1', {
    pluginOwnerId: 'studio-plugin',
    pluginTabKey: 'studio-plugin:studio',
    customTitle: 'Animation Studio',
    activate: true,
    muted: false,
    clearUserMuteOverride: true,
  });
  expect(panel.panelTabs.value).toHaveLength(1);
  const firstTab = panel.panelTabs.value[0]!;
  expect(firstTab.payload).toMatchObject({
    customTitle: 'Animation Studio',
    pluginOwnerId: 'studio-plugin',
    pluginTabKey: 'studio-plugin:studio',
  });
  expect(tabs.countPluginBrowserTabs('studio-plugin').count).toBe(1);
  expect(tabs.countPluginBrowserTabs('studio-plugin').hasTabKey('studio-plugin:studio')).toBe(true);
  expect(bridge.browserTabCommand).toHaveBeenCalledExactlyOnceWith({
    browserId: firstTab.payload!.browserId,
    action: 'unmute',
  });
  expect(tabs.browserStates.value[firstTab.id]?.muted).toBe(false);
  expect(page.navigateTo).toHaveBeenLastCalledWith('http://127.0.0.1:49750/s/tok1');

  tabs.onBrowserTabAction(firstTab.id, 'mute');
  await vi.waitFor(() => {
    expect(tabs.countPluginBrowserTabs('studio-plugin').isTabUserMuted('studio-plugin:studio')).toBe(true);
  });

  await tabs.openBrowserUrl('http://127.0.0.1:51200/s/tok2', {
    pluginOwnerId: 'studio-plugin',
    pluginTabKey: 'studio-plugin:studio',
    customTitle: 'Animation Studio · Demo',
    activate: true,
    muted: false,
  });
  expect(panel.panelTabs.value).toHaveLength(1);
  expect(panel.panelTabs.value[0]!.id).toBe(firstTab.id);
  expect(bridge.browserTabCommand).toHaveBeenLastCalledWith({
    browserId: firstTab.payload!.browserId,
    action: 'mute',
  });
  expect(tabs.browserStates.value[firstTab.id]?.muted).toBe(true);

  await tabs.openBrowserUrl('http://127.0.0.1:51200/preview', {
    pluginOwnerId: 'other-plugin',
    pluginTabKey: 'other-plugin:studio',
    activate: false,
    muted: false,
  });
  expect(panel.panelTabs.value).toHaveLength(2);
  const bgTab = panel.panelTabs.value[1]!;
  expect(bridge.browserTabCommand).toHaveBeenLastCalledWith({
    browserId: bgTab.payload!.browserId,
    action: 'mute',
  });
  expect(panel.addTabInBackground).toHaveBeenCalledTimes(2);
  expect(panel.openTab).toHaveBeenCalledTimes(1);

  await tabs.mutePluginBrowserTabs('studio-plugin');
  expect(bridge.browserTabCommand).toHaveBeenLastCalledWith({
    browserId: firstTab.payload!.browserId,
    action: 'mute',
  });
});
