// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { computed, createSSRApp, h, ref } from 'vue';

import { renderToString } from 'vue/server-renderer';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import MobileTopBar from '../../../../packages/app-components/src/mobile/MobileTopBar.vue';
import { DaemonApiError, type AppSession } from '@moonshot-ai/app-core/api';
import { filesStore, promptStore, sessionsStore, setWorkspacesHooks, warningsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import {
  resetKimiClientDeps,
  setKimiClientDeps, initClientApi, resetClientApi, getClientApi,
} from '@moonshot-ai/app-client/client';
import { createFakeKimiWebApi, createWorkspaceRig } from '@moonshot-ai/app-client/testing';


beforeEach(() => {
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  warningsStore().resetWarnings();
  setKimiClientDeps({ t: (key) => key });
});
afterEach(() => {
  setWorkspacesHooks(null);
  resetClientApi();
  resetKimiClientDeps();
});

function startAt(initialPath: string) {
  window.history.pushState(null, '', initialPath);
  const startLength = window.history.length;
  return {
    path: () => window.location.pathname,
    added: () => window.history.length - startLength,
  };
}

async function traverse(delta: number): Promise<void> {
  const landed = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  window.history.go(delta);
  await landed;
}

const goBack = () => traverse(-1);
const goForward = () => traverse(1);

function deferSessionFetch() {
  let resolve!: (session: ReturnType<typeof pooledSession>) => void;
  let reject!: (err: Error) => void;
  const getSession = getClientApi().getSession as unknown as ReturnType<typeof vi.fn>;
  getSession.mockReturnValueOnce(new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  }));
  return { resolve, reject };
}

function useWorkspaces(...ids: string[]): void {
  const store = workspacesStore();
  const previous = { workspaces: store.workspaces, stored: store.storedActiveWorkspaceId, hidden: store.hiddenWorkspaceIds };
  store.workspaces = ids.map((id) => ({
    id, root: `/repo/${id}`, name: id, kind: 'implicit', additionalDirs: [], sessionCount: 1,
  })) as never;
  store.selectWorkspace(ids[0]!);
  onTestFinished(() => {
    store.workspaces = previous.workspaces;
    store.storedActiveWorkspaceId = previous.stored;
    store.hiddenWorkspaceIds = previous.hidden;
    promptStore().setDraftEntry('newChat');
  });
}

function pooledSession(id: string, ws = 'ws1') {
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

interface SetupOptions {
  initialPath?: string;
  sessions?: Array<ReturnType<typeof pooledSession>>;
  activeSessionId?: string;
}

function createState({ initialPath = '/', sessions = [], activeSessionId }: SetupOptions = {}) {
  const url = startAt(initialPath);
  const listSessions = vi.fn().mockResolvedValue({ items: sessions, hasMore: false });
  initClientApi(createFakeKimiWebApi({
    getAuth: vi.fn().mockResolvedValue({ modelsReady: true, providersCount: 0, managedProvider: null }),
    getHealth: vi.fn().mockResolvedValue(null),
    getMeta: vi.fn().mockResolvedValue(null),
    getConfig: vi.fn().mockRejectedValue(new Error('no config')),
    listWorkspaces: vi.fn().mockResolvedValue([]),
    getFsHome: vi.fn().mockResolvedValue({ home: '', recentRoots: [] }),
    listSessions,
    getSession: vi.fn().mockRejectedValue(new Error('not found')),
    getSessionWarnings: vi.fn().mockResolvedValue({ warnings: [] }),
    connectEvents: vi.fn(() => ({
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: false, open: false, stale: false }),
      close: vi.fn(),
    })),
  } as never));

  const rawState = {
    mainView: 'chat' as import('@moonshot-ai/app-client/client').MainView,
    get sessions() {
      return sessionsStore().sessions;
    },
    set sessions(next: AppSession[]) {
      sessionsStore().setSessions(next);
    },
    get activeSessionId() {
      return sessionsStore().activeSessionId;
    },
    set activeSessionId(next: string | undefined) {
      sessionsStore().setActiveSessionId(next);
    },
    activeWorkspaceId: sessions.length > 0 ? 'ws1' : null,
    sessionLoading: false,
    loading: false,
    goalBySession: {} as Record<string, unknown>,
    workspaces: [] as Array<Record<string, unknown>>,
    sessionsHasMoreByWorkspace: {} as Record<string, boolean>,
    sessionsCursorByWorkspace: {} as Record<string, string | undefined>,
    sessionsInitialCountByWorkspace: {} as Record<string, number>,
    sessionsFullyLoaded: false,
    flatSessionsSeeded: false,
    flatSessionsNextPageToken: null as string | null,
    flatSessionsHasMore: true,
    gitStatusBySession: {} as Record<string, unknown>,
    config: null,
    serverVersion: '',
    availableOpenInApps: [] as string[],
    dangerousBypassAuth: false,
    experimentalFlags: {} as Record<string, boolean>,
    backend: 'v1',
  };
  sessionsStore().setSessions([...sessions]);
  sessionsStore().setActiveSessionId(activeSessionId);
  const deps = {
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
    setSessions: (next: typeof rawState.sessions) => {
      rawState.sessions = next;
    },
    updateSession: vi.fn(),
    upsertSessionSorted: (s: (typeof rawState.sessions)[number]) => {
      rawState.sessions = [s, ...rawState.sessions.filter((x) => x.id !== s.id)];
    },
    appendSession: (s: (typeof rawState.sessions)[number]) => {
      rawState.sessions = [...rawState.sessions, s];
    },
    forgetSession: (id: string) => {
      rawState.sessions = rawState.sessions.filter((s) => s.id !== id);
    },
    unpinSessions: vi.fn(),
    setActiveSessionId: (id: string | undefined) => {
      rawState.activeSessionId = id;
    },
    updateSessionMessages: vi.fn(),
    nextOptimisticMsgId: vi.fn().mockReturnValue('tmp'),
    noteSessionWatermark: vi.fn(),
    refreshMainTranscript: vi.fn().mockResolvedValue(undefined),
    hasLoadedMessages: () => false,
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
  };
  const ws = createWorkspaceRig(rawState as never, deps as never);
  onTestFinished(() => ws.sessionRouter().options.history.destroy());
  return { rawState, url, ws };
}

async function createBoundState(options: SetupOptions) {
  const setup = createState(options);
  await setup.ws.bindSessionRoute();
  return setup;
}

describe('mainView ↔ URL binding (session admin page)', () => {
  it('opens the securities catalog only when enabled and supports history back to chat', async () => {
    useWorkspaces('ws1');
    const { rawState, ws, url } = await createBoundState({ sessions: [pooledSession('a')], activeSessionId: 'a', initialPath: '/sessions/a' });
    ws.openCapabilities();
    expect(rawState.mainView).toBe('chat');
    rawState.experimentalFlags['securities_workspace'] = true;
    ws.openCapabilities();
    expect(rawState.mainView).toBe('capabilities');
    expect(url.path()).toBe('/capabilities');
    expect(rawState.activeSessionId).toBe('a');
    await goBack();
    await vi.waitFor(() => expect(rawState.mainView).toBe('chat'));
    expect(rawState.activeSessionId).toBe('a');
    await goForward();
    await vi.waitFor(() => expect(rawState.mainView).toBe('capabilities'));
  });

  it('restores the securities catalog deep link without selecting a recent chat', async () => {
    const { rawState, ws } = createState({ initialPath: '/capabilities', sessions: [pooledSession('a')] });
    rawState.experimentalFlags['securities_workspace'] = true;
    await ws.load();
    await ws.bindSessionRoute();
    expect(rawState.mainView).toBe('capabilities');
    expect(rawState.activeSessionId).toBeUndefined();
  });

  it('restores a remote dashboard on boot and keeps rc query parameters on navigation', async () => {
    const initialPath = '/devices/device-a/workspaces/other/dashboard?rc=1&from=test';
    const { rawState, url, ws } = createState({ initialPath, sessions: [pooledSession('old')] });
    await ws.load();
    await ws.bindSessionRoute();
    expect(rawState.mainView).toBe('dashboard');
    expect(rawState.activeSessionId).toBeUndefined();
    ws.openDashboard('other', 'card');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/devices/device-a/dashboard/workspaces/other/cards/card?rc=1&from=test');
    await goBack();
    await vi.waitFor(() => expect(rawState).toHaveProperty('dashboardTarget', { kind: 'overview' }));
    expect(rawState.mainView).toBe('dashboard');
    expect(url.added()).toBe(1);
  });

  it('ignores a late session selection and a late history lookup after opening a dashboard', async () => {
    const { rawState, url, ws } = await createBoundState({});
    const session = pooledSession('late');
    let finish!: (value: AppSession) => void;
    const pending = new Promise<AppSession>(resolve => { finish = resolve; });
    const getSession = vi.spyOn(getClientApi(), 'getSession').mockReturnValue(pending);
    ws.writeSessionUrl('late', 'push');
    ws.writeSessionUrl(undefined, 'push');
    const selected = ws.selectSession('late');
    await goBack();
    await vi.waitFor(() => expect(url.path()).toBe('/'));
    expect(getSession).toHaveBeenCalledWith('late', undefined);
    ws.openDashboard();
    finish(session);
    await selected;
    await vi.waitFor(() => expect(rawState.sessions.some(item => item.id === 'late')).toBe(true));
    expect(rawState.mainView).toBe('dashboard');
    expect(rawState.activeSessionId).toBeUndefined();
    expect(url.path()).toBe('/dashboard');
  });

  it('opens the overview without any projects and restores it as a deep link', async () => {
    const { rawState, url, ws } = createState();
    workspacesStore().applyWorkspaceList([], Date.now());
    ws.openDashboard();
    expect(url.path()).toBe('/dashboard');
    expect(rawState.mainView).toBe('dashboard');
    expect(rawState).toHaveProperty('dashboardTarget', { kind: 'overview' });
    const deepLink = createState({ initialPath: '/dashboard' });
    await deepLink.ws.load();
    expect(deepLink.rawState.mainView).toBe('dashboard');
    expect(deepLink.rawState).toHaveProperty('dashboardTarget', { kind: 'overview' });
  });

  it('preserves the same-origin relay prefix through detail, overview and chat navigation', async () => {
    const prefix = '/relay/devices/a';
    setKimiClientDeps({ t: key => key, routeBase: () => new URL(`${window.location.origin}${prefix}/`) });
    const { ws } = createState({ initialPath: `${prefix}/sessions/s1?rc=1`, sessions: [pooledSession('s1')] });
    ws.openDashboard('other', 'card');
    expect(`${window.location.pathname}${window.location.search}`).toBe(`${prefix}/dashboard/workspaces/other/cards/card?rc=1`);
    ws.openDashboard();
    expect(`${window.location.pathname}${window.location.search}`).toBe(`${prefix}/dashboard?rc=1`);
    await ws.selectSession('s1');
    expect(`${window.location.pathname}${window.location.search}`).toBe(`${prefix}/sessions/s1?rc=1`);
  });

  it.each([
    ['/relay/devices/a', 'dashboard'],
    ['https://other.test/relay/devices/a', 'chat'],
    ['/relay/devices/ab', 'chat'],
  ])('matches only the configured same-origin relay path %s', async (url, view) => {
    setKimiClientDeps({ t: key => key, routeBase: () => new URL(url, window.location.origin) });
    const { rawState, ws } = createState({ initialPath: '/relay/devices/a/workspaces/explicit/dashboard' });
    await ws.load();
    expect(rawState.mainView).toBe(view);
  });

  it.each(['same', 'another'])('restores the mobile workspace label when history selects %s from a dashboard', async (id) => {
    const { rawState, ws } = await createBoundState({ initialPath: '/sessions/' + id, sessions: [pooledSession('same', 'A'), pooledSession('another', 'C')], activeSessionId: 'same' });
    const store = workspacesStore();
    store.applyWorkspaceList(['A', 'B', 'C'].map(key => ({ id: key, root: '/repo/' + key, name: 'Project ' + key, kind: 'managed', sessionCount: 0, additionalDirs: [] })), Date.now());
    store.selectWorkspace('A');
    ws.openDashboard('B', 'quote');
    expect(store.visibleWorkspace?.id).toBe('A');
    ws.openDashboard();
    expect(store.visibleWorkspace?.id).toBe('A');
    await traverse(-2);
    await vi.waitFor(() => expect(rawState.mainView).toBe('chat'));
    expect(rawState.activeSessionId).toBe(id);
    const label = id === 'same' ? 'Project A' : 'Project C';
    expect(store.visibleWorkspace?.name).toBe(label);
    const top = createSSRApp({ render: () => h(MobileTopBar, { workspace: store.visibleWorkspace, sessionTitle: 'title-' + id }) });
    top.use(createKimiI18n({ locale: 'en' }));
    const html = await renderToString(top);
    expect(html).toContain(label);
    expect(html).toContain('title-' + id);
    expect(html).not.toContain('Project B');
  });

  it('opens a dashboard for its explicit workspace and preserves the selected session', () => {
    const { rawState, ws } = createState({ sessions: [pooledSession('old')], activeSessionId: 'old' });
    ws.openDashboard('other', 'card');
    expect(rawState.mainView).toBe('dashboard');
    expect(rawState.activeSessionId).toBe('old');
    expect(window.location.pathname).toBe('/dashboard/workspaces/other/cards/card');
  });

  it('openSessionAdmin flips the main view and pushes /admin/sessions; idempotent', () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });

    ws.openSessionAdmin();

    expect(rawState.mainView).toBe('sessionAdmin');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);

    ws.openSessionAdmin();
    expect(url.added()).toBe(1);
  });

  it('closeSessionAdmin returns to the chat view and restores the session URL', () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    ws.closeSessionAdmin();

    expect(rawState.mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(2);

    ws.closeSessionAdmin();
    expect(url.added()).toBe(2);
  });

  it("closeSessionAdmin falls back to '/' when no session is active", () => {
    const { rawState, url, ws } = createState();
    ws.openSessionAdmin();

    ws.closeSessionAdmin();

    expect(rawState.mainView).toBe('chat');
    expect(url.path()).toBe('/');
  });

  it('suspends session-URL writes while the admin page is open', () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    ws.writeSessionUrl('s2', 'replace');
    ws.writeSessionUrl(undefined, 'push');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);

    rawState.activeSessionId = 's2';
    ws.closeSessionAdmin();
    expect(url.path()).toBe('/sessions/s2');
  });

  it('selectSession (user navigation) leaves the admin page and pushes the session URL', async () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await ws.selectSession('s2');

    expect(rawState.mainView).toBe('chat');
    expect(rawState.activeSessionId).toBe('s2');
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(2);
  });

  it("selectSession with urlMode 'none'/'replace' keeps the admin page open", async () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await ws.selectSession('s2', { urlMode: 'none', skipTrack: true });
    expect(rawState.mainView).toBe('sessionAdmin');
    expect(rawState.activeSessionId).toBe('s2');
    expect(url.path()).toBe('/admin/sessions');

    await ws.selectSession('s1', { urlMode: 'replace', skipTrack: true });
    expect(rawState.mainView).toBe('sessionAdmin');
    expect(rawState.activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);
  });

  it('going back to /admin/sessions reopens the admin page, session untouched', async () => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();
    ws.closeSessionAdmin();

    await goBack();

    await vi.waitFor(() => expect(rawState.mainView).toBe('sessionAdmin'));
    expect(rawState.activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
  });

  it('going back out of the admin page restores the chat view and selects the landed session', async () => {
    const { rawState, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();
    await ws.selectSession('s2', { urlMode: 'none', skipTrack: true });

    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s1'));
    expect(rawState.mainView).toBe('chat');
  });

  it("going back out of the admin page to '/' clears the active session", async () => {
    const { rawState, ws } = await createBoundState({
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await goBack();

    await vi.waitFor(() => expect(rawState.mainView).toBe('chat'));
    expect(rawState.activeSessionId).toBeUndefined();
  });
});

describe('back and forward between sessions', () => {
  it('keeps the remote control query and goes back to the device link it was opened from', async () => {
    const { rawState, ws } = await createBoundState({
      initialPath: '/devices/dev-1/sessions/s1?rc=1&from=kimi_code_desktop',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });

    await ws.selectSession('s2');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/devices/dev-1/sessions/s2?rc=1&from=kimi_code_desktop');
    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s1'));
    expect(window.location.pathname).toBe('/devices/dev-1/sessions/s1');
  });

  it('stays put until a session that is not in the list has loaded, then takes the same step', async () => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');
    const fetch = deferSessionFetch();

    await goBack();

    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    expect(rawState.activeSessionId).toBe('s1');
    fetch.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
    expect(url.added()).toBe(2);
  });

  it('opens a session behind an older history entry that carries no step position', async () => {
    window.history.pushState(null, '', '/sessions/s9');
    const { rawState, url } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    const fetch = deferSessionFetch();

    await goBack();
    fetch.resolve(pooledSession('s9'));

    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
  });

  it.each([
    ['no longer exists', new DaemonApiError({ code: 40401, msg: 'not found', requestId: 'r' }), 'sessions.notFound'],
    ['cannot be loaded right now', new Error('network down'), 'sessions.openFailed'],
  ])('warns and keeps the address on the shown session when the session behind an older entry %s', async (_name, failure, warning) => {
    window.history.pushState(null, '', '/sessions/s9');
    const { rawState, url } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    (getClientApi().getSession as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(failure);

    await goBack();

    await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: warning })]));
    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    expect(rawState.activeSessionId).toBe('s1');
  });

  it('still reaches the session behind an older entry later after another session took over its load', async () => {
    window.history.pushState(null, '', '/sessions/s9');
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    const fetch = deferSessionFetch();
    const getSession = getClientApi().getSession as unknown as ReturnType<typeof vi.fn>;
    await goBack();
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledWith('s9', undefined));
    await ws.selectSession('s2');
    fetch.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(rawState.sessions.some((s) => s.id === 's9')).toBe(true));
    expect(rawState.activeSessionId).toBe('s2');

    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
  });

  it('drops a step that is still loading its session when another unloaded session is opened', async () => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');
    const step = deferSessionFetch();
    await goBack();
    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    const open = deferSessionFetch();
    const opening = ws.selectSession('s7');
    const go = vi.spyOn(ws.sessionRouter(), 'go');

    step.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(rawState.sessions.some((s) => s.id === 's9')).toBe(true));
    expect(go).not.toHaveBeenCalled();
    open.resolve(pooledSession('s7'));
    await opening;

    expect(rawState.activeSessionId).toBe('s7');
    expect(url.path()).toBe('/sessions/s7');
  });

  it('replaces the entry of a session that no longer exists with the most recent session', async () => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's2',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s2', 'push');
    (getClientApi().getSession as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new DaemonApiError({ code: 40401, msg: 'not found', requestId: 'r' }));

    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBe('s1'));
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(2);
    expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'sessions.notFound' })]);
  });

  it('records the project of the draft that replaces a gone session when no session is left', async () => {
    useWorkspaces('ws1');
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1', 'ws1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');
    sessionsStore().setSessions([]);
    (getClientApi().getSession as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new DaemonApiError({ code: 40401, msg: 'not found', requestId: 'r' }));

    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBeUndefined());
    expect(url.path()).toBe('/');
    expect(window.history.state).toMatchObject({ draftWorkspaceId: 'ws1' });
  });

  it('stays where it was and warns when the session cannot be loaded right now', async () => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');

    await goBack();

    await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'sessions.openFailed' })]));
    expect(url.path()).toBe('/sessions/s1');
    expect(rawState.activeSessionId).toBe('s1');
  });

  it.each([
    ['a newer step', async () => goForward(), 's2'],
    ['opening another session', async (ws: ReturnType<typeof createState>['ws']) => ws.selectSession('s2'), 's2'],
    ['selecting the session on screen', async (ws: ReturnType<typeof createState>['ws']) => ws.selectSession('s1'), 's1'],
    ['opening the project of the session on screen', async () => workspacesStore().openWorkspace('ws1'), 's1'],
  ])('drops a step that is still loading its session when %s takes over', async (_name, takeOver, landed) => {
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');
    ws.writeSessionUrl('s2', 'push');
    await goBack();
    const fetch = deferSessionFetch();

    await goBack();
    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    await takeOver(ws);
    await vi.waitFor(() => expect(rawState.activeSessionId).toBe(landed));
    const go = vi.spyOn(ws.sessionRouter(), 'go');
    fetch.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(rawState.sessions.some((s) => s.id === 's9')).toBe(true));

    expect(go).not.toHaveBeenCalled();
    expect(url.path()).toBe(`/sessions/${landed}`);
    expect(warningsStore().warnings).toEqual([]);
  });

  it('going back to the draft drops a session that is still loading and closes its file diff', async () => {
    const { rawState, url, ws } = await createBoundState({ sessions: [pooledSession('s1')] });
    await ws.selectSession('s1');
    rawState.sessionLoading = true;
    filesStore().selectedDiffPath = 'src/a.ts';
    const fetch = deferSessionFetch();
    const selecting = ws.selectSession('s9');

    await goBack();
    await vi.waitFor(() => expect(rawState.activeSessionId).toBeUndefined());
    fetch.resolve(pooledSession('s9'));
    await selecting;

    expect(rawState.activeSessionId).toBeUndefined();
    expect(url.path()).toBe('/');
    expect(rawState.sessionLoading).toBe(false);
    expect(filesStore().selectedDiffPath).toBeNull();
  });

  it('going back to a draft restores the project and entry it was last shown with', async () => {
    useWorkspaces('ws1', 'ws2');
    const { rawState, url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1', 'ws1'), pooledSession('s2', 'ws2')],
      activeSessionId: 's1',
    });
    workspacesStore().selectWorkspace('ws2');
    promptStore().setDraftEntry('workspace');
    rawState.activeSessionId = undefined;
    ws.writeSessionUrl(undefined, 'push');
    promptStore().setDraftEntry('newChat');
    ws.writeSessionUrl(undefined, 'push');
    expect(url.added()).toBe(1);
    await ws.selectSession('s1');
    promptStore().setDraftEntry('workspace');

    await goBack();

    await vi.waitFor(() => expect(rawState.activeSessionId).toBeUndefined());
    expect(workspacesStore().activeWorkspaceId).toBe('ws2');
    expect(promptStore().draftEntry).toBe('newChat');
  });
});

describe('leaving the current session', () => {
  it.each([
    ['its project is deleted elsewhere', () => workspacesStore().applyWorkspaceEvent({ type: 'workspaceDeleted', workspaceId: 'ws1', root: '/repo/ws1' }), 0],
    ['it is gone and no other session is left', async (ws: ReturnType<typeof createState>['ws']) => {
      sessionsStore().setSessions([]);
      await ws.leaveSession();
    }, 0],
    ['a project without sessions is opened', () => workspacesStore().openWorkspace('ws2'), 1],
    ['a new chat is opened', () => workspacesStore().openNewSessionDraft(), 1],
  ])('when %s, it ends the session load, closes its file diff and shows the draft', async (_name, leave, added) => {
    useWorkspaces('ws1', 'ws2');
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1', 'ws1')],
      activeSessionId: 's1',
    });
    rawState.sessionLoading = true;
    filesStore().selectedDiffPath = 'src/a.ts';

    await leave(ws);

    expect(rawState.activeSessionId).toBeUndefined();
    expect(rawState.sessionLoading).toBe(false);
    expect(filesStore().selectedDiffPath).toBeNull();
    expect(url.path()).toBe('/');
    expect(url.added()).toBe(added);
  });
});

describe('load() deep links', () => {

  it('load() deep link /admin/sessions: opens the admin page, auto-selects in the background, keeps the URL', async () => {
    const { rawState, url, ws } = createState({
      initialPath: '/admin/sessions',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(rawState.mainView).toBe('sessionAdmin');
    expect(rawState.activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(0);
  });

  it('load() deep link /sessions/<id> still opens that session (regression)', async () => {
    const { rawState, url, ws } = createState({
      initialPath: '/sessions/s2',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(rawState.mainView).toBe('chat');
    expect(rawState.activeSessionId).toBe('s2');
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(0);
  });

  it("load() '/' auto-selects the most-recent session with a URL replace (regression)", async () => {
    const { rawState, url, ws } = createState({
      initialPath: '/',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(rawState.mainView).toBe('chat');
    expect(rawState.activeSessionId).toBe('s1');
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(0);
  });
});

it('opens the task overview without a selected project', () => {
  useWorkspaces();
  const { rawState, url, ws } = createState();
  expect(workspacesStore().activeWorkspaceId).toBeNull();
  ws.openTaskCenter();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', { kind: 'overview' });
  expect(url.path()).toBe('/tasks');
  expect(url.added()).toBe(1);
});

it.each([{ sessions: [] }, { sessions: [pooledSession('available')] }])('restores the task overview on boot without selecting a chat (%j)', async ({ sessions }) => {
  const { rawState, url, ws } = createState({ initialPath: '/tasks', sessions });
  await ws.load();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', { kind: 'overview' });
  expect(rawState.activeSessionId).toBeUndefined();
  expect(url.path()).toBe('/tasks');
  expect(url.added()).toBe(0);
});

it('keeps an invalid overview deep link out of chat on boot', async () => {
  const { rawState, url, ws } = createState({ initialPath: '/tasks/unknown', sessions: [pooledSession('available')] });
  await ws.load();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', null);
  expect(rawState.activeSessionId).toBeUndefined();
  expect(url.path()).toBe('/tasks/unknown');
});

it('restores the task overview and host-bound detail through back and forward navigation', async () => {
  const prefix = '/relay/devices/a';
  setKimiClientDeps({ t: key => key, routeBase: () => new URL(`${window.location.origin}${prefix}/`) });
  const { rawState, ws } = await createBoundState({ initialPath: `${prefix}/?rc=1` });
  const detail = { workspaceId: 'project/one', expectedHostId: 'device/a', sessionId: 'source', taskId: 'task', executionId: 'run' };
  ws.openTaskCenter();
  ws.openTaskCenter(detail);
  const detailPath = `${prefix}/workspaces/project%2Fone/hosts/device%2Fa/tasks/source/task/run?rc=1`;
  expect(window.location.pathname + window.location.search).toBe(detailPath);
  ws.openTaskCenter();
  expect(window.location.pathname + window.location.search).toBe(`${prefix}/tasks?rc=1`);
  await goBack();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', detail));
  expect(window.location.pathname + window.location.search).toBe(detailPath);
  await goBack();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', { kind: 'overview' }));
  expect(window.location.pathname + window.location.search).toBe(`${prefix}/tasks?rc=1`);
  await goForward();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', detail));
  await goForward();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', { kind: 'overview' }));
  expect(rawState.mainView).toBe('taskCenter');
});

it('restores task details on boot and preserves relay prefix on navigation and popstate', async () => {
  const prefix = '/devices/device-a';
  const initialPath = prefix + '/workspaces/ws/tasks/s/t?rc=1';
  const { rawState, ws } = createState({ initialPath: prefix + '/workspaces/ws/tasks/s', sessions: [pooledSession('old')] });
  window.history.pushState(null, '', initialPath);
  await ws.load();
  await ws.bindSessionRoute();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState.activeSessionId).toBeUndefined();
  ws.openTaskCenter({ workspaceId: 'ws', sessionId: 's', taskId: 't', executionId: 'run' });
  expect(window.location.pathname + window.location.search).toBe(prefix + '/workspaces/ws/tasks/s/t/run?rc=1');
  await goBack();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', { workspaceId: 'ws', sessionId: 's', taskId: 't' }));
  await goBack();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', null));
  expect(rawState.mainView).toBe('taskCenter');
});

it('keeps a task deep link when boot discovers the previous chat has been deleted', async () => {
  const path = '/workspaces/other/tasks';
  const { rawState, url, ws } = createState({ initialPath: path, sessions: [pooledSession('available')], activeSessionId: 'gone' });
  vi.spyOn(getClientApi(), 'getSession').mockRejectedValue(new DaemonApiError({ code: 40401, msg: 'Session not found', requestId: 'example' }));
  await ws.load();
  await ws.bindSessionRoute();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState.activeSessionId).toBeUndefined();
  expect(url.path()).toBe(path);
  expect(url.added()).toBe(0);
  await ws.selectSession('available');
  ws.openTaskCenter({ workspaceId: 'other' });
  await goBack();
  await vi.waitFor(() => expect(rawState.mainView).toBe('chat'));
  expect(rawState.activeSessionId).toBe('available');
});

it.each(['ssh/a', null])('restores the selected task host from history (%s)', async expectedHostId => {
  const { rawState, ws } = await createBoundState({ initialPath: '/?rc=1' });
  const target = { workspaceId: 'work', sessionId: 'source', taskId: 'task', expectedHostId };
  ws.openTaskCenter(target);
  ws.openTaskCenter({ workspaceId: 'another' });
  await goBack();
  await vi.waitFor(() => expect(rawState).toHaveProperty('taskCenterTarget', target));
});

it.each(['reload', 'history'])('checks the stored task conversation source before reopening a same-ID chat (%s)', async mode => {
  const source = { workspaceId: 'ws1', sessionId: 'shared', expectedHostId: 'dev' };
  const path = '/sessions/shared';
  const { rawState, ws } = createState({ initialPath: path, sessions: [pooledSession('shared')] });
  if (mode === 'history') await ws.bindSessionRoute();
  window.history.replaceState({ ...window.history.state, taskSource: source }, '', path);
  if (mode === 'reload') await ws.load();
  else {
    ws.openTaskCenter({ workspaceId: 'other' });
    await goBack();
  }
  await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'workspace.taskCenter.sourceChanged' })]));
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', { workspaceId: source.workspaceId, expectedHostId: source.expectedHostId });
  expect(rawState.activeSessionId).toBeUndefined();
  expect(vi.mocked(getClientApi().getSession).mock.calls.filter(([id]) => id === 'shared')).toEqual([]);
});

it.each(['reload', 'history'])('records and revalidates the source when reopening the original task conversation (%s)', async mode => {
  const row = pooledSession('shared');
  const source = { workspaceId: row.workspaceId, sessionId: row.id, expectedHostId: null };
  const { rawState, ws, url } = await createBoundState({ sessions: [row, pooledSession('ordinary')] });
  const prepareTaskSource = vi.fn(async () => vi.fn(() => vi.fn()));
  Object.assign(getClientApi(), { prepareTaskSource });
  ws.openTaskCenter({ workspaceId: row.workspaceId, expectedHostId: null });
  await ws.openTaskConversation(source, true);
  expect(rawState.activeSessionId).toBe(row.id);
  expect(window.history.state).toMatchObject({ taskSource: source });
  ws.openSessionAdmin();
  ws.closeSessionAdmin();
  expect(window.history.state).toMatchObject({ taskSource: source });
  ws.openTaskCenter({ workspaceId: row.workspaceId, expectedHostId: null });
  workspacesStore().openWorkspace(row.workspaceId);
  await vi.waitFor(() => expect(window.history.state).toMatchObject({ taskSource: source }));
  if (mode === 'reload') await ws.load();
  else {
    ws.openTaskCenter({ workspaceId: row.workspaceId, expectedHostId: null });
    await goBack();
  }
  await vi.waitFor(() => expect(rawState.mainView).toBe('chat'));
  expect(prepareTaskSource.mock.calls).toEqual([[source], [source]]);
  expect(window.history.state).toMatchObject({ taskSource: source });
  await ws.selectSession('ordinary');
  expect(url.path()).toBe('/sessions/ordinary');
  expect(window.history.state.taskSource).toBeUndefined();
});

it('keeps a damaged task source history marker out of chat on boot', async () => {
  const { rawState, ws } = createState({ initialPath: '/sessions/shared', sessions: [pooledSession('shared')] });
  window.history.replaceState({ taskSource: { sessionId: 'shared', workspaceId: 'ws1' } }, '', '/sessions/shared');
  await ws.load();
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', null);
  expect(rawState.activeSessionId).toBeUndefined();
});

it('keeps a blocked chat out of the active workspace and session manager return paths', async () => {
  const row = pooledSession('shared');
  const source = { workspaceId: row.workspaceId, sessionId: row.id, expectedHostId: null };
  const { rawState, ws, url } = await createBoundState({ sessions: [row] });
  const bind = vi.fn((_notify: () => void) => vi.fn());
  Object.assign(getClientApi(), { prepareTaskSource: async () => bind });
  ws.openTaskCenter({ workspaceId: row.workspaceId, expectedHostId: null });
  await ws.openTaskConversation(source, false);
  ws.openSessionAdmin();
  bind.mock.calls[0]![0]();
  ws.closeSessionAdmin();
  expect(rawState.mainView).toBe('taskCenter');
  expect(url.path()).toBe('/workspaces/ws1/local/tasks');
  workspacesStore().openWorkspace(row.workspaceId);
  expect(rawState.mainView).toBe('taskCenter');
  expect(url.path()).toBe('/workspaces/ws1/local/tasks');
});

it('returning from a task source conversation to a draft clears the source marker and supports history', async () => {
  const row = pooledSession('shared');
  const source = { workspaceId: row.workspaceId, sessionId: row.id, expectedHostId: null };
  const { rawState, ws, url } = await createBoundState({ sessions: [row] });
  const prepareTaskSource = vi.fn(async () => vi.fn(() => vi.fn()));
  Object.assign(getClientApi(), { prepareTaskSource });
  ws.openTaskCenter({ workspaceId: row.workspaceId, expectedHostId: null });
  await ws.openTaskConversation(source, true);
  workspacesStore().openNewSessionDraft();
  expect(url.path()).toBe('/');
  expect(rawState.mainView).toBe('chat');
  expect(rawState.activeSessionId).toBeUndefined();
  expect(window.history.state.taskSource).toBeUndefined();

  await goBack();
  await vi.waitFor(() => expect(rawState.activeSessionId).toBe(row.id));
  expect(window.history.state).toMatchObject({ taskSource: source });
  expect(prepareTaskSource.mock.calls).toEqual([[source], [source]]);
  await goForward();
  await vi.waitFor(() => expect(rawState.activeSessionId).toBeUndefined());
  expect(url.path()).toBe('/');
  expect(window.history.state.taskSource).toBeUndefined();
});

it('a failed history lookup for an unknown chat preserves the task center', async () => {
  const target = { workspaceId: 'ws1', expectedHostId: null };
  const { rawState, ws, url } = await createBoundState({});
  ws.writeSessionUrl('missing', 'push');
  ws.openTaskCenter(target);
  const taskPath = url.path();
  await goBack();
  await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'sessions.openFailed' })]));
  expect(url.path()).toBe(taskPath);
  expect(rawState.mainView).toBe('taskCenter');
  expect(rawState).toHaveProperty('taskCenterTarget', target);
  expect(rawState.activeSessionId).toBeUndefined();
});
