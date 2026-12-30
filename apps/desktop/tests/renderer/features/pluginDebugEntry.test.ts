// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type { PluginsShelfState, PluginViewModel } from '../../../src/renderer/client/composables';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  openPluginDebugWindow: vi.fn(async () => ({ opened: true, mode: 'desktop' as const })),
  reloadPluginSandbox: vi.fn(async () => true),
  loadPluginCapabilities: vi.fn(async () => ({ skills: [], mcpServers: [] })),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  return {
    ...actual,
    useWorkspaceViews: () => ({
      activeWorkspaceId: ref('ws-1'),
      mergedWorkspaces: computed(() => []),
      visibleWorkspace: computed(() => undefined),
    }),
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => []),
      marketplaceRows: computed(() => []),
      officialRows: computed(() => []),
      curatedRows: computed(() => []),
      capabilityRows: computed(() => []),
      installedRows: computed(() => []),
      installedGroups: computed(() => ({ marketplace: [], custom: [] })),
      installRow: vi.fn(),
      loadPluginCapabilities: fakes.loadPluginCapabilities,
      getGovernance: vi.fn(),
      approvePendingPermissions: vi.fn(),
      updateWorkspaceScope: vi.fn(),
      updateDisabledCapabilities: vi.fn(),
      updatePluginSettings: vi.fn(),
      remove: vi.fn(),
      setEnabled: vi.fn(),
      busyKey: (id: string, action: string) => `${id}:${action}`,
      lastErrorFor: vi.fn(),
      lastConflictFor: vi.fn(),
    }),
    useMcpAuthorization: () => ({
      states: reactive({}),
      refresh: vi.fn(async () => {}),
      authorize: vi.fn(async () => {}),
      cancel: vi.fn(),
      reset: vi.fn(async () => {}),
      authorizePlugin: vi.fn(async () => {}),
    }),
    useCodeMembership: () => ({
      signedIn: computed(() => true),
      hasCodeMembership: computed(() => true),
      refreshMembership: vi.fn(async () => {}),
      openLogin: vi.fn(),
    }),
  };
});

vi.mock('../../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/plugins')>();
  return {
    ...actual,
    openPluginDebugWindow: fakes.openPluginDebugWindow,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    useUiPlugins: () => ({
      pluginDiagnostics: reactive({}),
      clearPluginDiagnostics: vi.fn(),
    }),
  };
});

import PluginActions from '../../../src/renderer/features/plugins/PluginActions.vue';
import PluginDetails from '../../../src/renderer/features/plugins/PluginDetails.vue';

function makeInstalledRow(overrides: Partial<PluginViewModel> = {}): PluginViewModel {
  return {
    id: 'custom-inspector',
    installId: 'custom-inspector',
    installedPlugin: {
      id: 'custom-inspector',
      displayName: 'Custom Inspector',
      version: '0.3.0',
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
    },
    capabilityRequired: false,
    capabilityUnavailable: false,
    cloudOnly: false,
    official: false,
    displayName: 'Custom Inspector',
    shortDescription: 'Inspect plugin views',
    updateAvailable: false,
    ...overrides,
  };
}

describe('Plugin debug window entry points', () => {
  let host: HTMLElement | null = null;
  let app: App | null = null;

  function mountComponent(node: () => ReturnType<typeof h>) {
    host = document.createElement('div');
    document.body.append(host);
    const i18n = createKimiI18n({ locale: 'zh' });
    app = createApp({ render: node });
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.mount(host);
    return host;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [],
      capabilities: [],
      uiPluginsEnabled: true,
      loaded: true,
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
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
  });

  it('shows Debug Window in the PluginDetails more menu and triggers openPluginDebugWindow for installed unmanaged plugins', async () => {
    const row = makeInstalledRow();
    const el = mountComponent(() =>
      h(PluginDetails, {
        row,
        sourceView: 'installed',
      }),
    );
    await nextTick();

    el.querySelector<HTMLButtonElement>('.plugin-details__hero button[aria-haspopup="menu"]')?.click();
    await nextTick();
    const btn = document.body.querySelector<HTMLButtonElement>('[data-testid="plugin-menu-debug-window"]');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain('调试窗口');

    btn?.click();
    await nextTick();
    expect(fakes.openPluginDebugWindow).toHaveBeenCalledExactlyOnceWith({
      pluginId: 'custom-inspector',
      pluginName: 'Custom Inspector',
    });
  });

  it('shows Debug Window item in PluginActions overflow menu and hides it when uiPluginsEnabled is false or plugin is managed', async () => {
    const row = makeInstalledRow();
    const el = mountComponent(() => h(PluginActions, { row }));
    await nextTick();

    const moreBtn = el.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(moreBtn).not.toBeNull();
    moreBtn?.click();
    await nextTick();

    const menuItem = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-menu-debug-window"]',
    );
    expect(menuItem).not.toBeNull();
    menuItem?.click();
    await nextTick();
    expect(fakes.openPluginDebugWindow).toHaveBeenCalledExactlyOnceWith({
      pluginId: 'custom-inspector',
      pluginName: 'Custom Inspector',
    });

    app?.unmount();
    host?.remove();

    fakes.shelfState.uiPluginsEnabled = false;
    const disabledEl = mountComponent(() =>
      h(PluginDetails, {
        row,
        sourceView: 'installed',
      }),
    );
    await nextTick();
    expect(disabledEl.querySelector('[data-testid="plugin-details-debug-window-btn"]')).toBeNull();

    app?.unmount();
    host?.remove();

    fakes.shelfState.uiPluginsEnabled = true;
    const managedRow = makeInstalledRow({
      installedPlugin: {
        ...row.installedPlugin!,
        managed: true,
      },
    });
    const managedEl = mountComponent(() =>
      h(PluginDetails, {
        row: managedRow,
        sourceView: 'installed',
      }),
    );
    await nextTick();
    expect(managedEl.querySelector('[data-testid="plugin-details-debug-window-btn"]')).toBeNull();
  });

  it('exposes Reload in overflow menu for all installed unmanaged plugins and inline Reload when locallyModified is true', async () => {
    const gitRow = makeInstalledRow({
      installedPlugin: {
        id: 'git-plugin',
        displayName: 'Git Plugin',
        version: '1.0.0',
        enabled: true,
        state: 'ok',
        skillCount: 0,
        mcpServerCount: 0,
        enabledMcpServerCount: 0,
        hookCount: 0,
        commandCount: 0,
        hasErrors: false,
        source: 'git',
        origin: 'custom',
        originalSource: 'https://example.com/repo.git',
        installedAt: '2026-12-01T00:00:00.000Z',
      },
      displayName: 'Git Plugin',
    });

    const el = mountComponent(() => h(PluginActions, { row: gitRow }));
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-reload-btn"]')).toBeNull();

    const moreBtn = el.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    moreBtn?.click();
    await nextTick();

    const menuLabels = [...document.body.querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')]
      .map((item) => item.textContent?.trim());
    expect(menuLabels).toEqual(['查看详情', '重载', '调试窗口', '卸载插件']);

    const reloadMenuItem = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-menu-reload"]',
    );
    expect(reloadMenuItem).not.toBeNull();
    reloadMenuItem?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('git-plugin');

    app?.unmount();
    host?.remove();
    vi.clearAllMocks();

    const modifiedGitRow = makeInstalledRow({
      installedPlugin: {
        ...gitRow.installedPlugin!,
        locallyModified: true,
      },
      displayName: 'Git Plugin',
    });
    const modifiedEl = mountComponent(() => h(PluginActions, { row: modifiedGitRow }));
    await nextTick();

    const inlineReloadBtn = modifiedEl.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-reload-btn"]',
    );
    expect(inlineReloadBtn).not.toBeNull();
    inlineReloadBtn?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('git-plugin');

    app?.unmount();
    host?.remove();
    vi.clearAllMocks();

    fakes.shelfState.uiPluginsEnabled = false;
    const localModifiedRow = makeInstalledRow({
      installedPlugin: {
        ...makeInstalledRow().installedPlugin!,
        source: 'local-path',
        originalSource: '/Users/dev/demo-plugin',
        locallyModified: true,
      },
      displayName: 'Demo Plugin',
    });
    const disabledLocalEl = mountComponent(() => h(PluginActions, { row: localModifiedRow }));
    await nextTick();

    expect(disabledLocalEl.querySelector('[data-testid="plugin-reload-btn"]')).toBeNull();
    disabledLocalEl.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
    await nextTick();
    expect(document.body.querySelector('[data-testid="plugin-menu-reload"]')).toBeNull();
  });
});
