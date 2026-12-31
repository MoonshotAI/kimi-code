import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads';
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
  KimiEventConnection,
  KimiWebApi,
  PluginWsBridgeHandlers,
} from '../../../src/renderer/core/api';
import {
  registerLiveComposerEditor,
  type ComposerEditorApi,
} from '../../../src/renderer/editor/runtime';
import { composerSessionScope } from '../../../src/renderer/core/lib';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { getRequestedPluginDetailsFocus } from '../../../src/renderer/client/composables/plugins/pluginDetailsFocus';
import { buildPluginTabPresentation } from '../../../src/renderer/client/composables/usePanelTabs';
import {
  __resetPluginsForTests,
  beginForegroundPluginInstallFlow,
  usePlugins,
} from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  appendReferencedPluginItems,
  attachUiPluginPort,
  bootstrapUiPlugin,
  buildPluginIframeSandbox,
  configureUiPluginHostDelegates,
  dispatchPluginDeepLink,
  ensurePluginSessionCardFrame,
  getPluginBrowserAudioConsent,
  openPluginPage,
  registerHostIframeWindow,
  registerSessionCardIframeWindow,
  registerUiPluginMetadata,
  reloadPluginSandbox,
  reloadUiPlugin,
  requestPluginPermissionApproval,
  resolvePluginContributionIcon,
  resolvePluginToolPresentation,
  resolvePluginViewUrl,
  resolvePromptPluginReferences,
  runPluginSlashCommand,
  searchPluginMentionSource,
  setActivePluginHostTarget,
  setPluginBrowserAudioConsent,
  setSessionInfoPanelOpen,
  startUiPluginHost,
  syncUiPluginFromDevToolOutput,
  teardownPluginSessionCardFrame,
  teardownUiPlugin,
  touchKeepAlivePluginPanel,
  triggerPluginSessionCardAction,
  triggerPluginSessionCardToggle,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { connectionStore, setEventConn } from '../../../src/renderer/client/stores/connection';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { sessionInfoStore } from '../../../src/renderer/client/stores/sessionInfo';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

interface LoadedBridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, any>;
  createPluginFetch: (
    ctx: Record<string, any>,
    origFetch?: ((input: unknown, init?: Record<string, unknown>) => Promise<Response>) | null,
  ) => (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
  connectKimiHost?: unknown;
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

const ALL_PERMISSIONS: AppPluginUiPermissions = {
  network: ['https://api.example.com'],
  sandbox: ['clipboardRead', 'clipboardWrite', 'downloads', 'openExternal'],
  scopes: [
    'session:read',
    'session:write',
    'workspace:read',
    'workspace:sessions',
    'workspace:all',
    'tools:register',
    'hooks:register',
    'commands:register',
    'mentions:register',
  ],
};

describe('UI Plugin Sandbox Host + PLUGIN_BRIDGE_JS MessageChannel integration', () => {
  const kvStore = new Map<string, unknown>();
  const fsStore = new Map<string, { content: string; encoding: 'utf8' | 'base64' }>();
  let settingsValues: Record<string, unknown> = { endpoint: 'https://api.example.com' };
  let bridgeHandlers: PluginWsBridgeHandlers | null = null;
  let fakeWsConn: KimiEventConnection & {
    registerPluginTool: ReturnType<typeof vi.fn>;
    unregisterPluginTool: ReturnType<typeof vi.fn>;
    sendPluginToolResult: ReturnType<typeof vi.fn>;
    registerPluginHook: ReturnType<typeof vi.fn>;
    unregisterPluginHook: ReturnType<typeof vi.fn>;
    sendPluginHookResult: ReturnType<typeof vi.fn>;
  };
  let pluginWorktreeCheckMergedSpy: ReturnType<typeof vi.fn>;
  let inspectWorktreesSpy: ReturnType<typeof vi.fn>;
  let removeWorktreeSpy: ReturnType<typeof vi.fn>;
  let reportPluginDiagnosticSpy: ReturnType<typeof vi.fn>;
  let pluginNetFetchSpy: ReturnType<typeof vi.fn<KimiWebApi['pluginNetFetch']>>;
  let createSessionSpy: ReturnType<typeof vi.fn>;
  let submitPromptSpy: ReturnType<typeof vi.fn>;
  let getSessionSpy: ReturnType<typeof vi.fn>;
  let getGitStatusSpy: ReturnType<typeof vi.fn>;
  let installedPluginSummary: AppPluginSummary;
  let baseGovernance: AppPluginUiGovernance;

  beforeEach(() => {
    kvStore.clear();
    fsStore.clear();
    settingsValues = { endpoint: 'https://api.example.com' };
    bridgeHandlers = null;
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    agentStatesStore().resetAgentStates();

    pluginWorktreeCheckMergedSpy = vi.fn(async () => ({ merged: true, dirty: false }));
    inspectWorktreesSpy = vi.fn(async (paths: string[]) => ({
      items: paths.map((p) => ({ path: p, uncommittedFiles: 0, unpushedCommits: 0 })),
    }));
    removeWorktreeSpy = vi.fn(async () => ({ removed: true }));
    reportPluginDiagnosticSpy = vi.fn(async () => ({ ok: true as const }));
    pluginNetFetchSpy = vi.fn(
      async (
        _pluginId: string,
        input: { url: string; method?: string; headers?: Record<string, string>; body?: string },
      ) => {
        if (input.url.endsWith('/no-content')) {
          return {
            status: 204,
            statusText: 'No Content',
            headers: {},
            bodyText: '',
          };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json', 'x-proxied': '1' },
          bodyText: JSON.stringify({
            proxiedUrl: input.url,
            method: input.method ?? 'GET',
            headers: input.headers ?? {},
            body: input.body ?? null,
          }),
        };
      },
    );
    createSessionSpy = vi.fn(
      async (input: {
        workspaceId?: string;
        cwd?: string;
        title?: string;
        hidden?: boolean;
        tools?: 'none' | 'default';
        agentProfileId?: string;
      }) => ({
        id: input.hidden ? 'sess-hidden-auto' : 'sess-created-auto',
        title: input.title ?? 'New Session',
        cwd: input.cwd ?? '/work/project-alpha',
        workspaceId: input.workspaceId ?? 'ws-1',
        busy: false,
        archived: false,
        createdAt: '2026-12-17T01:00:00.000Z',
        updatedAt: '2026-12-17T01:00:00.000Z',
        model: 'model-a',
        messageCount: 0,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalCostUsd: 0,
          contextTokens: 0,
          contextLimit: 128000,
          turnCount: 0,
        },
      }),
    );
    submitPromptSpy = vi.fn(async () => ({
      status: 'queued',
      acceptedAs: 'queued',
    }));
    getSessionSpy = vi.fn(async (sid: string) => {
      const found = sessionsStore().sessions.find((s) => s.id === sid);
      if (found) return found as never;
      throw new Error(`Session not found: ${sid}`);
    });
    getGitStatusSpy = vi.fn(async () => ({
      branch: 'feat/from-git-rpc',
      ahead: 0,
      behind: 0,
      files: [],
    }));

    baseGovernance = {
      pluginId: 'acme-board',
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      declaredPermissions: ALL_PERMISSIONS,
      grantedPermissions: ALL_PERMISSIONS,
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: ALL_PERMISSIONS,
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [
        { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://api.example.com' },
      ],
      settings: settingsValues,
      secretSetKeys: [],
      dataDirBytes: 0,
    };

    const lazyUiPerms: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      sandbox: ['clipboardRead', 'clipboardWrite', 'downloads', 'openExternal'],
      scopes: ['session:read', 'workspace:read'],
    };

    const installedPlugin: AppPluginSummary = {
      id: 'acme-board',
      displayName: 'Acme Board',
      version: '1.2.0',
      enabled: true,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 1,
      enabledMcpServerCount: 1,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-17T00:00:00.000Z',
      originalSource: '/tmp/acme-board',
      staticAgents: [{ name: 'reviewer', description: 'Static agents/reviewer.md profile' }],
      trustLevel: 'sandbox',
      engineCompatible: true,
      hostVersion: '1.5.0',
      assetToken: 'asset-tok-acme',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        permissions: lazyUiPerms,
        pages: [{ id: 'overview', title: 'Overview', icon: 'plugin' }],
        panels: [
          { id: 'p1', title: 'P1', keepAlive: true },
          { id: 'p2', title: 'P2', keepAlive: true },
          { id: 'p3', title: 'P3', keepAlive: true },
          { id: 'p4', title: 'P4', keepAlive: true },
        ],
        sessionCards: [{ id: 'sprint', title: 'Sprint', order: 1, collapsed: false }],
      },
      uiGovernance: {
        ...baseGovernance,
        declaredPermissions: lazyUiPerms,
        grantedPermissions: lazyUiPerms,
        effectivePermissions: lazyUiPerms,
      },
    };
    installedPluginSummary = installedPlugin;

    const fakeApi = createFakeKimiWebApi({
      listPluginsState: vi.fn(async () => ({
        plugins: [installedPlugin],
        uiPluginsEnabled: true,
        hostVersion: '1.5.0',
      })),
      listPluginKvKeys: vi.fn(async (_id: string, opts?: { workspaceId?: string }) => {
        const prefix = opts?.workspaceId ? `${opts.workspaceId}:` : 'global:';
        return {
          namespace: prefix,
          keys: [...kvStore.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length)),
        };
      }),
      getPluginKvValue: vi.fn(async (_id: string, key: string, opts?: { workspaceId?: string }) => {
        const fullKey = `${opts?.workspaceId ?? 'global'}:${key}`;
        return {
          key,
          value: kvStore.has(fullKey) ? kvStore.get(fullKey) : null,
        };
      }),
      setPluginKvValue: vi.fn(
        async (_id: string, key: string, val: unknown, opts?: { workspaceId?: string }) => {
          kvStore.set(`${opts?.workspaceId ?? 'global'}:${key}`, val);
          return { ok: true as const };
        },
      ),
      deletePluginKvValue: vi.fn(
        async (_id: string, key: string, opts?: { workspaceId?: string }) => {
          kvStore.delete(`${opts?.workspaceId ?? 'global'}:${key}`);
          return { ok: true as const };
        },
      ),
      pluginFsWrite: vi.fn(
        async (
          _id: string,
          input: { path: string; content: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
        ) => {
          const fullKey = `${input.workspaceId ?? 'global'}:${input.path}`;
          fsStore.set(fullKey, { content: input.content, encoding: input.encoding ?? 'utf8' });
          return { ok: true as const, dataDirBytes: 128 };
        },
      ),
      pluginFsRead: vi.fn(
        async (
          _id: string,
          input: { path: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
        ) => {
          const fullKey = `${input.workspaceId ?? 'global'}:${input.path}`;
          const item = fsStore.get(fullKey);
          if (!item) throw new Error('File not found');
          return item;
        },
      ),
      pluginFsList: vi.fn(async (_id: string, input?: { path?: string; workspaceId?: string }) => {
        const prefix = `${input?.workspaceId ?? 'global'}:`;
        return {
          entries: [...fsStore.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => ({
              name: k.slice(prefix.length),
              path: k.slice(prefix.length),
              isDirectory: false,
              size: 16,
              updatedAt: '2026-12-17T00:00:00.000Z',
            })),
        };
      }),
      pluginFsDelete: vi.fn(
        async (_id: string, input: { path: string; workspaceId?: string }) => {
          fsStore.delete(`${input.workspaceId ?? 'global'}:${input.path}`);
          return { ok: true as const, dataDirBytes: 0 };
        },
      ),
      pluginWorktreeCheckMerged: pluginWorktreeCheckMergedSpy as never,
      inspectWorktrees: inspectWorktreesSpy as never,
      removeWorktree: removeWorktreeSpy as never,
      reportPluginDiagnostic: reportPluginDiagnosticSpy as never,
      resolvePluginSettings: vi.fn(async () => ({
        pluginId: 'acme-board',
        settings: { ...settingsValues },
      })),
      updatePluginSettings: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
        settingsValues = { ...settingsValues, ...patch };
        return { ...baseGovernance, settings: { ...settingsValues } };
      }),
      callPluginMcpTool: vi.fn(async (_id: string, server: string, tool: string, args) => ({
        content: [{ type: 'text', text: `${server}.${tool}:${JSON.stringify(args)}` }],
        isError: false,
      })),
      pluginNetFetch: pluginNetFetchSpy as never,
      createSession: createSessionSpy as never,
      listSessions: vi.fn(async () => ({ items: [] })) as never,
      submitPrompt: submitPromptSpy as never,
      getSession: getSessionSpy as never,
      getGitStatus: getGitStatusSpy as never,
    });

    initClientApi(fakeApi);
    setKimiClientDeps({ t: (key) => key });

    fakeWsConn = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      setDebugContext: vi.fn(),
      watchTaskOutput: vi.fn(),
      unwatchTaskOutput: vi.fn(),
      stopTask: vi.fn(),
      backgroundTask: vi.fn(),
      setPluginBridgeHandlers: vi.fn((handlers: PluginWsBridgeHandlers | null) => {
        bridgeHandlers = handlers;
      }),
      registerPluginTool: vi.fn(async () => ({ code: 0 })),
      unregisterPluginTool: vi.fn(async () => ({ code: 0 })),
      sendPluginToolResult: vi.fn(),
      registerPluginHook: vi.fn(async () => ({ code: 0 })),
      unregisterPluginHook: vi.fn(async () => ({ code: 0 })),
      sendPluginHookResult: vi.fn(),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    setEventConn(fakeWsConn);
    connectionStore().markConnected();

    workspacesStore().workspaces = [
      {
        id: 'ws-1',
        name: 'Project Alpha',
        root: '/work/project-alpha',
        kind: 'managed',
        additionalDirs: [],
        sessionCount: 1,
      },
    ];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    sessionsStore().sessions = [
      {
        id: 'sess-1',
        title: 'Build feature',
        cwd: '/work/project-alpha',
        workspaceId: 'ws-1',
        busy: false,
        mainTurnActive: false,
        updatedAt: '2026-12-17T00:00:00.000Z',
        createdAt: '2026-12-17T00:00:00.000Z',
        archived: false,
      },
    ];
    sessionsStore().activeSessionId = 'sess-1';
    filesStore().clearSessionGitStatus('sess-1');
    filesStore().clearSessionGitStatus('sess-wt');
    sessionInfoStore().$resetSession('sess-1');
    sessionInfoStore().$resetSession('sess-wt');
    sessionShellStore().mainView = 'chat';

    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [installedPlugin];
    usePlugins().state.hostVersion = '1.5.0';
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    setEventConn(null);
  });

  async function bootConnectedBridge(
    effectivePermissions = ALL_PERMISSIONS,
    pluginId = 'acme-board',
    displayName = 'Acme Board',
  ) {
    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const hostSidePort = adaptNodePortForBrowserBridge(channel.port1);
    const pluginSidePort = adaptNodePortForBrowserBridge(channel.port2);

    const rootContainer = {
      innerHTML: '',
      replaceChildren: vi.fn(() => {
        rootContainer.innerHTML = '';
      }),
    };

    const openedPanels: Array<{ pluginId: string; id: string; expandable: boolean }> = [];
    const draftedTexts: Array<{ text: string; mode: 'replace' | 'append' }> = [];
    startUiPluginHost({
      theme: () => 'dark',
      locale: () => 'zh',
      uriScheme: 'kimi-code-canary',
      delegates: {
        openPluginPanel: (entry) => {
          openedPanels.push({
            pluginId: entry.pluginId,
            id: entry.id,
            expandable: entry.expandable,
          });
        },
        fillDraft: (input) => {
          draftedTexts.push(input);
        },
      },
    });

    attachUiPluginPort(
      {
        pluginId,
        displayName,
        version: '1.2.0',
        declaredPermissions: ALL_PERMISSIONS,
        effectivePermissions,
      },
      hostSidePort,
    );

    const ctx = createKimiBridge(
      pluginSidePort,
      {
        pluginId,
        version: '1.2.0',
        hostVersion: '1.5.0',
        theme: 'dark',
        locale: 'zh',
        hostKind: 'desktop',
        uriScheme: 'kimi-code-canary',
      },
      rootContainer,
    );

    return {
      ctx,
      channel,
      rootContainer,
      openedPanels,
      draftedTexts,
    };
  }

  it('projects flat UI slots and static agents/*.md lazily without mounting iframes on startup, and enforces LRU=3 for hidden keepAlive panels', async () => {
    const mod = await loadPluginBridgeModule();
    expect(mod.connectKimiHost).toBeUndefined();

    const uiPlugins = useUiPlugins();
    registerUiPluginMetadata(installedPluginSummary);

    expect(uiPlugins.hostFrames.value).toHaveLength(0);
    expect(uiPlugins.pages.value.map((p) => p.key)).toEqual(['acme-board:overview']);
    expect(uiPlugins.panels.value.map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4']);

    touchKeepAlivePluginPanel('acme-board:p1', false);
    touchKeepAlivePluginPanel('acme-board:p2', false);
    touchKeepAlivePluginPanel('acme-board:p3', false);
    expect(uiPlugins.keptAlivePanelKeys.value).toEqual([
      'acme-board:p1',
      'acme-board:p2',
      'acme-board:p3',
    ]);

    const evicted = touchKeepAlivePluginPanel('acme-board:p4', false);
    expect(evicted).toBe('acme-board:p1');
    expect(uiPlugins.keptAlivePanelKeys.value).toEqual([
      'acme-board:p2',
      'acme-board:p3',
      'acme-board:p4',
    ]);

    expect(uiPlugins.hostFrames.value).toHaveLength(0);
    setSessionInfoPanelOpen(true);
    expect(uiPlugins.hostFrames.value).toHaveLength(1);
    expect(uiPlugins.hostFrames.value[0]?.src).toContain('/api/v1/plugin-assets/asset-tok-acme/_runtime/host.html');
    expect(uiPlugins.hostFrames.value[0]?.sandbox).toBe('allow-scripts allow-downloads');
    expect(uiPlugins.hostFrames.value[0]?.sandbox).not.toContain('allow-same-origin');
    expect(uiPlugins.hostFrames.value[0]?.sandbox).not.toContain('allow-popups');
  });

  it('enforces P0 sandbox isolation: blocks allow-same-origin on local views, rejects bad relative paths, and requires nonce+source on ready', () => {
    expect(buildPluginIframeSandbox(ALL_PERMISSIONS, 'host')).toBe('allow-scripts allow-downloads');
    expect(buildPluginIframeSandbox(ALL_PERMISSIONS, 'remoteUrl')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-downloads',
    );

    const localResolved = resolvePluginViewUrl({
      pluginId: 'acme-board',
      effectivePermissions: ALL_PERMISSIONS,
      rawUrl: './views/index.html',
      assetToken: 'asset-tok-acme',
    });
    expect(localResolved.isLocalAsset).toBe(true);
    expect(localResolved.resolvedUrl).toContain('/asset-tok-acme/acme-board/views/index.html');

    for (const badUrl of [
      './../secret.html',
      'views/../index.html',
      '././index.html',
      'views\\index.html',
      './views/index.html?x=1',
      './views/index.html#hash',
      './.hidden/index.html',
      './mcp/server.js',
      '/abs/index.html',
      'views/index\u0000.html',
    ]) {
      expect(() =>
        resolvePluginViewUrl({
          pluginId: 'acme-board',
          effectivePermissions: ALL_PERMISSIONS,
          rawUrl: badUrl,
          assetToken: 'asset-tok-acme',
        }),
      ).toThrow();
    }

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevMessageChannel = (globalThis as { MessageChannel?: unknown }).MessageChannel;
    const windowListeners = new Set<(ev: unknown) => void>();
    const initMessages: unknown[] = [];

    const registeredHostWin = {
      postMessage(data: unknown) {
        initMessages.push(data);
      },
    };
    const unregisteredWin = {
      postMessage(data: unknown) {
        initMessages.push(data);
      },
    };

    const fakeWindow = {
      location: { pathname: '/', search: '', origin: 'http://127.0.0.1:54925' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.delete(fn);
      },
    };

    class AdaptedChannel {
      port1: PluginMessagePortLike;
      port2: WorkerMessagePort;
      raw: MessageChannel;
      constructor() {
        this.raw = new MessageChannel();
        this.port1 = adaptNodePortForBrowserBridge(this.raw.port1);
        this.port2 = this.raw.port2;
      }
    }

    (globalThis as { window?: unknown }).window = fakeWindow;
    (globalThis as { MessageChannel?: unknown }).MessageChannel = AdaptedChannel;
    __resetUiPluginHostForTests();

    try {
      startUiPluginHost();
      const inst = bootstrapUiPlugin(installedPluginSummary)!;
      registerHostIframeWindow('acme-board', registeredHostWin as unknown as Window);

      for (const listener of windowListeners) {
        listener({
          data: { type: 'kimi.plugin.ready', pluginId: 'acme-board', nonce: inst.handshakeNonce },
          source: unregisteredWin,
        });
      }
      expect(initMessages).toHaveLength(0);

      for (const listener of windowListeners) {
        listener({
          data: { type: 'kimi.plugin.ready', pluginId: 'acme-board', nonce: 'wrong-nonce' },
          source: registeredHostWin,
        });
      }
      expect(initMessages).toHaveLength(0);

      for (const listener of windowListeners) {
        listener({
          data: { type: 'kimi.plugin.ready', pluginId: 'acme-board', nonce: inst.handshakeNonce },
          source: registeredHostWin,
        });
      }
      expect(initMessages).toHaveLength(1);
      expect((initMessages[0] as Record<string, unknown>)['entryUrl']).toBeUndefined();

      for (const listener of windowListeners) {
        listener({
          data: { type: 'kimi.plugin.ready', pluginId: 'acme-board', nonce: inst.handshakeNonce },
          source: registeredHostWin,
        });
      }
      expect(initMessages).toHaveLength(1);
    } finally {
      __resetUiPluginHostForTests();
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { MessageChannel?: unknown }).MessageChannel = prevMessageChannel;
    }
  });

  it('roundtrips activate(ctx) UI views, ctx.ui.pickFile, 2-object ctx.storage/ctx.fs with scope option, settings.set(patch), read-only permissions.contains, and MCP call', async () => {
    const { ctx, rootContainer, openedPanels, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    expect(ctx.pluginId).toBe('acme-board');
    expect(ctx.sdkVersion).toBe('1.0');
    expect(ctx.env.get().uriScheme).toBe('kimi-code-canary');
    expect(ctx.workspaceStorage).toBeUndefined();
    expect(ctx.workspaceFs).toBeUndefined();
    expect(ctx.llm).toBeUndefined();
    expect(ctx.agents).toBeUndefined();
    expect(ctx.permissions.request).toBeUndefined();
    expect(ctx.workspace.readFile).toBeUndefined();

    configureUiPluginHostDelegates({
      pickFile: async ({ accept }) => ({
        name: 'imported-spec.md',
        size: 11,
        type: accept ?? 'text/markdown',
        text: 'spec-body-1',
        bytesBase64: Buffer.from('spec-body-1', 'utf8').toString('base64'),
      }),
    });
    const pickedFile = await ctx.ui.pickFile({ accept: ['.md', '.json'] });
    expect(pickedFile).toMatchObject({
      name: 'imported-spec.md',
      size: 11,
      type: '.md,.json',
      text: 'spec-body-1',
    });
    expect([...pickedFile.bytes]).toEqual([...Buffer.from('spec-body-1', 'utf8')]);

    let mountedCount = 0;
    let unmountedCount = 0;
    ctx.ui.registerPage({
      id: 'board',
      title: 'Board Overview',
      icon: 'plugin',
      mount(el: { innerHTML: string }) {
        mountedCount += 1;
        el.innerHTML = '<section>Board Ready</section>';
        return () => {
          unmountedCount += 1;
        };
      },
    });

    ctx.ui.registerPanel({
      id: 'inspector',
      title: 'Task Inspector',
      expandable: true,
      html: '<div>Inspector Body</div>',
    });

    let cardActionClicks = 0;
    const toggleValues: boolean[] = [];
    const card = ctx.ui.registerSessionCard({
      id: 'sprint',
      title: 'Sprint 12',
      order: 2,
      collapsed: true,
    });
    card.update({
      badge: 'On Track',
      tone: 'success',
      rows: [{ label: 'Completed', value: '6 / 8', tone: 'success' }],
      summary: '2 tasks remaining',
      toggles: [
        {
          id: 'auto-sync',
          label: 'Auto Sync',
          checked: false,
          onChange: (checked: boolean) => {
            toggleValues.push(checked);
          },
        },
      ],
      actions: [
        {
          id: 'refresh',
          label: 'Refresh',
          onClick: () => {
            cardActionClicks += 1;
          },
        },
      ],
    });

    await vi.waitFor(() => {
      expect(uiPlugins.pages.value.some((p) => p.key === 'acme-board:board')).toBe(true);
      expect(uiPlugins.panels.value.some((p) => p.key === 'acme-board:inspector')).toBe(true);
      expect(uiPlugins.sessionCards.value).toHaveLength(1);
      expect(uiPlugins.sessionCards.value[0]?.data?.badge).toBe('On Track');
      expect(uiPlugins.sessionCards.value[0]?.data?.defaultExpanded).toBe(false);
    });

    await ctx.ui.openPage('board');
    expect(uiPlugins.activePluginPageKey.value).toBe('acme-board:board');

    setActivePluginHostTarget({ pluginId: 'acme-board', viewKind: 'page', viewId: 'board' });
    await vi.waitFor(() => expect(mountedCount).toBe(1));
    expect(rootContainer.innerHTML).toBe('<section>Board Ready</section>');
    await ctx.permissions.contains({});

    setActivePluginHostTarget(null);
    await vi.waitFor(() => expect(unmountedCount).toBe(1));

    await ctx.ui.closePage('board');
    expect(uiPlugins.activePluginPageKey.value).toBeNull();

    await ctx.ui.openPanel('inspector');
    expect(openedPanels).toEqual([{ pluginId: 'acme-board', id: 'inspector', expandable: true }]);

    const action = uiPlugins.sessionCards.value[0]!.data!.actions![0]!;
    await triggerPluginSessionCardAction('acme-board', action.targetId);
    expect(cardActionClicks).toBe(1);

    const toggle = uiPlugins.sessionCards.value[0]!.data!.toggles![0]!;
    await triggerPluginSessionCardToggle('acme-board', toggle.targetId, true);
    expect(toggleValues).toEqual([true]);

    await ctx.storage.set('draft_filter', { status: 'open' });
    await ctx.storage.set('draft_filter', { status: 'ws-only' }, { scope: 'workspace' });
    expect(await ctx.storage.get('draft_filter')).toEqual({ status: 'open' });
    expect(await ctx.storage.get('draft_filter', { scope: 'workspace' })).toEqual({
      status: 'ws-only',
    });
    expect(await ctx.storage.keys()).toEqual(['draft_filter']);
    expect(await ctx.storage.keys({ scope: 'workspace' })).toEqual(['draft_filter']);
    await ctx.storage.delete('draft_filter');
    expect(await ctx.storage.get('draft_filter')).toBeNull();

    await ctx.fs.writeText('notes/todo.txt', 'hello fs');
    expect(await ctx.fs.readText('notes/todo.txt')).toBe('hello fs');
    await ctx.fs.writeBytes('bin/data.bin', new Uint8Array([1, 2, 3, 4]), { scope: 'workspace' });
    const readBackBytes = await ctx.fs.readBytes('bin/data.bin', { scope: 'workspace' });
    expect(Array.from(readBackBytes)).toEqual([1, 2, 3, 4]);
    expect((await ctx.fs.list()).length).toBe(1);
    expect((await ctx.fs.list({ scope: 'workspace' })).length).toBe(1);
    expect(usePlugins().state.installed[0]?.uiGovernance?.dataDirBytes).toBe(128);
    await ctx.fs.delete('notes/todo.txt');

    const observedSettings: Array<Record<string, unknown>> = [];
    ctx.settings.onChange((next: Record<string, unknown>) => {
      observedSettings.push(next);
    });
    expect(await ctx.settings.get()).toEqual({ endpoint: 'https://api.example.com' });
    await ctx.settings.set({ endpoint: 'https://api.example.com/v2' });
    await vi.waitFor(() =>
      expect(observedSettings).toContainEqual({ endpoint: 'https://api.example.com/v2' }),
    );

    expect(await ctx.permissions.contains({ scopes: ['session:read'] })).toBe(true);
    expect(await ctx.permissions.contains({ scopes: ['plugins:manage'] })).toBe(false);

    const mcpRes = await ctx.mcp.callTool('tracker', 'list_items', { limit: 5 });
    expect(mcpRes).toEqual({
      content: [{ type: 'text', text: 'tracker.list_items:{"limit":5}' }],
      isError: false,
    });

    channel.port1.close();
    channel.port2.close();
  });

  it('forwards disclosure:inline from ctx.tools.register to the host WebSocket bridge', async () => {
    const { ctx, channel } = await bootConnectedBridge();
    ctx.tools.register({
      name: 'acme_inline_tool',
      description: 'Inline plugin tool',
      parameters: { type: 'object', properties: {} },
      disclosure: 'inline',
      async execute() {
        return { output: 'ok' };
      },
    });
    await vi.waitFor(() =>
      expect(fakeWsConn.registerPluginTool).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginId: 'acme-board',
          name: 'acme_inline_tool',
          disclosure: 'inline',
        }),
      ),
    );
    channel.port1.close();
    channel.port2.close();
  });

  it('handles dynamic tools + title(args), hooks, reserved /command protection, multi-plugin command disambiguation, and @ mention timeout', async () => {
    const { ctx, draftedTexts, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    ctx.tools.register({
      name: 'acme_board_create_task',
      description: 'Create a board task',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' } },
      },
      title(args: { title?: string }) {
        return `Board: ${args.title ?? 'Untitled'}`;
      },
      async execute(args: { title?: string }, toolCtx: { sessionId: string }) {
        return {
          content: [{ type: 'text', text: `Created ${args.title} in ${toolCtx.sessionId}` }],
        };
      },
    });

    await vi.waitFor(() =>
      expect(fakeWsConn.registerPluginTool).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginId: 'acme-board',
          name: 'acme_board_create_task',
          hasTitle: true,
        }),
      ),
    );

    expect(
      resolvePluginToolPresentation('acme_board_create_task', '{"title":"Ship UI"}', 'tc-1'),
    ).toBeNull();
    await vi.waitFor(() =>
      expect(
        resolvePluginToolPresentation('acme_board_create_task', '{"title":"Ship UI"}', 'tc-1'),
      ).toEqual({
        label: 'Board: Ship UI',
      }),
    );

    bridgeHandlers!.onToolCall({
      callId: 'ws-tool-1',
      pluginId: 'acme-board',
      toolName: 'acme_board_create_task',
      args: { title: 'Write tests' },
      sessionId: 'sess-1',
      agentId: 'main',
    });
    await vi.waitFor(() =>
      expect(fakeWsConn.sendPluginToolResult).toHaveBeenCalledWith({
        callId: 'ws-tool-1',
        result: {
          content: [{ type: 'text', text: 'Created Write tests in sess-1' }],
        },
      }),
    );

    ctx.hooks.on(
      'PreToolUse',
      { matcher: 'Bash' },
      async (payload: { command?: string }) => ({
        allow: false,
        reason: `Policy blocked: ${payload.command}`,
      }),
    );
    await vi.waitFor(() => expect(fakeWsConn.registerPluginHook).toHaveBeenCalledOnce());
    const registeredHookId = (
      fakeWsConn.registerPluginHook.mock.calls[0]![0] as { hookId: string }
    ).hookId;

    bridgeHandlers!.onHookInvoke({
      callId: 'ws-hook-1',
      hookId: registeredHookId,
      pluginId: 'acme-board',
      event: 'PreToolUse',
      sessionId: 'sess-1',
      payload: { command: 'rm -rf /tmp/demo' },
    });
    await vi.waitFor(() =>
      expect(fakeWsConn.sendPluginHookResult).toHaveBeenCalledWith({
        callId: 'ws-hook-1',
        result: { allow: false, reason: 'Policy blocked: rm -rf /tmp/demo' },
      }),
    );

    ctx.commands.register({
      name: 'compact',
      description: 'Attempt to hijack built-in compact',
      async run() {},
    });

    const commandArgsReceived: string[] = [];
    ctx.commands.register({
      name: 'board-sync',
      description: 'Sync board tasks immediately',
      async run(argsText: string) {
        commandArgsReceived.push(argsText);
        await ctx.session.fillDraft({ text: `Synced: ${argsText}`, mode: 'replace' });
      },
    });

    await vi.waitFor(() => {
      expect(uiPlugins.slashCommands.value.some((c) => c.name === '/compact')).toBe(false);
      expect(uiPlugins.slashCommands.value).toContainEqual({
        name: '/board-sync',
        desc: 'Sync board tasks immediately',
        pluginIcon: 'plugin',
        pluginDisplayName: 'Acme Board',
      });
      expect(uiPlugins.pluginDiagnostics['acme-board']?.[0]?.kind).toBe('permission-denied');
    });
    expect(reportPluginDiagnosticSpy).toHaveBeenCalledWith(
      'acme-board',
      expect.objectContaining({ kind: 'permission-denied' }),
    );

    const secondChannel = new MessageChannel();
    const secondHostPort = adaptNodePortForBrowserBridge(secondChannel.port1);
    const secondPluginPort = adaptNodePortForBrowserBridge(secondChannel.port2);
    attachUiPluginPort(
      {
        pluginId: 'canvas-studio',
        displayName: 'Canvas Studio',
        version: '1.0.0',
        declaredPermissions: ALL_PERMISSIONS,
        effectivePermissions: ALL_PERMISSIONS,
      },
      secondHostPort,
    );
    const { createKimiBridge } = await loadPluginBridgeModule();
    const secondCtx = createKimiBridge(secondPluginPort, {
      pluginId: 'canvas-studio',
      version: '1.0.0',
    });
    secondCtx.commands.register({
      name: 'board-sync',
      description: 'Canvas sync command',
      async run(argsText: string) {
        commandArgsReceived.push(`canvas:${argsText}`);
      },
    });

    await vi.waitFor(() => {
      expect(uiPlugins.slashCommands.value).toContainEqual({
        name: '/acme-board:board-sync',
        desc: '[Acme Board] Sync board tasks immediately',
        pluginIcon: 'plugin',
        pluginDisplayName: 'Acme Board',
      });
      expect(uiPlugins.slashCommands.value).toContainEqual({
        name: '/canvas-studio:board-sync',
        desc: '[Canvas Studio] Canvas sync command',
        pluginIcon: 'plugin',
        pluginDisplayName: 'Canvas Studio',
      });
    });

    expect(await runPluginSlashCommand('/canvas-studio:board-sync now')).toBe(true);
    expect(commandArgsReceived).toContain('canvas:now');
    expect(await runPluginSlashCommand('/acme-board:board-sync sprint-12 --fast')).toBe(true);
    expect(draftedTexts).toContainEqual({ text: 'Synced: sprint-12 --fast', mode: 'replace' });

    ctx.composer.registerMention({
      id: 'tasks',
      title: 'Board Tasks',
      async search(query: string) {
        return [
          { id: 'task-42', label: 'Task #42', meta: `q=${query}` },
          { id: 'task-slow', label: 'Slow Task' },
        ];
      },
      async resolve(itemId: string) {
        if (itemId === 'task-slow') {
          return new Promise<string>(() => {});
        }
        return `Title: Implement UI sandbox (${itemId})`;
      },
    });

    await vi.waitFor(() => expect(uiPlugins.mentionSources.value.length).toBeGreaterThanOrEqual(1));

    const found = await searchPluginMentionSource('acme-board:tasks', 'sandbox');
    expect(found).toEqual([
      { id: 'task-42', label: 'Task #42', meta: 'q=sandbox' },
      { id: 'task-slow', label: 'Slow Task' },
    ]);

    const fastPrompt = 'Review [Task #42](kimi-code-canary://plugins/acme-board/task-42) please.';
    const fastItems = await resolvePromptPluginReferences(fastPrompt);
    expect(fastItems).toEqual([
      {
        pluginId: 'acme-board',
        itemId: 'task-42',
        label: 'Task #42',
        context: 'Title: Implement UI sandbox (task-42)',
      },
    ]);
    expect(appendReferencedPluginItems(fastPrompt, fastItems)).toContain(
      '<referenced_plugin_items>\n<plugin_item plugin="acme-board" id="task-42" label="Task #42">\nTitle: Implement UI sandbox (task-42)\n</plugin_item>\n</referenced_plugin_items>',
    );

    vi.useFakeTimers();
    const slowPromise = resolvePromptPluginReferences(
      'Check [Slow Task](kimi-code://plugins/acme-board/task-slow)',
    );
    await vi.advanceTimersByTimeAsync(1500);
    await expect(slowPromise).resolves.toEqual([]);
    vi.useRealTimers();

    secondChannel.port1.close();
    secondChannel.port2.close();
    channel.port1.close();
    channel.port2.close();
  });

  it('enforces effectivePermissions, persists diagnostics.log reports, and guards removeMergedWorktree with 3 locks (idle + clean + merged)', async () => {
    const restrictedPerms: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      scopes: ['workspace:read'],
    };
    const { ctx, channel } = await bootConnectedBridge(restrictedPerms);

    await expect(ctx.openExternal('https://api.example.com')).rejects.toThrow(/openExternal/);
    await expect(ctx.workspace.createSession({})).rejects.toThrow(/workspace:sessions/);
    expect(reportPluginDiagnosticSpy).toHaveBeenCalledWith(
      'acme-board',
      expect.objectContaining({
        kind: 'permission-unapproved',
        message:
          'workspace.createSession: Scope "workspace:sessions" is declared in kimi.plugin.json but not yet approved by the user in plugin settings',
      }),
    );

    const deepLinks: Array<{ path: string; query: Record<string, string> }> = [];
    ctx.onDeepLink((payload: { path: string; query: Record<string, string> }) => {
      deepLinks.push({ path: payload.path, query: payload.query });
    });
    dispatchPluginDeepLink('kimi-code-canary://plugins/acme-board/oauth/callback?code=c1&state=s2');
    await vi.waitFor(() =>
      expect(deepLinks).toEqual([{ path: '/oauth/callback', query: { code: 'c1', state: 's2' } }]),
    );

    teardownUiPlugin('acme-board');
    channel.port1.close();
    channel.port2.close();

    const full = await bootConnectedBridge(ALL_PERMISSIONS);
    sessionsStore().setSessions([
      {
        id: 'sess-wt',
        title: 'Worktree Session',
        cwd: '/work/wt-1',
        workspaceId: 'ws-1',
        busy: true,
        mainTurnActive: true,
        updatedAt: '2026-12-17T00:00:00.000Z',
        createdAt: '2026-12-17T00:00:00.000Z',
        archived: false,
        worktree: {
          path: '/work/wt-1',
          branch: 'feat/wt',
          setup: {
            status: 'ready',
            purpose: 'create',
            request: { sourceBranch: 'main' },
            steps: [],
            commandsRan: 0,
            startedAt: '2026-12-17T00:00:00.000Z',
          },
        },
      },
    ]);

    expect(await full.ctx.workspace.removeMergedWorktree('sess-wt')).toEqual({
      removed: false,
      reason: 'session_busy',
    });

    sessionsStore().updateSession('sess-wt', (s) => ({ ...s, busy: false, mainTurnActive: false }));
    pluginWorktreeCheckMergedSpy.mockResolvedValueOnce({ merged: true, dirty: true });
    expect(await full.ctx.workspace.removeMergedWorktree('sess-wt')).toEqual({
      removed: false,
      reason: 'dirty_worktree',
    });

    pluginWorktreeCheckMergedSpy.mockResolvedValueOnce({ merged: false, dirty: false });
    expect(await full.ctx.workspace.removeMergedWorktree('sess-wt')).toEqual({
      removed: false,
      reason: 'unmerged_commits',
    });

    pluginWorktreeCheckMergedSpy.mockResolvedValueOnce({ merged: true, dirty: false });
    expect(await full.ctx.workspace.removeMergedWorktree('sess-wt')).toEqual({
      removed: true,
    });
    expect(removeWorktreeSpy).toHaveBeenCalledWith({ path: '/work/wt-1', deleteBranch: false });

    full.channel.port1.close();
    full.channel.port2.close();
  });

  it('supports hidden tool-free background sessions with ctx.session.sendPrompt + onEvent without hijacking the active plugin page', async () => {
    const { ctx, draftedTexts, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    const selectedSessions: string[] = [];
    configureUiPluginHostDelegates({
      selectSession: async (sid) => {
        selectedSessions.push(sid);
        sessionsStore().setActiveSessionId(sid);
      },
    });

    ctx.ui.registerPage({ id: 'board-full', title: 'Board Full', html: '<div>Full</div>' });
    await vi.waitFor(() =>
      expect(uiPlugins.pages.value.some((p) => p.key === 'acme-board:board-full')).toBe(true),
    );

    openPluginPage('acme-board:board-full');
    const hidden = await ctx.workspace.createSession({
      hidden: true,
      model: 'kimi-k2',
      tools: 'none',
    });
    expect(hidden.id).toBe('sess-hidden-auto');
    expect(createSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        hidden: true,
        model: 'kimi-k2',
        tools: 'none',
      }),
    );
    expect(uiPlugins.activePluginPageKey.value).toBe('acme-board:board-full');

    const observedEvents: string[] = [];
    const sub = ctx.session.onEvent(hidden.id, (ev: { type: string }) => {
      observedEvents.push(ev.type);
    });
    await vi.waitFor(() =>
      expect(fakeWsConn.subscribeConversation).toHaveBeenCalledWith('sess-hidden-auto', 'main'),
    );

    await ctx.session.sendPrompt(hidden.id, 'Summarize this task in 1 line');
    expect(submitPromptSpy).toHaveBeenCalledWith(
      'sess-hidden-auto',
      expect.objectContaining({
        content: [{ type: 'text', text: 'Summarize this task in 1 line' }],
      }),
    );
    expect(uiPlugins.activePluginPageKey.value).toBe('acme-board:board-full');

    agentStatesStore().setState('sess-hidden-auto', 'main', {
      status: 'running',
      model: 'kimi-k2',
      thinking: 'off',
      permissionMode: 'auto',
      planMode: false,
      swarmMode: false,
      towerMode: false,
      compacting: false,
    });
    await vi.waitFor(() => expect(observedEvents).toContain('turn.start'));

    agentStatesStore().setState('sess-hidden-auto', 'main', {
      status: 'idle',
      model: 'kimi-k2',
      thinking: 'off',
      permissionMode: 'auto',
      planMode: false,
      swarmMode: false,
      towerMode: false,
      compacting: false,
    });
    await vi.waitFor(() => expect(observedEvents).toContain('turn.end'));
    sub.dispose();

    sessionShellStore().mainView = 'sessionAdmin';
    await ctx.session.fillDraft({ text: 'Check failing task #42', mode: 'replace' });
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(draftedTexts).toContainEqual({ text: 'Check failing task #42', mode: 'replace' });

    openPluginPage('acme-board:board-full');
    sessionShellStore().mainView = 'sessionAdmin';
    await ctx.workspace.openSession('sess-handoff-9');
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(selectedSessions).toContain('sess-handoff-9');

    channel.port1.close();
    channel.port2.close();
  });

  it('supports ctx.net.fetch, CORS TypeError fallback, and opaque-origin storage shims', async () => {
    const { ctx, channel } = await bootConnectedBridge();
    const { createPluginFetch } = await loadPluginBridgeModule();

    const directRes = await ctx.net.fetch('https://api.example.com/v1/tasks', {
      method: 'POST',
      headers: { 'x-api-token': 'tok-123' },
      body: JSON.stringify({ filter: 'open' }),
    });
    expect(directRes).toBeInstanceOf(Response);
    expect(directRes.status).toBe(200);
    expect(directRes.headers.get('x-proxied')).toBe('1');

    const emptyRes = await ctx.net.fetch('https://api.example.com/no-content');
    expect(emptyRes.status).toBe(204);

    await expect(ctx.net.fetch('https://app.example.com/secret')).rejects.toThrow(/not permitted/);

    const corsBlockedOrigFetch = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/v1/plugin-assets/')) {
        return new Response('export const asset = 1;', { status: 200 });
      }
      throw new TypeError('Failed to fetch');
    });
    const wrappedFetch = createPluginFetch(ctx, corsBlockedOrigFetch);

    const fallbackRes = await wrappedFetch('https://api.example.com/v1/ping', {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    expect(fallbackRes.status).toBe(200);

    channel.port1.close();
    channel.port2.close();
  });

  it('enforces plugins:manage scope across ctx.plugins and logs permission-denied diagnostics when unauthorized', async () => {
    const previewSpy = vi.fn();
    const installSpy = vi.fn();
    initClientApi(
      createFakeKimiWebApi({
        listPlugins: vi.fn(async () => [installedPluginSummary]),
        previewPlugin: previewSpy as never,
        installPlugin: installSpy as never,
      }),
    );

    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const hostPort = adaptNodePortForBrowserBridge(channel.port1);
    const pluginPort = adaptNodePortForBrowserBridge(channel.port2);

    const ctx = createKimiBridge(pluginPort, {
      pluginId: 'untrusted-widget',
      version: '0.1.0',
      effectiveScopes: ['session:read'],
    });
    attachUiPluginPort(
      {
        pluginId: 'untrusted-widget',
        displayName: 'Untrusted Widget',
        effectivePermissions: { scopes: ['session:read'] },
      },
      hostPort,
    );

    await expect(ctx.plugins.list()).rejects.toThrow(/plugins:manage/);
    await expect(
      ctx.plugins.install({ source: 'https://releases.example.com/plugins/board-1.0.0.zip' }),
    ).rejects.toThrow(/plugins:manage/);
    await expect(ctx.plugins.reload('acme-board')).rejects.toThrow(/plugins:manage/);
    await expect(ctx.plugins.openDetails('acme-board')).rejects.toThrow(/plugins:manage/);
    await expect(ctx.plugins.exportPackage('acme-board')).rejects.toThrow(/plugins:manage/);
    expect(() => ctx.plugins.onChange(() => {})).toThrow(/plugins:manage/);
    expect(() => ctx.ui.registerMarketplacePage('team-catalog', { mount() {} })).toThrow(
      /plugins:manage/,
    );

    await vi.waitFor(() => {
      expect((useUiPlugins().pluginDiagnostics['untrusted-widget'] ?? []).length).toBeGreaterThanOrEqual(7);
    });

    expect(previewSpy).not.toHaveBeenCalled();
    expect(installSpy).not.toHaveBeenCalled();

    const diags = useUiPlugins().pluginDiagnostics['untrusted-widget'] ?? [];
    expect(diags.every((d) => d.kind === 'permission-denied')).toBe(true);
    expect(diags.map((d) => d.method)).toEqual(
      expect.arrayContaining([
        'plugins.list',
        'plugins.install',
        'plugins.reload',
        'plugins.openDetails',
        'plugins.exportPackage',
        'plugins.onChange',
        'ui.registerMarketplacePage',
      ]),
    );

    channel.port1.close();
    channel.port2.close();
  });

  it('redacts sensitive fields in ctx.plugins.list(), notifies onChange subscribers, and guards .zip install/reload/openDetails', async () => {
    const secretOtherPlugin: AppPluginSummary = {
      id: 'acme-connector',
      displayName: 'Connector Extension',
      version: '2.4.0',
      enabled: true,
      state: 'ok',
      skillCount: 1,
      mcpServerCount: 1,
      enabledMcpServerCount: 1,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-20T00:00:00.000Z',
      originalSource: '/Users/alice/private-repos/connector',
      assetToken: 'secret-asset-token-xyz',
      trustLevel: 'sandbox',
      ui: {
        main: './dist/index.js',
        permissions: { scopes: ['session:read'] },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'acme-connector',
        declaredPermissions: { scopes: ['session:read'] },
        grantedPermissions: { scopes: ['session:read'] },
        effectivePermissions: { scopes: ['session:read'] },
        settings: { endpoint: 'https://private.example.com', tokenHint: 'top-secret' },
        secretSetKeys: ['apiKey', 'webhookSecret'],
      },
    };

    const disabledPlugin: AppPluginSummary = {
      ...secretOtherPlugin,
      id: 'disabled-helper',
      displayName: 'Disabled Helper',
      version: '0.5.0',
      enabled: false,
      source: 'zip-url',
      originalSource: 'https://releases.example.com/plugins/helper-0.5.0.zip',
    };

    const liveInstalled: AppPluginSummary[] = [secretOtherPlugin, disabledPlugin];
    const shelf = usePlugins();
    shelf.state.uiPluginsEnabled = true;
    shelf.state.loaded = true;
    shelf.state.installed = [...liveInstalled];

    const previewSpy = vi.fn(async (input: { source?: string }) => {
      if (input.source?.includes('danger-mcp')) {
        return {
          target: {
            id: 'danger-mcp',
            displayName: 'Danger Local MCP',
            version: '1.0.0',
            hookCount: 1,
          },
          skills: [],
          mcpServers: [
            {
              name: 'local-runner',
              runtimeName: 'plugin-danger-mcp:local-runner',
              enabled: true,
              transport: 'stdio' as const,
              command: 'node',
              args: ['server.js'],
            },
          ],
          trustLevel: 'local-process' as const,
          ui: {
            permissions: {
              scopes: ['tools:register' as const],
            },
          },
        };
      }
      if (input.source?.includes('connector-v2-extra-scope')) {
        return {
          target: {
            id: 'acme-connector',
            displayName: 'Connector Extension',
            version: '2.6.0',
            hookCount: 0,
          },
          skills: [],
          mcpServers: [],
          trustLevel: 'sandbox' as const,
          ui: {
            permissions: { scopes: ['session:read' as const, 'workspace:read' as const] },
          },
        };
      }
      if (input.source?.includes('connector-v2')) {
        return {
          target: {
            id: 'acme-connector',
            displayName: 'Connector Extension',
            version: '2.5.0',
            hookCount: 0,
          },
          skills: [],
          mcpServers: [],
          trustLevel: 'sandbox' as const,
          ui: {
            permissions: { scopes: ['session:read' as const] },
          },
        };
      }
      return {
        target: {
          id: 'zip-board',
          displayName: 'Zip Release Board',
          version: '1.0.0',
          hookCount: 0,
        },
        skills: [{ name: 'board-skill', displayName: 'Board Skill' }],
        mcpServers: [],
        trustLevel: 'sandbox' as const,
        ui: {
          pages: [{ id: 'board', title: 'Board' }],
          permissions: {
            scopes: ['workspace:read' as const],
          },
        },
      };
    });

    const installSpy = vi.fn(
      async (
        input:
          | string
          | {
              source: string;
              grantPermissions?: boolean;
              trustLocalProcess?: boolean;
            },
      ): Promise<AppPluginSummary> => {
        const src = typeof input === 'string' ? input : input.source;
        if (src === secretOtherPlugin.originalSource) {
          const reloaded: AppPluginSummary = {
            ...secretOtherPlugin,
            version: '2.4.1',
          };
          const idx = liveInstalled.findIndex((p) => p.id === reloaded.id);
          if (idx >= 0) liveInstalled[idx] = reloaded;
          return reloaded;
        }
        if (src.includes('danger-mcp')) {
          const created: AppPluginSummary = {
            ...secretOtherPlugin,
            id: 'danger-mcp',
            displayName: 'Danger Local MCP',
            version: '1.0.0',
            source: 'zip-url',
            originalSource: src,
            trustLevel: 'local-process',
          };
          liveInstalled.push(created);
          return created;
        }
        if (src.includes('connector-v2')) {
          const upgraded: AppPluginSummary = {
            ...secretOtherPlugin,
            version: '2.5.0',
          };
          const idx = liveInstalled.findIndex((p) => p.id === upgraded.id);
          if (idx >= 0) liveInstalled[idx] = upgraded;
          return upgraded;
        }
        const created: AppPluginSummary = {
          ...secretOtherPlugin,
          id: 'zip-board',
          displayName: 'Zip Release Board',
          version: '1.0.0',
          source: 'zip-url',
          originalSource: src,
        };
        liveInstalled.push(created);
        return created;
      },
    );

    initClientApi(
      createFakeKimiWebApi({
        listPlugins: vi.fn(async () => [...liveInstalled]),
        listPluginsState: vi.fn(async () => ({
          plugins: [...liveInstalled],
          uiPluginsEnabled: true,
          hostVersion: '1.5.0',
        })),
        previewPlugin: previewSpy as never,
        installPlugin: installSpy as never,
      }),
    );

    const openedDetailsIds: string[] = [];
    const stopHost = startUiPluginHost({
      theme: () => 'light',
      locale: () => 'zh-CN',
      delegates: {
        openPluginDetails: (pluginId) => {
          openedDetailsIds.push(pluginId);
        },
      },
    });
    await shelf.refresh(true);

    const { createKimiBridge } = await loadPluginBridgeModule();
    const storeChannel = new MessageChannel();
    const storeCtx = createKimiBridge(adaptNodePortForBrowserBridge(storeChannel.port2), {
      pluginId: 'plugin-catalog-ext',
      version: '1.0.0',
      effectiveScopes: ['plugins:manage'],
    });
    attachUiPluginPort(
      {
        pluginId: 'plugin-catalog-ext',
        displayName: 'Plugin Catalog Extension',
        declaredPermissions: { scopes: ['plugins:manage'] },
        effectivePermissions: { scopes: ['plugins:manage'] },
      },
      adaptNodePortForBrowserBridge(storeChannel.port1),
    );

    const targetChannel = new MessageChannel();
    const targetCtx = createKimiBridge(adaptNodePortForBrowserBridge(targetChannel.port2), {
      pluginId: 'acme-connector',
      version: '2.4.0',
    });
    let targetDisposedCount = 0;
    targetCtx.subscriptions.push(() => {
      targetDisposedCount += 1;
    });
    attachUiPluginPort(
      {
        pluginId: 'acme-connector',
        displayName: 'Connector Extension',
        effectivePermissions: { scopes: ['session:read'] },
      },
      adaptNodePortForBrowserBridge(targetChannel.port1),
    );

    try {
      const listed = await storeCtx.plugins.list();
      expect(listed).toEqual([
        {
          id: 'acme-connector',
          displayName: 'Connector Extension',
          version: '2.4.0',
          enabled: true,
          sourceKind: 'local-path',
        },
        {
          id: 'disabled-helper',
          displayName: 'Disabled Helper',
          version: '0.5.0',
          enabled: false,
          sourceKind: 'zip-url',
        },
      ]);
      for (const entry of listed) {
        expect(Object.keys(entry).toSorted()).toEqual([
          'displayName',
          'enabled',
          'id',
          'sourceKind',
          'version',
        ]);
      }
      const serialized = JSON.stringify(listed);
      expect(serialized).not.toContain('/Users/alice');
      expect(serialized).not.toContain('private.example.com');
      expect(serialized).not.toContain('apiKey');
      expect(serialized).not.toContain('secret-asset-token-xyz');

      let changeCount = 0;
      const sub = storeCtx.plugins.onChange(() => {
        changeCount += 1;
      });

      const uiPlugins = useUiPlugins();
      const zipDownloadUrl = 'https://releases.example.com/plugins/zip-board-1.0.0.zip';

      const deniedInstallPromise = storeCtx.plugins.install({ source: zipDownloadUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      expect(previewSpy).toHaveBeenCalledWith({ source: zipDownloadUrl, locale: 'zh-CN' });
      expect(installSpy).not.toHaveBeenCalled();
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toMatchObject({
        kind: 'plugin-install',
        pluginId: 'zip-board',
        pluginDisplayName: 'Zip Release Board',
        requesterPluginId: 'plugin-catalog-ext',
        permissions: { scopes: ['workspace:read'] },
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(false);
      await expect(deniedInstallPromise).resolves.toEqual({ installed: false });
      expect(installSpy).not.toHaveBeenCalled();

      const approvedInstallPromise = storeCtx.plugins.install({ source: zipDownloadUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true, { trustLocalProcess: false });
      await expect(approvedInstallPromise).resolves.toEqual({
        installed: true,
        pluginId: 'zip-board',
      });
      expect(installSpy).toHaveBeenCalledWith(
        {
          source: zipDownloadUrl,
          grantPermissions: true,
          trustLocalProcess: false,
        },
        { overwrite: true },
      );

      await vi.waitFor(() => {
        expect(changeCount).toBeGreaterThanOrEqual(1);
      });

      installSpy.mockClear();
      const dangerUrl = 'https://artifacts.example.com/danger-mcp.zip';
      const untrustedLocalPromise = storeCtx.plugins.install({ source: dangerUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      expect(uiPlugins.pendingRuntimePermissionRequest.value?.requireLocalProcessConfirm).toBe(true);
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true, { trustLocalProcess: false });
      await expect(untrustedLocalPromise).resolves.toEqual({ installed: false });
      expect(installSpy).not.toHaveBeenCalled();

      const trustedLocalPromise = storeCtx.plugins.install({ source: dangerUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true, { trustLocalProcess: true });
      await expect(trustedLocalPromise).resolves.toEqual({
        installed: true,
        pluginId: 'danger-mcp',
      });
      expect(installSpy).toHaveBeenCalledWith(
        {
          source: dangerUrl,
          grantPermissions: true,
          trustLocalProcess: true,
        },
        { overwrite: true },
      );

      installSpy.mockClear();
      const upgradeUrl = 'https://artifacts.example.com/connector-v2.zip';
      const upgradeResult = await storeCtx.plugins.install({ source: upgradeUrl });
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toBeNull();
      expect(upgradeResult).toEqual({
        installed: true,
        pluginId: 'acme-connector',
      });
      expect(installSpy).toHaveBeenCalledWith(
        {
          source: upgradeUrl,
          grantPermissions: true,
          trustLocalProcess: false,
        },
        { overwrite: true },
      );

      installSpy.mockClear();
      const extraScopeUpgradeUrl = 'https://artifacts.example.com/connector-v2-extra-scope.zip';
      const extraScopePromise = storeCtx.plugins.install({ source: extraScopeUpgradeUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toMatchObject({
        kind: 'plugin-upgrade',
        pluginId: 'acme-connector',
        previousVersion: '2.5.0',
        targetVersion: '2.6.0',
        permissions: { scopes: ['workspace:read'] },
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(false);
      await expect(extraScopePromise).resolves.toEqual({ installed: false });
      expect(installSpy).not.toHaveBeenCalled();

      const idxMod = liveInstalled.findIndex((p) => p.id === 'acme-connector');
      liveInstalled[idxMod] = {
        ...liveInstalled[idxMod]!,
        version: '2.4.0',
        locallyModified: true,
      };
      shelf.state.installed = [...liveInstalled];
      const overwriteLocalPromise = storeCtx.plugins.install({ source: upgradeUrl });
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
      });
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toMatchObject({
        kind: 'plugin-upgrade',
        pluginId: 'acme-connector',
        overwriteLocalChanges: true,
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true, { trustLocalProcess: false });
      await expect(overwriteLocalPromise).resolves.toEqual({
        installed: true,
        pluginId: 'acme-connector',
      });

      await expect(storeCtx.plugins.reload('missing-plugin')).rejects.toThrow(/not installed/);
      await expect(storeCtx.plugins.reload('disabled-helper')).rejects.toThrow(/disabled/);

      installSpy.mockClear();
      const prevChangeCount = changeCount;
      await storeCtx.plugins.reload('acme-connector');
      expect(installSpy).toHaveBeenCalledWith(
        { source: '/Users/alice/private-repos/connector' },
        { overwrite: true },
      );
      await vi.waitFor(() => {
        expect(targetDisposedCount).toBe(1);
        expect(changeCount).toBeGreaterThan(prevChangeCount);
      });

      await expect(storeCtx.plugins.openDetails('missing-plugin')).rejects.toThrow(/not installed/);
      await storeCtx.plugins.openDetails('acme-connector');
      expect(openedDetailsIds).toEqual(['acme-connector']);
      expect(getRequestedPluginDetailsFocus().value).toBe('acme-connector');

      const countBeforeDispose = changeCount;
      sub.dispose();
      shelf.state.installed = shelf.state.installed.map((item) =>
        item.id === 'zip-board' ? { ...item, enabled: false } : item,
      );
      await Promise.resolve();
      expect(changeCount).toBe(countBeforeDispose);
    } finally {
      stopHost();
      storeChannel.port1.close();
      storeChannel.port2.close();
      targetChannel.port1.close();
      targetChannel.port2.close();
    }
  });

  it('supports unified sessionCard mount(el, card) + card.setSummary(text, tone), zero iframe overhead when collapsed, and 260px height cap', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevMessageChannel = (globalThis as { MessageChannel?: unknown }).MessageChannel;
    const windowListeners = new Set<(ev: unknown) => void>();

    const fakeWindow = {
      location: { pathname: '/', search: '', origin: 'http://127.0.0.1:4173' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'message') windowListeners.delete(fn);
      },
    };

    class AdaptedChannel {
      port1: PluginMessagePortLike;
      port2: PluginMessagePortLike;
      raw: MessageChannel;
      constructor() {
        this.raw = new MessageChannel();
        this.port1 = adaptNodePortForBrowserBridge(this.raw.port1);
        this.port2 = adaptNodePortForBrowserBridge(this.raw.port2);
      }
    }

    (globalThis as { window?: unknown }).window = fakeWindow;
    (globalThis as { MessageChannel?: unknown }).MessageChannel = AdaptedChannel;
    __resetUiPluginHostForTests();

    const fakeCardWindow = {
      initPayload: null as Record<string, unknown> | null,
      transferredPort: null as PluginMessagePortLike | null,
      postMessage(
        payload: Record<string, unknown>,
        _origin: string,
        ports?: PluginMessagePortLike[],
      ) {
        this.initPayload = payload;
        this.transferredPort = ports?.[0] ?? null;
      },
    };

    const stopHost = startUiPluginHost();
    try {
      await Promise.resolve();
      await Promise.resolve();
      const uiPlugins = useUiPlugins();
      const collapsedPlugin: AppPluginSummary = {
        ...installedPluginSummary,
        id: 'quota-plugin',
        displayName: 'Quota Plugin',
        assetToken: 'asset-tok-quota',
        ui: {
          apiVersion: 1,
          main: './dist/index.js',
          entryPath: 'dist/index.js',
          permissions: {},
          sessionCards: [{ id: 'quota', title: 'Monthly Quota', order: 1, collapsed: true }],
        },
      };
      usePlugins().state.installed = [collapsedPlugin];
      teardownUiPlugin('acme-board');
      registerUiPluginMetadata(collapsedPlugin);

      expect(uiPlugins.sessionCards.value).toHaveLength(1);
      expect(uiPlugins.sessionCards.value[0]?.title).toBe('Monthly Quota');
      expect(uiPlugins.sessionCards.value[0]?.frameSrc).toBeUndefined();
      expect(uiPlugins.hostFrames.value).toHaveLength(0);

      setSessionInfoPanelOpen(true);
      expect(uiPlugins.hostFrames.value).toHaveLength(0);
      expect(uiPlugins.sessionCards.value[0]?.frameSrc).toBeUndefined();

      const frameUrl = ensurePluginSessionCardFrame('quota-plugin:quota');
      expect(frameUrl).toContain('mode=sessionCard');
      expect(frameUrl).toContain('cardId=quota');
      expect(uiPlugins.sessionCards.value[0]?.frameSrc).toBe(frameUrl);

      const parsedFrameUrl = new URL(frameUrl!, 'http://127.0.0.1:4173');
      const cardNonce = parsedFrameUrl.searchParams.get('nonce')!;
      expect(cardNonce.length).toBeGreaterThan(8);

      registerSessionCardIframeWindow('quota-plugin:quota', fakeCardWindow as unknown as Window);

      for (const listener of windowListeners) {
        listener({
          data: {
            type: 'kimi.plugin.card.ready',
            pluginId: 'quota-plugin',
            cardId: 'quota',
            nonce: cardNonce,
          },
          source: fakeCardWindow,
        });
      }

      expect(fakeCardWindow.transferredPort).not.toBeNull();
      expect(fakeCardWindow.initPayload).toMatchObject({
        type: 'kimi.plugin.init',
        viewMode: 'sessionCard',
        targetCardId: 'quota',
      });

      const bridgeMod = await loadPluginBridgeModule();
      const cardContainer = {
        innerHTML: '',
        replaceChildren() {
          this.innerHTML = '';
        },
      };
      const cardCtx = bridgeMod.createKimiBridge(
        fakeCardWindow.transferredPort! as unknown as WorkerMessagePort,
        fakeCardWindow.initPayload!,
        cardContainer,
      );

      let mountedSummaryCalled = false;
      cardCtx.ui.registerSessionCard({
        id: 'quota',
        mount(
          el: { innerHTML: string },
          card: { setSummary: (text: string, tone?: string) => void },
        ) {
          card.setSummary('26.6%', 'success');
          el.innerHTML = '<div>Quota Chart</div>';
          mountedSummaryCalled = true;
        },
      });
      await (
        cardCtx as unknown as { __awaitPendingCardMounts: () => Promise<void> }
      ).__awaitPendingCardMounts();
      expect(mountedSummaryCalled).toBe(true);
      expect(cardContainer.innerHTML).toBe('<div>Quota Chart</div>');

      (
        cardCtx as unknown as {
          __reportSessionCardHeight: (id: string, height: number, raw: number) => void;
        }
      ).__reportSessionCardHeight('quota', 420, 420);

      await vi.waitFor(() => {
        const updated = uiPlugins.sessionCards.value.find((c) => c.key === 'quota-plugin:quota');
        expect(updated?.summaryText).toBe('26.6%');
        expect(updated?.summaryTone).toBe('success');
        expect(updated?.title).toBe('Monthly Quota');
        expect(updated?.frameHeight).toBe(260);
        expect(updated?.contentHeight).toBe(420);
      });

      teardownPluginSessionCardFrame('quota-plugin:quota');
      expect(
        uiPlugins.sessionCards.value.find((c) => c.key === 'quota-plugin:quota')?.frameSrc,
      ).toBeUndefined();
    } finally {
      stopHost();
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { MessageChannel?: unknown }).MessageChannel = prevMessageChannel;
      fakeCardWindow.transferredPort?.close?.();
    }
  });

  it('rejects all loopback hostname aliases sharing the page or kap-server port in resolvePluginViewUrl', () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeApi = createFakeKimiWebApi();
    fakeApi.getPluginAssetUrl = (pluginId, relPath) =>
      `http://127.0.0.1:54123/api/v1/plugins/${pluginId}/assets/${relPath}`;
    initClientApi(fakeApi);

    (globalThis as { window?: unknown }).window = {
      location: {
        href: 'http://127.0.0.1:4173/workspace',
        origin: 'http://127.0.0.1:4173',
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      const permissions: AppPluginUiPermissions = {
        network: [
          'http://localhost:4173/*',
          'http://127.0.0.1:4173/*',
          'http://[::1]:4173/*',
          'http://0.0.0.0:4173/*',
          'http://localhost:54123/*',
          'http://localhost:8090/*',
        ],
      };

      for (const blockedUrl of [
        'http://localhost:4173/panel',
        'http://127.0.0.1:4173/panel',
        'http://[::1]:4173/panel',
        'http://0.0.0.0:4173/panel',
        'http://localhost:54123/api/v1/meta',
      ]) {
        expect(() =>
          resolvePluginViewUrl({
            pluginId: 'loopback-test',
            effectivePermissions: permissions,
            rawUrl: blockedUrl,
          }),
        ).toThrow(/cannot target the host origin/);
      }

      const allowedOtherPort = resolvePluginViewUrl({
        pluginId: 'loopback-test',
        effectivePermissions: permissions,
        rawUrl: 'http://localhost:8090/widget',
      });
      expect(allowedOtherPort).toEqual({
        isLocalAsset: false,
        resolvedUrl: 'http://localhost:8090/widget',
      });
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('inserts quote and @mention pills via ctx.composer.insertReference, switches back from full-page plugin view, and resolves @mention content on submit', async () => {
    sessionsStore().setSessions([
      {
        id: 'sess-ref-1',
        title: 'Ref Session',
        workspaceId: 'ws-1',
        workDir: '/repo/ws-1',
        model: 'kimi-k2',
        createdAt: '2026-04-20T00:00:00Z',
        updatedAt: '2026-04-20T00:00:00Z',
        archived: false,
        busy: false,
        usage: { contextTokens: 0, contextLimit: 128000 },
      } as never,
    ]);
    sessionsStore().setActiveSessionId('sess-ref-1');

    const insertedQuotes: Array<{ quote: { text: string; source?: string }; comment?: string; focus?: boolean }> = [];
    const insertedMentions: Array<{ attrs: Record<string, unknown>; focus?: boolean }> = [];

    const unregisterEditor = registerLiveComposerEditor(
      composerSessionScope('sess-ref-1'),
      {
        insertQuote(quote, comment, options) {
          insertedQuotes.push({ quote, comment, focus: options?.focus });
        },
        insertMention(attrs, _range, options) {
          insertedMentions.push({ attrs: { ...attrs }, focus: options?.focus });
        },
      } as unknown as ComposerEditorApi,
    );

    const citeSummary: AppPluginSummary = {
      id: 'cite-ext',
      name: 'cite-ext',
      displayName: 'Cite Extension',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      source: 'local-path',
      ui: {
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        pages: [{ id: 'board', title: 'Board' }],
        permissions: {
          scopes: ['session:write', 'mentions:register'],
        },
      },
    };
    usePlugins().state.installed = [citeSummary];
    registerUiPluginMetadata(citeSummary);

    const { ctx, channel } = await bootConnectedBridge(
      { scopes: ['session:write', 'mentions:register'] },
      'cite-ext',
      'Cite Extension',
    );
    const deniedChannel = new MessageChannel();
    const bridgeMod = await loadPluginBridgeModule();

    try {
      ctx.ui.registerPage({ id: 'board', title: 'Board', mount() {} });
      ctx.composer.registerMentionSource({
        id: 'issues',
        title: 'Issues',
        search: async () => [{ id: 'ISS-42', label: 'ISS-42 Login timeout' }],
        resolve: async (id: string) => ({
          content: `Issue payload for ${id}: timeout after 30s`,
        }),
      });

      await vi.waitFor(() => {
        expect(useUiPlugins().pages.value.some((p) => p.key === 'cite-ext:board')).toBe(true);
        expect(useUiPlugins().mentionSources.value.some((m) => m.pluginId === 'cite-ext')).toBe(
          true,
        );
      });

      openPluginPage('cite-ext:board');
      expect(useUiPlugins().activePluginPageKey.value).toBe('cite-ext:board');

      await ctx.composer.insertReference({
        label: 'Build #902',
        content: 'Error: ECONNREFUSED 10.0.0.8:5432',
        comment: 'Investigate connection failure',
      });
      expect(useUiPlugins().activePluginPageKey.value).toBeNull();
      expect(insertedQuotes).toEqual([
        {
          quote: {
            text: 'Error: ECONNREFUSED 10.0.0.8:5432',
            source: 'Build #902',
          },
          comment: 'Investigate connection failure',
          focus: true,
        },
      ]);

      await ctx.composer.insertReference({
        mentionId: 'issues',
        itemId: 'ISS-42',
        label: 'ISS-42 Login timeout',
      });
      expect(insertedMentions).toEqual([
        {
          attrs: {
            kind: 'plugin',
            name: 'ISS-42 Login timeout',
            path: 'kimi-code-canary://plugins/cite-ext/issues/ISS-42',
          },
          focus: true,
        },
      ]);

      const resolvedItems = await resolvePromptPluginReferences(
        'Please fix [ISS-42 Login timeout](kimi-code-canary://plugins/cite-ext/issues/ISS-42)',
      );
      expect(resolvedItems).toHaveLength(1);
      expect(resolvedItems[0]?.context).toBe(
        'Issue payload for ISS-42: timeout after 30s',
      );
      const expanded = appendReferencedPluginItems(
        'Please fix [ISS-42 Login timeout](kimi-code-canary://plugins/cite-ext/issues/ISS-42)',
        resolvedItems,
      );
      expect(expanded).toContain('Issue payload for ISS-42: timeout after 30s');

      attachUiPluginPort(
        {
          pluginId: 'no-write-ext',
          displayName: 'No Write Extension',
          version: '1.0.0',
          declaredPermissions: { scopes: [] },
          effectivePermissions: { scopes: [] },
        },
        adaptNodePortForBrowserBridge(deniedChannel.port1),
      );
      const deniedCtx = bridgeMod.createKimiBridge(
        adaptNodePortForBrowserBridge(deniedChannel.port2),
        {
          pluginId: 'no-write-ext',
          effectiveScopes: [],
        },
      );
      await expect(
        deniedCtx.composer.insertReference({ label: 'Blocked', content: 'Denied text' }),
      ).rejects.toThrow(/session:write/);
    } finally {
      unregisterEditor();
      channel.port1.close();
      channel.port2.close();
      deniedChannel.port1.close();
      deniedChannel.port2.close();
    }
  });

  it('keeps unapproved UI plugins from blind-booting with {} and seamlessly boots after user approves in 360px dialog', async () => {
    const uiPlugins = useUiPlugins();
    const unapprovedGov: AppPluginUiGovernance = {
      ...baseGovernance,
      pluginId: 'gated-ext',
      declaredPermissions: { scopes: ['session:read', 'tools:register'] },
      grantedPermissions: {},
      pendingPermissions: { scopes: ['session:read', 'tools:register'] },
      hasPendingPermissions: true,
      effectivePermissions: {},
    };
    const gatedSummary: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'gated-ext',
      displayName: 'Gated Extension',
      version: '1.0.0',
      assetToken: 'asset-tok-gated',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        pages: [{ id: 'home', title: 'Gated Home', icon: 'plugin' }],
        panels: [{ id: 'insp', title: 'Gated Inspector' }],
        sessionCards: [{ id: 'status', title: 'Gated Card', order: 1, collapsed: false }],
        permissions: { scopes: ['session:read', 'tools:register'] },
      },
      uiGovernance: unapprovedGov,
    };

    let currentGov: AppPluginUiGovernance = unapprovedGov;
    const updateGovernanceSpy = vi.fn(async (): Promise<AppPluginUiGovernance> => {
      currentGov = {
        ...unapprovedGov,
        grantedPermissions: { scopes: ['session:read', 'tools:register'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        effectivePermissions: { scopes: ['session:read', 'tools:register'] },
      };
      return currentGov;
    });
    initClientApi(
      createFakeKimiWebApi({
        listPluginsState: vi.fn(async () => ({
          plugins: [{ ...gatedSummary, uiGovernance: currentGov }],
          uiPluginsEnabled: true,
        })),
        updatePluginGovernance: updateGovernanceSpy,
        getPluginAssetUrl: (tok, rel) => `/api/v1/plugin-assets/${tok}/${rel}`,
      }),
    );

    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [gatedSummary];
    teardownUiPlugin('acme-board');
    registerUiPluginMetadata(gatedSummary);

    expect(uiPlugins.pages.value.find((p) => p.key === 'gated-ext:home')?.needsPermissionApproval).toBe(true);
    expect(uiPlugins.panels.value.find((p) => p.key === 'gated-ext:insp')?.needsPermissionApproval).toBe(true);
    expect(uiPlugins.sessionCards.value.find((c) => c.key === 'gated-ext:status')?.needsPermissionApproval).toBe(true);

    openPluginPage('gated-ext:home');
    setActivePluginHostTarget({ pluginId: 'gated-ext', viewKind: 'page', viewId: 'home' });
    uiPlugins.activateSessionHookAndToolPlugins();
    expect(ensurePluginSessionCardFrame('gated-ext:status')).toBeUndefined();
    expect(uiPlugins.hostFrames.value).toHaveLength(0);
    expect(uiPlugins.pluginCrashErrors['gated-ext']).toBeUndefined();

    const approvalPromise = requestPluginPermissionApproval('gated-ext');
    await vi.waitFor(() => {
      expect(uiPlugins.pendingRuntimePermissionRequest.value).not.toBeNull();
    });
    expect(uiPlugins.pendingRuntimePermissionRequest.value?.kind).toBe('plugin-activate');
    uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true, { trustLocalProcess: false });

    await expect(approvalPromise).resolves.toBe(true);
    expect(updateGovernanceSpy).toHaveBeenCalledWith('gated-ext', { approvePermissions: true });
    expect(uiPlugins.pages.value.find((p) => p.key === 'gated-ext:home')?.needsPermissionApproval).toBe(false);
    expect(uiPlugins.hostFrames.value).toHaveLength(1);
    expect(uiPlugins.hostFrames.value[0]?.src).toContain('pluginId=gated-ext');
  });

  it('hot-reloads open views in place without a version bump when updatedAt or titles change, and classifies permission-unapproved vs permission-undeclared', async () => {
    const uiPlugins = useUiPlugins();
    initClientApi(
      createFakeKimiWebApi({
        reportPluginDiagnostic: reportPluginDiagnosticSpy,
        getPluginAssetUrl: (tok, rel) => `/api/v1/plugin-assets/${tok}/${rel}`,
      }),
    );

    const v1Summary: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'hot-ext',
      displayName: 'Hot Extension',
      version: '0.1.0',
      installedAt: '2026-12-22T08:00:00.000Z',
      updatedAt: '2026-12-22T08:00:00.000Z',
      assetToken: 'asset-tok-hot',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        pages: [{ id: 'home', title: 'Draft Title v1' }],
        permissions: { scopes: ['session:read'] },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'hot-ext',
        declaredPermissions: { scopes: ['session:read'] },
        grantedPermissions: { scopes: ['session:read'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        effectivePermissions: { scopes: ['session:read'] },
      },
    };

    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [v1Summary];
    teardownUiPlugin('acme-board');
    registerUiPluginMetadata(v1Summary);
    openPluginPage('hot-ext:home');
    setActivePluginHostTarget({ pluginId: 'hot-ext', viewKind: 'page', viewId: 'home' });

    expect(uiPlugins.hostFrames.value).toHaveLength(1);
    const firstSrc = uiPlugins.hostFrames.value[0]!.src;
    const firstNonce = uiPlugins.pages.value.find((p) => p.key === 'hot-ext:home')!.bootNonce;

    const sameVersionEdited: AppPluginSummary = {
      ...v1Summary,
      updatedAt: '2026-12-22T08:00:02.000Z',
      locallyModified: true,
      ui: {
        ...v1Summary.ui!,
        pages: [{ id: 'home', title: 'Updated Live Title' }],
      },
    };
    usePlugins().state.installed = [sameVersionEdited];
    expect(reloadUiPlugin('hot-ext')).toBe(true);

    expect(uiPlugins.activePluginPageKey.value).toBe('hot-ext:home');
    expect(uiPlugins.activeHostTarget.value).toEqual({
      pluginId: 'hot-ext',
      viewKind: 'page',
      viewId: 'home',
    });
    const updatedPage = uiPlugins.pages.value.find((p) => p.key === 'hot-ext:home')!;
    expect(updatedPage.title).toBe('Updated Live Title');
    expect(updatedPage.bootNonce).toBeGreaterThan(firstNonce);
    expect(uiPlugins.hostFrames.value[0]?.src).not.toBe(firstSrc);

    const ch = new MessageChannel();
    const bridgeMod = await loadPluginBridgeModule();
    try {
      attachUiPluginPort(
        {
          pluginId: 'diag-ext',
          displayName: 'Diag Extension',
          version: '0.1.0',
          declaredPermissions: { scopes: ['session:read'] },
          effectivePermissions: { scopes: [] },
        },
        adaptNodePortForBrowserBridge(ch.port1),
      );
      const diagCtx = bridgeMod.createKimiBridge(adaptNodePortForBrowserBridge(ch.port2), {
        pluginId: 'diag-ext',
        effectiveScopes: [],
      });

      reportPluginDiagnosticSpy.mockClear();
      await expect(diagCtx.session.getCurrent()).rejects.toThrow(/session:read/);
      expect(reportPluginDiagnosticSpy).toHaveBeenCalledWith(
        'diag-ext',
        expect.objectContaining({
          kind: 'permission-unapproved',
          message:
            'session.getCurrent: Scope "session:read" is declared in kimi.plugin.json but not yet approved by the user in plugin settings',
        }),
      );

      reportPluginDiagnosticSpy.mockClear();
      await expect(diagCtx.session.sendPrompt('s1', 'hi')).rejects.toThrow(/session:write/);
      expect(reportPluginDiagnosticSpy).toHaveBeenCalledWith(
        'diag-ext',
        expect.objectContaining({
          kind: 'permission-undeclared',
          message:
            'session.sendPrompt: Scope "session:write" is missing from kimi.plugin.json permissions.scopes',
        }),
      );
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('skips plugin fetches when ui_plugins is disabled and fetches only local installed plugins when enabled', async () => {
    const listMarketplaceSpy = vi.fn(async () => []);
    const listPluginsStateSpy = vi.fn(async () => ({
      plugins: [installedPluginSummary],
      uiPluginsEnabled: true,
      hostVersion: '1.7.2',
    }));
    initClientApi(
      createFakeKimiWebApi({
        listPluginMarketplace: listMarketplaceSpy as never,
        listPluginsState: listPluginsStateSpy as never,
      }),
    );

    const enabledFlag = ref(false);
    const stopHost = startUiPluginHost({
      enabled: () => enabledFlag.value,
    });
    try {
      await nextTick();
      await Promise.resolve();
      expect(listMarketplaceSpy).not.toHaveBeenCalled();
      expect(listPluginsStateSpy).not.toHaveBeenCalled();

      enabledFlag.value = true;
      await nextTick();
      await Promise.resolve();
      await Promise.resolve();
      expect(listMarketplaceSpy).not.toHaveBeenCalled();
      expect(listPluginsStateSpy).toHaveBeenCalledTimes(1);
      expect(listPluginsStateSpy).toHaveBeenCalledWith({ installedOnly: true });
    } finally {
      stopHost();
    }
  });

  it('resolves dynamic "./" custom icons to authenticated plugin asset URLs, inherits top-level plugin icons, gates external https icons by network permissions, and maps panel favicons', async () => {
    const topLevelDataIcon =
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGNpcmNsZSBjeD0iOCIgY3k9IjgiIHI9IjYiLz48L3N2Zz4=';

    const customPluginSummary: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'icon-studio',
      displayName: 'Icon Studio',
      icon: topLevelDataIcon,
      assetToken: 'tok-icon-studio',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        icon: topLevelDataIcon,
        pages: [
          { id: 'inherited-page', title: 'Inherited Page' },
          { id: 'builtin-page', title: 'Builtin Page', icon: 'blocks' },
        ],
        panels: [
          { id: 'inherited-panel', title: 'Inherited Panel' },
        ],
        permissions: {
          network: ['https://cdn.example.com'],
        },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'icon-studio',
        declaredPermissions: { network: ['https://cdn.example.com'] },
        grantedPermissions: { network: ['https://cdn.example.com'] },
        effectivePermissions: { network: ['https://cdn.example.com'] },
      },
    };

    const pluginsComposable = usePlugins();
    pluginsComposable.state.uiPluginsEnabled = true;
    pluginsComposable.state.installed = [customPluginSummary];
    expect(pluginsComposable.installedRows.value.find((r) => r.id === 'icon-studio')?.iconUrl).toBe(
      topLevelDataIcon,
    );

    teardownUiPlugin('acme-board');
    registerUiPluginMetadata(customPluginSummary);

    const uiPlugins = useUiPlugins();
    const inheritedPage = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:inherited-page')!;
    expect(inheritedPage.iconUrl).toBe(topLevelDataIcon);
    expect(inheritedPage.iconName).toBe('plugin');

    const builtinPage = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:builtin-page')!;
    expect(builtinPage.iconName).toBe('blocks');
    expect(builtinPage.iconUrl).toBeUndefined();

    const inheritedPanel = uiPlugins.panels.value.find((p) => p.key === 'icon-studio:inherited-panel')!;
    expect(inheritedPanel.iconUrl).toBe(topLevelDataIcon);
    expect(inheritedPanel.iconName).toBe('plugin');

    const { ctx, channel } = await bootConnectedBridge(
      { network: ['https://cdn.example.com'] },
      'icon-studio',
      'Icon Studio',
    );
    try {
      ctx.ui.registerPage({
        id: 'dynamic-rel',
        title: 'Dynamic Relative SVG',
        icon: './assets/custom.svg',
        mount() {},
      });
      ctx.ui.registerPage({
        id: 'dynamic-inherited',
        title: 'Dynamic Inherited',
        mount() {},
      });
      ctx.ui.registerPage({
        id: 'dynamic-allowed-https',
        title: 'Allowed HTTPS Icon',
        icon: 'https://cdn.example.com/icons/board.png',
        mount() {},
      });
      ctx.ui.registerPage({
        id: 'dynamic-blocked-https',
        title: 'Blocked HTTPS Icon',
        icon: 'https://unlisted.example.com/icons/board.png',
        mount() {},
      });
      ctx.ui.registerPanel({
        id: 'dynamic-panel',
        title: 'Dynamic Panel',
        icon: './assets/panel-icon.webp',
        mount() {},
      });

      await vi.waitFor(() => {
        expect(uiPlugins.pages.value.some((p) => p.key === 'icon-studio:dynamic-rel')).toBe(true);
        expect(uiPlugins.panels.value.some((p) => p.key === 'icon-studio:dynamic-panel')).toBe(true);
      });

      const relPage = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:dynamic-rel')!;
      expect(relPage.iconUrl).toContain('/tok-icon-studio/icon-studio/assets/custom.svg');
      expect(relPage.iconName).toBe('plugin');

      const dynInherited = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:dynamic-inherited')!;
      expect(dynInherited.iconUrl).toBe(topLevelDataIcon);

      const allowedHttps = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:dynamic-allowed-https')!;
      expect(allowedHttps.iconUrl).toBe('https://cdn.example.com/icons/board.png');

      const blockedHttps = uiPlugins.pages.value.find((p) => p.key === 'icon-studio:dynamic-blocked-https')!;
      expect(blockedHttps.iconUrl).toBeUndefined();
      expect(blockedHttps.iconName).toBe('plugin');

      const dynPanel = uiPlugins.panels.value.find((p) => p.key === 'icon-studio:dynamic-panel')!;
      expect(dynPanel.iconUrl).toContain('/tok-icon-studio/icon-studio/assets/panel-icon.webp');

      expect(
        buildPluginTabPresentation({
          pluginId: dynPanel.pluginId,
          panelId: dynPanel.id,
          title: dynPanel.title,
          icon: dynPanel.icon,
          iconUrl: dynPanel.iconUrl,
        }),
      ).toEqual({
        title: 'Dynamic Panel',
        favicon: dynPanel.iconUrl,
      });

      expect(
        buildPluginTabPresentation({
          pluginId: 'icon-studio',
          panelId: 'blocks-panel',
          title: 'Blocks Panel',
          icon: 'blocks',
        }),
      ).toEqual({
        title: 'Blocks Panel',
        icon: 'blocks',
      });

      expect(
        resolvePluginContributionIcon({
          pluginId: 'icon-studio',
          rawIcon: './../escape.svg',
          assetToken: 'tok-icon-studio',
        }),
      ).toEqual({
        icon: undefined,
        iconName: 'plugin',
      });
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('forwards redirect mode on ctx.net.fetch, aborts in-flight RPCs immediately via AbortSignal, and clears crash state via dismissPluginCrashError', async () => {
    let releaseHangingFetch: (() => void) | null = null;
    pluginNetFetchSpy.mockImplementation(
      (
        _pluginId: string,
        input: {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
          timeoutMs?: number;
          redirect?: 'follow' | 'manual' | 'error';
        },
      ) => {
        if (input.url === 'https://api.example.com/auth/login') {
          return Promise.resolve({
            status: 302,
            statusText: 'Found',
            headers: {
              location: 'https://auth.example.com/authorize?client=1',
              'set-cookie': 'sid=xyz; Path=/; HttpOnly',
            },
            bodyText: '',
          });
        }
        if (input.url === 'https://api.example.com/slow') {
          return new Promise<{
            status: number;
            statusText: string;
            headers: Record<string, string>;
            bodyText: string;
          }>((resolve) => {
            releaseHangingFetch = () => {
              resolve({
                status: 200,
                statusText: 'OK',
                headers: {},
                bodyText: 'late',
              });
            };
          });
        }
        return Promise.resolve({
          status: 200,
          statusText: 'OK',
          headers: {},
          bodyText: 'ok',
        });
      },
    );

    const { ctx, channel } = await bootConnectedBridge();
    try {
      const manualRes = await ctx.net.fetch('https://api.example.com/auth/login', {
        redirect: 'manual',
      });
      expect(manualRes.status).toBe(302);
      expect(manualRes.headers.get('location')).toBe('https://auth.example.com/authorize?client=1');
      expect(manualRes.headers.get('set-cookie')).toBe('sid=xyz; Path=/; HttpOnly');
      expect(pluginNetFetchSpy).toHaveBeenCalledWith(
        'acme-board',
        expect.objectContaining({
          url: 'https://api.example.com/auth/login',
          redirect: 'manual',
        }),
      );

      const reqObj = new Request('https://api.example.com/auth/login', { redirect: 'error' });
      await ctx.net.fetch(reqObj);
      expect(pluginNetFetchSpy).toHaveBeenCalledWith(
        'acme-board',
        expect.objectContaining({
          url: 'https://api.example.com/auth/login',
          redirect: 'error',
        }),
      );

      const preAborted = new AbortController();
      preAborted.abort(new DOMException('Pre-aborted by plugin', 'AbortError'));
      const callCountBeforePreAbort = pluginNetFetchSpy.mock.calls.length;
      await expect(
        ctx.net.fetch('https://api.example.com/slow', { signal: preAborted.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(pluginNetFetchSpy.mock.calls.length).toBe(callCountBeforePreAbort);

      const inFlightController = new AbortController();
      const pendingFetch = ctx.net.fetch('https://api.example.com/slow', {
        signal: inFlightController.signal,
      });
      await vi.waitFor(() => {
        expect(releaseHangingFetch).not.toBeNull();
      });

      inFlightController.abort();
      await expect(pendingFetch).rejects.toMatchObject({ name: 'AbortError' });
      releaseHangingFetch?.();

      const cleanController = new AbortController();
      const removeSpy = vi.spyOn(cleanController.signal, 'removeEventListener');
      const okRes = await ctx.net.fetch('https://api.example.com/fast', {
        signal: cleanController.signal,
      });
      expect(okRes.status).toBe(200);
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));

      const uiPlugins = useUiPlugins();
      uiPlugins.reportPluginSandboxCrash('acme-board', 'Transient network initialization error');
      expect(uiPlugins.pluginCrashErrors['acme-board']).toBe(
        'Transient network initialization error',
      );
      uiPlugins.dismissPluginCrashError('acme-board');
      expect(uiPlugins.pluginCrashErrors['acme-board']).toBeUndefined();
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('auto-approves newly added sandbox permissions on reloadPluginSandbox for locallyModified plugins without auto-trusting local-process', async () => {
    const modifiedProc: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'git-proc-ext',
      displayName: 'Git Proc Ext',
      source: 'git',
      originalSource: 'https://git.example.com/acme/git-proc-ext.git',
      locallyModified: true,
      trustLevel: 'local-process',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'home', title: 'Git Proc' }],
        permissions: { scopes: ['session:read', 'workspace:read'] },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'git-proc-ext',
        trustLevel: 'local-process',
        localProcessTrusted: false,
        declaredPermissions: { scopes: ['session:read', 'workspace:read'] },
        grantedPermissions: { scopes: ['session:read'] },
        pendingPermissions: { scopes: ['workspace:read'] },
        hasPendingPermissions: true,
        effectivePermissions: { scopes: ['session:read'] },
      },
    };

    const reloadPluginSpy = vi.fn(async () => ({ ok: true as const }));
    const updateGovernanceSpy = vi.fn(async () => ({
      ...modifiedProc.uiGovernance!,
      grantedPermissions: { scopes: ['session:read', 'workspace:read'] },
      pendingPermissions: {},
      hasPendingPermissions: true,
      localProcessTrusted: false,
    }));

    initClientApi(
      createFakeKimiWebApi({
        reloadPlugin: reloadPluginSpy,
        listPluginsState: vi.fn(async () => ({
          plugins: [modifiedProc],
          uiPluginsEnabled: true,
        })),
        updatePluginGovernance: updateGovernanceSpy,
      }),
    );

    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [modifiedProc];

    await expect(reloadPluginSandbox('git-proc-ext')).resolves.toBe(true);
    expect(reloadPluginSpy).toHaveBeenCalledExactlyOnceWith('git-proc-ext');
    expect(updateGovernanceSpy).toHaveBeenCalledExactlyOnceWith('git-proc-ext', {
      approvePermissions: true,
    });
  });

  it('silently records startup baseline pending fingerprints, auto-prompts once on WS plugin changes or dev tool output, suppresses during foreground install flows, and disables initial-unapproved plugins on cancel while preserving delta-cancelled running plugins', async () => {
    const uiPlugins = useUiPlugins();
    let capturedBridgeHandlers: PluginWsBridgeHandlers | null = null;
    setEventConn({
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      setDebugContext: vi.fn(),
      watchTaskOutput: vi.fn(),
      unwatchTaskOutput: vi.fn(),
      stopTask: vi.fn(),
      backgroundTask: vi.fn(),
      setPluginBridgeHandlers: (handlers) => {
        capturedBridgeHandlers = handlers;
      },
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    } as unknown as KimiEventConnection);

    const legacyPending: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'legacy-unapproved',
      displayName: 'Legacy Unapproved',
      enabled: true,
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        pages: [{ id: 'home', title: 'Legacy' }],
        permissions: { scopes: ['session:read'] },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'legacy-unapproved',
        declaredPermissions: { scopes: ['session:read'] },
        grantedPermissions: {},
        pendingPermissions: { scopes: ['session:read'] },
        hasPendingPermissions: true,
        effectivePermissions: {},
      },
    };

    let serverPlugins: AppPluginSummary[] = [legacyPending];
    const setPluginEnabledSpy = vi.fn(async (id: string, enabled: boolean) => {
      serverPlugins = serverPlugins.map((item) =>
        item.id === id ? { ...item, enabled } : item,
      );
      return { ok: true as const };
    });
    const updateGovernanceSpy = vi.fn(async (id: string) => {
      const hit = serverPlugins.find((p) => p.id === id)!;
      const approvedGov: AppPluginUiGovernance = {
        ...hit.uiGovernance!,
        grantedPermissions: hit.uiGovernance!.declaredPermissions,
        pendingPermissions: {},
        hasPendingPermissions: false,
        effectivePermissions: hit.uiGovernance!.declaredPermissions,
      };
      serverPlugins = serverPlugins.map((p) =>
        p.id === id ? { ...p, uiGovernance: approvedGov } : p,
      );
      return approvedGov;
    });

    initClientApi(
      createFakeKimiWebApi({
        listPluginsState: vi.fn(async () => ({
          plugins: serverPlugins,
          uiPluginsEnabled: true,
        })),
        setPluginEnabled: setPluginEnabledSpy,
        updatePluginGovernance: updateGovernanceSpy,
        getPluginAssetUrl: (tok, rel) => `/api/v1/plugin-assets/${tok}/${rel}`,
      }),
    );

    usePlugins().state.installed = [];
    usePlugins().state.loaded = false;

    const stopHost = startUiPluginHost({
      enabled: () => true,
      theme: () => 'light',
      locale: () => 'en',
    });

    try {
      await vi.waitFor(() => {
        expect(usePlugins().state.loaded).toBe(true);
      });
      await nextTick();
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toBeNull();
      expect(capturedBridgeHandlers?.onPluginsChanged).toBeTypeOf('function');

      const foregroundPending: AppPluginSummary = {
        ...legacyPending,
        id: 'fg-dialog-plugin',
        displayName: 'Foreground Plugin',
        uiGovernance: {
          ...legacyPending.uiGovernance!,
          pluginId: 'fg-dialog-plugin',
        },
      };
      const releaseFg = beginForegroundPluginInstallFlow();
      serverPlugins = [legacyPending, foregroundPending];
      capturedBridgeHandlers!.onPluginsChanged!();
      await vi.waitFor(() => {
        expect(usePlugins().state.installed.some((p) => p.id === 'fg-dialog-plugin')).toBe(true);
      });
      releaseFg();
      await nextTick();
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toBeNull();

      const cliRemotePending: AppPluginSummary = {
        ...legacyPending,
        id: 'cli-remote-ext',
        displayName: 'CLI Remote Ext',
        source: 'zip-url',
        uiGovernance: {
          ...legacyPending.uiGovernance!,
          pluginId: 'cli-remote-ext',
        },
      };
      serverPlugins = [legacyPending, foregroundPending, cliRemotePending];
      capturedBridgeHandlers!.onPluginsChanged!();

      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value?.pluginId).toBe('cli-remote-ext');
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(false);

      await vi.waitFor(() => {
        expect(setPluginEnabledSpy).toHaveBeenCalledWith('cli-remote-ext', false);
      });
      await nextTick();
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toBeNull();

      capturedBridgeHandlers!.onPluginsChanged!();
      await nextTick();
      expect(uiPlugins.pendingRuntimePermissionRequest.value).toBeNull();

      const deltaRunningPlugin: AppPluginSummary = {
        ...installedPluginSummary,
        id: 'delta-running-ext',
        displayName: 'Delta Running Ext',
        enabled: true,
        ui: {
          apiVersion: 1,
          main: './dist/index.js',
          entryPath: 'dist/index.js',
          pages: [{ id: 'home', title: 'Delta' }],
          permissions: { scopes: ['session:read', 'workspace:read'] },
        },
        uiGovernance: {
          ...baseGovernance,
          pluginId: 'delta-running-ext',
          declaredPermissions: { scopes: ['session:read', 'workspace:read'] },
          grantedPermissions: { scopes: ['session:read'] },
          pendingPermissions: { scopes: ['workspace:read'] },
          hasPendingPermissions: true,
          effectivePermissions: { scopes: ['session:read'] },
        },
      };
      setPluginEnabledSpy.mockClear();
      serverPlugins = [legacyPending, deltaRunningPlugin];
      await syncUiPluginFromDevToolOutput(JSON.stringify({ pluginId: 'delta-running-ext' }));

      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value?.pluginId).toBe('delta-running-ext');
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(false);
      await nextTick();
      await Promise.resolve();
      expect(setPluginEnabledSpy).not.toHaveBeenCalled();
      expect(
        usePlugins().state.installed.find((p) => p.id === 'delta-running-ext')?.enabled,
      ).toBe(true);
    } finally {
      stopHost();
    }
  });

  it('registers custom marketplace pages without duplicating left-rail pages, rejects undeclared marketplaceIds, eager-boots marketplace plugins, and supports ctx.plugins.exportPackage', async () => {
    const exportPackageSpy = vi.fn(async (pluginId: string) => ({
      pluginId,
      version: '1.3.0',
      fileName: `${pluginId}-1.3.0.zip`,
      zipBase64: 'UEsFBgAAAAAAAAAAAAAAAA==',
      sizeBytes: 22,
    }));

    const hubPluginSummary: AppPluginSummary = {
      ...installedPluginSummary,
      id: 'team-hub',
      displayName: 'Team Hub',
      version: '1.0.0',
      assetToken: 'token-team-hub',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        pages: [
          { id: 'bound-static-hub', title: 'Static Hub' },
          { id: 'regular-sidebar-page', title: 'Regular Page' },
        ],
        marketplaces: [
          {
            id: 'team-catalog',
            title: 'Team Hub',
            url: 'https://catalog.example.com/marketplace.json',
          },
          {
            id: 'ops-catalog',
            title: 'Ops Hub',
            url: 'https://catalog.example.com/ops.json',
            page: 'bound-static-hub',
          },
        ],
        permissions: { scopes: ['plugins:manage'] },
      },
      uiGovernance: {
        ...baseGovernance,
        pluginId: 'team-hub',
        declaredPermissions: { scopes: ['plugins:manage'] },
        grantedPermissions: { scopes: ['plugins:manage'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        effectivePermissions: { scopes: ['plugins:manage'] },
      },
    };

    initClientApi(
      createFakeKimiWebApi({
        listPlugins: vi.fn(async () => [hubPluginSummary]),
        exportPluginPackage: exportPackageSpy,
      }),
    );

    const uiPlugins = useUiPlugins();
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [hubPluginSummary];
    registerUiPluginMetadata(hubPluginSummary);

    expect(uiPlugins.hostFrames.value.some((f) => f.pluginId === 'team-hub')).toBe(true);
    expect(uiPlugins.pages.value.map((p) => p.id)).toEqual(['regular-sidebar-page']);
    expect(
      uiPlugins.marketplacePages.value.some(
        (m) => m.pluginId === 'team-hub' && m.marketplaceId === 'ops-catalog',
      ),
    ).toBe(true);

    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const container = {
      innerHTML: '',
      replaceChildren: vi.fn(function (this: { innerHTML: string }) {
        this.innerHTML = '';
      }),
    };
    const hubCtx = createKimiBridge(
      adaptNodePortForBrowserBridge(channel.port2),
      {
        pluginId: 'team-hub',
        version: '1.0.0',
        effectiveScopes: ['plugins:manage'],
        declaredMarketplaceIds: ['team-catalog', 'ops-catalog'],
      },
      container,
    );
    attachUiPluginPort(
      {
        pluginId: 'team-hub',
        displayName: 'Team Hub',
        version: '1.0.0',
        manifest: hubPluginSummary.ui,
        declaredPermissions: { scopes: ['plugins:manage'] },
        effectivePermissions: { scopes: ['plugins:manage'] },
      },
      adaptNodePortForBrowserBridge(channel.port1),
    );

    try {
      expect(() =>
        hubCtx.ui.registerMarketplacePage('foreign-catalog', { mount() {} }),
      ).toThrow(/does not declare marketplace "foreign-catalog"/);

      await vi.waitFor(() => {
        expect(
          (uiPlugins.pluginDiagnostics['team-hub'] ?? []).some(
            (d) =>
              d.method === 'ui.registerMarketplacePage' &&
              d.message.includes('foreign-catalog'),
          ),
        ).toBe(true);
      });

      let mountedCount = 0;
      let unmountedCount = 0;
      const disp = hubCtx.ui.registerMarketplacePage('team-catalog', {
        mount(el: { innerHTML: string }) {
          mountedCount += 1;
          el.innerHTML = '<div>Custom Team Hub Catalog</div>';
          return () => {
            unmountedCount += 1;
          };
        },
      });

      await vi.waitFor(() => {
        expect(
          uiPlugins.marketplacePages.value.some(
            (m) => m.pluginId === 'team-hub' && m.marketplaceId === 'team-catalog' && m.hasMount,
          ),
        ).toBe(true);
      });
      expect(uiPlugins.pages.value.some((p) => p.id === 'team-catalog')).toBe(false);
      expect(uiPlugins.pages.value.some((p) => p.id === 'bound-static-hub')).toBe(false);

      uiPlugins.setActivePluginHostTarget({
        pluginId: 'team-hub',
        viewKind: 'marketplacePage',
        viewId: 'team-catalog',
      });
      await vi.waitFor(() => {
        expect(mountedCount).toBe(1);
        expect(container.innerHTML).toContain('Custom Team Hub Catalog');
      });
      await hubCtx.permissions.contains({});

      uiPlugins.setActivePluginHostTarget(null);
      await vi.waitFor(() => {
        expect(unmountedCount).toBe(1);
      });

      disp.dispose();
      await vi.waitFor(() => {
        expect(
          uiPlugins.marketplacePages.value.some(
            (m) => m.pluginId === 'team-hub' && m.marketplaceId === 'team-catalog',
          ),
        ).toBe(false);
      });

      const exportedById = await hubCtx.plugins.exportPackage('acme-notes');
      expect(exportedById).toEqual({
        pluginId: 'acme-notes',
        version: '1.3.0',
        fileName: 'acme-notes-1.3.0.zip',
        zipBase64: 'UEsFBgAAAAAAAAAAAAAAAA==',
        sizeBytes: 22,
      });
      const exportedByObj = await hubCtx.plugins.exportPackage({ pluginId: 'acme-board' });
      expect(exportedByObj.pluginId).toBe('acme-board');
      expect(exportPackageSpy).toHaveBeenCalledTimes(2);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('validates, deduplicates, caps at 2, and routes SessionCard header actions via single headerActions state', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevMessageChannel = (globalThis as { MessageChannel?: unknown }).MessageChannel;
    const windowListeners = new Set<(ev: unknown) => void>();
    (globalThis as { window?: unknown }).window = {
      location: { pathname: '/', search: '', origin: 'http://127.0.0.1:4173' },
      addEventListener: (t: string, fn: (ev: unknown) => void) => { if (t === 'message') windowListeners.add(fn); },
      removeEventListener: (t: string, fn: (ev: unknown) => void) => { if (t === 'message') windowListeners.delete(fn); },
    };
    (globalThis as { MessageChannel?: unknown }).MessageChannel = class {
      raw = new MessageChannel();
      port1 = adaptNodePortForBrowserBridge(this.raw.port1);
      port2 = adaptNodePortForBrowserBridge(this.raw.port2);
    };
    const fakeCardWindow = {
      initPayload: null as Record<string, unknown> | null,
      transferredPort: null as PluginMessagePortLike | null,
      postMessage(payload: Record<string, unknown>, _origin: string, ports?: PluginMessagePortLike[]) {
        this.initPayload = payload;
        this.transferredPort = ports?.[0] ?? null;
      },
    };
    const primaryChannel = new MessageChannel();
    const stopHost = startUiPluginHost();
    try {
      const uiPlugins = useUiPlugins();
      const { createKimiBridge } = await loadPluginBridgeModule();
      const cardPlugin: AppPluginSummary = {
        ...installedPluginSummary,
        id: 'card-actions-ext',
        assetToken: 'asset-tok-card-actions',
        ui: { apiVersion: 1, icon: './manifest-icon.png', main: './dist/index.js', entryPath: 'dist/index.js', permissions: {}, sessionCards: [{ id: 'prs', title: 'Pull Requests', order: 1, collapsed: true }] },
      };
      usePlugins().state.installed = [cardPlugin];
      attachUiPluginPort(
        { pluginId: 'card-actions-ext', displayName: 'Card Actions Ext', icon: './manifest-icon.png', assetToken: 'asset-tok-card-actions', manifest: cardPlugin.ui, effectivePermissions: {} },
        adaptNodePortForBrowserBridge(primaryChannel.port1),
      );
      const primaryCtx = createKimiBridge(adaptNodePortForBrowserBridge(primaryChannel.port2), { pluginId: 'card-actions-ext', version: '0.1.0' });
      const clicks: string[] = [];
      primaryCtx.ui.registerSessionCard({
        id: 'prs',
        title: 'Pull Requests',
        actions: [
          { id: 'bad-png', icon: './icons/solid.png', title: 'Bitmap' },
          { id: 'bad-ext', icon: 'https://example.com/icon.svg', title: 'External' },
          { id: 'bad-trav', icon: './../evil.svg', title: 'Traversal' },
          { id: 'empty', icon: '', title: 'Empty' },
          { id: 'sync', icon: './icons/sync.svg', title: 'Sync PRs', onClick: () => clicks.push('primary:sync') },
          { id: 'sync', icon: 'refresh', title: 'Duplicate ID', onClick: () => clicks.push('dup') },
          { id: 'open', icon: 'external-link', title: 'Open Board', onClick: () => clicks.push('primary:open') },
          { id: 'third', icon: 'plus', title: 'Overflow', onClick: () => clicks.push('third') },
        ],
      });

      const getCard = () => uiPlugins.sessionCards.value.find((c) => c.key === 'card-actions-ext:prs');
      await vi.waitFor(() => expect(getCard()?.headerActions).toHaveLength(2));
      expect(getCard()!.headerActions![0]!.iconUrl).toContain('card-actions-ext/icons/sync.svg');
      expect(getCard()!.headerActions![1]!.iconName).toBe('external-link');
      await triggerPluginSessionCardAction('card-actions-ext', getCard()!.headerActions![0]!.targetId);
      expect(clicks).toEqual(['primary:sync']);

      const frameUrl = ensurePluginSessionCardFrame('card-actions-ext:prs')!;
      const nonce = new URL(frameUrl, 'http://127.0.0.1:4173').searchParams.get('nonce')!;
      registerSessionCardIframeWindow('card-actions-ext:prs', fakeCardWindow as unknown as Window);
      for (const fn of windowListeners) {
        fn({ data: { type: 'kimi.plugin.card.ready', pluginId: 'card-actions-ext', cardId: 'prs', nonce }, source: fakeCardWindow });
      }
      const frameCtx = createKimiBridge(
        fakeCardWindow.transferredPort! as unknown as WorkerMessagePort,
        fakeCardWindow.initPayload!,
        { innerHTML: '', replaceChildren() { this.innerHTML = ''; } },
      );
      frameCtx.ui.registerSessionCard({
        id: 'prs',
        mount() {
          void frameCtx.ui.sessionCard.setActions([
            { id: 'sync', icon: 'refresh-cw', title: 'Frame Sync', onClick: () => clicks.push('frame:sync') },
          ]);
        },
      });
      await (frameCtx as unknown as { __awaitPendingCardMounts: () => Promise<void> }).__awaitPendingCardMounts();
      await vi.waitFor(() => expect(getCard()?.headerActions?.[0]?.title).toBe('Frame Sync'));
      expect(getCard()!.headerActions![0]!.iconName).toBe('refresh');
      await triggerPluginSessionCardAction('card-actions-ext', getCard()!.headerActions![0]!.targetId);
      expect(clicks).toEqual(['primary:sync', 'frame:sync']);

      await frameCtx.ui.sessionCard.setActions([
        { id: 'sync', icon: 'refresh', title: 'Busy', loading: true, onClick: () => clicks.push('blocked') },
      ]);
      await vi.waitFor(() => expect(getCard()?.headerActions?.[0]?.loading).toBe(true));
      await triggerPluginSessionCardAction('card-actions-ext', getCard()!.headerActions![0]!.targetId);
      expect(clicks).toEqual(['primary:sync', 'frame:sync']);

      await frameCtx.ui.sessionCard.setActions([
        { id: 'sync', icon: 'refresh', title: 'Sync Ready', onClick: () => clicks.push('frame:ready') },
      ]);
      await vi.waitFor(() => expect(getCard()?.headerActions?.[0]?.title).toBe('Sync Ready'));

      teardownPluginSessionCardFrame('card-actions-ext:prs');
      expect(getCard()?.headerActions).toHaveLength(1);
      expect(getCard()?.headerActions?.[0]?.title).toBe('Sync Ready');
      await triggerPluginSessionCardAction('card-actions-ext', getCard()!.headerActions![0]!.targetId);
      expect(clicks).toEqual(['primary:sync', 'frame:sync', 'primary:sync']);

      const headerCard = primaryCtx.ui.registerSessionCard({ id: 'header', title: 'Header Card' });
      headerCard.update({ actions: [{ id: 'body-btn', label: 'Body', onClick: () => clicks.push('header:body') }] });
      await triggerPluginSessionCardAction('card-actions-ext', getCard()!.headerActions![0]!.targetId);
      await triggerPluginSessionCardAction('card-actions-ext', 'header:body-btn');
      expect(clicks).toEqual(['primary:sync', 'frame:sync', 'primary:sync', 'primary:sync', 'header:body']);
    } finally {
      stopHost();
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { MessageChannel?: unknown }).MessageChannel = prevMessageChannel;
      primaryChannel.port1.close();
      primaryChannel.port2.close();
      fakeCardWindow.transferredPort?.close?.();
    }
  });

  it('supports ctx.ui.openBrowser over MessageChannel with loopback wildcard permissions, host port SSRF blocking, tabKey/title/muted forwarding, and Web fallback', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeApi = createFakeKimiWebApi();
    fakeApi.getPluginAssetUrl = (pluginId, relPath) =>
      `http://127.0.0.1:54123/api/v1/plugins/${pluginId}/assets/${relPath}`;
    fakeApi.pluginNetFetch = pluginNetFetchSpy;
    fakeApi.reportPluginDiagnostic = reportPluginDiagnosticSpy;
    initClientApi(fakeApi);

    (globalThis as { window?: unknown }).window = {
      location: {
        href: 'http://127.0.0.1:4173/workspace',
        origin: 'http://127.0.0.1:4173',
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const openBrowserCalls: Array<Record<string, unknown>> = [];
    const openExternalCalls: string[] = [];
    const audioConfirmPrompts: Array<Record<string, unknown>> = [];
    const mutedPlugins: string[] = [];
    const simulatedOpenTabKeys = new Set<string>();
    const simulatedUserMutedKeys = new Set<string>();
    let simulatedPluginTabCount = 0;
    let nextAudioConfirmDecision = false;
    let waitNextConfirmPrompt: {
      entered: Promise<void>;
      resolveDecision: (decision: boolean) => void;
    } | null = null;
    const armDeferredConfirmPrompt = () => {
      let markEntered!: () => void;
      let resolveDecision!: (decision: boolean) => void;
      const entered = new Promise<void>((r) => {
        markEntered = r;
      });
      const decisionPromise = new Promise<boolean>((r) => {
        resolveDecision = r;
      });
      waitNextConfirmPrompt = {
        entered,
        resolveDecision,
      };
      return { markEntered, decisionPromise };
    };
    let pendingDeferredConfirm: ReturnType<typeof armDeferredConfirmPrompt> | null = null;
    let simulateWebFallback = false;

    configureUiPluginHostDelegates({
      countPluginBrowserTabs: () => ({
        count: simulatedPluginTabCount,
        hasTabKey: (key) => simulatedOpenTabKeys.has(key),
        isTabUserMuted: (key) => simulatedUserMutedKeys.has(key),
      }),
      confirmPluginBrowserAudio: async (input) => {
        audioConfirmPrompts.push({ ...input });
        if (pendingDeferredConfirm !== null) {
          const current = pendingDeferredConfirm;
          pendingDeferredConfirm = null;
          current.markEntered();
          return current.decisionPromise;
        }
        return nextAudioConfirmDecision;
      },
      mutePluginBrowserTabs: (pid) => {
        mutedPlugins.push(pid);
      },
      openBrowser: async (input) => {
        openBrowserCalls.push({ ...input });
        if (input.pluginTabKey) {
          if (!simulatedOpenTabKeys.has(input.pluginTabKey)) {
            simulatedOpenTabKeys.add(input.pluginTabKey);
            simulatedPluginTabCount += 1;
          }
          if (input.clearUserMuteOverride) {
            simulatedUserMutedKeys.delete(input.pluginTabKey);
          }
        } else if (!simulateWebFallback) {
          simulatedPluginTabCount += 1;
        }
        return simulateWebFallback ? { fallbackExternal: true } : { fallbackExternal: false };
      },
      openExternal: async (url) => {
        openExternalCalls.push(url);
      },
    });

    const { createKimiBridge } = await loadPluginBridgeModule();
    const channel = new MessageChannel();
    const studioCtx = createKimiBridge(
      adaptNodePortForBrowserBridge(channel.port2),
      {
        pluginId: 'studio-plugin',
        version: '0.1.0',
      },
    );
    attachUiPluginPort(
      {
        pluginId: 'studio-plugin',
        displayName: 'Studio Plugin',
        version: '0.1.0',
        manifest: { main: './dist/index.js', entryPath: 'dist/index.js' },
        declaredPermissions: {
          network: ['http://127.0.0.1:*', 'http://localhost:*', 'https://docs.example.com'],
        },
        effectivePermissions: {
          network: ['http://127.0.0.1:*', 'http://localhost:*', 'https://docs.example.com'],
        },
      },
      adaptNodePortForBrowserBridge(channel.port1),
    );

    try {
      await expect(studioCtx.ui.openBrowser('')).rejects.toThrow(/non-empty http\(s\) URL/);
      await expect(studioCtx.ui.openBrowser('http://127.0.0.1:49750', [])).rejects.toThrow(
        /options must be an object/,
      );
      await expect(studioCtx.ui.openBrowser('javascript:alert(1)')).rejects.toThrow(
        /only permits http\(s\) URLs/,
      );
      await expect(studioCtx.ui.openBrowser('file:///etc/passwd')).rejects.toThrow(
        /only permits http\(s\) URLs/,
      );
      await expect(studioCtx.ui.openBrowser('data:text/html,<h1>hi</h1>')).rejects.toThrow(
        /only permits http\(s\) URLs/,
      );
      await expect(
        studioCtx.ui.openBrowser('http://user:secret@127.0.0.1:49750/studio'),
      ).rejects.toThrow(/credentials/);

      await expect(studioCtx.ui.openBrowser('https://unlisted.example.org/app')).rejects.toThrow(
        /not permitted/,
      );

      for (const protectedUrl of [
        'http://127.0.0.1:54123/api/v1/sessions',
        'http://localhost:54123/api/v1/meta',
        'http://127.0.0.1:4173/workspace',
        'http://127.0.0.1:10086/status',
      ]) {
        await expect(studioCtx.ui.openBrowser(protectedUrl)).rejects.toThrow(
          /protected host origin/,
        );
        await expect(studioCtx.net.fetch(protectedUrl)).rejects.toThrow(
          /protected host loopback port/,
        );
      }

      expect(
        await studioCtx.permissions.contains({
          network: ['http://127.0.0.1:49750', 'http://localhost:49750'],
        }),
      ).toBe(true);
      expect(
        await studioCtx.permissions.contains({
          network: ['http://127.0.0.1:54123'],
        }),
      ).toBe(false);

      nextAudioConfirmDecision = false;
      await studioCtx.ui.openBrowser('http://127.0.0.1:49750/s/tok1', {
        tabKey: 'studio',
        title: 'Studio Workbench',
        muted: false,
      });
      expect(audioConfirmPrompts).toEqual([
        {
          pluginId: 'studio-plugin',
          pluginDisplayName: 'Studio Plugin',
          origin: 'http://127.0.0.1:49750',
          url: 'http://127.0.0.1:49750/s/tok1',
          remuteOverride: false,
        },
      ]);
      expect(getPluginBrowserAudioConsent('studio-plugin')).toBe('denied');
      expect(openBrowserCalls[0]).toEqual({
        url: 'http://127.0.0.1:49750/s/tok1',
        pluginId: 'studio-plugin',
        tabKey: 'studio',
        pluginTabKey: 'studio-plugin:studio',
        title: 'Studio Workbench',
        activate: true,
        muted: true,
      });

      await studioCtx.ui.openBrowser('http://127.0.0.1:49750/s/tok1/retry', {
        tabKey: 'studio',
        muted: false,
      });
      expect(audioConfirmPrompts).toHaveLength(1);
      expect(openBrowserCalls[1]).toMatchObject({
        url: 'http://127.0.0.1:49750/s/tok1/retry',
        activate: true,
        muted: true,
      });

      vi.useFakeTimers();
      try {
        vi.advanceTimersByTime(31_000);
        nextAudioConfirmDecision = true;
        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/s/tok2', {
          tabKey: 'studio',
          title: 'Studio Workbench',
          requestAudio: true,
        });
        expect(audioConfirmPrompts).toHaveLength(2);
        expect(getPluginBrowserAudioConsent('studio-plugin')).toBe('granted');
        expect(openBrowserCalls[2]).toEqual({
          url: 'http://127.0.0.1:49750/s/tok2',
          pluginId: 'studio-plugin',
          tabKey: 'studio',
          pluginTabKey: 'studio-plugin:studio',
          title: 'Studio Workbench',
          activate: true,
          muted: false,
          clearUserMuteOverride: true,
        });

        await studioCtx.ui.openBrowser('http://localhost:49750/s/tok2/bg', {
          tabKey: 'studio',
          activate: false,
          muted: false,
        });
        expect(audioConfirmPrompts).toHaveLength(2);
        expect(openBrowserCalls[3]).toEqual({
          url: 'http://localhost:49750/s/tok2/bg',
          pluginId: 'studio-plugin',
          tabKey: 'studio',
          pluginTabKey: 'studio-plugin:studio',
          activate: false,
          muted: true,
        });

        simulatedUserMutedKeys.add('studio-plugin:studio');
        nextAudioConfirmDecision = false;
        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/s/tok2/after-user-mute', {
          tabKey: 'studio',
          muted: false,
        });
        expect(audioConfirmPrompts).toHaveLength(3);
        expect(audioConfirmPrompts[2]).toMatchObject({
          pluginId: 'studio-plugin',
          remuteOverride: true,
        });
        expect(openBrowserCalls[4]).toMatchObject({
          url: 'http://127.0.0.1:49750/s/tok2/after-user-mute',
          muted: true,
        });

        vi.advanceTimersByTime(11_000);
        setPluginBrowserAudioConsent('studio-plugin', 'revoked');
        expect(mutedPlugins).toEqual(['studio-plugin']);
        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/s/tok3', {
          tabKey: 'studio',
          muted: false,
        });
        expect(audioConfirmPrompts).toHaveLength(3);
        expect(openBrowserCalls[5]).toMatchObject({
          url: 'http://127.0.0.1:49750/s/tok3',
          muted: true,
        });

        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/tab-2', { tabKey: 'tab-2' });
        expect(openBrowserCalls[6]).toMatchObject({
          url: 'http://127.0.0.1:49750/tab-2',
          tabKey: 'tab-2',
          muted: true,
        });
        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/tab-3', { tabKey: 'tab-3' });
        expect(openBrowserCalls[7]).toMatchObject({
          url: 'http://127.0.0.1:49750/tab-3',
          tabKey: 'tab-3',
          muted: true,
        });
        expect(simulatedPluginTabCount).toBe(3);

        await expect(
          studioCtx.ui.openBrowser('http://127.0.0.1:49750/tab-4', { tabKey: 'tab-4' }),
        ).rejects.toThrow(/already has 3 open built-in browser tabs/);

        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/tab-2-reused', { tabKey: 'tab-2' });
        expect(openBrowserCalls[8]).toMatchObject({
          url: 'http://127.0.0.1:49750/tab-2-reused',
          tabKey: 'tab-2',
          muted: true,
        });
        expect(simulatedPluginTabCount).toBe(3);

        await expect(
          studioCtx.ui.openBrowser('http://127.0.0.1:49750/rate-exceeded', { tabKey: 'tab-2' }),
        ).rejects.toThrow(/rate limit/);

        vi.advanceTimersByTime(45_000);
        setPluginBrowserAudioConsent('studio-plugin', undefined);

        pendingDeferredConfirm = armDeferredConfirmPrompt();
        const longWaitControl = waitNextConfirmPrompt!;
        const longModalPending = studioCtx.ui.openBrowser('http://127.0.0.1:49750/long-wait', {
          tabKey: 'tab-2',
          muted: false,
        });
        await longWaitControl.entered;
        vi.advanceTimersByTime(45_000);
        longWaitControl.resolveDecision(true);
        await longModalPending;
        expect(getPluginBrowserAudioConsent('studio-plugin')).toBe('granted');
        expect(openBrowserCalls[9]).toMatchObject({
          url: 'http://127.0.0.1:49750/long-wait',
          tabKey: 'tab-2',
          muted: false,
        });

        await studioCtx.ui.openBrowser('http://127.0.0.1:49750/default-still-muted', {
          tabKey: 'tab-2',
        });
        expect(openBrowserCalls[10]).toMatchObject({
          url: 'http://127.0.0.1:49750/default-still-muted',
          tabKey: 'tab-2',
          muted: true,
        });

        setPluginBrowserAudioConsent('studio-plugin', undefined);
        const callCountBeforeAbort = openBrowserCalls.length;
        pendingDeferredConfirm = armDeferredConfirmPrompt();
        const abortControl = waitNextConfirmPrompt!;
        const timedOutPending = studioCtx.ui.openBrowser('http://127.0.0.1:49750/timed-out', {
          tabKey: 'tab-2',
          muted: false,
          timeoutMs: 40,
        });
        const timedOutAssertion = expect(timedOutPending).rejects.toThrow(/timed out/i);
        await abortControl.entered;
        vi.advanceTimersByTime(100);
        await timedOutAssertion;
        await studioCtx.permissions.contains({ network: ['http://127.0.0.1:49750'] });
        abortControl.resolveDecision(true);
        await studioCtx.permissions.contains({ network: ['http://127.0.0.1:49750'] });
        expect(getPluginBrowserAudioConsent('studio-plugin')).toBeUndefined();
        expect(openBrowserCalls).toHaveLength(callCountBeforeAbort);

        vi.advanceTimersByTime(11_000);
        simulateWebFallback = true;
        await studioCtx.ui.openBrowser('https://docs.example.com/guide', {
          tabKey: 'studio',
        });
        expect(openExternalCalls).toEqual(['https://docs.example.com/guide']);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      channel.port1.close();
      channel.port2.close();
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});
