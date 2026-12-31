// @vitest-environment jsdom
import {
  computed,
  createApp,
  defineComponent,
  h,
  nextTick,
  reactive,
  ref,
  type App,
} from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { AppPluginSummary } from '../../src/renderer/core/api';
import type { PluginsShelfState, PluginViewModel } from '../../src/renderer/client/composables';
import type {
  UiPluginDiagnosticEntry,
  UiPluginPageEntry,
  UiPluginPanelEntry,
  UiPluginSessionCardEntry,
} from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  rows: [] as PluginViewModel[],
  pages: [] as UiPluginPageEntry[],
  panels: [] as UiPluginPanelEntry[],
  sessionCards: [] as UiPluginSessionCardEntry[],
  activePluginPageKey: null as unknown as ReturnType<typeof ref<string | null>>,
  pluginDiagnostics: {} as Record<string, UiPluginDiagnosticEntry[]>,
  pluginCrashErrors: {} as Record<string, string | null>,
  pendingRuntimePermissionRequest: null as unknown as ReturnType<typeof ref<null>>,
  openPluginPage: vi.fn(),
  closePluginPage: vi.fn(),
  reloadPluginSandbox: vi.fn(async () => true),
  openPluginDebugWindow: vi.fn(async () => ({ opened: true, mode: 'desktop' as const })),
  requestPluginPermissionApproval: vi.fn(async () => true),
  setEnabled: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
  openPluginSettings: vi.fn(),
  openAllPluginsManager: vi.fn(),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    openPluginSettings: fakes.openPluginSettings,
    openAllPluginsManager: fakes.openAllPluginsManager,
    useIsMobile: () => ref(false),
    useSessionViews: () => ({
      sessionsForView: computed(() => []),
      pinnedSessions: computed(() => []),
      pendingBySession: computed(() => ({})),
      workspaceGroups: computed(() => []),
    }),
    useWorkspaceViews: () => ({
      activeWorkspaceId: ref('ws-1'),
    }),
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => fakes.rows),
      setEnabled: fakes.setEnabled,
      remove: fakes.remove,
      busyKey: (id: string, action: string) => `${id}:${action}`,
    }),
    useSidebarSessionLists: () => ({ flatSessions: computed(() => []), doneSessions: computed(() => []) }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    openPluginDebugWindow: fakes.openPluginDebugWindow,
    requestPluginPermissionApproval: fakes.requestPluginPermissionApproval,
    openPluginPage: fakes.openPluginPage,
    closePluginPage: fakes.closePluginPage,
    useUiPlugins: () => ({
      pages: computed(() => fakes.pages),
      panels: computed(() => fakes.panels),
      canMovePageOrder: vi.fn(() => false),
      movePageOrder: vi.fn(() => false),
      sessionCards: computed(() => fakes.sessionCards),
      activePluginPageKey: fakes.activePluginPageKey,
      pluginDiagnostics: fakes.pluginDiagnostics,
      pluginCrashErrors: fakes.pluginCrashErrors,
      pendingRuntimePermissionRequest: fakes.pendingRuntimePermissionRequest,
      openPluginPage: fakes.openPluginPage,
      closePluginPage: fakes.closePluginPage,
      requestPermissionApproval: fakes.requestPluginPermissionApproval,
      triggerSessionCardAction: vi.fn(),
      triggerSessionCardToggle: vi.fn(),
      ensureSessionCardFrame: vi.fn(),
      teardownSessionCardFrame: vi.fn(),
      registerSessionCardIframeWindow: vi.fn(),
    }),
  };
});

vi.mock('../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/stores')>()),
    sessionListStore: () => vue.reactive({ loadAllSessions: vi.fn(), ensureDoneSessions: vi.fn() }),
    configStore: () => vue.reactive({ backend: ref('default') }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
    sessionShellStore: () => vue.reactive({ mainView: vue.ref('chat') }),
  };
});
vi.mock('../../src/renderer/composables/useShortcuts', () => ({
  resolvedBindingKeys: () => [],
  shortcutTooltip: (text: string) => ({ text, keys: [] }),
}));

vi.mock('../../src/renderer/composables/useVibrancy', () => ({
  useVibrancy: () => ({ vibrancy: ref(false) }),
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({
    available: false,
    open: ref(false),
    dispose() {},
    close() {},
  }),
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    tabs: ref([]),
    panelTabOf: () => undefined,
  }),
}));

vi.mock('../../src/renderer/components/UserMenu.vue', () => ({
  default: defineComponent({ name: 'UserMenuStub', render: () => h('div') }),
}));

vi.mock('../../src/renderer/components/UpdateIndicator.vue', () => ({
  default: defineComponent({ name: 'UpdateIndicatorStub', render: () => h('div') }),
}));

vi.mock('../../src/renderer/components/DebugMenu.vue', () => ({
  default: defineComponent({ name: 'DebugMenuStub', render: () => h('div') }),
}));

vi.mock('../../src/renderer/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/features')>();
  const stub = defineComponent({ name: 'StubBlock', render: () => h('div') });
  return {
    ...actual,
    RcDeviceSwitcher: stub,
    SessionListPanel: stub,
    SearchSessionsDialog: stub,
  };
});

import { SessionInfoPluginCards } from '../../src/renderer/features';
import Sidebar from '../../src/renderer/components/Sidebar.vue';
import PluginPageView from '../../src/renderer/components/plugins/PluginPageView.vue';
import PanelTabBar from '../../src/renderer/components/panel/PanelTabBar.vue';

function buildInstalledPlugin(overrides?: Partial<AppPluginSummary>): AppPluginSummary {
  return {
    id: 'usage-board',
    displayName: 'Usage Board',
    version: '1.2.0',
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
    uiGovernance: {
      pluginId: 'usage-board',
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      hasPendingPermissions: false,
      declaredPermissions: {},
      grantedPermissions: {},
      pendingPermissions: {},
      effectivePermissions: {},
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      disabledCapabilities: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    },
    ...overrides,
  };
}

describe('PluginQuickActionsMenu across 4 host touchpoints', () => {
  let host: HTMLElement | null = null;
  let app: App | null = null;

  function mountWithI18n(renderFn: () => ReturnType<typeof h>) {
    host = document.createElement('div');
    document.body.append(host);
    const i18n = createKimiI18n({ locale: 'zh' });
    app = createApp({ render: renderFn });
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.mount(host);
    return host;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    const installed = buildInstalledPlugin();
    fakes.activePluginPageKey = ref<string | null>(null);
    fakes.pendingRuntimePermissionRequest = ref(null);
    fakes.pluginDiagnostics = reactive({});
    fakes.pluginCrashErrors = reactive({});
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [installed],
      capabilities: [],
      uiPluginsEnabled: true,
      loaded: true,
      catalogLoaded: true,
      loading: false,
      error: null,
      errorKind: null,
      catalogError: null,
      catalogErrorKind: null,
      unsupported: false,
      capabilitiesUnsupported: false,
      capabilitiesLoadFailed: false,
      busy: {},
      rowErrors: {},
    });
    fakes.rows = [
      {
        id: installed.id,
        installId: installed.id,
        installedPlugin: installed,
        capabilityRequired: false,
        capabilityUnavailable: false,
        cloudOnly: false,
        official: false,
        displayName: installed.displayName,
        updateAvailable: false,
      },
    ];
    fakes.pages = [
      {
        key: 'usage-board:overview',
        pluginId: 'usage-board',
        id: 'overview',
        title: 'Usage Overview',
        iconName: 'plugin',
        isLocalAsset: true,
        iframeSandbox: 'allow-scripts',
        iframeAllow: '',
        hasMount: true,
        usesHostFrame: true,
        needsPermissionApproval: false,
        bootNonce: 1,
      },
    ];
    fakes.panels = [];
    fakes.sessionCards = [
      {
        key: 'usage-board:quota',
        pluginId: 'usage-board',
        id: 'quota',
        title: 'Quota Card',
        order: 0,
        collapsed: true,
        data: null,
      },
    ];
    fakes.closePluginPage.mockImplementation(() => {
      fakes.activePluginPageKey.value = null;
    });
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('opens from Sidebar plugin item via right-click and ... button, and triggers settings, reload, debug window, and manage all', async () => {
    const el = mountWithI18n(() => h(Sidebar));
    await nextTick();

    const row = el.querySelector<HTMLElement>('[data-plugin-page-row="usage-board:overview"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector('button button')).toBeNull();

    row!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }),
    );
    await nextTick();
    await nextTick();

    expect(document.querySelector('[data-testid="plugin-quick-menu"]')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-settings"]')?.click();
    await nextTick();
    expect(fakes.openPluginSettings).toHaveBeenCalledExactlyOnceWith('usage-board');
    expect(
      document.querySelector('[data-testid="plugin-quick-menu"]:not(.ui-menu-pop-leave-active)'),
    ).toBeNull();

    const moreBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-plugin-more-usage-board:overview"]',
    );
    expect(moreBtn).not.toBeNull();
    moreBtn!.click();
    await nextTick();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-reload"]')?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('usage-board');

    moreBtn!.click();
    await nextTick();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-debug"]')?.click();
    await nextTick();
    expect(fakes.openPluginDebugWindow).toHaveBeenCalledExactlyOnceWith({
      pluginId: 'usage-board',
      pluginName: 'Usage Board',
    });

    moreBtn!.click();
    await nextTick();
    await nextTick();
    document
      .querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-manage-all"]')
      ?.click();
    await nextTick();
    expect(fakes.openAllPluginsManager).toHaveBeenCalledOnce();
  });

  it('opens from PluginPageView header ... button, disables active page plugin, and confirms uninstall with deleteData checkbox', async () => {
    fakes.activePluginPageKey.value = 'usage-board:overview';
    const pendingPlugin = buildInstalledPlugin({
      uiGovernance: {
        ...buildInstalledPlugin().uiGovernance!,
        hasPendingPermissions: true,
      },
    });
    fakes.shelfState.installed = [pendingPlugin];
    fakes.rows[0] = { ...fakes.rows[0]!, installedPlugin: pendingPlugin };

    const el = mountWithI18n(() => h(PluginPageView));
    await nextTick();

    const moreBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-page-more-btn"]');
    expect(moreBtn).not.toBeNull();
    moreBtn!.click();
    await nextTick();
    await nextTick();

    const approveItem = document.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-quick-action-approve"]',
    );
    expect(approveItem).not.toBeNull();
    approveItem!.click();
    await nextTick();
    expect(fakes.requestPluginPermissionApproval).toHaveBeenCalledExactlyOnceWith('usage-board');

    moreBtn!.click();
    await nextTick();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-disable"]')?.click();
    await nextTick();
    await nextTick();
    expect(fakes.setEnabled).toHaveBeenCalledExactlyOnceWith('usage-board', false);
    expect(fakes.closePluginPage).toHaveBeenCalledWith({ urlMode: 'replace' });

    fakes.activePluginPageKey.value = 'usage-board:overview';
    await nextTick();
    moreBtn!.click();
    await nextTick();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-remove"]')?.click();
    await nextTick();
    await nextTick();

    const dialog = document.querySelector('.ui-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('同时删除此插件本地数据目录');

    const checkbox = dialog?.querySelector<HTMLElement>('[role="checkbox"], input[type="checkbox"]');
    checkbox?.click();
    await nextTick();

    const confirmBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (btn) => btn.textContent?.trim() === '卸载',
    );
    expect(confirmBtn).not.toBeUndefined();
    confirmBtn!.click();
    await nextTick();
    await nextTick();

    expect(fakes.remove).toHaveBeenCalledExactlyOnceWith('usage-board', { deleteData: true });
  });

  it('appends plugin management actions in PanelTabBar right-click context menu for plugin tabs', async () => {
    const el = mountWithI18n(() =>
      h(PanelTabBar, {
        tabs: [
          {
            id: 'tab-plugin-1',
            type: 'plugin',
            title: 'Usage Panel',
            payload: { pluginId: 'usage-board', panelId: 'side' },
          },
        ],
        activeTabId: 'tab-plugin-1',
        expanded: false,
        visible: true,
        canExpand: true,
        canOpenDiff: false,
        canOpenFiles: false,
        canOpenTerm: false,
        canOpenBrowser: false,
        canForkBrowser: false,
        browserStates: {},
        canOpenBtw: false,
      }),
    );
    await nextTick();

    el.querySelector('.ptb-tab[data-panel-tab-id="tab-plugin-1"]')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 24 }),
    );
    await nextTick();
    await nextTick();

    const contextMenu = document.querySelector('.panel-context-menu');
    expect(contextMenu).not.toBeNull();
    expect(contextMenu?.querySelector('.ui-menu-sep')).not.toBeNull();

    const items = [...(contextMenu?.querySelectorAll<HTMLButtonElement>('.ui-menu-item') ?? [])];
    const labels = items.map((item) => item.textContent?.trim());
    expect(labels).toContain('插件设置与权限');
    expect(labels).toContain('重载插件');
    expect(labels).toContain('调试窗口');
    expect(labels).toContain('停用插件');
    expect(labels).toContain('管理所有插件');

    items.find((item) => item.textContent?.trim() === '插件设置与权限')?.click();
    await nextTick();
    expect(fakes.openPluginSettings).toHaveBeenCalledExactlyOnceWith('usage-board');
  });

  it('opens quick menu from SessionInfoPluginCards heading right-click without a ... button', async () => {
    const onOpenSettings = vi.fn();
    const el = mountWithI18n(() =>
      h(SessionInfoPluginCards, {
        onOpenSettings,
      }),
    );
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-card-more-usage-board:quota"]')).toBeNull();
    expect(el.querySelector('.sipc-more')).toBeNull();

    const headRow = el.querySelector<HTMLElement>('.sipc-head-row');
    expect(headRow).not.toBeNull();
    headRow!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 48, clientY: 32 }),
    );
    await nextTick();
    await nextTick();

    expect(document.querySelector('[data-testid="plugin-quick-menu"]')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-settings"]')?.click();
    await nextTick();
    expect(fakes.openPluginSettings).toHaveBeenCalledExactlyOnceWith('usage-board');
    expect(onOpenSettings).toHaveBeenCalledExactlyOnceWith('usage-board');
  });
});
