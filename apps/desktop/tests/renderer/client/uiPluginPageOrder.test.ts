import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppPluginSummary } from '../../../src/renderer/core/api';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  canMovePluginPageOrder,
  movePluginPageOrder,
  registerUiPluginMetadata,
  reloadPluginSandbox,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const memStorage = new Map<string, string>();

function makePlugin(
  id: string,
  installedAt: string | undefined,
  pages: string[] = ['home'],
): AppPluginSummary {
  return {
    id,
    displayName: id,
    version: '0.1.0',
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
    installedAt: installedAt as string,
    trustLevel: 'sandbox',
    engineCompatible: true,
    hostVersion: '1.5.0',
    assetToken: `tok-${id}`,
    ui: {
      apiVersion: 1,
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      permissions: {},
      pages: pages.map((page) => ({ id: page, title: `${id}/${page}` })),
      panels: pages.map((page) => ({ id: `${page}-panel`, title: `${id}/${page}-panel` })),
    },
    uiGovernance: {
      pluginId: id,
      trustLevel: 'sandbox',
      localProcessTrusted: true,
      declaredPermissions: {},
      grantedPermissions: {},
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: {},
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    },
  };
}

function pageKeys(): string[] {
  return useUiPlugins().pages.value.map((page) => page.key);
}

function panelKeys(): string[] {
  return useUiPlugins().panels.value.map((panel) => panel.key);
}

describe('UI plugin page and panel ordering', () => {
  let installed: AppPluginSummary[];

  beforeEach(() => {
    memStorage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memStorage.get(key) ?? null,
      setItem: (key: string, value: string) => void memStorage.set(key, value),
      removeItem: (key: string) => void memStorage.delete(key),
      clear: () => memStorage.clear(),
    });
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    installed = [
      makePlugin('zeta-board', '2026-12-01T00:00:00.000Z'),
      makePlugin('alpha-board', '2026-12-03T00:00:00.000Z', ['home', 'stats']),
      makePlugin('mid-board', '2026-12-02T00:00:00.000Z'),
    ];
    initClientApi(
      createFakeKimiWebApi({
        listPlugins: vi.fn(async () => installed),
        listPluginsState: vi.fn(async () => ({
          plugins: installed,
          uiPluginsEnabled: true,
          hostVersion: '1.5.0',
        })),
        reloadPlugin: vi.fn(async () => ({ ok: true as const })),
      }),
    );
    const shelf = usePlugins();
    shelf.state.uiPluginsEnabled = true;
    shelf.state.installed = installed;
  });

  afterEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    resetClientApi();
    vi.unstubAllGlobals();
  });

  it('orders pages and panels by installedAt, then plugin id, then declaration order', () => {
    for (const plugin of [installed[1]!, installed[2]!, installed[0]!]) {
      registerUiPluginMetadata(plugin);
    }
    registerUiPluginMetadata(makePlugin('beta-board', undefined));
    registerUiPluginMetadata(makePlugin('aaa-board', undefined));

    expect(pageKeys()).toEqual([
      'zeta-board:home',
      'mid-board:home',
      'alpha-board:home',
      'alpha-board:stats',
      'aaa-board:home',
      'beta-board:home',
    ]);
    expect(panelKeys()).toEqual([
      'zeta-board:home-panel',
      'mid-board:home-panel',
      'alpha-board:home-panel',
      'alpha-board:stats-panel',
      'aaa-board:home-panel',
      'beta-board:home-panel',
    ]);
  });

  it('keeps a reloaded plugin in place instead of moving it to the end', async () => {
    for (const plugin of installed) {
      registerUiPluginMetadata(plugin);
    }
    const before = pageKeys();
    expect(before).toEqual(['zeta-board:home', 'mid-board:home', 'alpha-board:home', 'alpha-board:stats']);

    await expect(reloadPluginSandbox('mid-board')).resolves.toBe(true);
    expect(pageKeys()).toEqual(before);

    registerUiPluginMetadata(installed[0]!);
    expect(pageKeys()).toEqual(before);
  });

  it('moves pages up and down and persists the custom order', () => {
    for (const plugin of installed) {
      registerUiPluginMetadata(plugin);
    }
    expect(canMovePluginPageOrder('zeta-board:home', 'up')).toBe(false);
    expect(canMovePluginPageOrder('alpha-board:stats', 'down')).toBe(false);

    expect(movePluginPageOrder('alpha-board:home', 'up')).toBe(true);
    expect(pageKeys()).toEqual(['zeta-board:home', 'alpha-board:home', 'mid-board:home', 'alpha-board:stats']);
    expect(movePluginPageOrder('zeta-board:home', 'down')).toBe(true);
    expect(pageKeys()).toEqual(['alpha-board:home', 'zeta-board:home', 'mid-board:home', 'alpha-board:stats']);
    expect(movePluginPageOrder('alpha-board:home', 'up')).toBe(false);

    expect(JSON.parse(memStorage.get(STORAGE_KEYS.uiPluginPageOrder) ?? '[]')).toEqual([
      'alpha-board:home',
      'zeta-board:home',
      'mid-board:home',
      'alpha-board:stats',
    ]);

    __resetUiPluginHostForTests();
    for (const plugin of installed) {
      registerUiPluginMetadata(plugin);
    }
    expect(pageKeys()).toEqual(['alpha-board:home', 'zeta-board:home', 'mid-board:home', 'alpha-board:stats']);

    registerUiPluginMetadata(installed[1]!);
    expect(pageKeys()).toEqual(['alpha-board:home', 'zeta-board:home', 'mid-board:home', 'alpha-board:stats']);
  });
});
