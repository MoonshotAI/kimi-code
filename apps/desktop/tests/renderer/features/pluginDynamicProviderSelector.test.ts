// @vitest-environment jsdom
import { MessageChannel } from 'node:worker_threads';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  __resetPluginsForTests,
  usePlugins,
  type PluginViewModel,
} from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  startUiPluginHost,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { configStore } from '../../../src/renderer/client/stores/config';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import type { AppPluginSummary } from '../../../src/renderer/core/api';
import { toAppModel, toAppProvider } from '../../../src/renderer/core/api/daemon/mappers';
import { defaultThinkingLevelFor, segmentsFor } from '../../../src/renderer/core/lib/modelThinking';
import type { ModelSelectMenuAction, ModelSelectMenuPayload } from '../../../src/renderer/core/modelSelectMenu';
import ModelCapabilityInfo from '../../../src/renderer/features/composer/ModelCapabilityInfo.vue';
import ModelSelectMenu from '../../../src/renderer/features/composer/ModelSelectMenu.vue';
import PluginStatus from '../../../src/renderer/features/plugins/PluginStatus.vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';

interface LoadedBridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, unknown>;
}

let cachedBridgeModule: Promise<LoadedBridgeModule> | null = null;

function loadPluginBridgeModule(): Promise<LoadedBridgeModule> {
  if (!cachedBridgeModule) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    cachedBridgeModule = import(dataUrl) as Promise<LoadedBridgeModule>;
  }
  return cachedBridgeModule;
}

describe('Plugin external agent model selector display, sandbox bridge, and runtime diagnostics', () => {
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

  it('renders plugin agent models (provider.type === "agent") with supportEfforts (including xhigh), defaultEffort, and 1M maxContextSize without extra login rows', async () => {
    const appModel = toAppModel({
      provider: 'recode-agent',
      model: 'recode-agent/claude-sonnet',
      display_name: 'Claude Sonnet',
      max_context_size: 1048576,
      capabilities: ['thinking', 'image_in'],
      support_efforts: ['low', 'medium', 'high', 'xhigh'],
      default_effort: 'high',
    });
    const appProvider = toAppProvider({
      id: 'recode-agent',
      display_name: 'Recode Agent',
      type: 'agent',
      has_api_key: false,
      status: 'connected',
      models: ['recode-agent/claude-sonnet'],
    });

    expect(appProvider.type).toBe('agent');
    expect(segmentsFor(appModel)).toEqual(['off', 'low', 'medium', 'high', 'xhigh']);
    expect(defaultThinkingLevelFor(appModel)).toBe('high');

    const actions: ModelSelectMenuAction[] = [];
    const payload: ModelSelectMenuPayload = {
      models: [appModel],
      recentModels: [],
      providerModels: [appModel],
      providers: [{ id: appProvider.id, label: appProvider.displayName ?? appProvider.id }],
      activeProvider: 'recode-agent',
      activeProviderLabel: 'Recode Agent',
      currentModelId: 'recode-agent/claude-sonnet',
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
    expect(menuText).toContain('Recode Agent');
    expect(menuText).toContain('Claude Sonnet');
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

  it('omits legacy ctx.providers from UI sandbox bridge, avoids eager hidden iframe boot for providers:register, and renders backend runtime diagnostics in PluginStatus', async () => {
    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    try {
      const ctx = createKimiBridge({
        postMessage: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        start: () => {},
      });
      expect(ctx['providers']).toBeUndefined();
    } finally {
      channel.port1.close();
      channel.port2.close();
    }

    const pluginSummary: AppPluginSummary = {
      id: 'recode-plugin',
      name: 'recode-plugin',
      displayName: 'Recode Plugin',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      source: 'local-path',
      trustLevel: 'local-process',
      assetToken: 'tok_recode',
      skillCount: 0,
      mcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      diagnostics: [
        { severity: 'warn', message: 'Claude CLI binary missing on PATH' },
        { severity: 'error', message: 'Authentication token expired' },
      ],
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'settings-page', title: 'Recode Settings' }],
        permissions: {
          scopes: ['providers:register'],
        },
      },
      uiGovernance: {
        pluginId: 'recode-plugin',
        trustLevel: 'local-process',
        localProcessTrusted: true,
        declaredPermissions: { scopes: ['providers:register'] },
        grantedPermissions: { scopes: ['providers:register'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        disabledCapabilities: [],
        effectivePermissions: { scopes: ['providers:register'] },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    };

    const fakeApi = createFakeKimiWebApi({
      listPlugins: async () => [pluginSummary],
      listPluginsState: async () => ({
        plugins: [pluginSummary],
        uiPluginsEnabled: true,
      }),
    });

    setKimiClientDeps({ t: (key: string) => key });
    initClientApi(fakeApi);
    connectionStore().markConnected();
    configStore().experimentalFlags = { ui_plugins: true };
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [pluginSummary];

    const stopHost = startUiPluginHost({});
    await nextTick();
    expect(useUiPlugins().hostFrames.value).toHaveLength(0);
    stopHost();

    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const row: PluginViewModel = {
      key: 'installed:recode-plugin',
      installId: 'recode-plugin',
      title: 'Recode Plugin',
      description: 'External coding agent harness',
      source: 'custom',
      installed: true,
      enabled: true,
      installedPlugin: pluginSummary,
      capabilityUnavailable: false,
      cloudOnly: false,
      busy: false,
    };

    const i18n = createKimiI18n('en');
    mountedApp = createApp({
      render() {
        return h(PluginStatus, { row });
      },
    });
    mountedApp.use(i18n);
    mountedApp.mount(hostEl);
    await nextTick();

    const items = Array.from(hostEl.querySelectorAll('[data-testid="plugin-diagnostic-item"]'));
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('Claude CLI binary missing on PATH');
    expect(items[0]?.getAttribute('role')).toBe('status');
    expect(items[1]?.textContent).toContain('Authentication token expired');
    expect(items[1]?.getAttribute('role')).toBe('alert');
  });
});
