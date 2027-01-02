import { storeToRefs } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { nextTick } from 'vue';

import type { AppConfig, AppSession, AppWorkspace, ReadRequestOptions, SessionsPage } from '../../../src/renderer/core/api';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { configStore } from '../../../src/renderer/client/stores/config';
import { sessionListStore, setSessionListHooks } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { useFlatSessions } from '../../../src/renderer/client/composables/useFlatSessions';
import { useSidebarSessionLists } from '../../../src/renderer/client/composables/useSidebarSessionLists';
import { useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { createWorkspaceActions } from '../../../src/renderer/client/composables/useWorkspaceActions';
import { createWorkspaceLifecycle } from '../../../src/renderer/client/composables/useWorkspaceLifecycle';
import { useWorkspaceViews } from '../../../src/renderer/client/composables/useWorkspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { createWorkspaceNavigationStub } from '../../../src/renderer/client/testing/workspaceNavigation';

const { loadFileTreeChildren, observeSessionMoves } = useWorkspaceFiles();

function makeSession(id: string, updatedAt: string): AppSession {
  return { id, title: `Session ${id}`, createdAt: updatedAt, updatedAt, cwd: '/workspace' } as AppSession;
}

beforeEach(() => {
  sessionListStore().resetSessionList();
  sessionsStore().setSessions([]);
  configStore().resetConfig();
});

describe('sessionListStore pagination state', () => {
  it('starts with the defaults the facade rawState used to initialize', () => {
    const store = sessionListStore();
    expect(store.sessionsFullyLoaded).toBe(false);
    expect(store.flatSessionsNextPageToken).toBeNull();
    expect(store.flatSessionsHasMore).toBe(true);
    expect(store.flatSessionsLoading).toBe(false);
    expect(store.flatSessionsLoadingMore).toBe(false);
    expect(store.flatSessionsSeeded).toBe(false);
    expect(store.doneSessions).toEqual([]);
    expect(store.doneSessionsNextPageToken).toBeNull();
    expect(store.doneSessionsHasMore).toBe(true);
    expect(store.doneSessionsLoading).toBe(false);
    expect(store.doneSessionsLoadingMore).toBe(false);
    expect(store.doneSessionsSeeded).toBe(false);
  });
});

describe('sessionListStore tombstones', () => {
  it('add / has / clear archive tombstones', () => {
    const store = sessionListStore();
    expect(store.hasArchiveTombstone('a')).toBe(false);
    store.addArchiveTombstone('a');
    expect(store.hasArchiveTombstone('a')).toBe(true);
    store.clearArchiveTombstone('a');
    expect(store.hasArchiveTombstone('a')).toBe(false);
  });

  it('caps archive tombstones at 500 with oldest-first eviction', () => {
    const store = sessionListStore();
    for (let i = 0; i < 500; i++) store.addArchiveTombstone(`s${i}`);
    store.addArchiveTombstone('s500');
    expect(store.hasArchiveTombstone('s0')).toBe(false);
    expect(store.hasArchiveTombstone('s1')).toBe(true);
    expect(store.hasArchiveTombstone('s500')).toBe(true);
    store.addArchiveTombstone('s500');
    expect(store.hasArchiveTombstone('s1')).toBe(true);
  });

  it('caps deleted tombstones at 500 with oldest-first eviction', () => {
    const store = sessionListStore();
    for (let i = 0; i < 500; i++) store.addDeletedTombstone(`s${i}`);
    store.addDeletedTombstone('s500');
    expect(store.hasDeletedTombstone('s0')).toBe(false);
    expect(store.hasDeletedTombstone('s500')).toBe(true);
  });

  it('markRestoredRecently records a timestamp and clearRestoredRecently clears both markers', () => {
    const store = sessionListStore();
    store.addRestoredRecently('a');
    store.markRestoredRecently('a');
    expect(store.hasRestoredRecently('a')).toBe(true);
    expect(store.restoredAt('a')).toBeTypeOf('number');
    store.clearRestoredRecently('a');
    expect(store.hasRestoredRecently('a')).toBe(false);
    expect(store.restoredAt('a')).toBeUndefined();
  });

  it('caps restored-recently markers at 500 with oldest-first eviction', () => {
    const store = sessionListStore();
    for (let i = 0; i < 500; i++) store.addRestoredRecently(`s${i}`);
    store.addRestoredRecently('s500');
    expect(store.hasRestoredRecently('s0')).toBe(false);
    expect(store.hasRestoredRecently('s500')).toBe(true);
  });

  it('tombstonesEmpty reflects both tombstone sets', () => {
    const store = sessionListStore();
    expect(store.tombstonesEmpty()).toBe(true);
    store.addArchiveTombstone('a');
    expect(store.tombstonesEmpty()).toBe(false);
    store.clearArchiveTombstone('a');
    store.addDeletedTombstone('b');
    expect(store.tombstonesEmpty()).toBe(false);
  });

  it('resetSessionList restores defaults and clears bookkeeping', () => {
    const store = sessionListStore();
    store.sessionsFullyLoaded = true;
    store.flatSessionsSeeded = true;
    store.doneSessions = [makeSession('a', '2026-01-01T00:00:00.000Z')];
    store.doneSessionsSeeded = true;
    store.addArchiveTombstone('a');
    store.addDeletedTombstone('b');
    store.addRestoredRecently('c');
    store.markRestoredRecently('c');
    store.resetSessionList();
    expect(store.sessionsFullyLoaded).toBe(false);
    expect(store.flatSessionsSeeded).toBe(false);
    expect(store.doneSessions).toEqual([]);
    expect(store.doneSessionsSeeded).toBe(false);
    expect(store.tombstonesEmpty()).toBe(true);
    expect(store.hasRestoredRecently('c')).toBe(false);
    expect(store.restoredAt('c')).toBeUndefined();
  });
});


describe('sessionListStore title domain', () => {
  const apiMock: Record<string, unknown> = {};
  const notifyMock = vi.fn();
  const failureMock = vi.fn();

  beforeEach(() => {
    notifyMock.mockClear();
    failureMock.mockClear();
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
    setSessionListHooks({
      pushOperationFailure: failureMock,
      notify: notifyMock,
    });
    configStore().config = {} as AppConfig;
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
    setSessionListHooks(null);
  });

  it('maybeGenerateSessionTitle fires once and marks done on success', async () => {
    const generateSessionTitle = vi.fn().mockResolvedValue('Generated');
    apiMock.generateSessionTitle = generateSessionTitle;
    const store = sessionListStore();

    store.maybeGenerateSessionTitle('a');
    await vi.waitFor(() => expect(generateSessionTitle).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    store.maybeGenerateSessionTitle('a');
    store.maybeGenerateSessionTitle('a');
    expect(generateSessionTitle).toHaveBeenCalledTimes(1);
    expect(generateSessionTitle).toHaveBeenCalledWith('a', { source: 'first_turn' });
  });

  it('maybeGenerateSessionTitle caps attempts at three when the title never lands', async () => {
    const generateSessionTitle = vi.fn().mockResolvedValue(null);
    apiMock.generateSessionTitle = generateSessionTitle;
    const store = sessionListStore();

    for (let i = 0; i < 5; i++) store.maybeGenerateSessionTitle('a');
    await vi.waitFor(() => expect(generateSessionTitle).toHaveBeenCalledTimes(3));

    store.maybeGenerateSessionTitle('a');
    expect(generateSessionTitle).toHaveBeenCalledTimes(3);
  });

  it('maybeGenerateSessionTitle skips the API call when auto title is off', async () => {
    const generateSessionTitle = vi.fn().mockResolvedValue('Generated');
    apiMock.generateSessionTitle = generateSessionTitle;
    configStore().config = { autoSessionTitle: false } as AppConfig;
    sessionListStore().maybeGenerateSessionTitle('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(generateSessionTitle).not.toHaveBeenCalled();
  });

  it('maybeGenerateSessionTitle skips the API call when config is not loaded', async () => {
    const generateSessionTitle = vi.fn().mockResolvedValue('Generated');
    apiMock.generateSessionTitle = generateSessionTitle;
    configStore().resetConfig();
    sessionListStore().maybeGenerateSessionTitle('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(generateSessionTitle).not.toHaveBeenCalled();
  });

  it('renameSession updates the pool row and the done-list copy', async () => {
    apiMock.updateSession = vi.fn().mockResolvedValue({});
    sessionsStore().setSessions([makeSession('a', '2026-01-01T00:00:00.000Z')]);
    sessionListStore().doneSessions = [makeSession('a', '2026-01-01T00:00:00.000Z')];

    await sessionListStore().renameSession('a', 'renamed');

    expect(sessionsStore().sessions[0]!.title).toBe('renamed');
    expect(sessionListStore().doneSessions[0]!.title).toBe('renamed');
    expect(apiMock.updateSession).toHaveBeenCalledWith('a', { title: 'renamed' });
  });

  it('renames only the selected archived session in the list', async () => {
    showOnlyWorkspace('workspace');
    onTestFinished(() => {
      delete apiMock.listSessions;
      showOnlyWorkspace(null);
    });
    const older = appSession({ id: 'a', title: 'Alpha', archived: true, lastPrompt: 'One' });
    const newer = appSession({
      id: 'b', title: 'Beta', archived: true, lastPrompt: 'Two', updatedAt: '2026-12-01T00:00:00Z',
    });
    const listSessions = vi.fn().mockResolvedValue({ items: [newer, older], hasMore: false, nextPageToken: null, total: 2 });
    apiMock.listSessions = listSessions;
    apiMock.updateSession = vi.fn().mockResolvedValue({ session: { ...older, title: 'new title' } });
    const { doneSessions } = useSidebarSessionLists();
    const titles = () => doneSessions.value.map((row) => [row.id, row.title]);

    await sessionListStore().ensureDoneSessions();
    expect(listSessions.mock.calls[0]?.[0]).toMatchObject({ archived: true });
    expect(titles()).toEqual([['b', 'Beta'], ['a', 'Alpha']]);

    await sessionListStore().renameSession('a', 'new title');

    expect(apiMock.updateSession).toHaveBeenCalledExactlyOnceWith('a', { title: 'new title' });
    expect(titles()).toEqual([['b', 'Beta'], ['a', 'new title']]);
  });

  it('renameSession surfaces failures via pushOperationFailure', async () => {
    apiMock.updateSession = vi.fn().mockRejectedValue(new Error('boom'));

    await sessionListStore().renameSession('a', 'renamed');

    expect(failureMock).toHaveBeenCalledWith('renameSession', expect.any(Error), { sessionId: 'a' });
  });

  it('regenerateSessionTitle returns the title and syncs the done-list copy', async () => {
    apiMock.generateSessionTitle = vi.fn().mockResolvedValue('Digested');
    sessionListStore().doneSessions = [makeSession('a', '2026-01-01T00:00:00.000Z')];

    const title = await sessionListStore().regenerateSessionTitle('a');

    expect(title).toBe('Digested');
    expect(sessionListStore().doneSessions[0]!.title).toBe('Digested');
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it('regenerateSessionTitle notifies when the digest is unavailable', async () => {
    apiMock.generateSessionTitle = vi.fn().mockResolvedValue(null);

    const title = await sessionListStore().regenerateSessionTitle('a');

    expect(title).toBeNull();
    expect(notifyMock).toHaveBeenCalledWith({ severity: 'info', title: 'sidebar.genTitleUnavailable' });
  });
});

describe('sessionListStore cancellable background reads', () => {
  const getSession = vi.fn<(id: string, options?: ReadRequestOptions) => Promise<AppSession>>();
  const listSessions = vi.fn<(input?: unknown, options?: ReadRequestOptions) => Promise<SessionsPage>>();
  const listSessionGroups = vi.fn();
  const failure = vi.fn();
  const { ensureFlatSessions, loadMoreFlatSessions } = useFlatSessions();
  let warningFailure: MockInstance<ReturnType<typeof warningsStore>['pushOperationFailure']>;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  function row(id: string): AppSession {
    return {
      ...makeSession(id, '1970-01-01T00:00:00.001Z'),
      workspaceId: 'ws1',
      lastPrompt: 'prompt',
      busy: false,
      archived: false,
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
    };
  }

  function page(id: string): SessionsPage {
    return { items: [row(id)], hasMore: false, nextPageToken: null, total: 1 };
  }

  beforeEach(() => {
    getSession.mockReset();
    listSessions.mockReset();
    listSessionGroups.mockReset();
    failure.mockClear();
    sessionsStore().setActiveSessionId('active');
    connectionStore().eventCountBySession.clear();
    workspacesStore().workspaces = [{ id: 'ws1', root: '/workspace', name: 'workspace', sessionCount: 1 }];
    initClientApi(createFakeKimiWebApi({ getSession, listSessions, listSessionGroups } as never));
    setKimiClientDeps({ t: (key) => key });
    setSessionListHooks({ pushOperationFailure: failure });
    warningFailure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(failure);
  });

  afterEach(() => {
    warningFailure.mockRestore();
    sessionListStore().cancelBackgroundReads();
    resetClientApi();
    resetKimiClientDeps();
    setSessionListHooks(null);
  });

  it('appends the next page in the flat list and stops at the last page', async () => {
    const next = deferred<SessionsPage>();
    const recent = { ...row('recent'), updatedAt: '2026-01-01T00:00:00Z' };
    listSessions
      .mockResolvedValueOnce({ items: [recent], hasMore: true, nextPageToken: 'next', total: 2 })
      .mockReturnValueOnce(next.promise);
    const { flatSessions, flatSessionsHasMore, loadMoreFlatSessions } = useSidebarSessionLists();
    const { flatSessionsLoadingMore } = storeToRefs(sessionListStore());
    const ids = () => flatSessions.value.map((item) => item.id);

    await ensureFlatSessions();
    expect(ids()).toEqual(['recent']);
    expect(flatSessionsHasMore.value).toBe(true);

    loadMoreFlatSessions();
    await vi.waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
    expect(listSessions.mock.calls[1]?.[0]).toMatchObject({ pageToken: 'next' });
    expect(flatSessionsLoadingMore.value).toBe(true);
    expect(ids()).toEqual(['recent']);

    next.resolve({ ...page('older'), total: 2 });
    await vi.waitFor(() => expect(flatSessionsLoadingMore.value).toBe(false));
    expect(ids()).toEqual(['recent', 'older']);
    expect(flatSessionsHasMore.value).toBe(false);
    loadMoreFlatSessions();
    expect(listSessions).toHaveBeenCalledTimes(2);
  });

  it('defaults non-current hydration to background but keeps current hydration in the foreground', async () => {
    const store = sessionListStore();
    getSession.mockResolvedValue({ ...makeSession('other', '2026-01-01'), busy: false });
    await store.hydrateLiveSession('other');
    await store.hydrateLiveSession('active');

    expect(getSession).toHaveBeenNthCalledWith(1, 'other', { background: true, signal: expect.any(AbortSignal) });
    expect(getSession).toHaveBeenNthCalledWith(2, 'active', { background: false, signal: expect.any(AbortSignal) });
  });

  it('propagates cancellation and drops a late hydration merge even when the transport ignores abort', async () => {
    const pending = deferred<AppSession>();
    getSession.mockReturnValue(pending.promise);
    sessionsStore().setSessions([{ ...makeSession('other', '2026-01-01'), busy: true }]);
    const controller = new AbortController();
    const hydration = sessionListStore().hydrateLiveSession('other', { background: true, signal: controller.signal });
    const signal = getSession.mock.calls[0]![1]!.signal!;
    controller.abort();
    expect(signal.aborted).toBe(true);
    pending.resolve({ ...makeSession('other', '2026-01-01'), busy: false });
    await hydration;
    expect(sessionsStore().sessions[0]!.busy).toBe(true);
  });

  it('aborts only a deleted session and never removes its newer hydration controller from an older finally', async () => {
    const old = deferred<AppSession>();
    const current = deferred<AppSession>();
    const other = deferred<AppSession>();
    getSession.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise).mockReturnValueOnce(other.promise);
    const store = sessionListStore();
    sessionsStore().setSessions([
      { ...makeSession('a', '2026-01-01'), busy: true },
      { ...makeSession('b', '2026-01-01'), busy: true },
    ]);
    const oldHydration = store.hydrateLiveSession('a');
    const currentHydration = store.hydrateLiveSession('a');
    const otherHydration = store.hydrateLiveSession('b');
    expect(getSession.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    old.resolve({ ...makeSession('a', '2026-01-01'), busy: false });
    await oldHydration;
    store.noteSessionDeleted('a');
    expect(getSession.mock.calls[1]![1]!.signal!.aborted).toBe(true);
    expect(getSession.mock.calls[2]![1]!.signal!.aborted).toBe(false);
    current.resolve({ ...makeSession('a', '2026-01-01'), busy: false });
    other.resolve({ ...makeSession('b', '2026-01-01'), busy: false });
    await Promise.all([currentHydration, otherHydration]);
    expect(sessionsStore().sessions.find((s) => s.id === 'a')!.busy).toBe(true);
    expect(sessionsStore().sessions.find((s) => s.id === 'b')!.busy).toBe(false);
  });

  it('keeps event-fresh activity over a stale background hydration', async () => {
    const pending = deferred<AppSession>();
    getSession.mockReturnValue(pending.promise);
    sessionsStore().setSessions([{ ...makeSession('other', '2026-01-01'), busy: true }]);
    const hydration = sessionListStore().hydrateLiveSession('other');
    connectionStore().noteSessionEvent('other');
    pending.resolve({ ...makeSession('other', '2026-01-01'), busy: false });
    await hydration;
    expect(sessionsStore().sessions[0]!.busy).toBe(true);
  });

  it('cancels flat and archived reads on reset without stale rows, cursors, seeded flags or loading resets', async () => {
    const oldFlat = deferred<SessionsPage>();
    const oldDone = deferred<SessionsPage>();
    const newFlat = deferred<SessionsPage>();
    const newDone = deferred<SessionsPage>();
    listSessions.mockReturnValueOnce(oldFlat.promise).mockReturnValueOnce(oldDone.promise)
      .mockReturnValueOnce(newFlat.promise).mockReturnValueOnce(newDone.promise);
    const store = sessionListStore();
    const first = [ensureFlatSessions(), store.ensureDoneSessions()];
    store.resetSessionList();
    const second = [ensureFlatSessions(), store.ensureDoneSessions()];
    expect(listSessions.mock.calls.slice(0, 2).every(([, options]) => options?.signal?.aborted)).toBe(true);
    expect(listSessions.mock.calls.every(([, options]) => options?.background === true)).toBe(true);

    oldFlat.resolve({ ...page('stale-flat'), nextPageToken: 'stale-token', hasMore: true });
    oldDone.resolve({ ...page('stale-done'), items: [{ ...row('stale-done'), archived: true }] });
    await Promise.all(first);
    expect(sessionsStore().sessions).toEqual([]);
    expect(store.doneSessions).toEqual([]);
    expect(store.flatSessionsNextPageToken).toBeNull();
    expect(store.flatSessionsLoading).toBe(true);
    expect(store.doneSessionsLoading).toBe(true);
    expect(store.flatSessionsSeeded).toBe(false);
    expect(store.doneSessionsSeeded).toBe(false);
    expect(failure).not.toHaveBeenCalled();

    newFlat.resolve(page('fresh-flat'));
    newDone.resolve({ ...page('fresh-done'), items: [{ ...row('fresh-done'), archived: true }] });
    await Promise.all(second);
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['fresh-flat']);
    expect(store.doneSessions.map((s) => s.id)).toEqual(['fresh-done']);
    expect(store.flatSessionsSeeded).toBe(true);
    expect(store.doneSessionsSeeded).toBe(true);
    expect(store.flatSessionsLoading).toBe(false);
    expect(store.doneSessionsLoading).toBe(false);
  });

  it.each(['flat', 'done'] as const)('drops aborted %s pagination failures without retries or warnings', async (kind) => {
    const pending = deferred<SessionsPage>();
    const store = sessionListStore();
    store.flatSessionsSeeded = true;
    store.doneSessionsSeeded = true;
    store.flatSessionsNextPageToken = 'flat';
    store.doneSessionsNextPageToken = 'done';
    listSessions.mockReturnValue(pending.promise);
    const loadingMore = () => kind === 'flat' ? store.flatSessionsLoadingMore : store.doneSessionsLoadingMore;
    const load = kind === 'flat' ? loadMoreFlatSessions() : store.loadMoreDoneSessions();
    expect(loadingMore()).toBe(true);
    store.resetSessionList();
    pending.reject(new Error('late transport error'));
    await load;
    expect(listSessions).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
    expect(loadingMore()).toBe(false);
    expect(store.flatSessionsNextPageToken).toBeNull();
    expect(store.doneSessionsNextPageToken).toBeNull();
  });

  it('preserves hydrated first-page activity when the remaining groups commit without rehydrating it again', async () => {
    const later = deferred<unknown>();
    listSessionGroups.mockResolvedValueOnce({
      groups: [{ workspaceId: 'ws1', sessions: [{ ...row('active'), busy: true }], total: 1 }],
      hasMore: true,
      nextPageToken: 'later',
      total: 2,
    }).mockReturnValueOnce(later.promise);
    const store = sessionListStore();
    const initial = await store.loadInitialSessionsByWorkspace(store.fireFirstSessionGroupPage());
    store.setSessionsPreservingLiveUsage(initial!.sessions);
    getSession.mockResolvedValue({ ...makeSession('active', '2026-01-01'), busy: false, mainTurnActive: false });
    await store.hydrateLiveSession('active');
    const finish = initial!.finishInBackground!();
    later.resolve({ groups: [], hasMore: false, nextPageToken: null, total: 1 });
    await finish;
    expect(sessionsStore().sessions[0]).toMatchObject({ id: 'active', busy: false, mainTurnActive: false });
    expect(getSession).toHaveBeenCalledOnce();
  });

  it('does not borrow pagination from a sibling project with the same root', async () => {
    workspacesStore().workspaces = [
      { id: 'ws1', root: '/workspace', name: 'one', sessionCount: 2 },
      { id: 'ws2', root: '/workspace', name: 'two', sessionCount: 0 },
    ];
    listSessionGroups.mockResolvedValueOnce({
      groups: [{ workspaceId: 'ws1', sessions: [row('first')], total: 2 }],
      hasMore: false,
      nextPageToken: null,
      total: 2,
    });

    const initial = await sessionListStore().loadInitialSessionsByWorkspace(
      sessionListStore().fireFirstSessionGroupPage(),
    );

    expect(initial!.sessions.map((session) => session.id)).toEqual(['first']);
    expect(workspacesStore().sessionsHasMoreByWorkspace).toMatchObject({ ws1: true, ws2: false });
    expect(workspacesStore().sessionsCursorByWorkspace).toMatchObject({ ws1: 'first', ws2: undefined });
  });

  it('pairs the group of a legacy alias bucket by the registered id the server reports', async () => {
    listSessionGroups.mockResolvedValueOnce({
      groups: [{
        workspaceId: 'ws1',
        sessions: [{ ...row('aliased'), workspaceId: 'wd_alias', cwd: '/Workspace' }],
        total: 2,
      }],
      hasMore: false,
      nextPageToken: null,
      total: 2,
    });

    const initial = await sessionListStore().loadInitialSessionsByWorkspace(
      sessionListStore().fireFirstSessionGroupPage(),
    );

    expect(initial!.sessions[0]).toMatchObject({ id: 'aliased', workspaceId: 'wd_alias', cwd: '/Workspace' });
    expect(workspacesStore().sessionsHasMoreByWorkspace).toMatchObject({ ws1: true });
    expect(workspacesStore().sessionsCursorByWorkspace).toMatchObject({ ws1: 'aliased' });
  });

  it.each([
    {
      scene: 'an empty project rooted where the chats of a moved project stayed',
      empty: { id: 'wm_empty', root: '/app', name: 'B', kind: 'managed' as const, additionalDirs: [], sessionCount: 0 },
      owner: { id: 'wm_owner', root: '/app2', name: 'A', kind: 'managed' as const, additionalDirs: ['/app'], sessionCount: 2 },
      cwd: '/app',
    },
    {
      scene: 'an empty project rooted in the worktree of a chat of another project',
      empty: { id: 'wm_empty', root: '/app-haha', name: 'C', kind: 'managed' as const, additionalDirs: [], sessionCount: 0 },
      owner: { id: 'wd_owner', root: '/app', name: 'app', kind: 'implicit' as const, additionalDirs: [], sessionCount: 2 },
      cwd: '/app-haha',
    },
  ])('keeps chats in their own project next to $scene', async ({ empty, owner, cwd }) => {
    for (const workspaces of [[empty, owner], [owner, empty]]) {
      workspacesStore().workspaces = workspaces;
      listSessionGroups.mockResolvedValueOnce({
        groups: [{ workspaceId: owner.id, sessions: [{ ...row('chat'), workspaceId: owner.id, cwd }], total: 2 }],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      });

      const initial = await sessionListStore().loadInitialSessionsByWorkspace(
        sessionListStore().fireFirstSessionGroupPage(),
      );
      sessionsStore().setSessions(initial!.sessions);

      expect(initial!.sessions).toMatchObject([{ id: 'chat', workspaceId: owner.id, cwd }]);
      expect(workspacesStore().sessionsHasMoreByWorkspace).toEqual({ [owner.id]: true, [empty.id]: false });
      expect(workspacesStore().sessionsCursorByWorkspace).toEqual({ [owner.id]: 'chat', [empty.id]: undefined });
      const { mergedWorkspaces } = useWorkspaceViews();
      expect(mergedWorkspaces.value.find((workspace) => workspace.id === owner.id)?.sessionCount).toBe(2);
      expect(mergedWorkspaces.value.find((workspace) => workspace.id === empty.id)?.sessionCount).toBe(0);
    }
  });

  it('keeps the first grouped page critical and cancels later background pages on a new generation', async () => {
    const later = deferred<unknown>();
    listSessionGroups.mockResolvedValueOnce({
      groups: [{ workspaceId: 'ws1', sessions: [row('first')], total: 1 }],
      hasMore: true,
      nextPageToken: 'later',
      total: 2,
    }).mockReturnValueOnce(later.promise).mockResolvedValueOnce({ groups: [], hasMore: false, nextPageToken: null, total: 0 });
    const store = sessionListStore();
    const initial = await store.loadInitialSessionsByWorkspace(store.fireFirstSessionGroupPage());
    const finish = initial!.finishInBackground!();
    expect(listSessionGroups.mock.calls[0]![1].background).toBeUndefined();
    expect(listSessionGroups.mock.calls[1]![1].background).toBe(true);
    const signal = listSessionGroups.mock.calls[1]![1].signal as AbortSignal;
    const next = store.fireFirstSessionGroupPage();
    expect(signal.aborted).toBe(true);
    later.resolve({ groups: [], hasMore: false, nextPageToken: null, total: 0 });
    await finish;
    await next.firstPage;
    expect(sessionsStore().sessions).toEqual([]);
    expect(failure).not.toHaveBeenCalled();
  });
});

describe('session directories after a project moves', () => {
  const listDirectory = vi.fn();
  const getGitStatus = vi.fn();
  const setWorkspacePrimary = vi.fn();
  const { setWorkspacePrimary: promoteWorkspacePrimary } = createWorkspaceActions({
    t: (key) => key,
    refreshWorkspaceSkills: vi.fn(),
    navigation: createWorkspaceNavigationStub(),
  });
  const { applyWorkspaceEvent } = createWorkspaceLifecycle(createWorkspaceNavigationStub());
  const { activePanelRoots } = useWorkspaceViews();
  let stopObserving: (() => void) | undefined;

  function project(root: string, extra: Partial<AppWorkspace> = {}): AppWorkspace {
    return { id: 'wm_m', root, name: 'M', kind: 'managed', additionalDirs: ['/m1', '/m2'].filter((dir) => dir !== root), sessionCount: 3, ...extra };
  }

  function row(id: string, cwd: string, workspaceId = 'wm_m'): AppSession {
    return { ...makeSession(id, '2026-01-01T00:00:00.000Z'), workspaceId, cwd };
  }

  function directories(): Record<string, string> {
    return Object.fromEntries(sessionsStore().sessions.map((s) => [s.id, s.cwd]));
  }

  async function moveProject(root: string): Promise<void> {
    await nextTick();
    applyWorkspaceEvent({ type: 'workspaceUpdated', workspace: project(root) });
    await nextTick();
  }

  beforeEach(() => {
    sessionListStore();
    stopObserving = observeSessionMoves();
    listDirectory.mockReset().mockResolvedValue({ items: [], truncated: false });
    getGitStatus.mockReset().mockResolvedValue({ pullRequest: null });
    setWorkspacePrimary.mockReset().mockImplementation(async (_id: string, path: string) => project(path));
    initClientApi(createFakeKimiWebApi({ listDirectory, getGitStatus, setWorkspacePrimary } as never));
    setKimiClientDeps({ t: (key) => key });
    workspacesStore().hiddenWorkspaceIds = [];
    workspacesStore().workspaces = [project('/m1'), { ...project('/m1'), id: 'wm_other' }];
    workspacesStore().selectWorkspace('wm_m');
    sessionsStore().setSessions([
      row('follows', '/m1'),
      row('worktree', '/m1-wt'),
      row('subdirectory', '/m1/src'),
      row('elsewhere', '/m1', 'wm_other'),
    ]);
    sessionsStore().setActiveSessionId('follows');
  });

  afterEach(() => {
    stopObserving?.();
    stopObserving = undefined;
    for (const id of Object.keys(filesStore().fileTreeBySession)) filesStore().clearSessionFileTree(id);
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    workspacesStore().workspaces = [];
    resetClientApi();
    resetKimiClientDeps();
  });

  it.each(['an event', 'a list refresh'])('moves the sessions at the project root and no others after %s', async (source) => {
    if (source === 'an event') await moveProject('/m2');
    else {
      await nextTick();
      workspacesStore().workspaces = [project('/m2'), { ...project('/m1'), id: 'wm_other' }];
      await nextTick();
    }

    expect(directories()).toEqual({ follows: '/m2', worktree: '/m1-wt', subdirectory: '/m1/src', elsewhere: '/m1' });
    expect(activePanelRoots.value).toEqual({ root: '/m2', roots: ['/m2', '/m1'] });
  });

  it('reads the files of moved sessions again and keeps those of the others', async () => {
    listDirectory.mockResolvedValue({ items: [{ path: 'm1.txt', name: 'm1.txt', kind: 'file' }], truncated: false });
    sessionsStore().setSessions([row('follows', '/m1'), row('also-follows', '/m1'), row('worktree', '/m1-wt')]);
    for (const id of ['follows', 'also-follows', 'worktree']) await loadFileTreeChildren(id, '.');
    listDirectory.mockReset().mockResolvedValue({ items: [{ path: 'm2.txt', name: 'm2.txt', kind: 'file' }], truncated: false });
    await moveProject('/m2');

    await vi.waitFor(() => expect(filesStore().fileTreeBySession['follows']?.children['.']?.map((entry) => entry.name)).toEqual(['m2.txt']));

    expect(listDirectory.mock.calls.map(([id]) => id)).toEqual(['follows']);
    expect(getGitStatus.mock.calls.map(([id]) => id)).toEqual(['follows']);
    expect(filesStore().fileTreeBySession['also-follows']).toBeUndefined();
    expect(filesStore().fileTreeBySession['worktree']?.children['.']?.map((entry) => entry.name)).toEqual(['m1.txt']);
  });

  it.each([
    ['the project primary is changed', () => promoteWorkspacePrimary({ id: 'wm_m', path: '/m2' })],
    ['the session gets a new directory', () => Promise.resolve(sessionsStore().updateSession('follows', (session) => ({ ...session, cwd: '/m2' })))],
  ])('lists the new directory when %s while the old one is still being read', async (_source, move) => {
    let serverDir = '/m1';
    const answers: Array<() => void> = [];
    listDirectory.mockReset().mockImplementation(() => {
      const name = `${serverDir.slice(1)}.txt`;
      return new Promise((resolve) => answers.push(() => resolve({ items: [{ path: name, name, kind: 'file' }], truncated: false })));
    });
    const oldListing = loadFileTreeChildren('follows', '.');
    serverDir = '/m2';
    await move();
    await nextTick();
    for (const answer of answers.toReversed()) answer();
    await oldListing;

    expect(filesStore().fileTreeBySession['follows']?.children['.']?.map((entry) => entry.name)).toEqual(['m2.txt']);
  });

  it('moves nothing when only the name or the additional directories of a project change', async () => {
    await nextTick();
    applyWorkspaceEvent({ type: 'workspaceUpdated', workspace: project('/m1', { name: 'renamed', additionalDirs: [] }) });
    await nextTick();

    expect(directories()).toEqual({ follows: '/m1', worktree: '/m1-wt', subdirectory: '/m1/src', elsewhere: '/m1' });
  });
});

describe('session lists in a newly started client', () => {
  let stores: typeof import('../../../src/renderer/client/stores');
  let hooks: typeof import('../../../src/renderer/client/composables');
  let list: ReturnType<typeof sessionListStore>;

  beforeAll(async () => {
    vi.resetModules();
    const client = await import('../../../src/renderer/client/client');
    stores = await import('../../../src/renderer/client/stores');
    hooks = await import('../../../src/renderer/client/composables');
    const { sessionListStore: getList } = await import('../../../src/renderer/client/stores/sessionList');
    client.initClientApi(createFakeKimiWebApi({ updateSession: vi.fn().mockResolvedValue({}) }));
    const stop = client.startKimiClient();
    list = getList();
    return () => {
      stop();
      client.resetClientApi();
    };
  });

  it('does not offer another flat page just because a request is pending', () => {
    onTestFinished(() => list.resetSessionList());
    const { flatSessionsHasMore } = hooks.useSidebarSessionLists();
    const { flatSessionsLoadingMore } = storeToRefs(stores.sessionListStore());
    expect(flatSessionsHasMore.value).toBe(true);
    expect(flatSessionsLoadingMore.value).toBe(false);

    list.flatSessionsHasMore = false;
    list.flatSessionsLoadingMore = true;

    expect(flatSessionsHasMore.value).toBe(false);
    expect(flatSessionsLoadingMore.value).toBe(true);
  });

  it('renames the only archived row without an open copy', async () => {
    onTestFinished(() => { list.doneSessions = []; });
    list.doneSessions = [makeSession('a', '2026-01-01T00:00:00.000Z')];

    await stores.sessionListStore().renameSession('a', 'new title');

    expect(list.doneSessions[0]!.title).toBe('new title');
  });
});
