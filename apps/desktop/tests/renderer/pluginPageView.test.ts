// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { PluginsShelfState } from '../../src/renderer/client/composables';
import type { UiPluginPageEntry } from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  pages: [] as UiPluginPageEntry[],
  pluginDevMode: { value: false },
  activePluginPageKey: { value: null as string | null },
  pluginCrashErrors: {} as Record<string, string | null>,
  reloadPluginSandbox: vi.fn(async () => true),
  dismissPluginCrashError: vi.fn((pluginId: string) => {
    delete fakes.pluginCrashErrors[pluginId];
  }),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => []),
      setEnabled: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      busyKey: (id: string, action: string) => `${id}:${action}`,
    }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    useUiPlugins: () => ({
      pluginDevMode: computed(() => fakes.pluginDevMode.value),
      pages: computed(() => fakes.pages),
      activePluginPageKey: fakes.activePluginPageKey,
      pluginCrashErrors: fakes.pluginCrashErrors,
      dismissPluginCrashError: fakes.dismissPluginCrashError,
    }),
  };
});

import PluginPageView from '../../src/renderer/components/plugins/PluginPageView.vue';

describe('PluginPageView', () => {
  let host: HTMLElement | null = null;
  let app: App | null = null;

  function mountView() {
    host = document.createElement('div');
    document.body.append(host);
    const i18n = createKimiI18n({ locale: 'zh' });
    app = createApp({
      render: () => h(PluginPageView),
    });
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.mount(host);
    return host;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    fakes.pluginDevMode.value = false;
    fakes.activePluginPageKey = ref<string | null>('acme-board:home');
    fakes.pluginCrashErrors = reactive({});
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [
        {
          id: 'acme-board',
          displayName: 'Acme Board',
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
          installedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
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
  });

  it('hides the topbar reload button for ordinary remote plugins and reveals it for local-path or locallyModified plugins', async () => {
    fakes.pages = [
      {
        key: 'acme-board:home',
        pluginId: 'acme-board',
        id: 'home',
        title: 'Board Home',
        icon: './icon.svg',
        iconName: 'plugin',
        isLocalAsset: true,
        hasMount: true,
        usesHostFrame: true,
        iframeSandbox: 'allow-scripts',
        iframeAllow: '',
        bootNonce: 1,
        needsPermissionApproval: false,
      },
    ];

    const el = mountView();
    await nextTick();

    const mainEl = el.querySelector<HTMLElement>('main.plugin-page-view');
    expect(mainEl?.getAttribute('aria-label')).toBe('Board Home');
    expect(el.querySelector('[data-testid="plugin-page-reload-btn"]')).toBeNull();
    expect(el.querySelector('[data-testid="plugin-page-more-btn"]')).not.toBeNull();

    fakes.shelfState.installed[0] = {
      ...fakes.shelfState.installed[0]!,
      locallyModified: true,
    };
    await nextTick();

    const reloadBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-page-reload-btn"]');
    expect(reloadBtn).not.toBeNull();
    reloadBtn?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('acme-board');
  });

  it('retries and dismisses the crash banner via PluginSandboxStatusGate', async () => {
    fakes.pages = [
      {
        key: 'acme-board:home',
        pluginId: 'acme-board',
        id: 'home',
        title: 'Board Home',
        iconName: 'plugin',
        isLocalAsset: true,
        hasMount: true,
        usesHostFrame: true,
        iframeSandbox: 'allow-scripts',
        iframeAllow: '',
        bootNonce: 1,
        needsPermissionApproval: false,
      },
    ];
    fakes.pluginCrashErrors['acme-board'] = 'Unhandled promise rejection';

    const el = mountView();
    await nextTick();

    const bar = el.querySelector('[data-testid="plugin-page-crash-bar"]');
    expect(bar).not.toBeNull();
    expect(bar?.textContent).toContain('重试');

    const dismissBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-crash-dismiss-btn"]',
    );
    expect(dismissBtn).not.toBeNull();

    dismissBtn?.click();
    await nextTick();

    expect(fakes.dismissPluginCrashError).toHaveBeenCalledWith('acme-board');
    expect(fakes.pluginCrashErrors['acme-board']).toBeUndefined();
    expect(el.querySelector('[data-testid="plugin-page-crash-bar"]')).toBeNull();
  });
});
