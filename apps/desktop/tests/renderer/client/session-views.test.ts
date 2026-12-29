import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const memStorage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memStorage.set(key, value),
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
});

import type { AppApprovalRequest, AppProjectSummary, AppQuestionRequest, AppSession } from '../../../src/renderer/core/api';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';
import { setServerHostProfile } from '../../../src/renderer/core/composables';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { pinnedOrderStore } from '../../../src/renderer/client/stores/pinnedOrder';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { formatTime, sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import { usePinnedOrdering } from '../../../src/renderer/client/composables/usePinnedOrdering';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { sessionWorktree } from '../../../src/renderer/client/testing/worktreeFixtures';
import { useSessionViews } from '../../../src/renderer/client/composables/useSessionViews';
import { useWorkspaceViews } from '../../../src/renderer/client/composables/useWorkspaceViews';
import { useTowerOnlyFolders } from '../../../src/renderer/client/composables/useTowerOnlyFolders';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';

const {
  sessionsForView,
  flatSessionsAll,
  projectSessions,
  allWorkspaceGroups,
  workspaceGroups,
  unpinnedWorkspaceGroups,
  pinnedWorkspaceGroups,
  mobileWorkspaceGroups,
  pinnedSessions,
  pinnedEntries,
  pendingBySession,
  activeSessionTitle,
  activeSessionPinned,
  activeSessionPinnable,
  isMainTurnActive,
  recentSessionsForWorkspace,
} = useSessionViews();

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const T3 = '2026-01-03T00:00:00.000Z';

const usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalCostUsd: 0,
  contextTokens: 0,
  contextLimit: 0,
  turnCount: 0,
};

function sessionRow(
  id: string,
  opts: {
    workspaceId?: string;
    cwd?: string;
    updatedAt?: string;
    archived?: boolean;
    parentSessionId?: string;
    mainTurnActive?: boolean;
    pendingInteraction?: AppSession['pendingInteraction'];
    lastTurnReason?: AppSession['lastTurnReason'];
    lastPrompt?: string;
    projectId?: string;
  } = {},
): AppSession {
  return {
    id,
    title: id,
    createdAt: T1,
    updatedAt: opts.updatedAt ?? T1,
    busy: false,
    mainTurnActive: opts.mainTurnActive ?? false,
    pendingInteraction: opts.pendingInteraction ?? 'none',
    archived: opts.archived ?? false,
    cwd: opts.cwd ?? '/repo/a',
    model: 'model-1',
    usage: { ...usage },
    messageCount: 0,
    workspaceId: opts.workspaceId ?? 'ws-a',
    ...(opts.parentSessionId !== undefined ? { parentSessionId: opts.parentSessionId } : {}),
    ...(opts.lastTurnReason !== undefined ? { lastTurnReason: opts.lastTurnReason } : {}),
    ...(opts.lastPrompt !== undefined ? { lastPrompt: opts.lastPrompt } : {}),
    ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
  };
}

function seedWorkspaces(): void {
  workspacesStore().workspaces = [
    { id: 'ws-a', root: '/repo/a', name: 'Alpha', sessionCount: 0 },
    { id: 'ws-b', root: '/repo/b', name: 'Beta', sessionCount: 0, hostId: 'devbox' },
  ];
}

function resetStores(): void {
  const ws = workspacesStore();
  ws.workspaces = [];
  ws.storedActiveWorkspaceId = null;
  ws.fsHome = null;
  ws.recentRoots = [];
  ws.hiddenWorkspaceIds = [];
  ws.workspaceOrder = [];
  ws.pinnedWorkspaceIds = [];
  ws.workspaceSortMode = 'manual';
  ws.workspaceRecencyFloor = {};
  ws.sessionsHasMoreByWorkspace = {};
  ws.sessionsLoadingMoreByWorkspace = {};
  ws.sessionsCursorByWorkspace = {};
  ws.sessionsInitialCountByWorkspace = {};
  const sessions = sessionsStore();
  sessions.setSessions([]);
  sessions.setActiveSessionId(undefined);
  sessions.setPinnedSessionIds([]);
  pinnedOrderStore().pinnedOrder = [];
  approvalsStore().approvalsBySession = {};
  approvalsStore().questionsBySession = {};
  promptStore().inFlightBySession = {};
  const runtime = sessionRuntimeStore();
  runtime.runtimes.clear();
  const views = sessionViewsStore();
  views.reloadUnread();
  views.setFlatSessionsFrontier(null);
  views.sessionTimeClock = 0;
  hostsStore().byId = {};
  hostsStore().loaded = false;
  setServerHostProfile(null);
  projectsStore().resetProjects();
}

beforeEach(() => {
  memStorage.clear();
  initClientApi(createFakeKimiWebApi({ deviceApi: () => createFakeKimiWebApi() }));
  resetStores();
});

afterEach(() => {
  sessionViewsStore().stopSessionTimeClock();
  resetClientApi();
  vi.useRealTimers();
});

describe('useSessionViews', () => {
  it('shares one set of row views across callers so row identity survives', () => {
    seedWorkspaces();
    sessionsStore().setSessions([sessionRow('s1')]);
    const { sessionsForView: first } = useSessionViews();
    const { sessionsForView: second } = useSessionViews();

    expect(second).toBe(first);
    expect(second.value[0]).toBe(first.value[0]);
  });
});

describe('isMainTurnActive', () => {
  it('is false when nothing is in flight', () => {
    sessionsStore().setSessions([sessionRow('s1')]);
    expect(isMainTurnActive('s1', false)).toBe(false);
  });

  it('is true when a prompt is in flight for the session', () => {
    promptStore().setInFlight('s1', true);
    expect(isMainTurnActive('s1', false)).toBe(true);
  });

  it('falls back to the listed flag and then to the pool row', () => {
    sessionsStore().setSessions([sessionRow('s1', { mainTurnActive: true })]);
    expect(isMainTurnActive('s1', true)).toBe(true);
    expect(isMainTurnActive('s1')).toBe(true);
    expect(isMainTurnActive('unknown')).toBe(false);
  });
});

describe('client visibility filtering', () => {
  it('keeps non-desktop sessions out of sidebar views on a desktop host until widened, and shows all on cli', () => {
    seedWorkspaces();
    setServerHostProfile('desktop');
    const hidden: AppSession = {
      ...sessionRow('s-hidden', { updatedAt: T3 }),
      clientKind: 'cli',
      visibility: ['cli', 'vscode', 'acp'],
    };
    const own = sessionRow('s-own', { updatedAt: T2 });
    sessionsStore().setSessions([hidden, own]);
    usePinnedOrdering().pinSession('s-hidden');

    expect(sessionsForView.value.map((s) => s.id)).toEqual(['s-own']);
    expect(flatSessionsAll.value.map((s) => s.id)).toEqual(['s-own']);
    expect(pinnedSessions.value).toEqual([]);
    const groupA = workspaceGroups.value.find((g) => g.workspace.id === 'ws-a');
    expect(groupA?.sessions.map((s) => s.id)).toEqual(['s-own']);
    expect(groupA?.pinnedCount).toBe(0);
    expect(recentSessionsForWorkspace('ws-a', 10, []).map((s) => s.id)).not.toContain('s-hidden');

    sessionsStore().setSessions([
      { ...hidden, visibility: ['cli', 'vscode', 'acp', 'desktop'] },
      own,
    ]);
    expect(sessionsForView.value.map((s) => s.id)).toContain('s-hidden');
    expect(pinnedSessions.value.map((s) => s.id)).toEqual(['s-hidden']);

    setServerHostProfile('cli');
    const vscodeOnly: AppSession = {
      ...sessionRow('s-vscode', { updatedAt: T3 }),
      clientKind: 'vscode',
      visibility: ['vscode'],
    };
    sessionsStore().setSessions([hidden, own, vscodeOnly]);
    expect(sessionsForView.value.map((s) => s.id)).toContain('s-hidden');
    expect(sessionsForView.value.map((s) => s.id)).not.toContain('s-vscode');
    expect(pinnedSessions.value.map((s) => s.id)).toEqual(['s-hidden']);
  });
});

describe('sessionsForView', () => {
  it('maps pooled sessions of visible workspaces and drops children and hidden workspaces', () => {
    seedWorkspaces();
    workspacesStore().hiddenWorkspaceIds = ['ws-hidden'];
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T1 }),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T2 }),
      sessionRow('s3', { parentSessionId: 's1', updatedAt: T3 }),
      sessionRow('s4', { workspaceId: 'ws-hidden', cwd: '/repo/hidden' }),
    ]);

    const rows = sessionsForView.value;

    expect(rows.map((r) => r.id)).toEqual(['s1', 's2']);
    expect(rows[0]).toMatchObject({
      id: 's1',
      workspaceId: 'ws-a',
      workspaceName: 'Alpha',
      busy: false,
      pendingInteraction: 'none',
      time: formatTime((key) => key, T1),
    });
    expect(rows[1]).toMatchObject({ id: 's2', workspaceId: 'ws-b', workspaceName: 'Beta' });
  });

  it('carries the pull request so the search dialog can show its number', () => {
    seedWorkspaces();
    const pullRequest = { number: 7378, state: 'open' as const, url: 'https://example.test/pull/7378' };
    sessionsStore().setSessions([{ ...sessionRow('s1'), pullRequest }, sessionRow('s2')]);

    expect(sessionsForView.value.map((row) => row.pullRequest)).toEqual([pullRequest, undefined]);
  });

  it('tags worktree sessions with the environment they actually use', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('local', { updatedAt: T1 }),
      { ...sessionRow('ready', { updatedAt: T1 }), worktree: sessionWorktree('ready', { path: '/wt/a' }) },
    ]);

    const tags = Object.fromEntries(sessionsForView.value.map((row) => [row.id, row.environment]));

    expect(tags).toEqual({ local: undefined, ready: 'worktree' });
  });

  it('projects worktree setup into busy and running status even with stale unread or failure', () => {
    seedWorkspaces();
    const settingUp = {
      ...sessionRow('setting-up', { updatedAt: T1, lastTurnReason: 'failed' }),
      worktree: sessionWorktree('running'),
    };
    sessionsStore().setSessions([settingUp]);
    sessionViewsStore().markUnread('setting-up');

    const [row] = sessionsForView.value;
    expect(row).toMatchObject({ id: 'setting-up', busy: true, status: 'running', unread: true, environment: 'settingUp' });
    expect(workspaceGroups.value.find((g) => g.workspace.id === 'ws-a')?.sessions[0]?.status).toBe('running');
  });
});

describe('workspaceGroups / mobileWorkspaceGroups', () => {
  it('groups non-archived sessions by workspace with pagination fields and pinned counts', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s-a-old', { updatedAt: T1 }),
      sessionRow('s-a-new', { updatedAt: T3 }),
      sessionRow('s-b', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T2 }),
      sessionRow('s-archived', { archived: true }),
      sessionRow('s-child', { parentSessionId: 's-a-old' }),
    ]);
    usePinnedOrdering().pinSession('s-b');
    const ws = workspacesStore();
    ws.sessionsHasMoreByWorkspace = { 'ws-a': true };
    ws.sessionsLoadingMoreByWorkspace = { 'ws-b': true };
    ws.sessionsInitialCountByWorkspace = { 'ws-a': 7 };

    const groups = workspaceGroups.value;
    const groupA = groups.find((g) => g.workspace.id === 'ws-a');
    const groupB = groups.find((g) => g.workspace.id === 'ws-b');

    expect(groupA?.sessions.map((s) => s.id)).toEqual(['s-a-new', 's-a-old']);
    expect(groupA).toMatchObject({
      pinnedCount: 0,
      hasMore: true,
      loadingMore: false,
      initialCount: 7,
    });
    expect(groupB?.sessions).toEqual([]);
    expect(groupB).toMatchObject({
      pinnedCount: 1,
      hasMore: false,
      loadingMore: true,
      initialCount: 5,
    });
  });

  it('projects pinned workspaces separately without changing the complete, mobile or flat projections', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s-a', { updatedAt: T1 }),
      sessionRow('s-b', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T2 }),
    ]);
    const ws = workspacesStore();
    usePinnedOrdering().pinWorkspace('ws-b');
    ws.pinnedWorkspaceIds = ['gone', ...ws.pinnedWorkspaceIds];

    expect(workspaceGroups.value.map((group) => group.workspace.id)).toEqual(['ws-a', 'ws-b']);
    expect(unpinnedWorkspaceGroups.value.map((group) => group.workspace.id)).toEqual(['ws-a']);
    expect(pinnedWorkspaceGroups.value.map((group) => group.workspace.id)).toEqual(['ws-b']);
    expect(pinnedWorkspaceGroups.value[0]?.sessions.map((session) => session.id)).toEqual(['s-b']);
    expect(mobileWorkspaceGroups.value.map((group) => group.workspace.id)).toEqual(['ws-a', 'ws-b']);
    expect(flatSessionsAll.value.map((session) => session.id)).toEqual(['s-b', 's-a']);

    usePinnedOrdering().unpinWorkspace('ws-b');
    expect(unpinnedWorkspaceGroups.value.map((group) => group.workspace.id)).toEqual(['ws-a', 'ws-b']);
    expect(pinnedWorkspaceGroups.value).toEqual([]);
    expect(flatSessionsAll.value.map((session) => session.id)).toEqual(['s-b', 's-a']);
  });

  it('keeps pinned sessions inside mobile groups', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s-b', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T2 }),
    ]);
    usePinnedOrdering().pinSession('s-b');

    const groups = mobileWorkspaceGroups.value;
    const groupB = groups.find((g) => g.workspace.id === 'ws-b');

    expect(groupB?.sessions.map((s) => s.id)).toEqual(['s-b']);
    expect(groupB?.pinnedCount).toBe(0);
  });
  it('hides sessions of a disabled or removed host while keeping its workspace group', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s-local', { updatedAt: T1 }),
      sessionRow('s-remote', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T2 }),
      sessionRow('s-remote-pinned', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T3 }),
    ]);
    usePinnedOrdering().pinSession('s-remote-pinned');
    approvalsStore().setSessionApprovals('s-remote', [{ approvalId: 'a1' } as AppApprovalRequest]);
    workspacesStore().sessionsHasMoreByWorkspace = { 'ws-b': true };
    workspacesStore().sessionsLoadingMoreByWorkspace = { 'ws-b': true };
    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'disconnected', enabled: false }]);

    const groupB = workspaceGroups.value.find((g) => g.workspace.id === 'ws-b');
    expect(groupB).toMatchObject({
      sessions: [],
      pinnedCount: 0,
      hasMore: false,
      loadingMore: false,
    });
    expect(mobileWorkspaceGroups.value.find((g) => g.workspace.id === 'ws-b')?.sessions).toEqual([]);
    expect(sessionsForView.value.map((s) => s.id)).toEqual(['s-local']);
    expect(flatSessionsAll.value.map((s) => s.id)).toEqual(['s-local']);
    expect(pinnedSessions.value).toEqual([]);
    expect(recentSessionsForWorkspace('ws-b', 6, [])).toEqual([]);

    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'ready' }]);
    expect(workspaceGroups.value.find((g) => g.workspace.id === 'ws-b')?.sessions.map((s) => s.id)).toEqual(['s-remote']);
    expect(pinnedSessions.value.map((s) => s.id)).toEqual(['s-remote-pinned']);
  });
});

describe('Tower Projects in the session list', () => {
  const ids = (groups: readonly { workspace: { id: string } }[]): string[] => groups.map((group) => group.workspace.id);

  function seedTowerFolders(): void {
    const folder = { additionalDirs: [], sessionCount: 1 };
    workspacesStore().workspaces = [
      { ...folder, id: 'wd_tower', root: '/repo/tower', name: 'tower', kind: 'implicit' },
      { ...folder, id: 'wd_both', root: '/repo/both', name: 'both', kind: 'implicit' },
      { ...folder, id: 'wm_added', root: '/repo/added', name: 'added', kind: 'managed' },
    ];
    sessionsStore().setSessions([
      sessionRow('chat-tower', { workspaceId: 'wd_tower', cwd: '/repo/tower', projectId: 'p1' }),
      sessionRow('chat-both', { workspaceId: 'wd_both', cwd: '/repo/both', projectId: 'p2' }),
      sessionRow('own', { workspaceId: 'wd_both', cwd: '/repo/both' }),
      sessionRow('chat-added', { workspaceId: 'wm_added', cwd: '/repo/added', projectId: 'p3' }),
    ]);
  }

  it('leaves out a folder known only through a Tower Project until it has a session of its own', () => {
    seedTowerFolders();
    expect(ids(workspaceGroups.value)).toEqual(['wd_both', 'wm_added']);
    expect(ids(unpinnedWorkspaceGroups.value)).toEqual(['wd_both', 'wm_added']);
    expect(ids(mobileWorkspaceGroups.value)).toEqual(['wd_both', 'wm_added']);
    expect(ids(allWorkspaceGroups.value)).toEqual(['wd_tower', 'wd_both', 'wm_added']);
    expect(projectSessions.value.map((s) => s.id).toSorted()).toEqual(['chat-added', 'chat-both', 'chat-tower']);

    sessionsStore().appendSession(sessionRow('first', { workspaceId: 'wd_tower', cwd: '/repo/tower' }));
    expect(ids(workspaceGroups.value)).toEqual(['wd_tower', 'wd_both', 'wm_added']);
  });

  it('keeps such a folder in Pinned until it is unpinned', () => {
    seedTowerFolders();
    usePinnedOrdering().pinWorkspace('wd_tower');
    expect(ids(pinnedWorkspaceGroups.value)).toEqual(['wd_tower']);
    expect(ids(workspaceGroups.value)).toEqual(['wd_both', 'wm_added']);
    usePinnedOrdering().unpinWorkspace('wd_tower');
    expect(ids(unpinnedWorkspaceGroups.value)).toEqual(['wd_both', 'wm_added']);
  });

  it('asks for the next page of a hidden folder once per page', async () => {
    seedTowerFolders();
    workspacesStore().sessionsHasMoreByWorkspace = { wd_tower: true, wd_both: true };
    const load = vi.spyOn(sessionListStore(), 'loadMoreSessions').mockResolvedValue();
    const stop = useTowerOnlyFolders().observeTowerOnlyFolders();
    expect(load.mock.calls).toEqual([['wd_tower']]);
    workspacesStore().sessionsCursorByWorkspace = { wd_tower: 'chat-tower' };
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    workspacesStore().sessionsHasMoreByWorkspace = { wd_tower: false };
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
    stop();
    load.mockRestore();
  });

  it('shows more for a folder with Tower chats only while ordinary sessions follow, and leaves other folders alone', async () => {
    seedTowerFolders();
    const ordinaryLeft = new Map([['chat-both', false], ['own', true]]);
    const listSessions = vi.fn(async ({ beforeId }: { beforeId?: string }) => ({
      items: ordinaryLeft.get(beforeId ?? '') === true ? [sessionRow('older', { workspaceId: 'wd_both' })] : [],
      hasMore: false,
    }));
    initClientApi(createFakeKimiWebApi({ listSessions } as never));
    workspacesStore().workspaces = [...workspacesStore().workspaces, { additionalDirs: [], sessionCount: 1, id: 'wm_plain', root: '/repo/plain', name: 'plain', kind: 'managed' }];
    sessionsStore().appendSession(sessionRow('plain-1', { workspaceId: 'wm_plain', cwd: '/repo/plain' }));
    workspacesStore().sessionsHasMoreByWorkspace = { wd_both: true, wm_plain: true };
    workspacesStore().sessionsCursorByWorkspace = { wd_both: 'chat-both', wm_plain: 'plain-1' };
    const hasMore = (id: string) => workspaceGroups.value.find((group) => group.workspace.id === id)?.hasMore;
    const stop = useTowerOnlyFolders().observeFolderShowMore();

    expect(hasMore('wm_plain')).toBe(true);
    await vi.waitFor(() => expect(listSessions).toHaveBeenCalledTimes(1));
    expect(listSessions.mock.calls[0]![0]).toMatchObject({ workspaceId: 'wd_both', beforeId: 'chat-both', excludeProjectChats: true });
    expect(hasMore('wd_both')).toBe(false);

    workspacesStore().sessionsCursorByWorkspace = { wd_both: 'own', wm_plain: 'plain-1' };
    await vi.waitFor(() => expect(hasMore('wd_both')).toBe(true));
    expect(listSessions.mock.calls.map(([query]) => query.workspaceId)).toEqual(['wd_both', 'wd_both']);
    stop();
    resetClientApi();
  });

  it('never shows the main chat of a project as pinned, and names the project on its other chats', () => {
    seedTowerFolders();
    sessionsStore().appendSession(sessionRow('other', { workspaceId: 'wd_tower', cwd: '/repo/tower', projectId: 'p1' }));
    projectsStore().setProjectList([{ id: 'p1', name: 'Reading groups', coordinatorSessionId: 'chat-tower' } as AppProjectSummary]);
    usePinnedOrdering().pinSession('chat-tower');
    usePinnedOrdering().pinSession('other');

    expect(pinnedEntries.value.map((entry) => entry.key)).toEqual(['session:other']);
    expect(pinnedSessions.value[0]?.workspaceName).toBe('Reading groups');
    expect(projectSessions.value.map((s) => s.id)).toContain('chat-tower');
    expect(sessionsStore().pinnedSessionIds).toEqual(['chat-tower', 'other']);

    sessionsStore().setActiveSessionId('chat-tower');
    expect(activeSessionPinnable.value).toBe(false);
    sessionsStore().setActiveSessionId('other');
    expect(activeSessionPinnable.value).toBe(true);
  });
});

describe('pinnedSessions', () => {
  it('lists pinned sessions in pin order, appends new pins at the tail and drops archived, children and hidden workspaces', () => {
    seedWorkspaces();
    workspacesStore().hiddenWorkspaceIds = ['ws-hidden'];
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T2 }),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T3 }),
      sessionRow('s3', { archived: true }),
      sessionRow('s4', { parentSessionId: 's1' }),
      sessionRow('s5', { workspaceId: 'ws-hidden', cwd: '/repo/hidden' }),
    ]);
    for (const id of ['s1', 's2', 's3', 's4', 's5']) usePinnedOrdering().pinSession(id);

    const rows = pinnedSessions.value;

    expect(rows.map((r) => r.id)).toEqual(['s1', 's2']);
    expect(rows[0]).toMatchObject({ pinned: true, workspaceName: 'Alpha', cwdLabel: 'a' });
    expect(rows[1]).toMatchObject({ pinned: true, workspaceName: 'Beta', hostId: 'devbox', cwdLabel: 'b' });
  });

  it('interleaves pinned workspaces and sessions, appends new pins at the tail, supports targeted drop-pinning and persists manual reordering', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T1 }),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T3 }),
    ]);

    usePinnedOrdering().pinSession('s1');
    usePinnedOrdering().pinWorkspace('ws-b');

    expect(pinnedEntries.value.map((e) => e.key)).toEqual(['session:s1', 'ws:ws-b']);

    usePinnedOrdering().pinSession('s2', { key: 'session:s1', position: 'before' });
    expect(pinnedEntries.value.map((e) => e.key)).toEqual([
      'session:s2',
      'session:s1',
      'ws:ws-b',
    ]);
    expect(pinnedSessions.value.map((s) => s.id)).toEqual(['s2', 's1']);

    usePinnedOrdering().reorderPinned('ws:ws-b', 'session:s2', 'before');
    expect(pinnedEntries.value.map((e) => e.key)).toEqual([
      'ws:ws-b',
      'session:s2',
      'session:s1',
    ]);
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.pinnedOrder) ?? '[]')).toEqual([
      'ws:ws-b',
      'session:s2',
      'session:s1',
    ]);

    usePinnedOrdering().unpinWorkspace('ws-b');
    expect(pinnedEntries.value.map((e) => e.key)).toEqual(['session:s2', 'session:s1']);
  });
});

describe('flatSessionsAll', () => {
  it('flattens by recency, excludes pinned/archived/children/hidden and applies the frontier with a status exemption', () => {
    seedWorkspaces();
    workspacesStore().hiddenWorkspaceIds = ['ws-hidden'];
    sessionsStore().setSessions([
      sessionRow('s-new', { updatedAt: T3 }),
      sessionRow('s-old-idle', { updatedAt: T1 }),
      sessionRow('s-old-unread', { updatedAt: T1 }),
      sessionRow('s-old-approval', { updatedAt: T1 }),
      sessionRow('s-pinned', { updatedAt: T3 }),
      sessionRow('s-archived', { archived: true }),
      sessionRow('s-child', { parentSessionId: 's-new' }),
      sessionRow('s-hidden', { workspaceId: 'ws-hidden', cwd: '/repo/hidden' }),
    ]);
    usePinnedOrdering().pinSession('s-pinned');
    sessionViewsStore().markUnread('s-old-unread');
    approvalsStore().setSessionApprovals('s-old-approval', [
      { approvalId: 'a1' } as AppApprovalRequest,
    ]);
    sessionViewsStore().setFlatSessionsFrontier(Date.parse(T2));

    const rows = flatSessionsAll.value;

    expect(rows.map((r) => r.id)).toEqual(['s-new', 's-old-unread', 's-old-approval']);
    expect(rows[0]).toMatchObject({
      id: 's-new',
      workspaceId: 'ws-a',
      workspaceName: 'Alpha',
      cwdLabel: 'a',
      updatedAt: T3,
    });
  });

  it('exempts running, setting-up and aborted sessions older than the frontier', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s-new', { updatedAt: T3 }),
      sessionRow('s-old-idle', { updatedAt: T1 }),
      sessionRow('s-old-running', { updatedAt: T1, mainTurnActive: true }),
      sessionRow('s-old-aborted', { updatedAt: T1, lastTurnReason: 'failed' }),
      { ...sessionRow('s-old-setting-up', { updatedAt: T1 }), worktree: sessionWorktree('running') },
    ]);
    sessionViewsStore().setFlatSessionsFrontier(Date.parse(T2));

    expect(Object.fromEntries(flatSessionsAll.value.map((r) => [r.id, r.status]))).toEqual({
      's-new': 'idle',
      's-old-running': 'running',
      's-old-setting-up': 'running',
      's-old-aborted': 'aborted',
    });
  });

  it('includes every visible pooled session when the frontier is null', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T1 }),
      sessionRow('s2', { updatedAt: T2 }),
    ]);

    expect(flatSessionsAll.value.map((r) => r.id)).toEqual(['s2', 's1']);
  });

  it('keeps workspace names reactive and falls back to the directory for legacy sessions', () => {
    workspacesStore().workspaces = [{ id: 'wm_1', root: '/repo/root', name: 'Custom', sessionCount: 0 }];
    const legacy = { ...sessionRow('legacy', { workspaceId: 'wm_1', cwd: '/repo/root' }), workspaceId: undefined };
    sessionsStore().setSessions([legacy]);

    expect(flatSessionsAll.value[0]).toMatchObject({
      workspaceName: 'Custom',
      cwdLabel: 'root',
    });

    workspacesStore().applyWorkspaceRename('wm_1', 'Renamed');
    expect(flatSessionsAll.value[0]).toMatchObject({
      workspaceName: 'Renamed',
      cwdLabel: 'root',
    });

    const orphan = { ...sessionRow('orphan', { workspaceId: 'wm_1', cwd: '/repo/orphan' }), workspaceId: undefined };
    sessionsStore().setSessions([orphan]);
    expect(flatSessionsAll.value[0]).toMatchObject({
      workspaceName: 'orphan',
      cwdLabel: 'orphan',
    });
  });
});

describe('recentSessionsForWorkspace', () => {
  it('merges open and done sessions of the workspace, open first, done marked archived', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T2 }),
      sessionRow('s2', { updatedAt: T3 }),
      sessionRow('s3', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T3 }),
      sessionRow('tower-open', { projectId: 'atlas-reader', updatedAt: T3 }),
    ]);
    const done = [
      sessionRow('tower-done', { projectId: 'atlas-reader', updatedAt: T2, archived: true }),
      sessionRow('d1', { updatedAt: T1, archived: true }),
      sessionRow('d2', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T1, archived: true }),
    ];

    const rows = recentSessionsForWorkspace('ws-a', 6, done);

    expect(rows.map((r) => r.id)).toEqual(['s2', 's1', 'd1']);
    expect(rows[2]).toMatchObject({
      archived: true,
      busy: false,
      pendingInteraction: undefined,
      lastTurnReason: undefined,
      time: formatTime((key) => key, T1),
    });
  });

  it('honors the limit and returns nothing for a null workspace', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T2 }),
      sessionRow('s2', { updatedAt: T3 }),
    ]);

    expect(
      recentSessionsForWorkspace('ws-a', 1, []).map((r) => r.id),
    ).toEqual(['s2']);
    expect(recentSessionsForWorkspace(null, 6, [])).toEqual([]);
  });
});

describe('active session projections', () => {
  it('resolves the active session title, empty when no active session or unknown id', () => {
    sessionsStore().setSessions([sessionRow('s1'), sessionRow('s2')]);

    expect(activeSessionTitle.value).toBe('');

    sessionsStore().setActiveSessionId('s2');
    expect(activeSessionTitle.value).toBe('s2');

    sessionsStore().setActiveSessionId('s-gone');
    expect(activeSessionTitle.value).toBe('');

    sessionsStore().setActiveSessionId(undefined);
    expect(activeSessionTitle.value).toBe('');
  });

  it('tracks whether the active session is pinned', () => {
    sessionsStore().setSessions([sessionRow('s1'), sessionRow('s2')]);
    usePinnedOrdering().pinSession('s1');

    expect(activeSessionPinned.value).toBe(false);

    sessionsStore().setActiveSessionId('s1');
    expect(activeSessionPinned.value).toBe(true);

    sessionsStore().setActiveSessionId('s2');
    expect(activeSessionPinned.value).toBe(false);

    sessionsStore().setActiveSessionId(undefined);
    expect(activeSessionPinned.value).toBe(false);
  });
});

describe('pending interaction projections', () => {
  it('includes local browser approval counts in pending details and row status', () => {
    seedWorkspaces();
    sessionsStore().setSessions([sessionRow('s1')]);
    const store = sessionViewsStore();
    store.localApprovalCounts = { s1: 1 };
    approvalsStore().setSessionApprovals('s1', [{ approvalId: 'a1' } as AppApprovalRequest]);

    expect(pendingBySession.value.s1?.approvals).toBe(2);
    expect(sessionsForView.value[0]).toMatchObject({ id: 's1', status: 'awaiting-approval', approvals: 2 });

    store.localApprovalCounts = {};
    expect(sessionsForView.value[0]).toMatchObject({ id: 's1', status: 'awaiting-approval', approvals: 1 });
  });

  it('projects approvals and questions per session with approval taking display priority', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1'),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b' }),
    ]);
    approvalsStore().setSessionApprovals('s1', [
      { approvalId: 'a1' } as AppApprovalRequest,
      { approvalId: 'a2' } as AppApprovalRequest,
    ]);
    approvalsStore().setSessionQuestions('s1', [{ questionId: 'q1' } as AppQuestionRequest]);
    approvalsStore().setSessionApprovals('s2', [{ approvalId: 'a3' } as AppApprovalRequest]);

    expect(pendingBySession.value).toEqual({
      s1: { approvals: 2, questions: 1 },
      s2: { approvals: 1, questions: 0 },
    });
    expect(sessionsForView.value.map((s) => [s.id, s.status, s.approvals, s.questions])).toEqual([
      ['s1', 'awaiting-approval', 2, 1],
      ['s2', 'awaiting-approval', 1, 0],
    ]);
  });

  it('derives row status from the list-level pendingInteraction when details are not loaded', () => {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { pendingInteraction: 'approval' }),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b', pendingInteraction: 'question' }),
      sessionRow('s3'),
    ]);

    expect(sessionsForView.value.map((s) => [s.id, s.status])).toEqual([
      ['s1', 'awaiting-approval'],
      ['s2', 'awaiting-question'],
      ['s3', 'idle'],
    ]);
  });

  it('keeps approvals of sessions outside the pool out of visible session rows', () => {
    seedWorkspaces();
    sessionsStore().setSessions([sessionRow('s1')]);
    approvalsStore().setSessionApprovals('s1', []);
    approvalsStore().setSessionApprovals('s-gone', [{ approvalId: 'a1' } as AppApprovalRequest]);

    expect(pendingBySession.value).toEqual({ 's-gone': { approvals: 1, questions: 0 } });
    expect(sessionsForView.value.map((s) => [s.id, s.status])).toEqual([['s1', 'idle']]);
  });
});

describe('unread persistence', () => {
  it('marks unread in memory and persists to storage', () => {
    sessionViewsStore().markUnread('s1');
    sessionViewsStore().markUnread('s2');

    expect(sessionViewsStore().unreadBySession).toEqual({ s1: true, s2: true });
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.unread)!)).toEqual({ s1: true, s2: true });
  });

  it('clears unread in memory and drops the persisted entry', () => {
    sessionViewsStore().markUnread('s1');
    sessionViewsStore().clearUnread('s1');

    expect(sessionViewsStore().unreadBySession).toEqual({});
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.unread)!)).toEqual({});
  });

  it('keeps manual unread when automatic unread is cleared and clears both on open', () => {
    sessionViewsStore().markManualUnread('s1');
    sessionViewsStore().markUnread('s2');
    sessionViewsStore().clearAutomaticUnread('s1');

    expect(sessionViewsStore().unreadBySession).toEqual({ s1: true, s2: true });
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.manualUnread)!)).toEqual({ s1: true });
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.unread)!)).toEqual({ s2: true });

    sessionViewsStore().clearUnread('s1');

    expect(sessionViewsStore().unreadBySession).toEqual({ s2: true });
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.manualUnread)!)).toEqual({});
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.unread)!)).toEqual({ s2: true });
  });

  it('does not write to storage or notify again when clearing an already-read session', () => {
    const setItem = vi.spyOn(localStorage, 'setItem');
    const views = sessionViewsStore();

    views.clearUnread('s-read');
    views.clearAutomaticUnread('s-read');

    expect(setItem).not.toHaveBeenCalled();

    views.markManualUnread('s-manual');
    setItem.mockClear();
    views.clearAutomaticUnread('s-manual');
    expect(setItem).not.toHaveBeenCalled();
    expect(views.unreadBySession['s-manual']).toBe(true);

    views.clearUnread('s-manual');
    expect(setItem).toHaveBeenCalledTimes(1);
    setItem.mockClear();
    views.clearUnread('s-manual');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('reloads from storage keeping only truthy entries', () => {
    memStorage.set(STORAGE_KEYS.unread, JSON.stringify({ s9: true, s8: false }));
    memStorage.set(STORAGE_KEYS.manualUnread, JSON.stringify({ s7: true, s6: false }));
    sessionViewsStore().markUnread('s1');
    memStorage.set(STORAGE_KEYS.unread, JSON.stringify({ s9: true, s8: false }));

    sessionViewsStore().reloadUnread();

    expect(sessionViewsStore().unreadBySession).toEqual({ s9: true, s7: true });
  });
});

describe('flatSessionsFrontier', () => {
  it('round-trips the frontier cursor', () => {
    const views = sessionViewsStore();
    expect(views.flatSessionsFrontier).toBeNull();
    views.setFlatSessionsFrontier(123);
    expect(views.flatSessionsFrontier).toBe(123);
    views.setFlatSessionsFrontier(null);
    expect(views.flatSessionsFrontier).toBeNull();
  });
});

describe('sessionTimeClock', () => {
  it('ticks every 30s once ensured and stops cleanly', () => {
    vi.useFakeTimers();
    const views = sessionViewsStore();
    views.ensureSessionTimeClock();
    views.ensureSessionTimeClock();

    vi.advanceTimersByTime(30_000);
    expect(views.sessionTimeClock).toBe(1);

    views.stopSessionTimeClock();
    vi.advanceTimersByTime(60_000);
    expect(views.sessionTimeClock).toBe(1);
  });

  describe('with a document', () => {
    type FakeDocument = EventTarget & { visibilityState: DocumentVisibilityState };
    let fakeDocument: FakeDocument;
    const globalWithDocument = globalThis as { document?: unknown };
    let previousDocument: unknown;

    function setVisibility(state: DocumentVisibilityState): void {
      fakeDocument.visibilityState = state;
      fakeDocument.dispatchEvent(new Event('visibilitychange'));
    }

    beforeEach(() => {
      previousDocument = globalWithDocument.document;
      fakeDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
      globalWithDocument.document = fakeDocument;
      vi.useFakeTimers();
    });

    afterEach(() => {
      sessionViewsStore().stopSessionTimeClock();
      globalWithDocument.document = previousDocument;
    });

    it('pauses while the document is hidden and catches up once visible again', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(1);

      setVisibility('hidden');
      vi.advanceTimersByTime(120_000);
      expect(views.sessionTimeClock).toBe(1);

      setVisibility('visible');
      expect(views.sessionTimeClock).toBe(2);
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(3);
    });

    it('does not catch up when the last tick is still fresh', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(10_000);
      setVisibility('hidden');
      vi.advanceTimersByTime(5_000);
      setVisibility('visible');
      expect(views.sessionTimeClock).toBe(0);
      vi.advanceTimersByTime(14_999);
      expect(views.sessionTimeClock).toBe(0);
      vi.advanceTimersByTime(1);
      expect(views.sessionTimeClock).toBe(1);
    });

    it('resumes on the original cadence after a short hide', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(1);

      vi.advanceTimersByTime(5_000);
      setVisibility('hidden');
      vi.advanceTimersByTime(20_000);
      setVisibility('visible');
      expect(views.sessionTimeClock).toBe(1);

      vi.advanceTimersByTime(5_000);
      expect(views.sessionTimeClock).toBe(2);
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(3);
    });

    it('drops a pending resume when hidden again before it fires', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(10_000);
      setVisibility('hidden');
      setVisibility('visible');
      vi.advanceTimersByTime(5_000);
      setVisibility('hidden');
      vi.advanceTimersByTime(60_000);
      expect(views.sessionTimeClock).toBe(0);

      setVisibility('visible');
      expect(views.sessionTimeClock).toBe(1);
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(2);
    });

    it('does not double-schedule on repeated visible events', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(10_000);
      setVisibility('hidden');
      setVisibility('visible');
      setVisibility('visible');
      vi.advanceTimersByTime(20_000);
      expect(views.sessionTimeClock).toBe(1);
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(2);
    });

    it('stays idle when ensured while hidden', () => {
      fakeDocument.visibilityState = 'hidden';
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(90_000);
      expect(views.sessionTimeClock).toBe(0);

      setVisibility('visible');
      expect(views.sessionTimeClock).toBe(1);
      vi.advanceTimersByTime(30_000);
      expect(views.sessionTimeClock).toBe(2);
    });

    it('stops reacting to visibility changes once stopped', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      views.stopSessionTimeClock();
      vi.advanceTimersByTime(60_000);
      setVisibility('hidden');
      setVisibility('visible');
      vi.advanceTimersByTime(60_000);
      expect(views.sessionTimeClock).toBe(0);
    });

    it('cancels a pending resume when stopped', () => {
      const views = sessionViewsStore();
      views.ensureSessionTimeClock();
      vi.advanceTimersByTime(10_000);
      setVisibility('hidden');
      setVisibility('visible');
      views.stopSessionTimeClock();
      vi.advanceTimersByTime(60_000);
      expect(views.sessionTimeClock).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('view identity stability', () => {
  function seedTwo(): void {
    seedWorkspaces();
    sessionsStore().setSessions([
      sessionRow('s1', { updatedAt: T2 }),
      sessionRow('s2', { workspaceId: 'ws-b', cwd: '/repo/b', updatedAt: T1 }),
    ]);
  }

  function bumpUsage(id: string): void {
    sessionsStore().updateSession(id, (s) => ({ ...s, usage: { ...s.usage, inputTokens: s.usage.inputTokens + 1 } }));
  }

  it('keeps sessionsForView, flatSessionsAll, pinnedSessions and workspaceGroups identities when only invisible fields change', () => {
    seedTwo();
    usePinnedOrdering().pinSession('s2');
    const forView = sessionsForView.value;
    const flat = flatSessionsAll.value;
    const pinned = pinnedSessions.value;
    const groups = workspaceGroups.value;
    const mobileGroups = mobileWorkspaceGroups.value;

    bumpUsage('s1');

    expect(sessionsForView.value).toBe(forView);
    expect(flatSessionsAll.value).toBe(flat);
    expect(pinnedSessions.value).toBe(pinned);
    expect(workspaceGroups.value).toBe(groups);
    expect(mobileWorkspaceGroups.value).toBe(mobileGroups);
  });

  it('reuses untouched rows and rebuilds only the changed one', () => {
    seedTwo();
    const before = sessionsForView.value;

    sessionsStore().updateSession('s1', (s) => ({ ...s, title: 'renamed' }));

    const after = sessionsForView.value;
    expect(after).not.toBe(before);
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]).toMatchObject({ id: 's1', title: 'renamed' });
    expect(after[1]).toBe(before[1]);
  });

  it('keeps an unrelated workspace group and its session array identical when approvals or unread change in another workspace', () => {
    seedTwo();
    const before = workspaceGroups.value;
    const alphaBefore = before.find((g) => g.workspace.id === 'ws-a')!;
    const betaBefore = before.find((g) => g.workspace.id === 'ws-b')!;

    approvalsStore().setSessionApprovals('s1', [{ approvalId: 'a1' } as AppApprovalRequest]);

    const afterApproval = workspaceGroups.value;
    const alphaAfter = afterApproval.find((g) => g.workspace.id === 'ws-a')!;
    expect(alphaAfter).not.toBe(alphaBefore);
    expect(alphaAfter.sessions[0]).toMatchObject({ id: 's1', status: 'awaiting-approval', approvals: 1 });
    expect(afterApproval.find((g) => g.workspace.id === 'ws-b')).toBe(betaBefore);
    expect(afterApproval.find((g) => g.workspace.id === 'ws-b')?.sessions).toBe(betaBefore.sessions);

    approvalsStore().setSessionApprovals('s1', []);
    sessionViewsStore().markManualUnread('s1');

    const afterUnread = workspaceGroups.value;
    expect(afterUnread.find((g) => g.workspace.id === 'ws-a')?.sessions[0]).toMatchObject({
      id: 's1',
      status: 'unread',
      unread: true,
    });
    expect(afterUnread.find((g) => g.workspace.id === 'ws-b')).toBe(betaBefore);
    expect(afterUnread.find((g) => g.workspace.id === 'ws-b')?.sessions).toBe(betaBefore.sessions);
  });

  it('keeps untouched workspace groups and their session arrays when another workspace changes', () => {
    seedTwo();
    const before = workspaceGroups.value;
    const betaBefore = before.find((g) => g.workspace.id === 'ws-b')!;

    promptStore().setInFlight('s1', true);

    const after = workspaceGroups.value;
    expect(after).not.toBe(before);
    const alpha = after.find((g) => g.workspace.id === 'ws-a')!;
    const beta = after.find((g) => g.workspace.id === 'ws-b')!;
    expect(alpha.sessions[0]).toMatchObject({ id: 's1', busy: true });
    expect(beta).toBe(betaBefore);
    expect(beta.sessions).toBe(betaBefore.sessions);
  });

  it('keeps the workspace view identity when sessions change without touching workspaces', () => {
    seedTwo();
    const { workspacesView } = useWorkspaceViews();
    const before = workspacesView.value;
    expect(before.map((workspace) => workspace.id)).toEqual(['ws-a', 'ws-b']);
    bumpUsage('s2');
    expect(workspacesView.value).toBe(before);
  });
});

describe('formatTime', () => {
  it('formats relative buckets', () => {
    expect(formatTime((key) => key, new Date(Date.now() - 30_000).toISOString())).toBe('sessions.justNow');
    expect(formatTime((key) => key, new Date(Date.now() - 50 * 60_000).toISOString())).toBe('50m');
    expect(formatTime((key) => key, new Date(Date.now() - 2 * 3_600_000).toISOString())).toBe('2h');
    expect(formatTime((key) => key, new Date(Date.now() - 3 * 86_400_000).toISOString())).toBe('3d');
  });
});
