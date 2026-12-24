// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { PluginsShelfState } from '../../src/renderer/client/composables';
import type { UiPluginDiagnosticEntry } from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  pluginDiagnostics: {} as Record<string, UiPluginDiagnosticEntry[]>,
  pluginCrashErrors: {} as Record<string, string | null>,
  reloadPluginSandbox: vi.fn(async () => true),
  requestPluginDetailsFocus: vi.fn(),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    requestPluginDetailsFocus: fakes.requestPluginDetailsFocus,
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => []),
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
      pluginDiagnostics: fakes.pluginDiagnostics,
      pluginCrashErrors: fakes.pluginCrashErrors,
    }),
  };
});

import PluginDebugBanner from '../../src/renderer/components/plugins/PluginDebugBanner.vue';

describe('PluginDebugBanner', () => {
  let host: HTMLElement | null = null;
  let app: App | null = null;

  function mountBanner(pluginId: string, onOpenSettings = vi.fn()) {
    host = document.createElement('div');
    document.body.append(host);
    const i18n = createKimiI18n({ locale: 'zh' });
    app = createApp({
      render: () =>
        h(PluginDebugBanner, {
          pluginId,
          onOpenSettings,
        }),
    });
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.mount(host);
    return { host, onOpenSettings };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as { kimiDesktop?: unknown }).kimiDesktop;
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [
        {
          id: 'acme-board',
          displayName: 'Acme Board',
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
    fakes.pluginDiagnostics = reactive({});
    fakes.pluginCrashErrors = reactive({});
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    delete (window as { kimiDesktop?: unknown }).kimiDesktop;
  });

  it('displays plugin identity, reloads sandbox, toggles desktop DevTools, and opens plugin settings on error badge click', async () => {
    const toggleDevToolsSpy = vi.fn(async () => ({ opened: true }));
    (window as { kimiDesktop?: unknown }).kimiDesktop = {
      togglePluginDebugDevTools: toggleDevToolsSpy,
    };
    fakes.pluginDiagnostics['acme-board'] = [
      {
        id: 'diag_1',
        timestamp: '2026-12-22T00:00:00.000Z',
        kind: 'runtime-error',
        message: 'Boom in mount',
      },
      {
        id: 'diag_2',
        timestamp: '2026-12-22T00:00:01.000Z',
        kind: 'permission-denied',
        message: 'Missing scope',
      },
    ];

    const { host: el, onOpenSettings } = mountBanner('acme-board');
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-debug-name"]')?.textContent).toBe('Acme Board');
    expect(el.querySelector('[data-testid="plugin-debug-version"]')?.textContent?.trim()).toBe(
      'v1.2.0',
    );
    const errorsBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-debug-errors-btn"]');
    expect(errorsBtn?.textContent).toContain('2 条报错');

    const reloadBtn = el.querySelector<HTMLButtonElement>('[data-testid="plugin-debug-reload-btn"]');
    reloadBtn?.click();
    await nextTick();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledExactlyOnceWith('acme-board');

    const devToolsBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-debug-devtools-btn"]',
    );
    expect(devToolsBtn).not.toBeNull();
    devToolsBtn?.click();
    await nextTick();
    expect(toggleDevToolsSpy).toHaveBeenCalledOnce();

    errorsBtn?.click();
    await nextTick();
    expect(fakes.requestPluginDetailsFocus).toHaveBeenCalledWith('acme-board');
    expect(onOpenSettings).toHaveBeenCalledWith('acme-board');

    const settingsBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-debug-settings-btn"]',
    );
    settingsBtn?.click();
    await nextTick();
    expect(onOpenSettings).toHaveBeenCalledTimes(2);
  });

  it('hides DevTools toggle button on web when desktop bridge is absent', async () => {
    const { host: el } = mountBanner('acme-board');
    await nextTick();

    expect(el.querySelector('[data-testid="plugin-debug-devtools-btn"]')).toBeNull();
    expect(el.querySelector('[data-testid="plugin-debug-errors-btn"]')).toBeNull();
    expect(el.querySelector('[data-testid="plugin-debug-reload-btn"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="plugin-debug-settings-btn"]')).not.toBeNull();
  });
});
