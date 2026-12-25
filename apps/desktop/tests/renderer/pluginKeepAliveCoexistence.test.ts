// @vitest-environment jsdom
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_BRIDGE_JS } from '../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import type {
  AppPluginSummary,
  AppPluginUiPermissions,
  KimiEventConnection,
  PluginWsBridgeHandlers,
  WorktreeInspection,
} from '../../src/renderer/core/api';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import { initClientApi, setKimiClientDeps } from '../../src/renderer/client/client';
import {
  __resetPluginsForTests,
  usePanelTabs,
  usePlugins,
} from '../../src/renderer/client/composables';
import { panelApiKey, type PluginTabPayload } from '../../src/renderer/client/panel';
import {
  __resetUiPluginHostForTests,
  bootstrapUiPlugin,
  closePluginPage,
  emitPluginSessionEvent,
  ensurePluginPageFrame,
  ensurePluginSandboxBooted,
  ensurePluginSessionCardFrame,
  openPluginPage,
  registerUiPluginMetadata,
  removeKeepAlivePluginPanel,
  resolvePluginToolPresentation,
  startUiPluginHost,
  teardownPluginPageFrame,
  useUiPlugins,
  type PluginMessagePortLike,
  type UiPluginHostViewKind,
} from '../../src/renderer/client/plugins';
import { connectionStore, setEventConn, sessionShellStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../src/renderer/client/testing';

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
    useConversationStatus: () => ({ status: vue.ref({ cwd: '/workspace/sample' }) }),
    useSideChat: () => ({
      sideChatRunningOf: () => false,
      sideChatSendingOf: () => false,
      sideChatTurnsOf: () => [],
      sideChatTargetsOfSession: () => [],
      closeSideChat: vi.fn(),
      openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
    }),
    usePromptPipeline: () => ({ startSessionAndOpenSideChat: vi.fn(async () => null) }),
    useMainTranscript: () => ({ turns: vue.ref([]) }),
    useConversations: () => ({
      auxiliaryConversations: {
        getEntry: vi.fn(() => undefined),
        activate: vi.fn(),
        deactivate: vi.fn(),
        loadOlder: vi.fn(async () => {}),
      },
    }),
    useTaskViews: () => ({ activeAppTasks: vue.ref([]) }),
    useActiveSession: () => ({ activeSessionId: vue.ref('session-alpha') }),
  };
});

vi.mock('../../src/renderer/core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('../../src/renderer/markdown', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/markdown')>()),
  Markdown: { render: () => null },
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    available: false,
    allTabs: ref([]),
    panelTabOf: () => undefined,
    moveTabToBottom: () => null,
    inspect: () => ({}),
  }),
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({
    available: false,
    open: ref(false),
    dispose() {},
    close() {},
    toggle() {},
    show() {},
    refresh() {},
  }),
}));

vi.mock('../../src/renderer/components/terminal/PanelTermTab.vue', () => ({
  default: defineComponent({ render: () => null }),
}));

import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';
import PluginPageView from '../../src/renderer/components/plugins/PluginPageView.vue';
import PluginSandboxStage from '../../src/renderer/components/plugins/PluginSandboxStage.vue';

interface BridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, any>;
  setupHostBootstrap: (targetWindow?: unknown, targetDocument?: unknown) => void;
}

let cachedBridgeMod: Promise<BridgeModule> | null = null;

function loadBridge(): Promise<BridgeModule> {
  if (!cachedBridgeMod) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    cachedBridgeMod = import(dataUrl) as Promise<BridgeModule>;
  }
  return cachedBridgeMod;
}

interface MicrotaskPort extends PluginMessagePortLike {
  addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => void;
  removeEventListener: (type: string, fn: (ev: { data: unknown }) => void) => void;
  on: (type: 'message', fn: (data: unknown) => void) => void;
  off: (type: 'message', fn: (data: unknown) => void) => void;
  start: () => void;
  close: () => void;
}

function createMicrotaskChannel(): { port1: MicrotaskPort; port2: MicrotaskPort } {
  const makeSide = () => {
    const domListeners = new Set<(ev: { data: unknown }) => void>();
    const nodeListeners = new Set<(data: unknown) => void>();
    let closed = false;
    return {
      isClosed: () => closed,
      deliver(payload: unknown) {
        if (closed) return;
        for (const fn of Array.from(domListeners)) fn({ data: payload });
        for (const fn of Array.from(nodeListeners)) fn(payload);
      },
      addDom(type: string, fn: (ev: { data: unknown }) => void) {
        if (type === 'message') domListeners.add(fn);
      },
      removeDom(type: string, fn: (ev: { data: unknown }) => void) {
        if (type === 'message') domListeners.delete(fn);
      },
      addNode(type: string, fn: (data: unknown) => void) {
        if (type === 'message') nodeListeners.add(fn);
      },
      removeNode(type: string, fn: (data: unknown) => void) {
        if (type === 'message') nodeListeners.delete(fn);
      },
      close() {
        closed = true;
        domListeners.clear();
        nodeListeners.clear();
      },
    };
  };
  const left = makeSide();
  const right = makeSide();
  const wrap = (self: ReturnType<typeof makeSide>, peer: ReturnType<typeof makeSide>): MicrotaskPort => ({
    postMessage(msg: unknown) {
      if (self.isClosed() || peer.isClosed()) return;
      const cloned = structuredClone(msg);
      queueMicrotask(() => {
        peer.deliver(cloned);
      });
    },
    addEventListener(type, listener) {
      self.addDom(type, listener);
    },
    removeEventListener(type, listener) {
      self.removeDom(type, listener);
    },
    on(type, listener) {
      self.addNode(type, listener);
    },
    off(type, listener) {
      self.removeNode(type, listener);
    },
    start() {},
    close() {
      self.close();
    },
  });
  return {
    port1: wrap(left, right),
    port2: wrap(right, left),
  };
}

function adaptWorkerPort(port: MicrotaskPort): MicrotaskPort {
  return port;
}

const FULL_PERMISSIONS: AppPluginUiPermissions = {
  network: ['https://api.example.com'],
  sandbox: ['clipboardRead', 'clipboardWrite'],
  scopes: ['session:read', 'workspace:read', 'workspace:sessions', 'tools:register'],
};

function makeSummary(
  id: string,
  overrides: Partial<AppPluginSummary> = {},
): AppPluginSummary {
  return {
    id,
    displayName: overrides.displayName ?? id,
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
    assetToken: `tok-${id}`,
    ui: {
      apiVersion: 1,
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      permissions: FULL_PERMISSIONS,
      ...overrides.ui,
    },
    uiGovernance: {
      pluginId: id,
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      declaredPermissions: FULL_PERMISSIONS,
      grantedPermissions: FULL_PERMISSIONS,
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: FULL_PERMISSIONS,
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    },
    ...overrides,
  };
}

describe('UI plugin true keepAlive, page+panel coexistence, ctx.i18n, handshake nonce race, RPC timeout, and tool presentation', () => {
  const prevMessageChannel = globalThis.MessageChannel;
  const openWorkerPorts: MicrotaskPort[] = [];
  const kvData = new Map<string, unknown>();
  let app: App | null = null;
  let mountHost: HTMLDivElement | null = null;
  let wsHandlers: PluginWsBridgeHandlers | null = null;
  let fakeEventConn: KimiEventConnection & {
    registerPluginTool: ReturnType<typeof vi.fn>;
    unregisterPluginTool: ReturnType<typeof vi.fn>;
  };

  function createFakeChildWindow(existingWin?: Window | null) {
    const received: Array<{ data: Record<string, unknown>; port: MicrotaskPort | undefined }> = [];
    const win =
      existingWin ??
      ({
        postMessage() {},
      } as unknown as Window);
    vi.spyOn(win, 'postMessage').mockImplementation(
      (data: unknown, _origin?: unknown, transfer?: unknown) => {
        const ports = Array.isArray(transfer) ? (transfer as MicrotaskPort[]) : undefined;
        if (ports?.[0]) openWorkerPorts.push(ports[0]);
        received.push({ data: data as Record<string, unknown>, port: ports?.[0] });
      },
    );
    return {
      window: win,
      received,
      postToHost(data: Record<string, unknown>) {
        window.dispatchEvent(new MessageEvent('message', { data, source: win }));
      },
    };
  }

  beforeEach(() => {
    kvData.clear();
    wsHandlers = null;
    (globalThis as { MessageChannel: unknown }).MessageChannel = class {
      port1: MicrotaskPort;
      port2: MicrotaskPort;
      constructor() {
        const raw = createMicrotaskChannel();
        openWorkerPorts.push(raw.port1, raw.port2);
        this.port1 = raw.port1;
        this.port2 = raw.port2;
      }
    };
    __resetUiPluginHostForTests();
    __resetPluginsForTests();

    const nsOf = (pluginId: string, opts?: { workspaceId?: string }) =>
      opts?.workspaceId ? `${pluginId}:ws:${opts.workspaceId}` : `${pluginId}:global`;

    initClientApi(
      createFakeKimiWebApi({
        getPluginAssetUrl: (token, rel) => `http://127.0.0.1:54321/api/v1/plugin-assets/${token}/${rel}`,
        listPluginsState: async () => ({
          plugins: [...usePlugins().state.installed],
          uiPluginsEnabled: true,
          hostVersion: '1.8.0',
        }),
        getPluginKvValue: async (pluginId, key, opts) => ({
          key,
          value: kvData.get(`${nsOf(pluginId, opts)}:${key}`) ?? null,
        }),
        setPluginKvValue: async (pluginId, key, value, opts) => {
          kvData.set(`${nsOf(pluginId, opts)}:${key}`, value);
          return { ok: true as const };
        },
        deletePluginKvValue: async (pluginId, key, opts) => {
          kvData.delete(`${nsOf(pluginId, opts)}:${key}`);
          return { ok: true as const };
        },
        listPluginKvKeys: async (pluginId, opts) => {
          const prefix = `${nsOf(pluginId, opts)}:`;
          const keys = [...kvData.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length));
          return { namespace: prefix, keys };
        },
      }),
    );
    setKimiClientDeps({ t: (key) => key });
    fakeEventConn = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      setDebugContext: vi.fn(),
      watchTaskOutput: vi.fn(),
      unwatchTaskOutput: vi.fn(),
      stopTask: vi.fn(async () => ({ code: 0 })),
      backgroundTask: vi.fn(async () => ({ code: 0 })),
      registerPluginTool: vi.fn(async () => ({ code: 0 })),
      unregisterPluginTool: vi.fn(async () => ({ code: 0 })),
      sendPluginToolResult: vi.fn(),
      registerPluginHook: vi.fn(async () => ({ code: 0 })),
      unregisterPluginHook: vi.fn(async () => ({ code: 0 })),
      sendPluginHookResult: vi.fn(),
      setPluginBridgeHandlers: vi.fn((h) => {
        wsHandlers = h;
      }),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    setEventConn(fakeEventConn);
    connectionStore().markConnected();
    showOnlyWorkspace('ws-sample');
    sessionShellStore().mainView = 'chat';
    localStorage.clear();

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    Element.prototype.scrollIntoView = vi.fn();
    mountHost = document.createElement('div');
    document.body.append(mountHost);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    mountHost?.remove();
    mountHost = null;
    while (openWorkerPorts.length > 0) {
      try {
        openWorkerPorts.pop()?.close();
      } catch {}
    }
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    setEventConn(null);
    localStorage.clear();
    (globalThis as { MessageChannel: unknown }).MessageChannel = prevMessageChannel;
    vi.useRealTimers();
  });

  function createTestPanelController() {
    return usePanelTabs({
      client: {
        activeSessionId: ref('session-alpha'),
        mainView: computed(() => sessionShellStore().mainView),
        turns: ref([]),
        activeAppTasks: ref([]),
        auxiliaryConversations: {
          getEntry: vi.fn(() => undefined),
          activate: vi.fn(),
          deactivate: vi.fn(),
          loadOlder: vi.fn(async () => {}),
        },
        getDraftPromotion: vi.fn(() => null),
        startSessionAndOpenSideChat: vi.fn(async () => null),
        openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
        closeSideChat: vi.fn(),
        sideChatTargetsOfSession: vi.fn(() => []),
      } as never,
      sideWidth: ref(240),
      t: (key) => key,
      onTabRemoved: (tab) => {
        if (tab.type === 'plugin' && tab.payload !== undefined) {
          const p = tab.payload as PluginTabPayload;
          removeKeepAlivePluginPanel(`${p.pluginId}:${p.panelId}`);
        }
      },
    });
  }

  function stubSlotRects(): void {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (
        this.classList.contains('pt-plugin-host-slot') ||
        this.classList.contains('ppv-host-slot')
      ) {
        return {
          top: 48,
          left: 320,
          right: 760,
          bottom: 648,
          width: 440,
          height: 600,
          x: 320,
          y: 48,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    });
  }

  it('keeps mount(el) keepAlive:true panels alive in dedicated data-kimi-slot DOM across tab switches and unmounts only on tab close', async () => {
    stubSlotRects();
    const { createKimiBridge } = await loadBridge();
    const notesSummary = makeSummary('sample-notes', {
      displayName: 'Sample Notes',
      ui: {
        panels: [
          { id: 'editor', title: 'Notes Editor', keepAlive: true },
          { id: 'scratch', title: 'Scratchpad', keepAlive: false },
        ],
      },
    });
    const diagramSummary = makeSummary('diagram-preview', {
      displayName: 'Diagram Preview',
      ui: {
        panels: [{ id: 'canvas', title: 'Canvas', keepAlive: true }],
      },
    });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [notesSummary, diagramSummary];

    const panel = createTestPanelController();
    startUiPluginHost({
      enabled: () => true,
      theme: () => 'light',
      locale: () => 'en-US',
      delegates: {
        openPluginPanel: (entry) => {
          panel.openPluginPanel({
            pluginId: entry.pluginId,
            panelId: entry.id,
            title: entry.title,
            expandable: entry.expandable,
          });
        },
        closePluginPanels: (pluginId, panelId) => {
          panel.closePluginPanels(pluginId, panelId);
        },
      },
    });

    const notesInst = bootstrapUiPlugin(notesSummary)!;
    const diagramInst = bootstrapUiPlugin(diagramSummary)!;

    const notesChild = createFakeChildWindow();
    notesChild.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'sample-notes',
      nonce: notesInst.handshakeNonce,
    });
    expect(notesChild.received).toHaveLength(1);
    const notesPort = adaptWorkerPort(notesChild.received[0]!.port!);
    const notesRoot = document.createElement('div');
    notesRoot.id = 'kimi-plugin-root';
    const notesCtx = createKimiBridge(notesPort, notesChild.received[0]!.data, notesRoot);

    const diagramChild = createFakeChildWindow();
    diagramChild.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'diagram-preview',
      nonce: diagramInst.handshakeNonce,
    });
    const diagramPort = adaptWorkerPort(diagramChild.received[0]!.port!);
    const diagramRoot = document.createElement('div');
    const diagramCtx = createKimiBridge(diagramPort, diagramChild.received[0]!.data, diagramRoot);

    let editorMountCount = 0;
    let editorUnmountCount = 0;
    let scratchMountCount = 0;
    let scratchUnmountCount = 0;
    let internalEditCounter = 0;

    notesCtx.ui.registerPanel({
      id: 'editor',
      keepAlive: true,
      mount(slotEl: HTMLElement) {
        editorMountCount += 1;
        internalEditCounter += 10;
        const textarea = document.createElement('textarea');
        textarea.className = 'note-editor-input';
        textarea.value = 'initial draft';
        slotEl.appendChild(textarea);
        return () => {
          editorUnmountCount += 1;
        };
      },
    });

    notesCtx.ui.registerPanel({
      id: 'scratch',
      keepAlive: false,
      mount(slotEl: HTMLElement) {
        scratchMountCount += 1;
        slotEl.textContent = 'ephemeral scratch';
        return () => {
          scratchUnmountCount += 1;
        };
      },
    });

    diagramCtx.ui.registerPanel({
      id: 'canvas',
      keepAlive: true,
      mount(slotEl: HTMLElement) {
        slotEl.textContent = 'diagram canvas v1';
      },
    });

    notesPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });
    diagramPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'diagram-preview' });

    const uiPlugins = useUiPlugins();
    await vi.waitFor(() => {
      expect(uiPlugins.panels.value.map((p) => p.key)).toEqual([
        'diagram-preview:canvas',
        'sample-notes:editor',
        'sample-notes:scratch',
      ]);
    });

    const panelTabsRef = ref<InstanceType<typeof PanelTabs> | null>(null);
    const activeHostView = computed<{
      pluginId: string;
      viewKind: UiPluginHostViewKind;
      viewId: string;
    } | null>(() => {
      if (!panel.panelVisible.value) return null;
      const tab = panel.activeTab.value;
      if (!tab || tab.type !== 'plugin' || tab.payload === undefined) return null;
      const payload = tab.payload as PluginTabPayload;
      const entry = uiPlugins.panels.value.find(
        (item) => item.key === `${payload.pluginId}:${payload.panelId}`,
      );
      return entry?.usesHostFrame
        ? { pluginId: entry.pluginId, viewKind: 'panel', viewId: entry.id }
        : null;
    });

    app = createApp(
      defineComponent({
        render: () =>
          h('div', [
            h(PanelTabs, {
              ref: panelTabsRef,
              panel,
              filePreview: {
                previewLoadStartedSeq: ref(0),
                previewLoadedSeq: ref(0),
                previewTarget: ref(null),
                openFilePreview: vi.fn(async () => {}),
                closeFilePreview: vi.fn(),
              } as never,
              onOpenMedia: vi.fn(),
              onOpenBtw: vi.fn(),
              onOpenTerm: vi.fn(),
              canOpenTerm: false,
              canOpenBrowser: false,
              browserOccluded: false,
              onQuoteAction: vi.fn(),
            }),
            h(PluginSandboxStage, {
              pageHostSlotEl: null,
              panelHostSlotEl: panelTabsRef.value?.pluginHostSlotEl ?? null,
              activeHostView: activeHostView.value,
            }),
          ]),
      }),
    );
    app.use(createPinia());
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.provide(panelApiKey, undefined);
    app.mount(mountHost!);
    await nextTick();

    const editorEntry = uiPlugins.panels.value.find((p) => p.key === 'sample-notes:editor')!;
    const editorTab = panel.openPluginPanel({
      pluginId: editorEntry.pluginId,
      panelId: editorEntry.id,
      title: editorEntry.title,
      expandable: editorEntry.expandable,
    });
    await vi.waitFor(() => expect(editorMountCount).toBe(1));

    const editorSlot = notesRoot.querySelector<HTMLElement>('[data-kimi-slot="panel:editor"]')!;
    expect(editorSlot).not.toBeNull();
    const textarea = editorSlot.querySelector<HTMLTextAreaElement>('textarea.note-editor-input')!;
    textarea.value = 'unsaved paragraph line 42';
    textarea.selectionStart = 7;
    textarea.selectionEnd = 16;
    Object.defineProperty(editorSlot, 'scrollTop', { value: 184, writable: true });

    const filesTab = panel.openFilesPanel();
    await nextTick();
    await vi.waitFor(() => expect(editorSlot.hidden).toBe(true));
    expect(editorSlot.style.display).toBe('none');
    expect(editorUnmountCount).toBe(0);

    const scratchEntry = uiPlugins.panels.value.find((p) => p.key === 'sample-notes:scratch')!;
    const scratchTab = panel.openPluginPanel({
      pluginId: scratchEntry.pluginId,
      panelId: scratchEntry.id,
      title: scratchEntry.title,
      expandable: scratchEntry.expandable,
    });
    await vi.waitFor(() => expect(scratchMountCount).toBe(1));
    expect(notesRoot.querySelectorAll('[data-kimi-slot]')).toHaveLength(2);
    expect(editorSlot.hidden).toBe(true);
    expect(editorUnmountCount).toBe(0);

    const canvasEntry = uiPlugins.panels.value.find((p) => p.key === 'diagram-preview:canvas')!;
    panel.openPluginPanel({
      pluginId: canvasEntry.pluginId,
      panelId: canvasEntry.id,
      title: canvasEntry.title,
      expandable: canvasEntry.expandable,
    });
    await vi.waitFor(() => expect(scratchUnmountCount).toBe(1));
    expect(editorUnmountCount).toBe(0);

    panel.activateTab(editorTab.id);
    await vi.waitFor(() => expect(editorSlot.hidden).toBe(false));
    expect(editorSlot.style.display).toBe('');
    expect(editorMountCount).toBe(1);
    expect(editorUnmountCount).toBe(0);
    expect(internalEditCounter).toBe(10);
    expect(textarea.value).toBe('unsaved paragraph line 42');
    expect(textarea.selectionStart).toBe(7);
    expect(textarea.selectionEnd).toBe(16);
    expect(editorSlot.scrollTop).toBe(184);

    panel.closeTab(filesTab.id);
    panel.closeTab(scratchTab.id);
    expect(editorUnmountCount).toBe(0);

    panel.closeTab(editorTab.id);
    await vi.waitFor(() => expect(editorUnmountCount).toBe(1));
    expect(notesRoot.querySelector('[data-kimi-slot="panel:editor"]')).toBeNull();
  });

  it('coexists left PluginPageView and right PanelTabs simultaneously with separate iframes, openPanel(id, params), and cross-frame storage.onChange', async () => {
    stubSlotRects();
    const { createKimiBridge } = await loadBridge();
    const notesSummary = makeSummary('sample-notes', {
      displayName: 'Sample Notes',
      ui: {
        pages: [{ id: 'overview', title: 'Notes Overview' }],
        panels: [{ id: 'inspector', title: 'Note Inspector', keepAlive: true }],
      },
    });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [notesSummary];

    const panel = createTestPanelController();
    startUiPluginHost({
      enabled: () => true,
      theme: () => 'light',
      locale: () => 'en-US',
      delegates: {
        openPluginPanel: (entry) => {
          panel.openPluginPanel({
            pluginId: entry.pluginId,
            panelId: entry.id,
            title: entry.title,
            expandable: entry.expandable,
          });
        },
        closePluginPanels: (pluginId, panelId) => {
          panel.closePluginPanels(pluginId, panelId);
        },
      },
    });

    registerUiPluginMetadata(notesSummary);
    const uiPlugins = useUiPlugins();

    const pageViewRef = ref<InstanceType<typeof PluginPageView> | null>(null);
    const panelTabsRef = ref<InstanceType<typeof PanelTabs> | null>(null);
    const activeHostView = computed<{
      pluginId: string;
      viewKind: UiPluginHostViewKind;
      viewId: string;
    } | null>(() => {
      if (panel.panelVisible.value) {
        const tab = panel.activeTab.value;
        if (tab && tab.type === 'plugin' && tab.payload !== undefined) {
          const payload = tab.payload as PluginTabPayload;
          const entry = uiPlugins.panels.value.find(
            (item) => item.key === `${payload.pluginId}:${payload.panelId}`,
          );
          if (entry?.usesHostFrame) {
            return { pluginId: entry.pluginId, viewKind: 'panel', viewId: entry.id };
          }
        }
      }
      return null;
    });

    app = createApp(
      defineComponent({
        render: () =>
          h('div', [
            h(PluginPageView, {
              ref: pageViewRef,
              onClose: () => closePluginPage(),
            }),
            h(PanelTabs, {
              ref: panelTabsRef,
              panel,
              filePreview: {
                previewLoadStartedSeq: ref(0),
                previewLoadedSeq: ref(0),
                previewTarget: ref(null),
                openFilePreview: vi.fn(async () => {}),
                closeFilePreview: vi.fn(),
              } as never,
              onOpenMedia: vi.fn(),
              onOpenBtw: vi.fn(),
              onOpenTerm: vi.fn(),
              canOpenTerm: false,
              canOpenBrowser: false,
              browserOccluded: false,
              onQuoteAction: vi.fn(),
            }),
            h(PluginSandboxStage, {
              pageHostSlotEl: pageViewRef.value?.hostSlotEl ?? null,
              panelHostSlotEl: panelTabsRef.value?.pluginHostSlotEl ?? null,
              activeHostView: activeHostView.value,
            }),
          ]),
      }),
    );
    app.use(createPinia());
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.provide(panelApiKey, undefined);
    app.mount(mountHost!);
    await nextTick();

    openPluginPage('sample-notes:overview');
    await nextTick();

    const pageIframe = await vi.waitFor(() => {
      const el = mountHost!.querySelector<HTMLIFrameElement>(
        'iframe[data-plugin-page-frame="sample-notes:overview"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    const pageSrc = pageIframe.getAttribute('src')!;
    expect(pageSrc).toContain('mode=page');
    expect(pageSrc).toContain('pageId=overview');
    const pageNonce = new URL(pageSrc).searchParams.get('nonce')!;

    const primaryFrameDesc = await vi.waitFor(() => {
      const found = uiPlugins.hostFrames.value.find((f) => f.pluginId === 'sample-notes');
      expect(found).toBeDefined();
      return found!;
    });

    const primaryIframe = await vi.waitFor(() => {
      const el = mountHost!.querySelector<HTMLIFrameElement>(
        'iframe[data-plugin-host-frame="sample-notes"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });

    const primaryChild = createFakeChildWindow(primaryIframe.contentWindow);
    primaryChild.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'sample-notes',
      nonce: primaryFrameDesc.handshakeNonce,
    });
    const primaryPort = adaptWorkerPort(primaryChild.received[0]!.port!);
    const primaryRoot = document.createElement('div');
    const primaryCtx = createKimiBridge(primaryPort, primaryChild.received[0]!.data, primaryRoot);

    const pageChild = createFakeChildWindow(pageIframe.contentWindow);
    pageChild.postToHost({
      type: 'kimi.plugin.page.ready',
      pluginId: 'sample-notes',
      pageId: 'overview',
      nonce: pageNonce,
    });
    expect(pageChild.received).toHaveLength(1);
    expect(pageChild.received[0]!.data['viewMode']).toBe('page');
    expect(pageChild.received[0]!.data['targetPageId']).toBe('overview');
    const pagePort = adaptWorkerPort(pageChild.received[0]!.port!);
    const pageRoot = document.createElement('div');
    const pageCtx = createKimiBridge(pagePort, pageChild.received[0]!.data, pageRoot);

    let pageMountCount = 0;
    let pageUnmountCount = 0;
    const panelMountParams: unknown[] = [];
    const panelUpdatedParams: unknown[] = [];
    let panelUnmountCount = 0;

    const activatePlugin = (ctx: Record<string, any>) => {
      ctx.ui.registerPage({
        id: 'overview',
        mount(el: HTMLElement) {
          pageMountCount += 1;
          el.textContent = 'Left Overview Mounted';
          return () => {
            pageUnmountCount += 1;
          };
        },
      });
      ctx.ui.registerPanel({
        id: 'inspector',
        keepAlive: true,
        mount(el: HTMLElement, params?: unknown) {
          panelMountParams.push(params);
          el.textContent = `Inspecting ${JSON.stringify(params)}`;
          return () => {
            panelUnmountCount += 1;
          };
        },
        onParams(params: unknown) {
          panelUpdatedParams.push(params);
        },
      });
    };

    activatePlugin(primaryCtx);
    activatePlugin(pageCtx);
    await pageCtx.__awaitPendingCardMounts();
    primaryPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });
    pagePort.postMessage({
      type: 'kimi.plugin.page.activated',
      pluginId: 'sample-notes',
      pageId: 'overview',
    });

    expect(pageMountCount).toBe(1);
    expect(pageRoot.querySelector('[data-kimi-slot="page:overview"]')?.textContent).toBe(
      'Left Overview Mounted',
    );

    const panelStorageEvents: Array<Record<string, unknown>> = [];
    const pageWorkspaceStorageEvents: Array<Record<string, unknown>> = [];
    primaryCtx.storage.onChange((ev: Record<string, unknown>) => {
      panelStorageEvents.push(ev);
    });
    pageCtx.storage.onChange('workspace', (ev: Record<string, unknown>) => {
      pageWorkspaceStorageEvents.push(ev);
    });

    await pageCtx.ui.openPanel('inspector', { docId: '42' });
    await nextTick();

    await vi.waitFor(() => expect(panelMountParams).toEqual([{ docId: '42' }]));
    expect(uiPlugins.activePluginPageKey.value).toBe('sample-notes:overview');
    expect(pageUnmountCount).toBe(0);
    expect(
      mountHost!.querySelector('iframe[data-plugin-page-frame="sample-notes:overview"]'),
    ).not.toBeNull();
    expect(
      mountHost!.querySelector('iframe[data-plugin-host-frame="sample-notes"]'),
    ).not.toBeNull();
    expect(primaryRoot.querySelector('[data-kimi-slot="panel:inspector"]')?.textContent).toContain(
      '"docId":"42"',
    );

    await pageCtx.ui.openPanel('inspector', { docId: '99' });
    await vi.waitFor(() => expect(panelUpdatedParams).toEqual([{ docId: '99' }]));
    expect(panelMountParams).toHaveLength(1);
    expect(panelUnmountCount).toBe(0);

    await pageCtx.storage.set('activeDoc', { docId: '99' });
    await pageCtx.storage.remove('activeDoc');
    await primaryCtx.storage.set('wsDraft', 'line-1', { scope: 'workspace' });
    await primaryCtx.storage.clear({ scope: 'workspace' });

    await vi.waitFor(() => {
      expect(panelStorageEvents).toEqual([
        { scope: 'global', key: 'activeDoc', value: { docId: '99' } },
        { scope: 'global', key: 'activeDoc' },
        { scope: 'workspace', key: 'wsDraft', value: 'line-1' },
        { scope: 'workspace' },
      ]);
      expect(pageWorkspaceStorageEvents).toEqual([
        { scope: 'workspace', key: 'wsDraft', value: 'line-1' },
        { scope: 'workspace' },
      ]);
    });

    await pageCtx.ui.closePanel('inspector');
    await vi.waitFor(() => expect(panelUnmountCount).toBe(1));
    expect(uiPlugins.activePluginPageKey.value).toBe('sample-notes:overview');
    expect(pageUnmountCount).toBe(0);
  });

  it('provides ctx.i18n with locale hot-switching and updates titles via handle.setTitle without unmounting DOM', async () => {
    stubSlotRects();
    const { createKimiBridge } = await loadBridge();
    const hostLocale = ref('en-US');
    const notesSummary = makeSummary('sample-notes', {
      displayName: 'Sample Notes',
      interfaceLocales: {
        'zh-CN': {
          pages: { overview: '笔记总览' },
          panels: { editor: '笔记编辑' },
          sessionCards: { status: '同步状态' },
          editor: { welcome: '欢迎，{name}！' },
        },
        'en-US': {
          pages: { overview: 'Notes Overview' },
          panels: { editor: 'Notes Editor' },
          sessionCards: { status: 'Sync Status' },
          editor: { welcome: 'Welcome, {name}!' },
        },
      },
      ui: {
        pages: [{ id: 'overview', title: 'Notes Overview' }],
        panels: [{ id: 'editor', title: 'Notes Editor', keepAlive: true }],
        sessionCards: [{ id: 'status', title: 'Sync Status' }],
      },
    });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [notesSummary];

    const panel = createTestPanelController();
    startUiPluginHost({
      enabled: () => true,
      theme: () => 'light',
      locale: () => hostLocale.value,
      delegates: {
        openPluginPanel: (entry) => {
          panel.openPluginPanel({
            pluginId: entry.pluginId,
            panelId: entry.id,
            title: entry.title,
            expandable: entry.expandable,
          });
        },
      },
    });

    const inst = bootstrapUiPlugin(notesSummary)!;
    const child = createFakeChildWindow();
    child.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'sample-notes',
      nonce: inst.handshakeNonce,
    });
    const port = adaptWorkerPort(child.received[0]!.port!);
    const root = document.createElement('div');
    const ctx = createKimiBridge(port, child.received[0]!.data, root);

    expect(ctx.i18n.locale).toBe('en-US');
    expect(ctx.i18n.t('editor.welcome', { name: 'Ada' })).toBe('Welcome, Ada!');
    expect(ctx.i18n.t('missing.label', { count: 3 }, 'Fallback {count}')).toBe('Fallback 3');
    expect(ctx.i18n.t('missing.raw')).toBe('missing.raw');

    const observedLocales: string[] = [];
    const offI18n = ctx.i18n.onChange((nextLocale: string) => {
      observedLocales.push(nextLocale);
    });

    let editorMountCount = 0;
    let editorUnmountCount = 0;
    const mountEditor = (el: HTMLElement) => {
      editorMountCount += 1;
      el.textContent = 'Editor Active';
      return () => {
        editorUnmountCount += 1;
      };
    };

    const pageHandle = ctx.ui.registerPage({
      id: 'overview',
      mount(el: HTMLElement) {
        el.textContent = 'Overview';
      },
    });
    const mapPageHandle = ctx.ui.registerPage({
      id: 'canvas',
      title: { zh: '画布视图', en: 'Canvas View' },
      mount(el: HTMLElement) {
        el.textContent = 'Canvas';
      },
    });
    const panelHandle = ctx.ui.registerPanel({
      id: 'editor',
      keepAlive: true,
      mount: mountEditor,
    });
    const cardHandle = ctx.ui.registerSessionCard({
      id: 'status',
    });

    port.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });

    const uiPlugins = useUiPlugins();
    await vi.waitFor(() => {
      expect(uiPlugins.pages.value.map((p) => [p.id, p.title])).toEqual([
        ['overview', 'Notes Overview'],
        ['canvas', 'Canvas View'],
      ]);
      expect(uiPlugins.panels.value[0]?.title).toBe('Notes Editor');
      expect(uiPlugins.sessionCards.value[0]?.title).toBe('Sync Status');
    });

    const panelTabsRef = ref<InstanceType<typeof PanelTabs> | null>(null);
    app = createApp(
      defineComponent({
        render: () =>
          h('div', [
            h(PanelTabs, {
              ref: panelTabsRef,
              panel,
              filePreview: {
                previewLoadStartedSeq: ref(0),
                previewLoadedSeq: ref(0),
                previewTarget: ref(null),
                openFilePreview: vi.fn(async () => {}),
                closeFilePreview: vi.fn(),
              } as never,
              onOpenMedia: vi.fn(),
              onOpenBtw: vi.fn(),
              onOpenTerm: vi.fn(),
              canOpenTerm: false,
              canOpenBrowser: false,
              browserOccluded: false,
              onQuoteAction: vi.fn(),
            }),
            h(PluginSandboxStage, {
              pageHostSlotEl: null,
              panelHostSlotEl: panelTabsRef.value?.pluginHostSlotEl ?? null,
              activeHostView: { pluginId: 'sample-notes', viewKind: 'panel', viewId: 'editor' },
            }),
          ]),
      }),
    );
    app.use(createPinia());
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.provide(panelApiKey, undefined);
    app.mount(mountHost!);
    await nextTick();

    await ctx.ui.openPanel('editor');
    await vi.waitFor(() => expect(editorMountCount).toBe(1));

    hostLocale.value = 'zh-TW';
    await nextTick();
    await vi.waitFor(() => expect(observedLocales).toEqual(['zh-TW']));
    expect(ctx.i18n.locale).toBe('zh-TW');
    expect(ctx.i18n.t('editor.welcome', { name: 'Ada' })).toBe('欢迎，Ada！');
    expect(uiPlugins.pages.value.map((p) => [p.id, p.title])).toEqual([
      ['overview', '笔记总览'],
      ['canvas', '画布视图'],
    ]);
    expect(uiPlugins.panels.value[0]?.title).toBe('笔记编辑');
    expect(uiPlugins.sessionCards.value[0]?.title).toBe('同步状态');
    expect(editorUnmountCount).toBe(0);

    await panelHandle.setTitle('编辑中 (未保存)');
    await pageHandle.setTitle('总览 (3)');
    await cardHandle.setTitle('同步完成');
    expect(uiPlugins.panels.value[0]?.title).toBe('编辑中 (未保存)');
    expect(uiPlugins.pages.value.find((p) => p.id === 'overview')?.title).toBe('总览 (3)');
    expect(uiPlugins.sessionCards.value[0]?.title).toBe('同步完成');
    expect(editorMountCount).toBe(1);
    expect(editorUnmountCount).toBe(0);

    ctx.ui.registerPanel({
      id: 'editor',
      title: '编辑中 (已保存)',
      keepAlive: true,
      mount: mountEditor,
    });
    await vi.waitFor(() => expect(uiPlugins.panels.value[0]?.title).toBe('编辑中 (已保存)'));
    expect(editorMountCount).toBe(1);
    expect(editorUnmountCount).toBe(0);

    offI18n();
    mapPageHandle.dispose();
  });

  it('completes handshake when ready arrives before iframeWindow ref binding, retries at 150ms, and enforces smart RPC timeouts', async () => {
    vi.useFakeTimers();
    const { createKimiBridge, setupHostBootstrap } = await loadBridge();

    const summary = makeSummary('diagram-preview', {
      ui: {
        pages: [{ id: 'board', title: 'Board' }],
        sessionCards: [{ id: 'metrics', title: 'Metrics' }],
      },
    });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [summary];
    startUiPluginHost({ enabled: () => true });
    registerUiPluginMetadata(summary);

    const bootedPromise = ensurePluginSandboxBooted('diagram-preview');
    const uiPlugins = useUiPlugins();
    const hostDescriptor = uiPlugins.hostFrames.value.find(
      (item) => item.pluginId === 'diagram-preview',
    )!;
    expect(hostDescriptor).toBeDefined();

    const earlyPrimaryWin = createFakeChildWindow();
    earlyPrimaryWin.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'diagram-preview',
      nonce: hostDescriptor.handshakeNonce,
    });
    expect(earlyPrimaryWin.received).toHaveLength(1);
    expect(earlyPrimaryWin.received[0]!.data['type']).toBe('kimi.plugin.init');
    const primaryPort = adaptWorkerPort(earlyPrimaryWin.received[0]!.port!);
    primaryPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'diagram-preview' });
    await vi.advanceTimersByTimeAsync(0);
    await expect(bootedPromise).resolves.toBe(true);

    const cardSrc = ensurePluginSessionCardFrame('diagram-preview:metrics')!;
    const cardNonce = new URL(cardSrc).searchParams.get('nonce')!;
    const earlyCardWin = createFakeChildWindow();
    earlyCardWin.postToHost({
      type: 'kimi.plugin.card.ready',
      pluginId: 'diagram-preview',
      cardId: 'metrics',
      nonce: cardNonce,
    });
    expect(earlyCardWin.received).toHaveLength(1);
    expect(earlyCardWin.received[0]!.data['targetCardId']).toBe('metrics');

    const postedToParent: Array<Record<string, unknown>> = [];
    const childListeners = new Map<string, Array<(ev: any) => void>>();
    const parentWin = {
      postMessage(payload: Record<string, unknown>) {
        postedToParent.push(payload);
      },
    };
    const fakeBootDoc = {
      documentElement: { setAttribute: vi.fn() },
      getElementById(id: string) {
        if (id === 'kimi-plugin-root') {
          return {
            getAttribute(attr: string) {
              if (attr === 'data-plugin-id') return 'diagram-preview';
              return '';
            },
          };
        }
        if (id === 'kimi-plugin-entry-b64') {
          return {
            textContent: Buffer.from('export function activate() {}', 'utf8').toString('base64'),
            getAttribute(attr: string) {
              return attr === 'data-mime' ? 'text/javascript' : null;
            },
          };
        }
        return null;
      },
    };
    const fakeBootWin = {
      parent: parentWin,
      location: {
        href: 'http://127.0.0.1:54321/_runtime/host.html?pluginId=diagram-preview&nonce=boot-nonce-1',
        search: '?pluginId=diagram-preview&nonce=boot-nonce-1',
      },
      addEventListener(type: string, fn: (ev: any) => void) {
        const list = childListeners.get(type) ?? [];
        list.push(fn);
        childListeners.set(type, list);
      },
    };

    setupHostBootstrap(fakeBootWin, fakeBootDoc);
    expect(postedToParent).toEqual([
      { type: 'kimi.plugin.ready', pluginId: 'diagram-preview', nonce: 'boot-nonce-1' },
    ]);

    await vi.advanceTimersByTimeAsync(150);
    expect(postedToParent).toHaveLength(2);
    expect(postedToParent[1]).toEqual({
      type: 'kimi.plugin.ready',
      pluginId: 'diagram-preview',
      nonce: 'boot-nonce-1',
      retry: true,
    });

    const bootChannel = createMicrotaskChannel();
    openWorkerPorts.push(bootChannel.port1, bootChannel.port2);
    for (const listener of childListeners.get('message') ?? []) {
      listener({
        source: parentWin,
        data: { type: 'kimi.plugin.init', pluginId: 'diagram-preview' },
        ports: [adaptWorkerPort(bootChannel.port2)],
      });
    }
    await vi.advanceTimersByTimeAsync(600);
    expect(postedToParent).toHaveLength(2);

    const silentChannel = createMicrotaskChannel();
    openWorkerPorts.push(silentChannel.port1, silentChannel.port2);
    const pendingRequests: Array<{ id: string; method: string }> = [];
    silentChannel.port1.on('message', (raw) => {
      const msg = raw as Record<string, unknown>;
      if (msg['type'] === 'rpc.request') {
        pendingRequests.push({ id: String(msg['id']), method: String(msg['method']) });
      }
    });
    silentChannel.port1.start();

    const timeoutCtx = createKimiBridge(adaptWorkerPort(silentChannel.port2), {
      pluginId: 'diagram-preview',
    });

    let storageOutcome: unknown = 'pending';
    void timeoutCtx.storage.get('draft').catch((err: unknown) => {
      storageOutcome = err;
    });
    let pickFileOutcome: unknown = 'pending';
    void timeoutCtx.ui
      .pickFile({ accept: '.svg' })
      .then((res: unknown) => {
        pickFileOutcome = res;
      })
      .catch((err: unknown) => {
        pickFileOutcome = err;
      });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(storageOutcome).toBe('pending');
    expect(pickFileOutcome).toBe('pending');

    await vi.advanceTimersByTimeAsync(1);
    expect(storageOutcome).toBeInstanceOf(Error);
    expect((storageOutcome as Error & { code?: string }).code).toBe('RPC_TIMEOUT');
    expect(pickFileOutcome).toBe('pending');

    await vi.advanceTimersByTimeAsync(45_000);
    expect(pickFileOutcome).toBe('pending');

    const pickReq = pendingRequests.find((r) => r.method === 'ui.pickFile')!;
    silentChannel.port1.postMessage({
      type: 'rpc.response',
      id: pickReq.id,
      ok: true,
      result: {
        name: 'diagram.svg',
        size: 5,
        type: 'image/svg+xml',
        text: '<svg>',
        bytesBase64: Buffer.from('<svg>', 'utf8').toString('base64'),
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(pickFileOutcome).toMatchObject({ name: 'diagram.svg', text: '<svg>' });

    let disposedOutcome: unknown = 'pending';
    void timeoutCtx.mcp.callTool('renderer', 'exportSvg', {}).catch((err: unknown) => {
      disposedOutcome = err;
    });
    silentChannel.port1.postMessage({
      type: 'callback.invoke',
      id: 'cb-dispose-1',
      kind: 'sandbox.dispose',
      targetId: 'diagram-preview',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(disposedOutcome).toBeInstanceOf(Error);
    expect((disposedOutcome as Error & { code?: string }).code).toBe('SANDBOX_DISPOSED');
  });

  it('preserves pure { summary } from tools.register present(args) with title/name fallback and forwards titleTemplate to server', async () => {
    const { createKimiBridge } = await loadBridge();
    const summary = makeSummary('sample-notes');
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [summary];
    startUiPluginHost({ enabled: () => true });

    const inst = bootstrapUiPlugin(summary)!;
    const child = createFakeChildWindow();
    child.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'sample-notes',
      nonce: inst.handshakeNonce,
    });
    const port = adaptWorkerPort(child.received[0]!.port!);
    const ctx = createKimiBridge(port, child.received[0]!.data);
    port.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });

    ctx.tools.register({
      name: 'compile_note',
      description: 'Compile a note file',
      title: 'Compile Note',
      titleTemplate: 'Compile {{path}}',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
      present: () => ({ summary: 'ok' }),
      execute: () => 'compiled',
    });

    ctx.tools.register({
      name: 'lint_note',
      description: 'Lint a note file',
      parameters: { type: 'object', properties: {} },
      present: () => ({ summary: '0 warnings' }),
      execute: () => 'clean',
    });

    await vi.waitFor(() =>
      expect(fakeEventConn.registerPluginTool).toHaveBeenCalledTimes(2),
    );
    expect(fakeEventConn.registerPluginTool).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        pluginId: 'sample-notes',
        name: 'compile_note',
        title: 'Compile Note',
        titleTemplate: 'Compile {{path}}',
        hasPresent: true,
        hasTitle: false,
      }),
    );

    expect(
      resolvePluginToolPresentation('compile_note', '{"path":"docs/intro.md"}', 'call-a'),
    ).toBeNull();
    await vi.waitFor(() => {
      expect(
        resolvePluginToolPresentation('compile_note', '{"path":"docs/intro.md"}', 'call-a'),
      ).toEqual({
        label: 'Compile docs/intro.md',
        summary: 'ok',
      });
    });

    expect(resolvePluginToolPresentation('lint_note', '{}', 'call-b')).toBeNull();
    await vi.waitFor(() => {
      expect(resolvePluginToolPresentation('lint_note', '{}', 'call-b')).toEqual({
        label: 'lint_note',
        summary: '0 warnings',
      });
    });
    expect(wsHandlers).not.toBeNull();
  });

  it('ref-counts session WS subscriptions per port binding across page and panel bridges and cleans up on page teardown', async () => {
    const { createKimiBridge } = await loadBridge();
    const summary = makeSummary('sample-notes', {
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'home', title: 'Home' }],
      },
    });
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [summary];
    startUiPluginHost({ enabled: () => true });

    const inst = bootstrapUiPlugin(summary)!;
    const primaryWin = createFakeChildWindow();
    primaryWin.postToHost({
      type: 'kimi.plugin.ready',
      pluginId: 'sample-notes',
      nonce: inst.handshakeNonce,
    });
    const primaryPort = adaptWorkerPort(primaryWin.received[0]!.port!);
    const ctxPrimary = createKimiBridge(primaryPort, primaryWin.received[0]!.data);
    primaryPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });

    const pageSrc = ensurePluginPageFrame('sample-notes:home')!;
    const pageNonce = new URL(pageSrc).searchParams.get('nonce')!;
    const pageWin = createFakeChildWindow();
    pageWin.postToHost({
      type: 'kimi.plugin.page.ready',
      pluginId: 'sample-notes',
      pageId: 'home',
      nonce: pageNonce,
    });
    const pagePort = adaptWorkerPort(pageWin.received[0]!.port!);
    const ctxPage = createKimiBridge(pagePort, pageWin.received[0]!.data);

    const primaryEvents: string[] = [];
    const pageEvents: string[] = [];
    const unsubPrimary = ctxPrimary.session.onEvent('sess-bg-1', (ev: { type: string }) => {
      primaryEvents.push(ev.type);
    });
    const unsubPage = ctxPage.session.onEvent('sess-bg-1', (ev: { type: string }) => {
      pageEvents.push(ev.type);
    });
    const unsubPageOnly = ctxPage.session.onEvent('sess-page-only', () => {});
    expect(typeof unsubPageOnly).toBe('function');

    await vi.waitFor(() => {
      expect(fakeEventConn.subscribeConversation).toHaveBeenCalledWith('sess-bg-1', 'main');
      expect(fakeEventConn.subscribeConversation).toHaveBeenCalledWith('sess-page-only', 'main');
    });
    expect(
      vi.mocked(fakeEventConn.subscribeConversation).mock.calls.filter(([sid]) => sid === 'sess-bg-1'),
    ).toHaveLength(1);

    emitPluginSessionEvent({ type: 'turn.start', sessionId: 'sess-bg-1' });
    await vi.waitFor(() => {
      expect(primaryEvents).toEqual(['turn.start']);
      expect(pageEvents).toEqual(['turn.start']);
    });

    unsubPage();
    await nextTick();
    expect(fakeEventConn.unsubscribeConversation).not.toHaveBeenCalledWith('sess-bg-1', ['main']);

    emitPluginSessionEvent({ type: 'turn.end', sessionId: 'sess-bg-1' });
    await vi.waitFor(() => expect(primaryEvents).toEqual(['turn.start', 'turn.end']));
    expect(pageEvents).toEqual(['turn.start']);

    teardownPluginPageFrame('sample-notes:home');
    expect(fakeEventConn.unsubscribeConversation).toHaveBeenCalledWith('sess-page-only', ['main']);
    expect(fakeEventConn.unsubscribeConversation).not.toHaveBeenCalledWith('sess-bg-1', ['main']);

    unsubPrimary();
    await vi.waitFor(() => {
      expect(fakeEventConn.unsubscribeConversation).toHaveBeenCalledWith('sess-bg-1', ['main']);
    });
  });

  it('uses >=130s default timeout for worktree operations and aborts underlying requests on RPC timeout cancellation', async () => {
    vi.useFakeTimers();
    try {
      const { createKimiBridge } = await loadBridge();
      let resolveSlowInspect: ((val: WorktreeInspection) => void) | null = null;
      let inspectAborted = false;
      const removeWorktreeSpy = vi.fn(async () => ({ removed: true as const, branchDeleted: false }));

      initClientApi(
        createFakeKimiWebApi({
          getPluginAssetUrl: (token, rel) => `http://127.0.0.1:54321/api/v1/plugin-assets/${token}/${rel}`,
          listPluginsState: async () => ({
            plugins: [...usePlugins().state.installed],
            uiPluginsEnabled: true,
            hostVersion: '1.8.0',
          }),
          getSession: async (sid) => ({
            id: sid,
            title: 'WT Session',
            cwd: '/wt/slow',
            busy: false,
            mainTurnActive: false,
            model: 'kimi-k2',
            worktree: { path: '/wt/slow', branch: 'feat/wt' },
            usage: { contextTokens: 0, contextLimit: 128000 },
          } as never),
          inspectWorktrees: (paths) => {
            const sig = (paths as unknown as { signal?: AbortSignal }).signal;
            sig?.addEventListener('abort', () => {
              inspectAborted = true;
            });
            return new Promise((resolve) => {
              resolveSlowInspect = resolve;
            });
          },
          pluginWorktreeCheckMerged: async () => ({ merged: true, dirty: false }),
          removeWorktree: removeWorktreeSpy,
        }),
      );

      const summary = makeSummary('sample-notes');
      usePlugins().state.uiPluginsEnabled = true;
      usePlugins().state.installed = [summary];
      startUiPluginHost({ enabled: () => true });

      const inst = bootstrapUiPlugin(summary)!;
      const child = createFakeChildWindow();
      child.postToHost({
        type: 'kimi.plugin.ready',
        pluginId: 'sample-notes',
        nonce: inst.handshakeNonce,
      });
      const port = adaptWorkerPort(child.received[0]!.port!);
      const ctx = createKimiBridge(port, child.received[0]!.data);
      port.postMessage({ type: 'kimi.plugin.activated', pluginId: 'sample-notes' });

      const slowRemove = ctx.workspace.removeWorktree({ sessionId: 'sess-wt-1' });
      await vi.advanceTimersByTimeAsync(25_000);
      expect(inspectAborted).toBe(false);
      resolveSlowInspect!({ items: [{ path: '/wt/slow', uncommittedFiles: 0, unpushedCommits: 0, sessions: [] }], errors: {} });
      await expect(slowRemove).resolves.toEqual({ removed: true });
      expect(removeWorktreeSpy).toHaveBeenCalledTimes(1);

      removeWorktreeSpy.mockClear();
      inspectAborted = false;
      resolveSlowInspect = null;

      const timedOutRemove = ctx.workspace.removeWorktree({ sessionId: 'sess-wt-2', timeoutMs: 80 });
      const caught = timedOutRemove.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(100);
      const timeoutErr = await caught;
      expect(timeoutErr).toMatchObject({ code: 'RPC_TIMEOUT' });
      expect(inspectAborted).toBe(true);

      resolveSlowInspect!({ items: [{ path: '/wt/slow', uncommittedFiles: 0, unpushedCommits: 0, sessions: [] }], errors: {} });
      await vi.advanceTimersByTimeAsync(10);
      expect(removeWorktreeSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
