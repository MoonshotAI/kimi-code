import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads';
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '../../../src/renderer/core/api';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  bootstrapUiPlugin,
  registerHostIframeWindow,
  startUiPluginHost,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

type BridgeModule = {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, any>;
};

function adaptPort(nodePort: WorkerMessagePort): PluginMessagePortLike & {
  addEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
  removeEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
} {
  const wrappers = new Map<(ev: { data: unknown }) => void, (data: unknown) => void>();
  return {
    postMessage(msg: unknown) {
      nodePort.postMessage(msg);
    },
    addEventListener(_type, listener) {
      const wrapped = (data: unknown) => listener({ data });
      wrappers.set(listener, wrapped);
      nodePort.on('message', wrapped);
    },
    removeEventListener(_type, listener) {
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

const PERMISSIONS: AppPluginUiPermissions = { network: [], sandbox: [], scopes: [] };

const GOVERNANCE: AppPluginUiGovernance = {
  pluginId: 'locale-board',
  trustLevel: 'sandbox',
  localProcessTrusted: false,
  declaredPermissions: PERMISSIONS,
  grantedPermissions: PERMISSIONS,
  pendingPermissions: {},
  hasPendingPermissions: false,
  disabledCapabilities: [],
  effectivePermissions: PERMISSIONS,
  scopeMode: 'all',
  enabledWorkspaceIds: [],
  settingsSchema: [],
  settings: {},
};

function localizedSummary(locale: string | undefined): AppPluginSummary {
  const zh = locale?.toLowerCase().startsWith('zh') === true;
  return {
    id: 'locale-board',
    displayName: zh ? '本地化看板' : 'Locale Board',
    version: '1.0.0',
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
    installedAt: '2026-12-20T00:00:00.000Z',
    trustLevel: 'sandbox',
    engineCompatible: true,
    assetToken: 'asset-tok-locale',
    ui: {
      apiVersion: 1,
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      permissions: PERMISSIONS,
      pages: [
        { id: 'overview', title: zh ? '概览' : 'Overview' },
        { id: 'custom', title: zh ? '自定义' : 'Custom' },
      ],
      panels: [{ id: 'inspector', title: zh ? '检查器' : 'Inspector' }],
      sessionCards: [{ id: 'quota', title: zh ? '配额' : 'Quota' }],
      settings: [{ key: 'endpoint', title: zh ? '服务地址' : 'Endpoint', type: 'string' }],
    },
    uiGovernance: GOVERNANCE,
  };
}

describe('UI plugin locale switch', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevMessageChannel = (globalThis as { MessageChannel?: unknown }).MessageChannel;
  const windowListeners = new Set<(ev: unknown) => void>();
  let listPluginsState: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    windowListeners.clear();
    (globalThis as { window?: unknown }).window = {
      location: { pathname: '/', search: '', origin: 'http://127.0.0.1:5173' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.delete(fn);
      },
    };
    (globalThis as { MessageChannel?: unknown }).MessageChannel = class {
      port1: PluginMessagePortLike;
      port2: WorkerMessagePort;
      constructor() {
        const raw = new MessageChannel();
        this.port1 = adaptPort(raw.port1);
        this.port2 = raw.port2;
      }
    };
    __resetUiPluginHostForTests();
    __resetPluginsForTests();

    listPluginsState = vi.fn(async (options?: { installedOnly?: boolean; locale?: string }) => ({
      plugins: [localizedSummary(options?.locale)],
      uiPluginsEnabled: true,
      hostVersion: '1.7.2',
    }));
    initClientApi(createFakeKimiWebApi({ listPluginsState: listPluginsState as never }));
    setKimiClientDeps({ t: (key) => key });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [localizedSummary('en-US')];
  });

  afterEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
    (globalThis as { MessageChannel?: unknown }).MessageChannel = prevMessageChannel;
  });

  it('broadcasts env.change and retitles static slots without rebooting the sandbox', async () => {
    const locale = ref('en-US');
    startUiPluginHost({ enabled: () => true, locale: () => locale.value });
    await vi.waitFor(() =>
      expect(listPluginsState).toHaveBeenLastCalledWith({ installedOnly: true, locale: 'en-US' }),
    );

    const instance = bootstrapUiPlugin(localizedSummary('en-US'))!;
    const transferred: WorkerMessagePort[] = [];
    const iframeWindow = {
      postMessage(_data: unknown, _origin: string, transfer?: WorkerMessagePort[]) {
        transferred.push(...(transfer ?? []));
      },
    };
    registerHostIframeWindow('locale-board', iframeWindow as unknown as Window);
    for (const listener of windowListeners) {
      listener({
        data: { type: 'kimi.plugin.ready', pluginId: 'locale-board', nonce: instance.handshakeNonce },
        source: iframeWindow,
      });
    }
    expect(transferred).toHaveLength(1);

    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    const { createKimiBridge } = (await import(dataUrl)) as BridgeModule;
    const ctx = createKimiBridge(
      adaptPort(transferred[0]!),
      { pluginId: 'locale-board', version: '1.0.0', theme: 'light', locale: 'en-US' },
      { innerHTML: '', replaceChildren: vi.fn() },
    );
    const envLocales: string[] = [];
    ctx.env.onChange((nextEnv: { locale: string }) => {
      envLocales.push(nextEnv.locale);
    });
    await ctx.ui.registerPage({ id: 'custom', title: 'Plugin Custom Title' });

    const uiPlugins = useUiPlugins();
    const bootNonce = instance.bootNonce;
    await vi.waitFor(() =>
      expect(uiPlugins.pages.value.map((page) => page.title)).toEqual(['Overview', 'Plugin Custom Title']),
    );
    const pageNonces = uiPlugins.pages.value.map((page) => page.bootNonce);
    const frameKeys = uiPlugins.hostFrames.value.map((frame) => frame.bootKey);

    locale.value = 'zh-CN';
    await nextTick();

    await vi.waitFor(() => expect(envLocales).toContain('zh-CN'));
    expect(listPluginsState).toHaveBeenLastCalledWith({ installedOnly: true, locale: 'zh-CN' });
    await vi.waitFor(() =>
      expect(uiPlugins.pages.value.map((page) => page.title)).toEqual(['概览', 'Plugin Custom Title']),
    );
    expect(usePlugins().state.installed[0]?.displayName).toBe('本地化看板');
    expect(usePlugins().state.installed[0]?.ui?.settings?.[0]?.title).toBe('服务地址');
    expect(uiPlugins.pages.value.map((page) => page.title)).toEqual(['概览', 'Plugin Custom Title']);
    expect(uiPlugins.panels.value.map((panel) => panel.title)).toEqual(['检查器']);
    expect(uiPlugins.sessionCards.value.map((card) => card.title)).toEqual(['配额']);
    expect(uiPlugins.pages.value.map((page) => page.bootNonce)).toEqual(pageNonces);
    expect(instance.bootNonce).toBe(bootNonce);
    expect(uiPlugins.hostFrames.value.map((frame) => frame.bootKey)).toEqual(frameKeys);
    expect(instance.booted).toBe(true);

    transferred[0]!.close();
  });
});
