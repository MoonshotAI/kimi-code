// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { computed, nextTick, ref } from 'vue';
import type { AppPluginSummary, AppSession } from '../../src/renderer/core/api';
import {
  getClientApi,
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
} from '../../src/renderer/client/client';
import { __resetPluginsForTests, usePlugins } from '../../src/renderer/client/composables';
import {
  __resetUiPluginHostForTests,
  closePluginPage,
  openPluginPage,
  registerUiPluginMetadata,
  teardownUiPlugin,
  useUiPlugins,
} from '../../src/renderer/client/plugins';
import {
  sessionListStore,
  sessionShellStore,
  sessionsStore,
  warningsStore,
} from '../../src/renderer/client/stores';
import {
  checkOperationFailures,
  createFakeKimiWebApi,
  createWorkspaceRig,
} from '../../src/renderer/client/testing';

beforeEach(() => {
  checkOperationFailures(warningsStore());
  __resetUiPluginHostForTests();
  __resetPluginsForTests();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  warningsStore().resetWarnings();
  setKimiClientDeps({ t: (key) => key });
  onTestFinished(async () => {
    await nextTick();
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    resetClientApi();
    resetKimiClientDeps();
  });
});

function startAt(initialUrl: string) {
  window.history.pushState(null, '', initialUrl);
  const startLength = window.history.length;
  return {
    path: () => window.location.pathname,
    search: () => window.location.search,
    full: () => `${window.location.pathname}${window.location.search}`,
    added: () => window.history.length - startLength,
  };
}

async function traverse(delta: number): Promise<void> {
  const landed = new Promise((resolve) =>
    window.addEventListener('popstate', resolve, { once: true }),
  );
  window.history.go(delta);
  await landed;
}

const goBack = () => traverse(-1);
const goForward = () => traverse(1);

function makeSession(id: string, ws = 'ws1'): AppSession {
  return {
    id,
    title: `title-${id}`,
    createdAt: new Date(1_700_000_000_000).toISOString(),
    updatedAt: new Date(1_700_000_000_000).toISOString(),
    workspaceId: ws,
    cwd: `/repo/${ws}`,
    archived: false,
    busy: false,
    model: 'kimi',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
  };
}

function makeUiPluginSummary(id: string, pageId: string, pageTitle: string): AppPluginSummary {
  return {
    id,
    displayName: pageTitle,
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
    installedAt: '2026-12-01T00:00:00.000Z',
    assetToken: 'tok_test',
    ui: {
      pages: [{ id: pageId, title: pageTitle, url: './index.html' }],
    },
    uiGovernance: {
      pluginId: id,
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      hasPendingPermissions: false,
      declaredPermissions: {},
      grantedPermissions: {},
      pendingPermissions: {},
      effectivePermissions: {},
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      disabledCapabilities: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    },
  };
}

function registerTestPluginPage(pluginId: string, pageId: string, title: string): void {
  const plugins = usePlugins();
  plugins.state.uiPluginsEnabled = true;
  const summary = makeUiPluginSummary(pluginId, pageId, title);
  const idx = plugins.state.installed.findIndex((p) => p.id === pluginId);
  if (idx >= 0) plugins.state.installed[idx] = summary;
  else plugins.state.installed.push(summary);
  registerUiPluginMetadata(summary);
}

async function createBoundRig(options: {
  initialUrl?: string;
  sessions?: AppSession[];
  activeSessionId?: string;
} = {}) {
  const { initialUrl = '/', sessions = [], activeSessionId } = options;
  const url = startAt(initialUrl);
  initClientApi(
    createFakeKimiWebApi({
      getAuth: vi
        .fn()
        .mockResolvedValue({ modelsReady: true, providersCount: 0, managedProvider: null }),
      getHealth: vi.fn().mockResolvedValue(null),
      getMeta: vi.fn().mockResolvedValue(null),
      getConfig: vi.fn().mockRejectedValue(new Error('no config')),
      listWorkspaces: vi.fn().mockResolvedValue([]),
      getFsHome: vi.fn().mockResolvedValue({ home: '', recentRoots: [] }),
      listSessions: vi.fn().mockResolvedValue({ items: sessions, hasMore: false }),
      getSession: vi.fn().mockRejectedValue(new Error('not found')),
      getSessionWarnings: vi.fn().mockResolvedValue({ warnings: [] }),
      getPluginAssetUrl: (token: string, relPath: string) =>
        `http://127.0.0.1:54321/api/plugin-assets/${token}/${relPath}`,
      connectEvents: vi.fn(() => ({
        subscribeConversation: vi.fn(),
        unsubscribeConversation: vi.fn(),
        health: () => ({ connected: false, open: false, stale: false }),
        close: vi.fn(),
      })),
    } as never),
  );
  void getClientApi();
  sessionShellStore().mainView = 'chat';
  sessionShellStore().sessionLoading = false;
  sessionShellStore().loading = false;
  sessionListStore().flatSessionsSeeded = false;
  sessionListStore().flatSessionsNextPageToken = null;
  sessionListStore().flatSessionsHasMore = true;
  sessionsStore().setSessions([...sessions]);
  sessionsStore().setActiveSessionId(activeSessionId);

  const ws = createWorkspaceRig({
    sideChat: { clearSideChatForSession: vi.fn() },
    modelProvider: {
      loadModels: vi.fn().mockResolvedValue(undefined),
      loadProviders: vi.fn().mockResolvedValue(undefined),
      skillsBySession: { value: {} as Record<string, unknown> },
      loadSkillsForSession: vi.fn().mockResolvedValue(undefined),
    },
    pushOperationFailure: vi.fn(),
    notify: vi.fn(),
    activity: computed(() => ({})),
    setSessions: (next: AppSession[]) => sessionsStore().setSessions(next),
    updateSession: vi.fn(),
    upsertSessionSorted: (s: AppSession) => {
      sessionsStore().setSessions([s, ...sessionsStore().sessions.filter((x) => x.id !== s.id)]);
    },
    appendSession: (s: AppSession) => {
      sessionsStore().setSessions([...sessionsStore().sessions, s]);
    },
    forgetSession: (id: string) => {
      sessionsStore().setSessions(sessionsStore().sessions.filter((s) => s.id !== id));
    },
    unpinSessions: vi.fn(),
    setActiveSessionId: (id: string | undefined) => sessionsStore().setActiveSessionId(id),
    updateSessionMessages: vi.fn(),
    nextOptimisticMsgId: vi.fn().mockReturnValue('tmp'),
    noteSessionWatermark: vi.fn(),
    refreshMainTranscript: vi.fn().mockResolvedValue(undefined),
    hasLoadedMessages: () => true,
    markSessionStatusSettled: vi.fn(),
    persistSessionProfile: vi.fn().mockResolvedValue(true),
    mergedWorkspaces: computed(() => []),
    workspacesView: computed(() => []),
    workspaceIdForSession: (s: { workspaceId?: string; cwd: string }) => s.workspaceId ?? s.cwd,
    saveActiveWorkspaceToStorage: vi.fn(),
    saveHiddenWorkspacesToStorage: vi.fn(),
    initialized: ref(false),
    bootStage: ref('auth'),
    bootRetries: ref(0),
    connectIssue: ref<string | null>(null),
    selectedDiffPath: ref<string | null>(null),
    fileDiffLines: ref<unknown[]>([]),
    fileDiffLoading: ref(false),
    fileDiffTexts: ref(null),
    fileDiffEmptyFile: ref(false),
  } as never);
  onTestFinished(() => ws.sessionRouter().options.history.destroy());
  await ws.bindSessionRoute();
  return { url, ws };
}

describe('fullscreen plugin page history navigation', () => {
  it('pushes /plugins/:pluginId/:pageId, closes on history.back() to restore session B, and reopens on history.forward()', async () => {
    registerTestPluginPage('usage-board', 'overview', 'Usage Board');
    const { activePluginPageKey } = useUiPlugins();
    const { url, ws } = await createBoundRig({
      initialUrl: '/sessions/s1',
      sessions: [makeSession('s1'), makeSession('s2')],
      activeSessionId: 's1',
    });

    await ws.selectSession('s2');
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(1);

    openPluginPage('usage-board:overview');
    expect(activePluginPageKey.value).toBe('usage-board:overview');
    expect(url.path()).toBe('/plugins/usage-board/overview');
    expect(url.added()).toBe(2);

    openPluginPage('usage-board:overview');
    expect(url.added()).toBe(2);

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBeNull());
    expect(url.path()).toBe('/sessions/s2');
    expect(sessionsStore().activeSessionId).toBe('s2');

    await goForward();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBe('usage-board:overview'));
    expect(url.path()).toBe('/plugins/usage-board/overview');
  });

  it('traverses across multiple plugin pages and sessions in Linear/Notion stack order', async () => {
    registerTestPluginPage('usage-board', 'overview', 'Usage Board');
    registerTestPluginPage('market-hub', 'catalog', 'Market Hub');
    const { activePluginPageKey } = useUiPlugins();
    const { url, ws } = await createBoundRig({
      initialUrl: '/sessions/s2',
      sessions: [makeSession('s1'), makeSession('s2'), makeSession('s3')],
      activeSessionId: 's2',
    });

    openPluginPage('usage-board:overview');
    openPluginPage('market-hub:catalog');
    expect(activePluginPageKey.value).toBe('market-hub:catalog');
    expect(url.path()).toBe('/plugins/market-hub/catalog');

    await ws.selectSession('s3');
    expect(activePluginPageKey.value).toBeNull();
    expect(url.path()).toBe('/sessions/s3');

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBe('market-hub:catalog'));
    expect(url.path()).toBe('/plugins/market-hub/catalog');

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBe('usage-board:overview'));
    expect(url.path()).toBe('/plugins/usage-board/overview');

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBeNull());
    expect(url.path()).toBe('/sessions/s2');
    expect(sessionsStore().activeSessionId).toBe('s2');
  });

  it('pushes active session URL when explicitly closed via closePluginPage()', async () => {
    registerTestPluginPage('usage-board', 'overview', 'Usage Board');
    const { activePluginPageKey } = useUiPlugins();
    const { url } = await createBoundRig({
      initialUrl: '/sessions/s2',
      sessions: [makeSession('s2')],
      activeSessionId: 's2',
    });

    openPluginPage('usage-board:overview');
    expect(url.added()).toBe(1);

    closePluginPage();
    expect(activePluginPageKey.value).toBeNull();
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(2);

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBe('usage-board:overview'));
    expect(url.path()).toBe('/plugins/usage-board/overview');
  });

  it('uses replace mode on ?pluginDebug=<id> initial auto-focus without adding an extra back entry', async () => {
    registerTestPluginPage('usage-board', 'overview', 'Usage Board');
    const { activePluginPageKey } = useUiPlugins();
    const { url, ws } = await createBoundRig({
      initialUrl: '/?pluginDebug=usage-board',
      sessions: [makeSession('s1'), makeSession('s2')],
      activeSessionId: 's1',
    });

    openPluginPage('usage-board:overview', { urlMode: 'replace' });

    expect(activePluginPageKey.value).toBe('usage-board:overview');
    expect(url.full()).toBe('/plugins/usage-board/overview?pluginDebug=usage-board');
    expect(url.added()).toBe(0);

    await ws.selectSession('s2');
    expect(activePluginPageKey.value).toBeNull();
    expect(url.full()).toBe('/sessions/s2?pluginDebug=usage-board');
    expect(url.added()).toBe(1);

    await goBack();
    await vi.waitFor(() => expect(activePluginPageKey.value).toBe('usage-board:overview'));
    expect(url.full()).toBe('/plugins/usage-board/overview?pluginDebug=usage-board');
  });

  it('gracefully replaces back to the active session when history lands on a disabled or uninstalled plugin page', async () => {
    registerTestPluginPage('usage-board', 'overview', 'Usage Board');
    const { activePluginPageKey } = useUiPlugins();
    const { url, ws } = await createBoundRig({
      initialUrl: '/sessions/s1',
      sessions: [makeSession('s1'), makeSession('s2')],
      activeSessionId: 's1',
    });

    openPluginPage('usage-board:overview');
    await ws.selectSession('s2');
    expect(url.path()).toBe('/sessions/s2');

    teardownUiPlugin('usage-board');

    await goBack();
    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s2'));
    expect(activePluginPageKey.value).toBeNull();
    expect(sessionsStore().activeSessionId).toBe('s2');
  });
});
