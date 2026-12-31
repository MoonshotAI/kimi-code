// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { PluginsShelfState } from '../../src/renderer/client/composables';
import type { UiPluginPageEntry, UiPluginRuntimePermissionRequest } from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  pages: [] as UiPluginPageEntry[],
  activePluginPageKey: { value: null as string | null },
  pluginCrashErrors: {} as Record<string, string | null>,
  pendingRuntimePermissionRequest: { value: null as UiPluginRuntimePermissionRequest | null },
  reloadPluginSandbox: vi.fn(async () => true),
  requestPluginPermissionApproval: vi.fn(async () => true),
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
      setEnabled: vi.fn(async () => {}),
      busyKey: (id: string, action: string) => `${id}:${action}`,
    }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    requestPluginPermissionApproval: fakes.requestPluginPermissionApproval,
    useUiPlugins: () => ({
      pages: computed(() => fakes.pages),
      activePluginPageKey: fakes.activePluginPageKey,
      pluginCrashErrors: fakes.pluginCrashErrors,
      pendingRuntimePermissionRequest: fakes.pendingRuntimePermissionRequest,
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
    fakes.activePluginPageKey = ref<string | null>('acme-board:home');
    fakes.pendingRuntimePermissionRequest = ref<UiPluginRuntimePermissionRequest | null>(null);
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

  it('renders a borderless drag topbar with lightweight reload and more actions without duplicate title or close button', async () => {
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
    expect(el.querySelector('.ppv-head')).not.toBeNull();
    expect(el.querySelector('.ppv-title')).toBeNull();
    expect(el.querySelector('.ppv-title-wrap')).toBeNull();
    expect(el.querySelector('[data-testid="plugin-page-custom-icon"]')).toBeNull();

    const reloadBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-page-reload-btn"]');
    const moreBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-page-more-btn"]');
    expect(reloadBtn).not.toBeNull();
    expect(moreBtn).not.toBeNull();
    expect(el.querySelectorAll('.ppv-actions button')).toHaveLength(2);

    reloadBtn?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('acme-board');
  });

  it('hides background permission gate copy while permission dialog is open for active plugin', async () => {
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
        needsPermissionApproval: true,
      },
    ];

    const el = mountView();
    await nextTick();

    const gate = el.querySelector<HTMLElement>('[data-testid="plugin-page-permission-gate"]');
    expect(gate).not.toBeNull();
    expect(gate?.classList.contains('is-dialog-open')).toBe(false);

    fakes.pendingRuntimePermissionRequest.value = {
      id: 'req-1',
      pluginId: 'acme-board',
      pluginDisplayName: 'Acme Board',
      permissions: { scopes: ['workspace:read'] },
      kind: 'plugin-activate',
      resolve: () => {},
    };
    await nextTick();

    expect(gate?.classList.contains('is-dialog-open')).toBe(true);
  });

  it('dismisses crash banner when clicking plugin-crash-dismiss-btn', async () => {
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

    expect(el.querySelector('[data-testid="plugin-page-crash-bar"]')).not.toBeNull();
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
