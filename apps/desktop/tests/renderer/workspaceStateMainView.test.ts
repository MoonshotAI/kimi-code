// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { computed, nextTick, ref } from 'vue';

import { DaemonApiError, type AppSession } from '../../src/renderer/core/api';
import { filesStore, promptStore, sessionListStore, sessionShellStore, sessionsStore, warningsStore, workspacesStore } from '../../src/renderer/client/stores';
import {
  resetKimiClientDeps,
  setKimiClientDeps, initClientApi, resetClientApi, getClientApi,
} from '../../src/renderer/client/client';
import { checkOperationFailures, createFakeKimiWebApi, createWorkspaceRig } from '../../src/renderer/client/testing';
import { useExtensionsNavigation, useProjectsNavigation, useWorkspaceViews } from '../../src/renderer/client/composables';
import appSource from '../../src/renderer/App.vue?raw';


beforeEach(() => {
  checkOperationFailures(warningsStore());
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  warningsStore().resetWarnings();
  setKimiClientDeps({ t: (key) => key });
  onTestFinished(async () => {
    await nextTick();
    resetClientApi();
    resetKimiClientDeps();
  });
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

  sessionShellStore().mainView = 'chat';
  sessionShellStore().sessionLoading = false;
  sessionShellStore().loading = false;
  sessionListStore().flatSessionsSeeded = false;
  sessionListStore().flatSessionsNextPageToken = null;
  sessionListStore().flatSessionsHasMore = true;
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
    setSessions: (next: AppSession[]) => {
      sessionsStore().setSessions(next);
    },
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
    setActiveSessionId: (id: string | undefined) => {
      sessionsStore().setActiveSessionId(id);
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
  const ws = createWorkspaceRig(deps as never);
  onTestFinished(() => ws.sessionRouter().options.history.destroy());
  return { url, ws };
}

async function createBoundState(options: SetupOptions) {
  const setup = createState(options);
  await setup.ws.bindSessionRoute();
  return setup;
}

describe('mainView ↔ URL binding (session admin page)', () => {
  beforeEach(() => {
  });

  it('openSessionAdmin flips the main view and pushes /admin/sessions; idempotent', () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });

    ws.openSessionAdmin();

    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);

    ws.openSessionAdmin();
    expect(url.added()).toBe(1);
  });

  it('closeSessionAdmin returns to the chat view and restores the session URL', () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    ws.closeSessionAdmin();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(2);

    ws.closeSessionAdmin();
    expect(url.added()).toBe(2);
  });

  it("closeSessionAdmin falls back to '/' when no session is active", () => {
    const { url, ws } = createState();
    ws.openSessionAdmin();

    ws.closeSessionAdmin();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/');
  });

  it('suspends session-URL writes while the admin page is open', () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    ws.writeSessionUrl('s2', 'replace');
    ws.writeSessionUrl(undefined, 'push');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);

    sessionsStore().setActiveSessionId('s2');
    ws.closeSessionAdmin();
    expect(url.path()).toBe('/sessions/s2');
  });

  it('selectSession (user navigation) leaves the admin page and pushes the session URL', async () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await ws.selectSession('s2');

    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s2');
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(2);
  });

  it("selectSession with urlMode 'none'/'replace' keeps the admin page open", async () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await ws.selectSession('s2', { urlMode: 'none', skipTrack: true });
    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(sessionsStore().activeSessionId).toBe('s2');
    expect(url.path()).toBe('/admin/sessions');

    await ws.selectSession('s1', { urlMode: 'replace', skipTrack: true });
    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(1);
  });

  it('going back to /admin/sessions reopens the admin page, session untouched', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();
    ws.closeSessionAdmin();

    await goBack();

    await vi.waitFor(() => expect(sessionShellStore().mainView).toBe('sessionAdmin'));
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
  });

  it('going back out of the admin page restores the chat view and selects the landed session', async () => {
    const { ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();
    await ws.selectSession('s2', { urlMode: 'none', skipTrack: true });

    await goBack();

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s1'));
    expect(sessionShellStore().mainView).toBe('chat');
  });

  it("going back out of the admin page to '/' clears the active session", async () => {
    const { ws } = await createBoundState({
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.openSessionAdmin();

    await goBack();

    await vi.waitFor(() => expect(sessionShellStore().mainView).toBe('chat'));
    expect(sessionsStore().activeSessionId).toBeUndefined();
  });
});

describe('back and forward between sessions', () => {
  it('keeps the remote control query and goes back to the device link it was opened from', async () => {
    const { ws } = await createBoundState({
      initialPath: '/devices/dev-1/sessions/s1?rc=1&from=kimi_code_desktop',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });

    await ws.selectSession('s2');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/sessions/s2?rc=1&from=kimi_code_desktop');
    await goBack();

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s1'));
    expect(window.location.pathname).toBe('/devices/dev-1/sessions/s1');
  });

  it('stays put until a session that is not in the list has loaded, then takes the same step', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');
    const fetch = deferSessionFetch();

    await goBack();

    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    expect(sessionsStore().activeSessionId).toBe('s1');
    fetch.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
    expect(url.added()).toBe(2);
  });

  it('opens a session behind an older history entry that carries no step position', async () => {
    window.history.pushState(null, '', '/sessions/s9');
    const { url } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    const fetch = deferSessionFetch();

    await goBack();
    fetch.resolve(pooledSession('s9'));

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
  });

  it.each([
    ['no longer exists', new DaemonApiError({ code: 40401, msg: 'not found', requestId: 'r' }), 'sessions.notFound'],
    ['cannot be loaded right now', new Error('network down'), 'sessions.openFailed'],
  ])('warns and keeps the address on the shown session when the session behind an older entry %s', async (_name, failure, warning) => {
    window.history.pushState(null, '', '/sessions/s9');
    const { url } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    (getClientApi().getSession as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(failure);

    await goBack();

    await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: warning })]));
    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    expect(sessionsStore().activeSessionId).toBe('s1');
  });

  it('still reaches the session behind an older entry later after another session took over its load', async () => {
    window.history.pushState(null, '', '/sessions/s9');
    const { url, ws } = await createBoundState({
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
    await vi.waitFor(() => expect(sessionsStore().sessions.some((s) => s.id === 's9')).toBe(true));
    expect(sessionsStore().activeSessionId).toBe('s2');

    await goBack();

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s9'));
    expect(url.path()).toBe('/sessions/s9');
  });

  it('drops a step that is still loading its session when another unloaded session is opened', async () => {
    const { url, ws } = await createBoundState({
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
    await vi.waitFor(() => expect(sessionsStore().sessions.some((s) => s.id === 's9')).toBe(true));
    expect(go).not.toHaveBeenCalled();
    open.resolve(pooledSession('s7'));
    await opening;

    expect(sessionsStore().activeSessionId).toBe('s7');
    expect(url.path()).toBe('/sessions/s7');
  });

  it('replaces the entry of a session that no longer exists with the most recent session', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's2',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s2', 'push');
    (getClientApi().getSession as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new DaemonApiError({ code: 40401, msg: 'not found', requestId: 'r' }));

    await goBack();

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe('s1'));
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(2);
    expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'sessions.notFound' })]);
  });

  it('records the project of the draft that replaces a gone session when no session is left', async () => {
    useWorkspaces('ws1');
    const { url, ws } = await createBoundState({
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

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBeUndefined());
    expect(url.path()).toBe('/');
    expect(window.history.state).toMatchObject({ draftWorkspaceId: 'ws1' });
  });

  it('stays where it was and warns when the session cannot be loaded right now', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    ws.writeSessionUrl('s9', 'push');
    ws.writeSessionUrl('s1', 'push');

    await goBack();

    await vi.waitFor(() => expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'sessions.openFailed' })]));
    expect(url.path()).toBe('/sessions/s1');
    expect(sessionsStore().activeSessionId).toBe('s1');
  });

  it.each([
    ['a newer step', async () => goForward(), 's2'],
    ['opening another session', async (ws: ReturnType<typeof createState>['ws']) => ws.selectSession('s2'), 's2'],
    ['selecting the session on screen', async (ws: ReturnType<typeof createState>['ws']) => ws.selectSession('s1'), 's1'],
    ['opening the project of the session on screen', async (ws: ReturnType<typeof createState>['ws']) => ws.openWorkspace('ws1'), 's1'],
  ])('drops a step that is still loading its session when %s takes over', async (_name, takeOver, landed) => {
    const { url, ws } = await createBoundState({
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
    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBe(landed));
    const go = vi.spyOn(ws.sessionRouter(), 'go');
    fetch.resolve(pooledSession('s9'));
    await vi.waitFor(() => expect(sessionsStore().sessions.some((s) => s.id === 's9')).toBe(true));

    expect(go).not.toHaveBeenCalled();
    expect(url.path()).toBe(`/sessions/${landed}`);
    expect(warningsStore().warnings).toEqual([]);
  });

  it('going back to the draft drops a session that is still loading and closes its file diff', async () => {
    const { url, ws } = await createBoundState({ sessions: [pooledSession('s1')] });
    await ws.selectSession('s1');
    sessionShellStore().sessionLoading = true;
    filesStore().selectedDiffPath = 'src/a.ts';
    const fetch = deferSessionFetch();
    const selecting = ws.selectSession('s9');

    await goBack();
    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBeUndefined());
    fetch.resolve(pooledSession('s9'));
    await selecting;

    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(url.path()).toBe('/');
    expect(sessionShellStore().sessionLoading).toBe(false);
    expect(filesStore().selectedDiffPath).toBeNull();
  });

  it('going back to a draft restores the project and entry it was last shown with', async () => {
    useWorkspaces('ws1', 'ws2');
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1', 'ws1'), pooledSession('s2', 'ws2')],
      activeSessionId: 's1',
    });
    workspacesStore().selectWorkspace('ws2');
    promptStore().setDraftEntry('workspace');
    sessionsStore().setActiveSessionId(undefined);
    ws.writeSessionUrl(undefined, 'push');
    promptStore().setDraftEntry('newChat');
    ws.writeSessionUrl(undefined, 'push');
    expect(url.added()).toBe(1);
    await ws.selectSession('s1');
    promptStore().setDraftEntry('workspace');

    await goBack();

    await vi.waitFor(() => expect(sessionsStore().activeSessionId).toBeUndefined());
    const { activeWorkspaceId } = useWorkspaceViews();
    expect(activeWorkspaceId.value).toBe('ws2');
    expect(promptStore().draftEntry).toBe('newChat');
  });
});

describe('leaving the current session', () => {
  it.each([
    ['its project is deleted elsewhere', async (ws: ReturnType<typeof createState>['ws']) => ws.applyWorkspaceEvent({ type: 'workspaceDeleted', workspaceId: 'ws1', root: '/repo/ws1' }), 0],
    ['it is gone and no other session is left', async (ws: ReturnType<typeof createState>['ws']) => {
      sessionsStore().setSessions([]);
      await ws.leaveSession();
    }, 0],
    ['a project without sessions is opened', async (ws: ReturnType<typeof createState>['ws']) => ws.openWorkspace('ws2'), 1],
    ['a new chat is opened', async (ws: ReturnType<typeof createState>['ws']) => { ws.openNewSessionDraft(); }, 1],
  ])('when %s, it ends the session load, closes its file diff and shows the draft', async (_name, leave, added) => {
    useWorkspaces('ws1', 'ws2');
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1', 'ws1')],
      activeSessionId: 's1',
    });
    sessionShellStore().sessionLoading = true;
    filesStore().selectedDiffPath = 'src/a.ts';

    await leave(ws);

    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(sessionShellStore().sessionLoading).toBe(false);
    expect(filesStore().selectedDiffPath).toBeNull();
    expect(url.path()).toBe('/');
    expect(url.added()).toBe(added);
  });
});

describe('load() deep links', () => {

  it('load() deep link /admin/sessions: opens the admin page, auto-selects in the background, keeps the URL', async () => {
    const { url, ws } = createState({
      initialPath: '/admin/sessions',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(0);
  });

  it('load() deep link /sessions/<id> still opens that session (regression)', async () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s2',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s2');
    expect(url.path()).toBe('/sessions/s2');
    expect(url.added()).toBe(0);
  });

  it("load() '/' auto-selects the most-recent session with a URL replace (regression)", async () => {
    const { url, ws } = createState({
      initialPath: '/',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(0);
  });
});

describe('session admin on mobile devices', () => {
  const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

  function stubDevice(userAgent: string, maxTouchPoints: number): void {
    vi.stubGlobal('navigator', Object.create(navigator, {
      userAgent: { value: userAgent, configurable: true },
      maxTouchPoints: { value: maxTouchPoints, configurable: true },
    }));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lands an iPhone on the session list root instead of /admin/sessions when loaded via deep link', async () => {
    stubDevice(IPHONE_UA, 5);
    const { url, ws } = createState({
      initialPath: '/admin/sessions',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(url.path()).toBe('/');
    expect(url.added()).toBe(0);
  });

  it('keeps an iPhone on its current chat session when openSessionAdmin is invoked', async () => {
    stubDevice(IPHONE_UA, 5);
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });

    ws.openSessionAdmin();
    await Promise.resolve();

    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/sessions/s1');
    expect(url.added()).toBe(0);
  });

  it('redirects an iPhone back to the current session on external navigation to /admin/sessions', async () => {
    stubDevice(IPHONE_UA, 5);
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });

    await ws.sessionRouter().push('/admin/sessions');

    await vi.waitFor(() => expect(url.path()).toBe('/sessions/s1'));
    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s1');
  });

  it('still opens /admin/sessions via deep link on an iPad', async () => {
    stubDevice(IPAD_UA, 5);
    const { url, ws } = createState({
      initialPath: '/admin/sessions',
      sessions: [pooledSession('s1'), pooledSession('s2')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(url.path()).toBe('/admin/sessions');
    expect(url.added()).toBe(0);
  });
});

describe('extensions main view', () => {
  it('openMainView(extensions) pushes /extensions and closeMainView restores the chat URL', () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });

    ws.openMainView('extensions');
    expect(sessionShellStore().mainView).toBe('extensions');
    expect(url.path()).toBe('/extensions');

    ws.closeMainView();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s1');
  });

  it('selecting a session leaves the extensions view and pushes the session URL', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/',
      sessions: [pooledSession('s1')],
    });
    ws.openMainView('extensions');

    await ws.selectSession('s1');

    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s1');
  });

  it('load() deep link /extensions opens the extensions view and keeps the URL', async () => {
    const { url, ws } = createState({
      initialPath: '/extensions',
      sessions: [pooledSession('s1')],
    });

    await ws.load();

    expect(sessionShellStore().mainView).toBe('extensions');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/extensions');
    expect(url.added()).toBe(0);
  });

  it('useExtensionsNavigation opens /extensions and closes back to the active session', () => {
    const { url } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1')],
      activeSessionId: 's1',
    });
    const { openExtensions, closeExtensions, consumeRequestedTab } = useExtensionsNavigation();

    closeExtensions();
    expect(sessionShellStore().mainView).toBe('chat');

    openExtensions({ tab: 'installed' });
    expect(sessionShellStore().mainView).toBe('extensions');
    expect(url.path()).toBe('/extensions');
    expect(consumeRequestedTab()).toBe('installed');
    expect(consumeRequestedTab()).toBeNull();

    openExtensions({ tab: 'installed' });
    openExtensions();
    expect(consumeRequestedTab()).toBeNull();

    closeExtensions();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s1');
  });
});

describe('Tower Projects main view', () => {
  it('opens at /projects and closes back to the chat that was open', () => {
    const { url } = createState({ initialPath: '/sessions/s1', sessions: [pooledSession('s1')], activeSessionId: 's1' });
    const { openProjects, closeProjects } = useProjectsNavigation();

    closeProjects();
    expect(url.added()).toBe(0);
    openProjects();
    expect(sessionShellStore().mainView).toBe('projects');
    expect(url.path()).toBe('/projects');

    closeProjects();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/sessions/s1');
  });

  it('is still there after a restart, with the last session behind it', async () => {
    const { url, ws } = createState({ initialPath: '/projects', sessions: [pooledSession('s1')] });
    await ws.load();
    expect(sessionShellStore().mainView).toBe('projects');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(url.path()).toBe('/projects');
    expect(url.added()).toBe(0);
  });

  it('takes the place of Extensions and the other way round; closing one never uncovers the other', () => {
    const { url } = createState({ initialPath: '/sessions/s1', sessions: [pooledSession('s1')], activeSessionId: 's1' });
    const { openExtensions, closeExtensions } = useExtensionsNavigation();
    const { openProjects, closeProjects } = useProjectsNavigation();

    openExtensions();
    openProjects();
    expect(sessionShellStore().mainView).toBe('projects');
    closeExtensions();
    expect(sessionShellStore().mainView).toBe('projects');
    closeProjects();
    expect(sessionShellStore().mainView).toBe('chat');

    openProjects();
    openExtensions();
    closeProjects();
    expect(sessionShellStore().mainView).toBe('extensions');
    expect(url.path()).toBe('/extensions');
  });

  it('gives way to the chat of the project that is chosen, also when that chat was open behind it, or to a link to a session', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1', sessions: [pooledSession('s1'), pooledSession('s2')], activeSessionId: 's1',
    });
    const { openProjects } = useProjectsNavigation();
    for (const id of ['s1', 's2', 's1']) {
      openProjects();
      await ws.selectSession(id);
      expect(sessionShellStore().mainView).toBe('chat');
      expect(url.path()).toBe(`/sessions/${id}`);
    }
    openProjects();
    await ws.sessionRouter().push('/sessions/s2');
    expect(sessionShellStore().mainView).toBe('chat');
    expect(sessionsStore().activeSessionId).toBe('s2');
  });

  it('is part of back and forward, next to Extensions', async () => {
    const { ws } = await createBoundState({
      initialPath: '/sessions/s1', sessions: [pooledSession('s1')], activeSessionId: 's1',
    });
    useProjectsNavigation().openProjects();
    useExtensionsNavigation().openExtensions();
    await ws.selectSession('s1');

    for (const [step, view] of [
      [goBack, 'extensions'], [goBack, 'projects'], [goBack, 'chat'], [goForward, 'projects'], [goForward, 'extensions'],
    ] as const) {
      await step();
      await vi.waitFor(() => expect(sessionShellStore().mainView).toBe(view));
    }
    expect(sessionsStore().activeSessionId).toBe('s1');
  });

  it('stays when the project behind it is deleted or archived, and closes to a new session then', () => {
    const { url } = createState({ initialPath: '/sessions/s1', sessions: [pooledSession('s1')], activeSessionId: 's1' });
    const { openProjects, closeProjects, clearChatBehindProjects } = useProjectsNavigation();
    expect(clearChatBehindProjects()).toBe(false);
    expect(sessionsStore().activeSessionId).toBe('s1');

    openProjects();
    expect(clearChatBehindProjects()).toBe(true);
    expect(sessionShellStore().mainView).toBe('projects');
    expect(url.path()).toBe('/projects');
    expect(sessionsStore().activeSessionId).toBeUndefined();

    closeProjects();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/');
  });
});

describe('one main-area page at a time (Extensions, Tower Projects, sessions)', () => {
  it('leaving Extensions for a session or a new session shows only the chat', async () => {
    const { url, ws } = createState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    const { openExtensions } = useExtensionsNavigation();

    openExtensions();
    await ws.selectSession('s2');
    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/sessions/s2');

    openExtensions();
    await ws.selectSession('s2');
    expect(sessionShellStore().mainView).toBe('chat');

    openExtensions();
    ws.openDraft();
    expect(sessionShellStore().mainView).toBe('chat');
    expect(url.path()).toBe('/');
  });

  it('back and forward go through the Extensions page', async () => {
    const { url, ws } = await createBoundState({
      initialPath: '/sessions/s1',
      sessions: [pooledSession('s1'), pooledSession('s2')],
      activeSessionId: 's1',
    });
    await ws.selectSession('s2');
    useExtensionsNavigation().openExtensions();

    await goBack();
    await vi.waitFor(() => expect(sessionShellStore().mainView).toBe('chat'));
    expect(sessionsStore().activeSessionId).toBe('s2');
    expect(url.path()).toBe('/sessions/s2');

    await goForward();
    await vi.waitFor(() => expect(sessionShellStore().mainView).toBe('extensions'));
  });

  it('App.vue shows each main-area page only for its own main view', () => {
    const phoneShell = appSource.slice(appSource.indexOf('<MobileAppShell'), appSource.indexOf('</MobileAppShell>'));
    expect(phoneShell).toContain('<TowerProjectsView');
    const mainArea = appSource.replace(phoneShell, '');
    const shownWhen = (tagOrClass: string) => {
      const start = mainArea.indexOf(tagOrClass);
      expect(start).toBeGreaterThan(-1);
      return mainArea.slice(mainArea.lastIndexOf('<', start), mainArea.indexOf('>', start));
    };
    expect(shownWhen('<ConversationPane')).toContain("v-show=\"mainView === 'chat'");
    expect(shownWhen('<SessionAdminView')).toContain("v-show=\"mainView === 'sessionAdmin'");
    expect(shownWhen('<ExtensionsView')).toContain("v-show=\"mainView === 'extensions'");
    expect(shownWhen('<TowerProjectsView')).toContain("v-show=\"mainView === 'projects'");
  });
});
