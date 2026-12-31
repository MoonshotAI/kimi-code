// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type { PluginsShelfState, PluginViewModel } from '../../../src/renderer/client/composables';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  pluginDevMode: { value: false },
  canTogglePluginDevTools: vi.fn(() => true),
  togglePluginDevTools: vi.fn(async () => ({ opened: true })),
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
      installedGroups: computed(() => ({ marketplace: [], custom: [], managed: [] })),
      installRow: vi.fn(),
      loadPluginCapabilities: fakes.loadPluginCapabilities,
      getGovernance: vi.fn(),
      approvePendingPermissions: vi.fn(),
      clearPluginData: vi.fn(),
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
    canTogglePluginDevTools: fakes.canTogglePluginDevTools,
    togglePluginDevTools: fakes.togglePluginDevTools,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    useUiPlugins: () => ({
      pluginDevMode: computed(() => fakes.pluginDevMode.value),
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
      originalSource: '/workspace/custom-inspector',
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

describe('Plugin DevTools and reload developer visibility gating', () => {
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
    fakes.pluginDevMode.value = false;
    fakes.canTogglePluginDevTools.mockReturnValue(true);
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [],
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
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('shows Reload and Open DevTools in PluginDetails for local-path plugins and invokes togglePluginDevTools', async () => {
    const row = makeInstalledRow();
    const el = mountComponent(() =>
      h(PluginDetails, {
        row,
        sourceView: 'installed',
      }),
    );
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-reload-btn"]')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('.plugin-details__hero button[aria-haspopup="menu"]')?.click();
    await nextTick();
    const btn = document.body.querySelector<HTMLButtonElement>('[data-testid="plugin-menu-devtools"]');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain('打开 DevTools');

    btn?.click();
    await nextTick();
    expect(fakes.togglePluginDevTools).toHaveBeenCalledOnce();
  });

  it('hides Reload and Open DevTools by default for ordinary marketplace/git plugins unless locallyModified or pluginDevMode is active', async () => {
    const marketRow = makeInstalledRow({
      installedPlugin: {
        ...makeInstalledRow().installedPlugin!,
        source: 'marketplace',
        origin: 'marketplace',
        originalSource: undefined,
      },
      displayName: 'Market Plugin',
    });

    const el = mountComponent(() => h(PluginActions, { row: marketRow }));
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-reload-btn"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
    await nextTick();

    const menuLabels = [...document.body.querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')]
      .map((item) => item.textContent?.trim());
    expect(menuLabels).toEqual(['卸载插件']);
    expect(document.body.querySelector('[data-testid="plugin-menu-reload"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="plugin-menu-devtools"]')).toBeNull();

    app?.unmount();
    host?.remove();
    document.body.innerHTML = '';

    fakes.pluginDevMode.value = true;
    const devEl = mountComponent(() => h(PluginActions, { row: marketRow }));
    await nextTick();

    expect(devEl.querySelector('[data-testid="plugin-reload-btn"]')).not.toBeNull();
    devEl.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
    await nextTick();
    expect(document.body.querySelector('[data-testid="plugin-menu-reload"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="plugin-menu-devtools"]')).not.toBeNull();
  });
});
