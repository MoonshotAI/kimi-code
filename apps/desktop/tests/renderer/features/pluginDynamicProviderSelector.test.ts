// @vitest-environment jsdom
import { MessageChannel } from 'node:worker_threads';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  __resetPluginsForTests,
  onPluginsShelfMutated,
  usePlugins,
} from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  openPluginPage,
  registerPageIframeWindow,
  startUiPluginHost,
  teardownPluginPageFrame,
  teardownUiPlugin,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { configStore } from '../../../src/renderer/client/stores/config';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import type {
  AppModel,
  AppPluginSummary,
  AppProvider,
  AppRegisterPluginProviderInput,
} from '../../../src/renderer/core/api';
import { toAppModel, toAppProvider } from '../../../src/renderer/core/api/daemon/mappers';
import { defaultThinkingLevelFor, segmentsFor } from '../../../src/renderer/core/lib/modelThinking';
import type { ModelSelectMenuAction, ModelSelectMenuPayload } from '../../../src/renderer/core/modelSelectMenu';
import ModelCapabilityInfo from '../../../src/renderer/features/composer/ModelCapabilityInfo.vue';
import ModelSelectMenu from '../../../src/renderer/features/composer/ModelSelectMenu.vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';

interface LoadedBridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => {
    subscriptions: Array<{ dispose: () => unknown }>;
    providers: {
      register: (input: AppRegisterPluginProviderInput) => Promise<{ dispose: () => Promise<void> }>;
      unregister: (providerId: string) => Promise<void>;
    };
    ui: {
      registerPage: (def: { id: string; title: string; mount: (el: HTMLElement) => void }) => {
        dispose: () => void;
      };
    };
    __disposeBridge?: () => void;
  };
}

let cachedBridgeModule: Promise<LoadedBridgeModule> | null = null;

function loadPluginBridgeModule(): Promise<LoadedBridgeModule> {
  if (!cachedBridgeModule) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    cachedBridgeModule = import(dataUrl) as Promise<LoadedBridgeModule>;
  }
  return cachedBridgeModule;
}

function adaptWorkerPort(
  nodePort: import('node:worker_threads').MessagePort,
): PluginMessagePortLike {
  const domListeners = new Set<(event: { data: unknown }) => void>();
  nodePort.on('message', (data: unknown) => {
    for (const listener of domListeners) {
      listener({ data });
    }
  });
  return {
    postMessage(message: unknown) {
      nodePort.postMessage(message);
    },
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void) {
      if (type === 'message') {
        domListeners.add(listener);
      }
    },
    removeEventListener(type: 'message', listener: (event: { data: unknown }) => void) {
      if (type === 'message') {
        domListeners.delete(listener);
      }
    },
    start() {
      nodePort.start();
    },
    close() {
      domListeners.clear();
      nodePort.close();
    },
  };
}

describe('Dynamic plugin provider model selector display and sandbox lifecycle', () => {
  let mountedApp: App | undefined;
  let hostEl: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.useRealTimers();
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    modelsStore().setModels([]);
    modelsStore().setProviders([]);
  });

  afterEach(() => {
    if (mountedApp !== undefined) {
      mountedApp.unmount();
      mountedApp = undefined;
    }
    if (hostEl !== undefined) {
      hostEl.remove();
      hostEl = undefined;
    }
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('renders dynamic plugin provider models with supportEfforts (including xhigh), defaultEffort, and 1M maxContextSize without extra login rows', async () => {
    const appModel = toAppModel({
      provider: 'custom-llm-gateway',
      model: 'custom-llm-gateway/model-pro',
      display_name: 'Model Pro',
      max_context_size: 1048576,
      capabilities: ['thinking', 'image_in'],
      support_efforts: ['low', 'medium', 'high', 'xhigh'],
      default_effort: 'high',
    });
    const appProvider = toAppProvider({
      id: 'custom-llm-gateway',
      display_name: 'Custom LLM Gateway',
      type: 'acp',
      has_api_key: false,
      status: 'connected',
      models: ['custom-llm-gateway/model-pro'],
    });

    expect(segmentsFor(appModel)).toEqual(['off', 'low', 'medium', 'high', 'xhigh']);
    expect(defaultThinkingLevelFor(appModel)).toBe('high');

    const actions: ModelSelectMenuAction[] = [];
    const payload: ModelSelectMenuPayload = {
      models: [appModel],
      recentModels: [],
      providerModels: [appModel],
      providers: [{ id: appProvider.id, label: appProvider.displayName ?? appProvider.id }],
      activeProvider: 'custom-llm-gateway',
      activeProviderLabel: 'Custom LLM Gateway',
      currentModelId: 'custom-llm-gateway/model-pro',
      currentEffort: 'xhigh',
    };

    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);

    const i18n = createKimiI18n('en');
    mountedApp = createApp({
      render() {
        return h('div', [
          h(ModelSelectMenu, {
            payload,
            maxHeight: 480,
            onAction: (act: ModelSelectMenuAction) => actions.push(act),
            onClose: () => {},
          }),
          h('div', { class: 'cap-probe' }, [h(ModelCapabilityInfo, { model: appModel })]),
        ]);
      },
    });
    mountedApp.use(i18n);
    mountedApp.provide(IconResolverKey, (name: string) => getIcon(name as IconName));
    mountedApp.mount(hostEl);
    await nextTick();

    const menuText = hostEl.textContent ?? '';
    expect(menuText).toContain('Custom LLM Gateway');
    expect(menuText).toContain('Model Pro');
    expect(menuText).toContain('Xhigh');
    expect(hostEl.querySelectorAll('[data-row-key^="option:"]')).toHaveLength(0);

    const capText = hostEl.querySelector('.cap-probe')?.textContent ?? '';
    expect(capText).toMatch(/1(?:\.0)?M|1,048,576|1024K/i);

    const effortRow = hostEl.querySelector<HTMLElement>('[data-row-key="action:effort"]');
    expect(effortRow).not.toBeNull();
    effortRow!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    const flyoutText = document.body.textContent ?? '';
    expect(flyoutText).toContain('Low');
    expect(flyoutText).toContain('Medium');
    expect(flyoutText).toContain('High');
    expect(flyoutText).toContain('Xhigh');
  });

  it('auto-boots plugins granted providers:register, registers models via ctx.providers.register, preserves registration across page route teardown, and clears on unregister or disable', async () => {
    const { createKimiBridge } = await loadPluginBridgeModule();
    const liveProviders = new Map<string, AppRegisterPluginProviderInput>();

    const rebuildCatalog = (): { models: AppModel[]; providers: AppProvider[] } => {
      const models: AppModel[] = [];
      const providers: AppProvider[] = [];
      for (const item of liveProviders.values()) {
        const modelIds = item.models.map((m) => `${item.id}/${m.id}`);
        providers.push({
          id: item.id,
          displayName: item.name,
          type: item.transport.kind === 'http' ? item.transport.protocol : 'acp',
          hasApiKey: false,
          status: 'connected',
          models: modelIds,
        });
        for (const m of item.models) {
          models.push({
            id: `${item.id}/${m.id}`,
            provider: item.id,
            model: `${item.id}/${m.id}`,
            displayName: m.name ?? m.id,
            maxContextSize: m.maxContextSize ?? 200_000,
            capabilities: m.capabilities,
            supportEfforts: m.supportEfforts?.filter((e) => e !== 'off'),
            defaultEffort: m.defaultEffort,
          });
        }
      }
      return { models, providers };
    };

    const pluginSummary: AppPluginSummary = {
      id: 'sample-provider-ext',
      name: 'sample-provider-ext',
      displayName: 'Sample Provider Extension',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      source: 'local-path',
      trustLevel: 'local-process',
      assetToken: 'tok_sample_provider',
      skillCount: 0,
      mcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'settings-page', title: 'Gateway Settings' }],
        permissions: {
          network: ['https://gateway.example.com'],
          scopes: ['providers:register'],
        },
      },
      uiGovernance: {
        pluginId: 'sample-provider-ext',
        trustLevel: 'local-process',
        localProcessTrusted: true,
        declaredPermissions: {
          network: ['https://gateway.example.com'],
          scopes: ['providers:register'],
        },
        grantedPermissions: {
          network: ['https://gateway.example.com'],
          scopes: ['providers:register'],
        },
        pendingPermissions: {},
        hasPendingPermissions: false,
        disabledCapabilities: [],
        effectivePermissions: {
          network: ['https://gateway.example.com'],
          scopes: ['providers:register'],
        },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    };

    let installedList: AppPluginSummary[] = [pluginSummary];
    const registerSpy = vi.fn(
      async (_pluginId: string, input: AppRegisterPluginProviderInput) => {
        liveProviders.set(input.id, input);
        return {
          providerId: input.id,
          modelIds: input.models.map((m) => `${input.id}/${m.id}`),
        };
      },
    );
    const unregisterSpy = vi.fn(async (_pluginId: string, providerId: string) => {
      const removed = liveProviders.delete(providerId);
      return { ok: true as const, removed };
    });

    const fakeApi = createFakeKimiWebApi({
      listPlugins: async () => installedList,
      listPluginsState: async () => ({
        plugins: installedList,
        uiPluginsEnabled: true,
      }),
      listModels: async () => rebuildCatalog().models,
      listProviders: async () => rebuildCatalog().providers,
      registerPluginProvider: registerSpy,
      unregisterPluginProvider: unregisterSpy,
      reportPluginDiagnostic: async () => ({ ok: true }),
    });

    setKimiClientDeps({ t: (key: string) => key });
    initClientApi(fakeApi);
    connectionStore().markConnected();
    configStore().experimentalFlags = { ui_plugins: true };
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = installedList;

    const stopHost = startUiPluginHost({});
    await vi.waitFor(() => {
      expect(
        useUiPlugins().hostFrames.value.some((f) => f.pluginId === 'sample-provider-ext'),
      ).toBe(true);
    });

    const primaryChannel = new MessageChannel();
    const primaryHostPort = adaptWorkerPort(primaryChannel.port1);
    const primaryPluginPort = adaptWorkerPort(primaryChannel.port2);
    primaryChannel.port1.start();
    primaryChannel.port2.start();

    attachUiPluginPort(
      {
        pluginId: 'sample-provider-ext',
        displayName: 'Sample Provider Extension',
        version: '1.0.0',
        manifest: pluginSummary.ui,
        declaredPermissions: pluginSummary.ui!.permissions,
        effectivePermissions: pluginSummary.ui!.permissions,
      },
      primaryHostPort,
    );

    const primaryRoot = document.createElement('div');
    const primaryCtx = createKimiBridge(
      primaryPluginPort,
      {
        pluginId: 'sample-provider-ext',
        version: '1.0.0',
        viewMode: 'primary',
        theme: 'dark',
        locale: 'en-US',
        effectivePermissions: pluginSummary.ui!.permissions,
      },
      primaryRoot,
    );

    const primaryReg = await primaryCtx.providers.register({
      id: 'custom-llm-gateway',
      name: 'Custom LLM Gateway',
      transport: {
        kind: 'http',
        protocol: 'openai',
        baseUrl: 'https://gateway.example.com/v1',
      },
      models: [
        {
          id: 'model-pro',
          name: 'Model Pro',
          maxContextSize: 1048576,
          capabilities: ['thinking'],
          supportEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'high',
        },
      ],
    });
    primaryCtx.subscriptions.push(primaryReg);

    await vi.waitFor(() => {
      expect(registerSpy).toHaveBeenCalledTimes(1);
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(true);
    });

    await expect(
      primaryCtx.providers.register({
        id: 'blocked-gateway',
        name: 'Blocked Gateway',
        transport: {
          kind: 'http',
          protocol: 'openai',
          baseUrl: 'https://evil.example.org/v1',
        },
        models: [{ id: 'm1' }],
      }),
    ).rejects.toThrow(/permissions\.network/);

    openPluginPage('sample-provider-ext:settings-page');
    let pagePortFromHost: PluginMessagePortLike | undefined;
    const fakePageWin = {
      postMessage(data: unknown, _targetOrigin?: string, transfer?: Transferable[]) {
        const payload = data as { type?: string };
        if (payload?.type === 'kimi.plugin.init' && Array.isArray(transfer) && transfer[0]) {
          pagePortFromHost = transfer[0] as unknown as PluginMessagePortLike;
        }
      },
    } as unknown as Window;
    registerPageIframeWindow('sample-provider-ext:settings-page', fakePageWin);

    const auxChannel = new MessageChannel();
    const auxPluginPort = adaptWorkerPort(auxChannel.port2);
    auxChannel.port1.start();
    auxChannel.port2.start();
    void pagePortFromHost;
    const auxCtx = createKimiBridge(
      auxPluginPort,
      {
        pluginId: 'sample-provider-ext',
        version: '1.0.0',
        viewMode: 'page',
        theme: 'dark',
        locale: 'en-US',
        effectivePermissions: pluginSummary.ui!.permissions,
      },
      document.createElement('div'),
    );
    let auxRpcTriggeredUnregister = false;
    auxChannel.port1.on('message', (raw: unknown) => {
      const msg = raw as { type?: string; id?: string; method?: string };
      if (msg?.type === 'rpc.request' && msg.id) {
        if (msg.method === 'providers.unregister') {
          auxRpcTriggeredUnregister = true;
        }
        auxChannel.port1.postMessage({
          type: 'rpc.response',
          id: msg.id,
          ok: true,
          result: { providerId: 'custom-llm-gateway', modelIds: ['custom-llm-gateway/model-pro'] },
        });
      }
    });
    const auxReg = await auxCtx.providers.register({
      id: 'custom-llm-gateway',
      name: 'Custom LLM Gateway',
      transport: {
        kind: 'http',
        protocol: 'openai',
        baseUrl: 'https://gateway.example.com/v1',
      },
      models: [{ id: 'model-pro' }],
    });
    auxCtx.subscriptions.push(auxReg);
    auxCtx.__disposeBridge?.();

    teardownPluginPageFrame('sample-provider-ext:settings-page');
    expect(auxRpcTriggeredUnregister).toBe(false);
    expect(unregisterSpy).not.toHaveBeenCalled();
    expect(
      modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
    ).toBe(true);

    await primaryCtx.providers.unregister('custom-llm-gateway');
    await vi.waitFor(() => {
      expect(unregisterSpy).toHaveBeenCalledWith('sample-provider-ext', 'custom-llm-gateway');
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(false);
    });

    const secondReg = await primaryCtx.providers.register({
      id: 'custom-llm-gateway',
      name: 'Custom LLM Gateway',
      transport: {
        kind: 'http',
        protocol: 'openai',
        baseUrl: 'https://gateway.example.com/v1',
      },
      models: [{ id: 'model-pro' }],
    });
    await vi.waitFor(() => {
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(true);
    });

    await secondReg.dispose();
    await vi.waitFor(() => {
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(false);
    });

    const thirdReg = await primaryCtx.providers.register({
      id: 'custom-llm-gateway',
      name: 'Custom LLM Gateway',
      transport: {
        kind: 'http',
        protocol: 'openai',
        baseUrl: 'https://gateway.example.com/v1',
      },
      models: [{ id: 'model-pro' }],
    });
    primaryCtx.subscriptions.push(thirdReg);
    await vi.waitFor(() => {
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(true);
    });

    installedList = [{ ...pluginSummary, enabled: false }];
    usePlugins().state.installed = installedList;
    onPluginsShelfMutated();
    teardownUiPlugin('sample-provider-ext');

    await vi.waitFor(() => {
      expect(
        modelsStore().models.some((m) => m.id === 'custom-llm-gateway/model-pro'),
      ).toBe(false);
    });

    auxChannel.port1.close();
    auxChannel.port2.close();
    primaryChannel.port1.close();
    primaryChannel.port2.close();
    stopHost();
  });
});
