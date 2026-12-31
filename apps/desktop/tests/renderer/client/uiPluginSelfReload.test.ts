import { MessageChannel } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '../../../src/renderer/core/api';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  registerUiPluginMetadata,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

interface LoadedBridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, any>;
}

let cachedBridgeModule: Promise<LoadedBridgeModule> | null = null;

function loadPluginBridgeModule(): Promise<LoadedBridgeModule> {
  if (!cachedBridgeModule) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    cachedBridgeModule = import(dataUrl) as Promise<LoadedBridgeModule>;
  }
  return cachedBridgeModule;
}

function adaptNodePortForBrowserBridge(
  nodePort: InstanceType<typeof MessageChannel>['port1'],
): PluginMessagePortLike & {
  addEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
  removeEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
} {
  const wrappers = new Map<(ev: { data: unknown }) => void, (data: unknown) => void>();
  return {
    postMessage(msg: unknown) {
      nodePort.postMessage(msg);
    },
    addEventListener(_type: 'message', listener: (ev: { data: unknown }) => void) {
      const wrapped = (data: unknown) => listener({ data });
      wrappers.set(listener, wrapped);
      nodePort.on('message', wrapped);
    },
    removeEventListener(_type: 'message', listener: (ev: { data: unknown }) => void) {
      const wrapped = wrappers.get(listener);
      if (wrapped) {
        wrappers.delete(listener);
        nodePort.off('message', wrapped);
      }
    },
    start() {
      nodePort.start();
    },
    close() {
      nodePort.close();
    },
  };
}

function makePluginSummary(
  id: string,
  source: AppPluginSummary['source'],
  perms: AppPluginUiPermissions = {},
  originalSource?: string,
): AppPluginSummary {
  const gov: AppPluginUiGovernance = {
    pluginId: id,
    trustLevel: 'sandbox',
    localProcessTrusted: true,
    declaredPermissions: perms,
    grantedPermissions: perms,
    pendingPermissions: {},
    hasPendingPermissions: false,
    disabledCapabilities: [],
    effectivePermissions: perms,
    scopeMode: 'all',
    enabledWorkspaceIds: [],
    settingsSchema: [],
    settings: {},
    secretSetKeys: [],
    dataDirBytes: 0,
  };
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
    source,
    origin: 'custom',
    installedAt: '2026-12-22T00:00:00.000Z',
    ...(originalSource !== undefined ? { originalSource } : {}),
    trustLevel: 'sandbox',
    engineCompatible: true,
    hostVersion: '1.5.0',
    assetToken: `tok-${id}`,
    ui: {
      apiVersion: 1,
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      permissions: perms,
      pages: [{ id: 'home', title: id }],
    },
    uiGovernance: gov,
  };
}

describe('UI plugin zero-permission self reload via ctx.runtime.reload() and ctx.plugins.reload()', () => {
  let selfPlugin: AppPluginSummary;
  let otherPlugin: AppPluginSummary;
  let reloadPluginSpy: ReturnType<typeof vi.fn>;
  let installPluginSpy: ReturnType<typeof vi.fn>;
  let reportDiagnosticSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();

    selfPlugin = makePluginSummary('self-widget', 'git', {});
    otherPlugin = makePluginSummary('other-plugin', 'local-path', {}, '/tmp/other-plugin');

    reloadPluginSpy = vi.fn(async (id: string) => {
      if (id === selfPlugin.id) {
        selfPlugin = {
          ...selfPlugin,
          updatedAt: '2026-12-22T01:00:00.000Z',
        };
      }
      return { ok: true as const };
    });
    installPluginSpy = vi.fn(async (input: { source: string }) => {
      if (input.source === '/tmp/other-plugin') {
        return { ...otherPlugin, updatedAt: '2026-12-22T01:00:00.000Z' };
      }
      return { ...selfPlugin, updatedAt: '2026-12-22T01:00:00.000Z' };
    });
    reportDiagnosticSpy = vi.fn(async () => ({ ok: true as const }));

    initClientApi(
      createFakeKimiWebApi({
        listPlugins: vi.fn(async () => [selfPlugin, otherPlugin]),
        listPluginsState: vi.fn(async () => ({
          plugins: [selfPlugin, otherPlugin],
          uiPluginsEnabled: true,
          hostVersion: '1.5.0',
        })),
        reloadPlugin: reloadPluginSpy as never,
        installPlugin: installPluginSpy as never,
        reportPluginDiagnostic: reportDiagnosticSpy as never,
      }),
    );

    const shelf = usePlugins();
    shelf.state.uiPluginsEnabled = true;
    shelf.state.installed = [selfPlugin, otherPlugin];
  });

  afterEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
  });

  it('allows a plugin without plugins:manage permission to hot-reload itself via ctx.runtime.reload()', async () => {
    registerUiPluginMetadata(selfPlugin, { eagerBoot: true });
    const beforeBootNonce = useUiPlugins().pages.value.find((p) => p.pluginId === 'self-widget')?.bootNonce;

    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const hostPort = adaptNodePortForBrowserBridge(channel.port1);
    const pluginPort = adaptNodePortForBrowserBridge(channel.port2);

    try {
      const ctx = createKimiBridge(pluginPort, {
        pluginId: 'self-widget',
        version: '0.1.0',
        effectiveScopes: [],
      });
      attachUiPluginPort(
        {
          pluginId: 'self-widget',
          displayName: 'self-widget',
          effectivePermissions: {},
          manifest: selfPlugin.ui,
        },
        hostPort,
      );

      const res = await ctx.runtime.reload();
      expect(res).toEqual({ ok: true });
      expect(reloadPluginSpy).toHaveBeenCalledWith('self-widget');
      expect(useUiPlugins().pluginDiagnostics['self-widget'] ?? []).toEqual([]);

      const afterBootNonce = useUiPlugins().pages.value.find((p) => p.pluginId === 'self-widget')?.bootNonce;
      expect(afterBootNonce).toBeDefined();
      expect(afterBootNonce).not.toBe(beforeBootNonce);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('allows ctx.plugins.reload() self-reload without plugins:manage while rejecting ctx.plugins.reload("other-plugin")', async () => {
    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const hostPort = adaptNodePortForBrowserBridge(channel.port1);
    const pluginPort = adaptNodePortForBrowserBridge(channel.port2);

    try {
      const ctx = createKimiBridge(pluginPort, {
        pluginId: 'self-widget',
        version: '0.1.0',
        effectiveScopes: [],
      });
      attachUiPluginPort(
        {
          pluginId: 'self-widget',
          displayName: 'self-widget',
          effectivePermissions: {},
          manifest: selfPlugin.ui,
        },
        hostPort,
      );

      await expect(ctx.plugins.reload()).resolves.toBeUndefined();
      expect(reloadPluginSpy).toHaveBeenCalledTimes(1);
      expect(reloadPluginSpy).toHaveBeenLastCalledWith('self-widget');

      await expect(ctx.plugins.reload('')).resolves.toBeUndefined();
      expect(reloadPluginSpy).toHaveBeenCalledTimes(2);

      await expect(ctx.plugins.reload('self-widget')).resolves.toBeUndefined();
      expect(reloadPluginSpy).toHaveBeenCalledTimes(3);

      await expect(ctx.plugins.reload('SELF-WIDGET')).resolves.toBeUndefined();
      expect(reloadPluginSpy).toHaveBeenCalledTimes(4);
      expect(useUiPlugins().pluginDiagnostics['self-widget'] ?? []).toEqual([]);

      await expect(ctx.plugins.reload('other-plugin')).rejects.toThrow(/plugins:manage/);
      expect(installPluginSpy).not.toHaveBeenCalled();
      expect(reloadPluginSpy).toHaveBeenCalledTimes(4);

      const diags = useUiPlugins().pluginDiagnostics['self-widget'] ?? [];
      expect(diags).toHaveLength(1);
      expect(diags[0]?.kind).toBe('permission-denied');
      expect(diags[0]?.method).toBe('plugins.reload');
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });
});
