import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
  KimiEventConnection,
  PluginWsBridgeHandlers,
} from '@moonshot-ai/app-core/api';
import { PLUGIN_BRIDGE_JS } from '../../kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../src/client/api';
import { setKimiClientDeps } from '../src/client/deps';
import { __resetPluginsForTests, usePlugins } from '../src/composables/usePlugins';
import {
  __resetUiPluginHostForTests,
  appendReferencedPluginItems,
  attachUiPluginPort,
  bootstrapUiPlugin,
  configureUiPluginHostDelegates,
  dispatchPluginDeepLink,
  openPluginPage,
  registerHostIframeWindow,
  resolvePluginToolPresentation,
  resolvePromptPluginReferences,
  runPluginSlashCommand,
  searchPluginMentionSource,
  setActivePluginHostTarget,
  startUiPluginHost,
  teardownUiPlugin,
  triggerPluginSessionCardAction,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../src/plugins';
import { connectionStore, setEventConn } from '../src/stores/connection';
import { filesStore } from '../src/stores/files';
import { sessionInfoStore } from '../src/stores/sessionInfo';
import { sessionShellStore } from '../src/stores/sessionShell';
import { sessionsStore } from '../src/stores/sessions';
import { workspacesStore } from '../src/stores/workspaces';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

interface LoadedBridgeModule {
  createKimiBridge: (
    port: unknown,
    initialEnv?: Record<string, unknown>,
    rootContainer?: unknown,
  ) => Record<string, any>;
  createPluginFetch: (
    kimi: Record<string, any>,
    origFetch?: ((input: unknown, init?: Record<string, unknown>) => Promise<Response>) | null,
  ) => (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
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
  clipboard: true,
  downloads: true,
  media: false,
  openExternal: true,
  kimi: [
    'ui:page',
    'ui:panel',
    'ui:session-card',
    'session:read',
    'session:write',
    'session:source',
    'workspace:read',
    'workspace:write',
    'workspace:all',
    'tools:register',
    'hooks:register',
    'commands:register',
    'mention:register',
  ],
};

describe('UI Plugin Sandbox Host + PLUGIN_BRIDGE_JS MessageChannel integration', () => {
  const kvStore = new Map<string, unknown>();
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
  let registerKapSourceSpy: ReturnType<typeof vi.fn>;
  let disposeKapSourceSpy: ReturnType<typeof vi.fn>;
  let readFileSpy: ReturnType<typeof vi.fn>;
  let pluginNetFetchSpy: ReturnType<typeof vi.fn>;
  let createSessionSpy: ReturnType<typeof vi.fn>;
  let submitPromptSpy: ReturnType<typeof vi.fn>;
  let getSessionSpy: ReturnType<typeof vi.fn>;
  let getGitStatusSpy: ReturnType<typeof vi.fn>;
  let installedPluginSummary: AppPluginSummary;

  beforeEach(() => {
    kvStore.clear();
    settingsValues = { endpoint: 'https://api.example.com' };
    bridgeHandlers = null;
    __resetUiPluginHostForTests();
    __resetPluginsForTests();

    disposeKapSourceSpy = vi.fn();
    registerKapSourceSpy = vi.fn(() => ({
      namespace: 'ext:acme-board:cloud',
      dispose: disposeKapSourceSpy,
    }));
    readFileSpy = vi.fn(async (sid: string, req: { path: string }) => ({
      path: req.path,
      content: `content-of:${sid}:${req.path}`,
      truncated: false,
    }));
    pluginNetFetchSpy = vi.fn(async (_pluginId: string, input: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => {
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
    });
    createSessionSpy = vi.fn(async (input: { workspaceId?: string; cwd?: string; title?: string }) => ({
      id: 'sess-created-auto',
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
    }));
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

    const baseGovernance: AppPluginUiGovernance = {
      pluginId: 'acme-board',
      declaredPermissions: ALL_PERMISSIONS,
      grantedPermissions: ALL_PERMISSIONS,
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: ALL_PERMISSIONS,
      settingsSchema: [
        { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://api.example.com' },
      ],
      settings: settingsValues,
      secretSetKeys: [],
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
      ui: {
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        permissions: ALL_PERMISSIONS,
      },
      uiGovernance: baseGovernance,
    };
    installedPluginSummary = installedPlugin;

    const fakeApi = createFakeKimiWebApi({
      listPluginsState: vi.fn(async () => ({
        plugins: [installedPlugin],
        uiPluginsEnabled: true,
        assetToken: 'asset-tok-1',
      })),
      listPluginKvKeys: vi.fn(async () => ({ keys: [...kvStore.keys()] })),
      getPluginKvValue: vi.fn(async (_id: string, key: string) => ({
        key,
        exists: kvStore.has(key),
        value: kvStore.has(key) ? kvStore.get(key) : null,
      })),
      setPluginKvValue: vi.fn(async (_id: string, key: string, val: unknown) => {
        kvStore.set(key, val);
      }),
      deletePluginKvValue: vi.fn(async (_id: string, key: string) => {
        const deleted = kvStore.delete(key);
        return { deleted };
      }),
      resolvePluginSettings: vi.fn(async () => ({ settings: { ...settingsValues } })),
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
      readFile: readFileSpy as never,
    });

    (fakeApi as unknown as { registerKapSource: typeof registerKapSourceSpy }).registerKapSource =
      registerKapSourceSpy;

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
    workspacesStore().activeWorkspaceId = 'ws-1';
    sessionsStore().sessions = [
      {
        id: 'sess-1',
        title: 'Build feature',
        cwd: '/work/project-alpha',
        workspaceId: 'ws-1',
        busy: true,
        mainTurnActive: true,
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
    usePlugins().state.assetToken = 'asset-tok-1';
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    setEventConn(null);
  });

  async function bootConnectedBridge(effectivePermissions = ALL_PERMISSIONS) {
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
        pluginId: 'acme-board',
        version: '1.2.0',
        effectivePermissions,
      },
      hostSidePort,
    );

    const kimi = createKimiBridge(
      pluginSidePort,
      { pluginId: 'acme-board', version: '1.2.0', theme: 'dark', locale: 'zh' },
      rootContainer,
    );

    return {
      kimi,
      channel,
      rootContainer,
      openedPanels,
      draftedTexts,
    };
  }

  it('roundtrips Position ①②③ UI views, mount/unmount, session card action clicks, settings, KV, and MCP direct call', async () => {
    const { kimi, rootContainer, openedPanels, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    let mountedCount = 0;
    let unmountedCount = 0;
    kimi.ui.registerPage({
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

    kimi.ui.registerPanel({
      id: 'inspector',
      title: 'Task Inspector',
      expandable: true,
      html: '<div>Inspector Body</div>',
    });

    let cardActionClicks = 0;
    const card = kimi.ui.registerSessionCard({
      id: 'sprint',
      title: 'Sprint 12',
      order: 2,
    });
    card.update({
      badge: 'On Track',
      tone: 'success',
      progress: { ratio: 0.75, tone: 'normal' },
      rows: [{ label: 'Completed', value: '6 / 8', tone: 'success' }],
      summary: '2 tasks remaining',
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
      expect(uiPlugins.pages.value.map((p) => p.key)).toEqual(['acme-board:board']);
      expect(uiPlugins.panels.value.map((p) => ({ key: p.key, expandable: p.expandable }))).toEqual(
        [{ key: 'acme-board:inspector', expandable: true }],
      );
      expect(uiPlugins.sessionCards.value).toHaveLength(1);
      expect(uiPlugins.sessionCards.value[0]?.data?.badge).toBe('On Track');
    });

    await kimi.ui.openPage('board');
    expect(uiPlugins.activePluginPageKey.value).toBe('acme-board:board');

    setActivePluginHostTarget({ pluginId: 'acme-board', viewKind: 'page', viewId: 'board' });
    await vi.waitFor(() => expect(mountedCount).toBe(1));
    expect(rootContainer.innerHTML).toBe('<section>Board Ready</section>');

    setActivePluginHostTarget(null);
    await vi.waitFor(() => expect(unmountedCount).toBe(1));

    await kimi.ui.openPanel('inspector');
    expect(openedPanels).toEqual([{ pluginId: 'acme-board', id: 'inspector', expandable: true }]);

    const action = uiPlugins.sessionCards.value[0]!.data!.actions![0]!;
    await triggerPluginSessionCardAction('acme-board', action.targetId);
    expect(cardActionClicks).toBe(1);

    await kimi.storage.set('draft_filter', { status: 'open' });
    expect(await kimi.storage.get('draft_filter')).toEqual({ status: 'open' });
    expect(await kimi.storage.listKeys()).toEqual(['draft_filter']);
    await kimi.storage.delete('draft_filter');
    expect(await kimi.storage.get('draft_filter')).toBeNull();

    const observedSettings: Array<Record<string, unknown>> = [];
    kimi.settings.onChange((next: Record<string, unknown>) => {
      observedSettings.push(next);
    });
    expect(await kimi.settings.get()).toEqual({ endpoint: 'https://api.example.com' });
    await kimi.settings.set('endpoint', 'https://api.example.com/v2');
    await vi.waitFor(() =>
      expect(observedSettings).toContainEqual({ endpoint: 'https://api.example.com/v2' }),
    );

    const mcpRes = await kimi.mcp.callTool('tracker', 'list_items', { limit: 5 });
    expect(mcpRes).toEqual({
      content: [{ type: 'text', text: 'tracker.list_items:{"limit":5}' }],
      isError: false,
    });

    channel.port1.close();
    channel.port2.close();
  });

  it('handles dynamic runtime tools + present(args), hooks, instant /commands, and @ mention resolveContext with 1.5s timeout fallback', async () => {
    const { kimi, draftedTexts, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    kimi.tools.register({
      name: 'acme_board_create_task',
      description: 'Create a board task',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' } },
      },
      present(args: { title?: string }) {
        return {
          label: `Board: ${args.title ?? 'Untitled'}`,
          summary: 'Acme Tracker',
        };
      },
      async execute(args: { title?: string }, ctx: { sessionId: string }) {
        return {
          content: [{ type: 'text', text: `Created ${args.title} in ${ctx.sessionId}` }],
        };
      },
    });

    await vi.waitFor(() =>
      expect(fakeWsConn.registerPluginTool).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginId: 'acme-board',
          name: 'acme_board_create_task',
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
        summary: 'Acme Tracker',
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

    kimi.hooks.on(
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

    const commandArgsReceived: string[] = [];
    kimi.commands.register({
      name: 'board-sync',
      description: 'Sync board tasks immediately',
      async run(argsText: string) {
        commandArgsReceived.push(argsText);
        await kimi.session.fillDraft({ text: `Synced: ${argsText}`, mode: 'replace' });
      },
    });

    await vi.waitFor(() =>
      expect(uiPlugins.slashCommands.value).toEqual([
        { name: '/board-sync', desc: 'Sync board tasks immediately' },
      ]),
    );
    const handled = await runPluginSlashCommand('/board-sync sprint-12 --fast');
    expect(handled).toBe(true);
    expect(commandArgsReceived).toEqual(['sprint-12 --fast']);
    expect(draftedTexts).toEqual([{ text: 'Synced: sprint-12 --fast', mode: 'replace' }]);

    kimi.composer.registerMentionSource({
      id: 'tasks',
      title: 'Board Tasks',
      async search(query: string) {
        return [
          { id: 'task-42', label: 'Task #42', meta: `q=${query}` },
          { id: 'task-slow', label: 'Slow Task' },
        ];
      },
      async resolveContext(itemId: string) {
        if (itemId === 'task-slow') {
          return new Promise<string>(() => {});
        }
        return `Title: Implement UI sandbox (${itemId})`;
      },
    });

    await vi.waitFor(() => expect(uiPlugins.mentionSources.value).toHaveLength(1));

    const found = await searchPluginMentionSource('acme-board:tasks', 'sandbox');
    expect(found).toEqual([
      { id: 'task-42', label: 'Task #42', meta: 'q=sandbox' },
      { id: 'task-slow', label: 'Slow Task' },
    ]);

    const fastPrompt = 'Review [Task #42](kimi-code://plugins/acme-board/task-42) please.';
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

    channel.port1.close();
    channel.port2.close();
  });

  it('enforces effectivePermissions, blocks sensitive workspace paths, routes deep links & KAP sources, and cleans up on teardown/reinstall', async () => {
    const restrictedPerms: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      kimi: ['workspace:read', 'session:source', 'ui:page'],
    };
    const { kimi, channel } = await bootConnectedBridge(restrictedPerms);
    const uiPlugins = useUiPlugins();

    await expect(kimi.runtime.openExternal('https://api.example.com')).rejects.toThrow(
      /openExternal/,
    );
    await expect(kimi.workspace.createSession({})).rejects.toThrow(/workspace:write/);

    expect(await kimi.workspace.readFile({ path: 'README.md' })).toEqual({
      content: 'content-of:sess-1:README.md',
    });
    expect(await kimi.workspace.readFile('docs/guide.md')).toEqual({
      content: 'content-of:sess-1:docs/guide.md',
    });
    await expect(kimi.workspace.readFile({ path: '.env' })).rejects.toThrow(/blocked/i);
    await expect(kimi.workspace.readFile({ path: '.env.production' })).rejects.toThrow(/blocked/i);
    await expect(kimi.workspace.readFile({ path: '.ssh/id_rsa' })).rejects.toThrow(/blocked/i);
    await expect(kimi.workspace.readFile({ path: '../outside.txt' })).rejects.toThrow(/blocked/i);

    kimi.sessions.registerKapSource({
      id: 'evil',
      name: 'Evil',
      baseUrl: 'https://unlisted.example.org',
    });
    const kapHandle = kimi.sessions.registerKapSource({
      id: 'cloud',
      name: 'Acme Cloud',
      baseUrl: 'https://api.example.com',
      token: 'tok-1',
    });
    await vi.waitFor(() => expect(registerKapSourceSpy).toHaveBeenCalledOnce());
    expect(registerKapSourceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: 'acme-board',
        sourceId: 'cloud',
        baseUrl: 'https://api.example.com',
      }),
    );
    void kapHandle;

    const deepLinks: Array<{ path: string; query: Record<string, string> }> = [];
    kimi.runtime.onDeepLink((payload: { path: string; query: Record<string, string> }) => {
      deepLinks.push({ path: payload.path, query: payload.query });
    });
    dispatchPluginDeepLink('kimi-code://plugins/acme-board/oauth/callback?code=c1&state=s2');
    await vi.waitFor(() =>
      expect(deepLinks).toEqual([{ path: '/oauth/callback', query: { code: 'c1', state: 's2' } }]),
    );

    kimi.ui.registerPage({ id: 'home', title: 'Home', html: '<p>v1</p>' });
    await vi.waitFor(() => expect(uiPlugins.pages.value).toHaveLength(1));
    await kimi.ui.openPage('home');
    expect(uiPlugins.activePluginPageKey.value).toBe('acme-board:home');

    teardownUiPlugin('acme-board');
    expect(disposeKapSourceSpy).toHaveBeenCalledOnce();
    expect(uiPlugins.pages.value).toHaveLength(0);
    expect(uiPlugins.activePluginPageKey.value).toBeNull();

    channel.port1.close();
    channel.port2.close();

    const reinstalled = await bootConnectedBridge(ALL_PERMISSIONS);
    reinstalled.kimi.ui.registerPage({ id: 'home-v2', title: 'Home v2', html: '<p>v2</p>' });
    await vi.waitFor(() =>
      expect(uiPlugins.pages.value.map((p) => p.key)).toEqual(['acme-board:home-v2']),
    );
    reinstalled.channel.port1.close();
    reinstalled.channel.port2.close();
  });

  it('mounts a Position ② panel reliably both when selected before kimi.plugin.ready and after ready', async () => {
    const { createKimiBridge } = await loadPluginBridgeModule();
    startUiPluginHost();
    bootstrapUiPlugin(installedPluginSummary, 'asset-tok-1');

    setActivePluginHostTarget({
      pluginId: 'acme-board',
      viewKind: 'panel',
      viewId: 'pre-ready-panel',
    });

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevMessageChannel = (globalThis as { MessageChannel?: unknown }).MessageChannel;
    const windowListeners = new Set<(ev: unknown) => void>();
    let initEventReceived: { data: Record<string, unknown>; ports: WorkerMessagePort[] } | null =
      null;
    const fakeIframeWin = {
      postMessage(data: Record<string, unknown>, _origin: string, transfer?: WorkerMessagePort[]) {
        initEventReceived = { data, ports: transfer ?? [] };
      },
    };
    const fakeWindow = {
      location: { pathname: '/', search: '' },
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
      bootstrapUiPlugin(installedPluginSummary, 'asset-tok-1');
      registerHostIframeWindow('acme-board', fakeIframeWin as unknown as Window);

      setActivePluginHostTarget({
        pluginId: 'acme-board',
        viewKind: 'panel',
        viewId: 'pre-ready-panel',
      });

      for (const listener of windowListeners) {
        listener({
          data: { type: 'kimi.plugin.ready', pluginId: 'acme-board' },
          source: fakeIframeWin,
        });
      }

      expect(initEventReceived).not.toBeNull();
      expect(initEventReceived!.data['type']).toBe('kimi.plugin.init');
      const rawPluginPort = initEventReceived!.ports[0]!;
      const pluginSidePort = adaptNodePortForBrowserBridge(rawPluginPort);
      const rootContainer = {
        innerHTML: '',
        replaceChildren: vi.fn(() => {
          rootContainer.innerHTML = '';
        }),
      };

      const kimi = createKimiBridge(
        pluginSidePort,
        initEventReceived!.data,
        rootContainer,
      );

      let panelMounted = 0;
      let panelCleaned = 0;
      kimi.ui.registerPanel({
        id: 'pre-ready-panel',
        title: 'Pre-Ready Panel',
        mount(el: { innerHTML: string }) {
          panelMounted += 1;
          el.innerHTML = '<div>Panel Mounted Before Ready</div>';
          return () => {
            panelCleaned += 1;
          };
        },
      });

      rawPluginPort.postMessage({ type: 'kimi.plugin.activated', pluginId: 'acme-board' });

      await vi.waitFor(() => expect(panelMounted).toBe(1));
      expect(rootContainer.innerHTML).toBe('<div>Panel Mounted Before Ready</div>');

      setActivePluginHostTarget(null);
      await vi.waitFor(() => expect(panelCleaned).toBe(1));

      let lateMounted = 0;
      setActivePluginHostTarget({
        pluginId: 'acme-board',
        viewKind: 'panel',
        viewId: 'post-ready-panel',
      });
      kimi.ui.registerPanel({
        id: 'post-ready-panel',
        title: 'Post-Ready Panel',
        mount(el: { innerHTML: string }) {
          lateMounted += 1;
          el.innerHTML = '<div>Panel Mounted After Ready</div>';
        },
      });

      await vi.waitFor(() => expect(lateMounted).toBe(1));
      expect(rootContainer.innerHTML).toBe('<div>Panel Mounted After Ready</div>');

      rawPluginPort.close();
    } finally {
      __resetUiPluginHostForTests();
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { MessageChannel?: unknown }).MessageChannel = prevMessageChannel;
    }
  });

  it('exits Position ① full-page view back to chat and resolves/creates active session on fillDraft, sendPrompt, and activateSession', async () => {
    const { kimi, draftedTexts, channel } = await bootConnectedBridge();
    const uiPlugins = useUiPlugins();

    const selectedSessions: string[] = [];
    const sentPrompts: Array<{ text: string; sessionId?: string }> = [];
    configureUiPluginHostDelegates({
      selectSession: async (sid) => {
        selectedSessions.push(sid);
        sessionsStore().setActiveSessionId(sid);
      },
      sendPrompt: async (input) => {
        sentPrompts.push(input);
        return { status: 'sent' };
      },
    });

    kimi.ui.registerPage({ id: 'board-full', title: 'Board Full', html: '<div>Full</div>' });
    await vi.waitFor(() => expect(uiPlugins.pages.value).toHaveLength(1));

    openPluginPage('acme-board:board-full');
    sessionShellStore().mainView = 'sessionAdmin';
    await kimi.session.fillDraft({ text: 'Check failing task #42', mode: 'replace' });
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(draftedTexts).toContainEqual({ text: 'Check failing task #42', mode: 'replace' });

    openPluginPage('acme-board:board-full');
    sessionShellStore().mainView = 'sessionAdmin';
    sessionsStore().setActiveSessionId(undefined);
    const sendRes1 = await kimi.session.sendPrompt({ text: 'Investigate build failure' });
    expect(sendRes1).toEqual({ status: 'sent' });
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(selectedSessions).toContain('sess-1');
    expect(sentPrompts).toContainEqual({
      text: 'Investigate build failure',
      sessionId: 'sess-1',
    });

    openPluginPage('acme-board:board-full');
    sessionsStore().setSessions([]);
    sessionsStore().setActiveSessionId(undefined);
    const sendRes2 = await kimi.session.sendPrompt('Bootstrap fresh session prompt');
    expect(sendRes2).toEqual({ status: 'sent' });
    expect(createSessionSpy).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      cwd: '/work/project-alpha',
    });
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionsStore().activeSessionId).toBe('sess-created-auto');
    expect(sentPrompts).toContainEqual({
      text: 'Bootstrap fresh session prompt',
      sessionId: 'sess-created-auto',
    });

    openPluginPage('acme-board:board-full');
    sessionShellStore().mainView = 'sessionAdmin';
    await kimi.workspace.activateSession({ sessionId: 'sess-handoff-9' });
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(selectedSessions).toContain('sess-handoff-9');

    channel.port1.close();
    channel.port2.close();
  });

  it('supports kimi.net.fetch and falls back from CORS TypeError in wrapped global fetch', async () => {
    const { kimi, channel } = await bootConnectedBridge();
    const { createPluginFetch } = await loadPluginBridgeModule();

    const directRes = await kimi.net.fetch('https://api.example.com/v1/tasks', {
      method: 'POST',
      headers: { 'x-api-token': 'tok-123' },
      body: JSON.stringify({ filter: 'open' }),
    });
    expect(directRes).toBeInstanceOf(Response);
    expect(directRes.status).toBe(200);
    expect(directRes.headers.get('x-proxied')).toBe('1');
    expect(await directRes.json()).toEqual({
      proxiedUrl: 'https://api.example.com/v1/tasks',
      method: 'POST',
      headers: { 'x-api-token': 'tok-123' },
      body: '{"filter":"open"}',
    });

    const emptyRes = await kimi.net.fetch('https://api.example.com/no-content');
    expect(emptyRes.status).toBe(204);
    expect(await emptyRes.text()).toBe('');

    await expect(kimi.net.fetch('https://blocked.example.test/secret')).rejects.toThrow(
      /not permitted/,
    );

    const corsBlockedOrigFetch = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/v1/plugin-assets/')) {
        return new Response('export const asset = 1;', { status: 200 });
      }
      throw new TypeError('Failed to fetch');
    });
    const wrappedFetch = createPluginFetch(kimi, corsBlockedOrigFetch);

    const fallbackRes = await wrappedFetch('https://api.example.com/v1/ping', {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    expect(corsBlockedOrigFetch).toHaveBeenCalledTimes(1);
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.json()).toMatchObject({
      proxiedUrl: 'https://api.example.com/v1/ping',
      method: 'GET',
    });

    const assetRes = await wrappedFetch(
      'http://localhost/api/v1/plugin-assets/asset-tok-1/acme-board/chunk.js',
    );
    expect(await assetRes.text()).toBe('export const asset = 1;');

    channel.port1.close();
    channel.port2.close();
  });

  it('resolves git branch and pullRequest in workspace.getCurrent for worktree sessions', async () => {
    const { kimi, channel } = await bootConnectedBridge();

    sessionsStore().setSessions([
      {
        id: 'sess-wt',
        title: 'Worktree feature',
        cwd: '/work/worktrees/project-alpha-wt',
        workspaceId: 'ws-1',
        busy: false,
        archived: false,
        createdAt: '2026-12-17T00:00:00.000Z',
        updatedAt: '2026-12-17T00:00:00.000Z',
        model: 'model-a',
        messageCount: 1,
        pullRequest: {
          number: 6532,
          state: 'open',
          url: 'https://git.example.test/org/repo/pull/6532',
        },
        worktree: {
          path: '/work/worktrees/project-alpha-wt',
          branch: 'feat/worktree-meta',
          setup: {
            status: 'ready',
            purpose: 'create',
            request: { sourceBranch: 'main' },
            steps: [],
            commandsRan: 0,
            startedAt: '2026-12-17T00:00:00.000Z',
          },
        },
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalCostUsd: 0,
          contextTokens: 0,
          contextLimit: 128000,
          turnCount: 1,
        },
      },
    ]);
    sessionsStore().setActiveSessionId('sess-wt');

    filesStore().setSessionRootGitStatus('sess-wt', '/work/worktrees/project-alpha-wt', {
      branch: 'feat/worktree-live',
      ahead: 1,
      behind: 0,
      files: [],
      pullRequest: {
        number: 6532,
        state: 'open',
        url: 'https://git.example.test/org/repo/pull/6532',
      },
    });

    const wsFromFiles = await kimi.workspace.getCurrent();
    expect(wsFromFiles).toEqual({
      id: 'ws-1',
      name: 'Project Alpha',
      root: '/work/project-alpha',
      git: {
        branch: 'feat/worktree-live',
        pullRequest: {
          number: 6532,
          state: 'open',
          url: 'https://git.example.test/org/repo/pull/6532',
        },
      },
    });

    filesStore().clearSessionGitStatus('sess-wt');
    const wsFromSessionWorktree = await kimi.workspace.getCurrent();
    expect(wsFromSessionWorktree.git).toEqual({
      branch: 'feat/worktree-meta',
      pullRequest: {
        number: 6532,
        state: 'open',
        url: 'https://git.example.test/org/repo/pull/6532',
      },
    });

    sessionsStore().updateSession('sess-wt', (s) => ({ ...s, worktree: undefined }));
    const wsFromGitRpcFallback = await kimi.workspace.getCurrent();
    expect(getGitStatusSpy).toHaveBeenCalledWith(
      'sess-wt',
      { root: '/work/worktrees/project-alpha-wt', includeUntracked: false },
      { background: true },
    );
    expect(wsFromGitRpcFallback.git?.branch).toBe('feat/from-git-rpc');

    channel.port1.close();
    channel.port2.close();
  });
});
