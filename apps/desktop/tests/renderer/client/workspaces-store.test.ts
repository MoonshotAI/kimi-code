
import { beforeEach, afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { nextTick } from 'vue';

const memStorage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memStorage.set(key, value),
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
});

import type { AppSession, AppWorkspace } from '../../../src/renderer/core/api';
import { DaemonApiError } from '../../../src/renderer/core/api';
import {
  loadActiveWorkspace,
  loadHiddenWorkspaceIds,
  loadPinnedWorkspaces,
  loadWorkspaceNameOverridesById,
  loadWorkspaceOrder,
  loadWorkspaceRecencyFloor,
  loadWorkspaceSort,
  STORAGE_KEYS,
} from '../../../src/renderer/core/lib';
import { setServerHostProfile } from '../../../src/renderer/core/composables';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { useWorkspaceTrustActions } from '../../../src/renderer/client/composables/useWorkspaceTrustActions';
import { useWorkspaceLoader } from '../../../src/renderer/client/composables/useWorkspaceLoader';
import { useDeviceFs } from '../../../src/renderer/client/composables/useDeviceFs';
import { createWorkspaceActions } from '../../../src/renderer/client/composables/useWorkspaceActions';
import { createWorkspaceLifecycle } from '../../../src/renderer/client/composables/useWorkspaceLifecycle';
import { createWorkspaceNavigation } from '../../../src/renderer/client/composables/useWorkspaceNavigation';
import { useWorkspaceViews } from '../../../src/renderer/client/composables/useWorkspaceViews';
import { useWorkspaceRecency } from '../../../src/renderer/client/composables/useWorkspaceRecency';
import { createWorkspaceNavigationStub } from '../../../src/renderer/client/testing/workspaceNavigation';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { SESSIONS_INITIAL_PAGE_SIZE, workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import type { SessionGroupsMapping } from '../../../src/renderer/client/stores/workspaces';

const { loadWorkspaces, observeUnseenWorkspaces } = useWorkspaceLoader();
const { mergedWorkspaces, workspacesView, workspaceById, visibleWorkspaceIds } = useWorkspaceViews();
const { reconcileOrder, observeWorkspaceRecency } = useWorkspaceRecency();

function makeWorkspace(id: string, root: string, extra?: Partial<AppWorkspace>): AppWorkspace {
  return {
    id,
    root,
    name: root.split('/').pop() ?? root,
    kind: id.startsWith('wm_') ? 'managed' : 'implicit',
    sessionCount: 1,
    additionalDirs: [],
    ...extra,
  } as AppWorkspace;
}

function makeSession(id: string, updatedAt: string, extra?: Partial<AppSession>): AppSession {
  return {
    id,
    title: `Session ${id}`,
    createdAt: updatedAt,
    updatedAt,
    cwd: '/ws',
    ...extra,
  } as AppSession;
}

function makeMapping(
  entries: Record<string, { hasMore: boolean; cursor?: string; count?: number }>,
): SessionGroupsMapping {
  const hasMore: Record<string, boolean> = {};
  const cursors: Record<string, string | undefined> = {};
  const counts: Record<string, number> = {};
  for (const [id, e] of Object.entries(entries)) {
    hasMore[id] = e.hasMore;
    cursors[id] = e.cursor;
    counts[id] = e.count ?? SESSIONS_INITIAL_PAGE_SIZE;
  }
  return { loaded: [], hasMore, cursors, counts, liveIds: [] };
}

function resetStore(): void {
  const store = workspacesStore();
  store.workspaces = [];
  store.storedActiveWorkspaceId = null;
  store.fsHome = null;
  store.recentRoots = [];
  store.hiddenWorkspaceIds = [];
  store.workspaceOrder = [];
  store.pinnedWorkspaceIds = [];
  store.workspaceSortMode = 'manual';
  store.workspaceRecencyFloor = {};
  store.sessionsHasMoreByWorkspace = {};
  store.sessionsLoadingMoreByWorkspace = {};
  store.sessionsCursorByWorkspace = {};
  store.sessionsInitialCountByWorkspace = {};
  sessionsStore().setSessions([]);
  sessionsStore().setPinnedSessionIds([]);
  setServerHostProfile(null);
}

beforeEach(() => {
  memStorage.clear();
  initClientApi(createFakeKimiWebApi());
  resetStore();
});

afterEach(() => {
  resetClientApi();
});

describe('workspacesView ordering', () => {
  it('filters non-desktop workspaces on a desktop host profile and keeps all on cli', () => {
    setServerHostProfile('desktop');
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('wd_cli', '/cli', { clientKind: 'cli', visibility: ['cli', 'vscode', 'acp'] }),
      makeWorkspace('wd_desktop', '/desktop', { clientKind: 'desktop' }),
      makeWorkspace('wd_legacy', '/legacy'),
      makeWorkspace('wd_vscode', '/vscode', { clientKind: 'vscode', visibility: ['vscode'] }),
      makeWorkspace('wd_widened', '/widened', {
        clientKind: 'cli',
        visibility: ['cli', 'vscode', 'acp', 'desktop'],
      }),
    ];
    expect(workspacesView.value.map((w) => w.id)).toEqual(['wd_desktop', 'wd_legacy', 'wd_widened']);
    expect(visibleWorkspaceIds.value.has('wd_cli')).toBe(false);

    setServerHostProfile('cli');
    expect(workspacesView.value.map((w) => w.id)).toEqual(['wd_cli', 'wd_desktop', 'wd_legacy', 'wd_widened']);
    expect(visibleWorkspaceIds.value.has('wd_cli')).toBe(true);
    expect(visibleWorkspaceIds.value.has('wd_vscode')).toBe(false);
  });

  it('does not synthesize a ghost workspace from a hidden session opened directly by id', () => {
    setServerHostProfile('desktop');
    const store = workspacesStore();
    store.workspaces = [];
    sessionsStore().setSessions([
      {
        id: 's-hidden',
        title: 'hidden cli session',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        busy: false,
        archived: false,
        cwd: '/cli-only',
        clientKind: 'cli',
        visibility: ['cli'],
      },
    ]);
    expect(workspacesView.value).toEqual([]);
    expect(visibleWorkspaceIds.value.size).toBe(0);
  });

  it('manual mode follows the persisted order, unplaced workspaces first', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('c', '/c'),
      makeWorkspace('b', '/b'),
      makeWorkspace('a', '/a'),
    ];
    store.workspaceOrder = ['a', 'b'];
    expect(workspacesView.value.map((w) => w.id)).toEqual(['c', 'a', 'b']);
  });

  it('recent mode sorts by max(floor, last_opened_at), unknown last', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('a', '/a'),
      makeWorkspace('b', '/b', { lastOpenedAt: '2026-01-02T00:00:00.000Z' } as Partial<AppWorkspace>),
      makeWorkspace('c', '/c'),
    ];
    store.workspaceSortMode = 'recent';
    store.workspaceRecencyFloor = { a: { at: Date.parse('2026-01-03T00:00:00.000Z'), sessionId: 's1' } };
    expect(workspacesView.value.map((w) => w.id)).toEqual(['a', 'b', 'c']);
  });

  it('shortens the home prefix in shortPath once fsHome is known', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/Users/x/code/app')];
    store.fsHome = '/Users/x';
    expect(workspacesView.value[0]!.shortPath).toBe('~/code/app');
  });

  it('keeps remote roots unshortened because the local home does not apply to them', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/home/x/code/app', { hostId: 'devbox' })];
    store.fsHome = '/Users/x';
    expect(workspacesView.value[0]!.shortPath).toBe('/home/x/code/app');
  });

  it('shortens a Windows home whichever separators it uses and shows local roots in native form', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('slashed', 'C:/Users/me/code/app'),
      makeWorkspace('native', 'C:\\Users\\me\\notes'),
      makeWorkspace('home', 'c:/users/me'),
      makeWorkspace('sibling', 'C:/Users/meow/app'),
      makeWorkspace('other-drive', 'D:/work/app'),
    ];
    store.fsHome = 'C:\\Users\\me';
    expect(Object.fromEntries(workspacesView.value.map((w) => [w.id, w.shortPath]))).toEqual({
      slashed: '~\\code\\app',
      native: '~\\notes',
      home: '~',
      sibling: 'C:\\Users\\meow\\app',
      'other-drive': 'D:\\work\\app',
    });
  });

  it('keeps the separator after a home whose name changes length when lowercased', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', 'C:/Users/İlker/code')];
    store.fsHome = 'C:\\Users\\İlker';
    expect(workspacesView.value[0]!.shortPath).toBe('~\\code');
  });

  it('shortens only paths inside a known POSIX home and guesses the home only before it is known', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('inside', '/Users/x/code/app'),
      makeWorkspace('sibling', '/Users/xy/app'),
      makeWorkspace('other-user', '/Users/y/app'),
    ];
    const shortPaths = () => Object.fromEntries(workspacesView.value.map((w) => [w.id, w.shortPath]));
    store.fsHome = '/Users/x/';
    expect(shortPaths()).toEqual({ inside: '~/code/app', sibling: '/Users/xy/app', 'other-user': '/Users/y/app' });
    store.fsHome = null;
    expect(shortPaths()).toEqual({ inside: '~/code/app', sibling: '~/app', 'other-user': '~/app' });
  });

  it('shows a Windows root on a remote host in native form without shortening it', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', 'D:/work/app', { hostId: 'winbox' })];
    store.fsHome = 'D:\\work';
    expect(workspacesView.value[0]!.shortPath).toBe('D:\\work\\app');
  });
});

describe('ordering actions', () => {
  it('reorderWorkspaces replaces the order and persists it', () => {
    const store = workspacesStore();
    store.reorderWorkspaces(['b', 'a']);
    expect(store.workspaceOrder).toEqual(['b', 'a']);
    expect(loadWorkspaceOrder()).toEqual(['b', 'a']);
  });

  it('setWorkspaceSortMode is a no-op for the current mode and persists changes', () => {
    const store = workspacesStore();
    store.setWorkspaceSortMode('manual');
    expect(loadWorkspaceSort()).toBe('manual');
    store.setWorkspaceSortMode('recent');
    expect(store.workspaceSortMode).toBe('recent');
    expect(loadWorkspaceSort()).toBe('recent');
  });

  it('reconcileOrder prepends new ids, drops stale ones and prunes the floor', () => {
    const store = workspacesStore();
    store.workspaceOrder = ['a', 'gone'];
    store.workspaceRecencyFloor = { a: { at: 10, sessionId: 's-a' }, gone: { at: 20, sessionId: 's-gone' } };
    reconcileOrder(['new', 'a']);
    expect(store.workspaceOrder).toEqual(['new', 'a']);
    expect(loadWorkspaceOrder()).toEqual(['new', 'a']);
    expect(store.workspaceRecencyFloor).toEqual({ a: { at: 10, sessionId: 's-a' } });
    expect(loadWorkspaceRecencyFloor()).toEqual({ a: { at: 10, sessionId: 's-a' } });
  });

  it('reconcileOrder seeds the first-launch order by recency rank', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('a', '/a'),
      makeWorkspace('b', '/b', { lastOpenedAt: '2026-01-02T00:00:00.000Z' } as Partial<AppWorkspace>),
    ];
    store.workspaceRecencyFloor = { a: { at: Date.parse('2026-01-03T00:00:00.000Z'), sessionId: 's1' } };
    reconcileOrder(['a', 'b']);
    expect(store.workspaceOrder).toEqual(['a', 'b']);
  });
});

describe('workspace pinnedWorkspaceIds', () => {
  it('replaces pinned workspace ids and persists them', () => {
    const store = workspacesStore();
    store.setPinnedWorkspaceIds(['a', 'b']);
    expect(store.pinnedWorkspaceIds).toEqual(['a', 'b']);
    expect(loadPinnedWorkspaces()).toEqual(['a', 'b']);

    store.setPinnedWorkspaceIds(['b']);
    expect(store.pinnedWorkspaceIds).toEqual(['b']);
    expect(loadPinnedWorkspaces()).toEqual(['b']);
  });

  it('drops pinned state when a workspace is hidden or removed', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.setPinnedWorkspaceIds(['a', 'b']);

    store.hideWorkspace('a');
    expect(store.pinnedWorkspaceIds).toEqual(['b']);
    expect(loadPinnedWorkspaces()).toEqual(['b']);

    store.removeWorkspaceEntries('b');
    expect(store.pinnedWorkspaceIds).toEqual([]);
    expect(loadPinnedWorkspaces()).toEqual([]);
  });
});

describe('active workspace resolution', () => {
  const { activeWorkspaceId, visibleWorkspace, isLocalWorkspace, activePanelRoots, activePanelRoot, defaultCreateHostId } = useWorkspaceViews();

  it('keeps a valid stored selection', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.storedActiveWorkspaceId = 'b';
    expect(activeWorkspaceId.value).toBe('b');
    expect(visibleWorkspace.value?.root).toBe('/b');
  });

  it('falls back to the first visible workspace for a stale selection', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.workspaceOrder = ['b', 'a'];
    store.storedActiveWorkspaceId = 'gone';
    expect(activeWorkspaceId.value).toBe('b');
  });

  it('resolves to null when no workspace exists', () => {
    expect(activeWorkspaceId.value).toBeNull();
    expect(visibleWorkspace.value).toBeNull();
  });

  it('roots the active panels at the selected session working directory and at the project root on the draft page', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_repo', '/repo', { additionalDirs: ['/shared'] })];
    store.storedActiveWorkspaceId = 'wd_repo';
    sessionsStore().setSessions([
      makeSession('wt', '2026-01-02T00:00:00.000Z', { workspaceId: 'wd_repo', cwd: '/repo-wt' }),
      makeSession('main', '2026-01-01T00:00:00.000Z', { workspaceId: 'wd_repo', cwd: '/repo' }),
    ]);
    sessionsStore().setActiveSessionId(undefined);
    expect(activePanelRoot.value).toBe('/repo');
    expect(activePanelRoots.value).toEqual({ root: '/repo', roots: ['/repo', '/shared'] });

    sessionsStore().setActiveSessionId('wt');
    expect(activePanelRoot.value).toBe('/repo-wt');
    expect(activePanelRoots.value).toEqual({ root: '/repo-wt', roots: ['/repo-wt', '/shared'] });

    sessionsStore().setActiveSessionId('main');
    expect(activePanelRoot.value).toBe('/repo');
    expect(activePanelRoots.value).toEqual({ root: '/repo', roots: ['/repo', '/shared'] });
    sessionsStore().setActiveSessionId(undefined);
  });

  it('roots the active panels at the session working directory alone when no project is visible', () => {
    const store = workspacesStore();
    store.hiddenWorkspaceIds = ['wd_gone'];
    sessionsStore().setSessions([makeSession('loose', '2026-01-01T00:00:00.000Z', { workspaceId: 'wd_gone', cwd: '/loose' })]);
    expect(visibleWorkspace.value).toBeNull();
    expect(activePanelRoots.value).toEqual({ root: '', roots: [] });

    sessionsStore().setActiveSessionId('loose');
    expect(activePanelRoots.value).toEqual({ root: '/loose', roots: ['/loose'] });
    expect(activePanelRoot.value).toBe('/loose');
    sessionsStore().setActiveSessionId(undefined);
  });

  it('roots the active panels in the project of the session when another project is visible', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('wd_hidden', '/hidden', { additionalDirs: ['/hidden-lib'] }),
      makeWorkspace('wd_other', '/other', { additionalDirs: ['/other-lib'], sessionCount: 1 }),
    ];
    store.hiddenWorkspaceIds = ['wd_hidden'];
    sessionsStore().setSessions([makeSession('s1', '2026-01-01T00:00:00.000Z', { workspaceId: 'wd_hidden', cwd: '/hidden-wt' })]);
    sessionsStore().setActiveSessionId('s1');
    expect(visibleWorkspace.value?.id).toBe('wd_other');
    expect(activePanelRoots.value).toEqual({ root: '/hidden-wt', roots: ['/hidden-wt', '/hidden-lib'] });
    sessionsStore().setActiveSessionId(undefined);
  });

  it('treats only a workspace on an SSH host as non-local', () => {
    const store = workspacesStore();
    expect(isLocalWorkspace.value).toBe(true);
    store.workspaces = [
      makeWorkspace('a', '/a'),
      makeWorkspace('b', '/b', { hostId: 'devbox' }),
    ];
    store.storedActiveWorkspaceId = 'a';
    expect(isLocalWorkspace.value).toBe(true);
    store.storedActiveWorkspaceId = 'b';
    expect(isLocalWorkspace.value).toBe(false);
  });

  it('creates new projects on the current host, or on the only ready host before any project exists', () => {
    const store = workspacesStore();
    try {
      hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'ready' }]);
      expect(defaultCreateHostId()).toBe('devbox');

      store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/srv/b', { hostId: 'devbox' })];
      store.storedActiveWorkspaceId = 'a';
      expect(defaultCreateHostId()).toBeUndefined();
      store.storedActiveWorkspaceId = 'b';
      expect(defaultCreateHostId()).toBe('devbox');

      hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'disconnected', enabled: false }]);
      expect(defaultCreateHostId()).toBeUndefined();
    } finally {
      hostsStore().byId = {};
      hostsStore().loaded = false;
    }
  });

  it('selectWorkspace writes the selection and persists it', () => {
    const store = workspacesStore();
    store.selectWorkspace('a');
    expect(store.storedActiveWorkspaceId).toBe('a');
    expect(loadActiveWorkspace()).toBe('a');
  });
});

describe('registry lifecycle', () => {
  it('upsertWorkspacePreserveOrder prepends truly new workspaces', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    store.upsertWorkspacePreserveOrder(makeWorkspace('b', '/b'));
    expect(store.workspaces.map((w) => w.id)).toEqual(['b', 'a']);
  });

  it('upsertWorkspacePreserveOrder replaces in place by id only', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.upsertWorkspacePreserveOrder(makeWorkspace('b', '/b', { name: 'renamed' }));
    expect(store.workspaces.map((w) => w.id)).toEqual(['a', 'b']);
    expect(store.workspaces[1]!.name).toBe('renamed');
  });

  it('upsertWorkspacePreserveOrder keeps same-root entries with distinct ids separate', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    store.upsertWorkspacePreserveOrder(makeWorkspace('new-id', '/a'));
    expect(store.workspaces.map((w) => w.id)).toEqual(['new-id', 'a']);
  });

  it('upsertWorkspacePreserveOrder un-hides a re-added id and applies name overrides', () => {
    const store = workspacesStore();
    store.hiddenWorkspaceIds = ['w1'];
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ w1: 'My Proj' }));
    store.upsertWorkspacePreserveOrder(makeWorkspace('w1', 'c:\\foo'));
    expect(store.hiddenWorkspaceIds).toEqual([]);
    expect(loadHiddenWorkspaceIds()).toEqual([]);
    expect(store.workspaces[0]!.name).toBe('My Proj');
  });

  it('hideWorkspace records the id once and persists it', () => {
    const store = workspacesStore();
    store.hideWorkspace('a');
    store.hideWorkspace('a');
    expect(store.hiddenWorkspaceIds).toEqual(['a']);
    expect(loadHiddenWorkspaceIds()).toEqual(['a']);
  });

  it('removeWorkspaceEntries drops by id only, keeping same-root entries', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/r'), makeWorkspace('b', '/r'), makeWorkspace('c', '/c')];
    store.removeWorkspaceEntries('a', '/r');
    expect(store.workspaces.map((w) => w.id)).toEqual(['b', 'c']);
  });

  it('moves the selection to the first visible workspace after a removal and persists it', () => {
    const store = workspacesStore();
    const { firstAvailableWorkspaceId } = useWorkspaceViews();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.workspaceOrder = ['b', 'a'];
    store.storedActiveWorkspaceId = 'gone';
    store.setStoredActiveWorkspaceId(firstAvailableWorkspaceId());
    expect(store.storedActiveWorkspaceId).toBe('b');
    expect(loadActiveWorkspace()).toBe('b');
  });

  it('clears the persisted selection after a removal when nothing remains', () => {
    const store = workspacesStore();
    const { firstAvailableWorkspaceId } = useWorkspaceViews();
    memStorage.set(STORAGE_KEYS.activeWorkspace, 'gone');
    store.storedActiveWorkspaceId = 'gone';
    store.setStoredActiveWorkspaceId(firstAvailableWorkspaceId());
    expect(store.storedActiveWorkspaceId).toBeNull();
    expect(loadActiveWorkspace()).toBeNull();
  });

  it('applyWorkspaceRename updates the matching entry only', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.applyWorkspaceRename('b', 'renamed');
    expect(store.workspaces.map((w) => w.name)).toEqual(['a', 'renamed']);
  });
});

describe('mergedWorkspaces wiring', () => {
  it('derives workspaces from session cwds and honors hidden ids', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    sessionsStore().setSessions([makeSession('s1', '2026-01-01T00:00:00.000Z', { cwd: '/derived' })]);
    expect(mergedWorkspaces.value.map((w) => w.id)).toEqual(['a', '/derived']);
    store.hiddenWorkspaceIds = ['/derived'];
    expect(mergedWorkspaces.value.map((w) => w.id)).toEqual(['a']);
  });

  it('workspaceIdForSession prefers the session workspaceId, then the registered root match', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    expect(store.workspaceIdForSession({ cwd: '/a', workspaceId: 'wm_1' })).toBe('wm_1');
    expect(store.workspaceIdForSession({ cwd: '/a' })).toBe('a');
    expect(store.workspaceIdForSession({ cwd: '/else', workspaceId: 'wd_1' })).toBe('wd_1');
    expect(store.workspaceIdForSession({ cwd: '/else' })).toBe('/else');
  });
});

describe('projects seen only through their sessions', () => {
  const listed = makeWorkspace('wd_known', '/known');
  const listWorkspaces = vi.fn<() => Promise<AppWorkspace[]>>();
  let stopObservingUnseen: () => void = () => {};

  beforeEach(() => {
    listWorkspaces.mockReset();
    initClientApi(createFakeKimiWebApi({ listWorkspaces } as never));
    setKimiClientDeps({ t: (key) => key });
    stopObservingUnseen = observeUnseenWorkspaces();
  });

  afterEach(() => {
    stopObservingUnseen();
    resetClientApi();
    resetKimiClientDeps();
  });

  function showSessions(...sessions: { id: string; workspaceId: string; cwd: string }[]): void {
    sessionsStore().setSessions(sessions.map(({ id, ...extra }) => makeSession(id, '2026-01-01T00:00:00.000Z', extra)));
  }

  it('lists the projects again and shows the one the server knows instead of the session directory', async () => {
    const store = workspacesStore();
    listWorkspaces.mockResolvedValue([listed, makeWorkspace('wd_seen', '/app', { name: 'app', additionalDirs: ['/lib'] })]);
    store.workspaces = [listed];
    showSessions({ id: 's1', workspaceId: 'wd_seen', cwd: '/app-fix' }, { id: 's2', workspaceId: 'wd_seen', cwd: '/app-feat' });

    await vi.waitFor(() => expect(store.workspaces.map((w) => w.id)).toEqual(['wd_seen', 'wd_known']));

    expect(mergedWorkspaces.value.find((w) => w.id === 'wd_seen')).toMatchObject({ name: 'app', root: '/app', additionalDirs: ['/lib'] });
    expect(listWorkspaces).toHaveBeenCalledOnce();
  });

  it('keeps every project it already knows as it is', async () => {
    const store = workspacesStore();
    listWorkspaces.mockResolvedValue([makeWorkspace('wd_known', '/known', { name: 'stale answer' }), makeWorkspace('wd_fresh', '/fresh')]);
    store.workspaces = [makeWorkspace('wd_known', '/known', { name: 'renamed here' })];
    showSessions({ id: 's1', workspaceId: 'wd_fresh', cwd: '/fresh-wt' });

    await vi.waitFor(() => expect(store.workspaces).toHaveLength(2));
    expect(store.workspaces.find((w) => w.id === 'wd_known')?.name).toBe('renamed here');
  });

  it('asks once about a project the server does not list', async () => {
    const store = workspacesStore();
    listWorkspaces.mockResolvedValue([listed]);
    store.workspaces = [listed];
    showSessions({ id: 's1', workspaceId: 'wd_missing', cwd: '/missing' });
    await vi.waitFor(() => expect(listWorkspaces).toHaveBeenCalledOnce());
    showSessions({ id: 's1', workspaceId: 'wd_missing', cwd: '/missing' }, { id: 's2', workspaceId: 'wd_missing', cwd: '/missing' });
    await nextTick();
    await nextTick();

    expect(listWorkspaces).toHaveBeenCalledOnce();
    expect(store.workspaces).toEqual([listed]);
    expect(mergedWorkspaces.value.map((w) => w.id)).toEqual(['wd_known', 'wd_missing']);
  });

  it.each(['rejects', 'answers with nothing'])('keeps the known projects when the list request %s', async (outcome) => {
    const store = workspacesStore();
    if (outcome === 'rejects') listWorkspaces.mockRejectedValue(new Error('down'));
    else listWorkspaces.mockResolvedValue([]);
    store.workspaces = [listed];
    showSessions({ id: 's1', workspaceId: `wd_unreachable_${outcome}`, cwd: '/app-fix' });
    await vi.waitFor(() => expect(listWorkspaces).toHaveBeenCalledOnce());
    await nextTick();

    expect(store.workspaces).toEqual([listed]);
  });

  it('asks again with the next session when the list request failed', async () => {
    const store = workspacesStore();
    const app = makeWorkspace('wd_retried', '/app');
    const first = { id: 's1', workspaceId: app.id, cwd: '/app-fix' };
    listWorkspaces.mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue([listed, app]);
    store.workspaces = [listed];
    showSessions(first);
    await vi.waitFor(() => expect(listWorkspaces).toHaveBeenCalledOnce());
    await nextTick();
    showSessions(first, { id: 's2', workspaceId: app.id, cwd: '/app-feat' });

    await vi.waitFor(() => expect(store.workspaces.map((w) => w.id)).toEqual([app.id, listed.id]));
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('lists the projects again after a reload answered with a list from before their first session', async () => {
    const store = workspacesStore();
    const app = makeWorkspace('wd_reloaded', '/app');
    let answerHome!: (home: { home: string; recentRoots: string[] }) => void;
    const getFsHome = () => new Promise((resolve) => { answerHome = resolve; });
    initClientApi(createFakeKimiWebApi({ listWorkspaces, getFsHome } as never));
    setKimiClientDeps({ t: (key) => key });
    listWorkspaces.mockResolvedValueOnce([listed]).mockResolvedValue([listed, app]);
    store.workspaces = [listed];
    const reload = loadWorkspaces();
    showSessions({ id: 's1', workspaceId: app.id, cwd: '/app-fix' });
    await vi.waitFor(() => expect(store.workspaces.map((w) => w.id)).toEqual([app.id, listed.id]));

    answerHome({ home: '', recentRoots: [] });
    await reload;

    await vi.waitFor(() => expect(store.workspaces.map((w) => w.id)).toEqual([app.id, listed.id]));
  });

  it('does not ask about listed projects', async () => {
    const store = workspacesStore();
    store.workspaces = [listed];
    showSessions({ id: 's1', workspaceId: 'wd_known', cwd: '/known-wt' });
    await nextTick();
    await nextTick();

    expect(listWorkspaces).not.toHaveBeenCalled();
  });
});

describe('removed projects', () => {
  const app = makeWorkspace('wd_app', '/app', { name: 'app' });
  const listWorkspaces = vi.fn<() => Promise<AppWorkspace[]>>();
  const deleteWorkspace = vi.fn<(id: string) => Promise<void>>();
  const { deleteWorkspace: removeWorkspace, applyWorkspaceEvent } = createWorkspaceLifecycle(createWorkspaceNavigationStub());

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function showChat(id: string, cwd: string, workspaceId = app.id): void {
    sessionsStore().setSessions([
      ...sessionsStore().sessions.filter((s) => s.id !== id),
      makeSession(id, '2026-01-01T00:00:00.000Z', { workspaceId, cwd }),
    ]);
  }

  function shown(): string[] {
    return workspacesView.value.map((w) => w.id);
  }

  let stopObservingUnseen: () => void = () => {};

  beforeEach(() => {
    listWorkspaces.mockReset();
    deleteWorkspace.mockReset().mockResolvedValue(undefined);
    initClientApi(createFakeKimiWebApi({
        listWorkspaces,
        deleteWorkspace,
        getFsHome: async () => ({ home: '', recentRoots: [] }),
      } as never));
    setKimiClientDeps({
      t: (key) => key,
    });
    workspacesStore().workspaces = [app];
    stopObservingUnseen = observeUnseenWorkspaces();
  });

  afterEach(() => {
    stopObservingUnseen();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('come back when the server lists them again after they were removed', async () => {
    showChat('old', '/app');
    await removeWorkspace(app.id);
    listWorkspaces.mockResolvedValue([]);
    await loadWorkspaces();
    expect(shown()).toEqual([]);

    listWorkspaces.mockResolvedValue([app]);
    await loadWorkspaces();

    expect(shown()).toEqual([app.id]);
    expect(loadHiddenWorkspaceIds()).toEqual([]);
  });

  it('come back on the next start when they were used again meanwhile', async () => {
    const store = workspacesStore();
    store.workspaces = [];
    store.hiddenWorkspaceIds = ['wd_app_last_month', 'wd_unused'];
    listWorkspaces.mockResolvedValue([makeWorkspace('wd_app_last_month', '/app', { name: 'app' })]);

    await loadWorkspaces();

    expect(shown()).toEqual(['wd_app_last_month']);
    expect(loadHiddenWorkspaceIds()).toEqual(['wd_unused']);
  });

  it('stay hidden while only their sessions are left', async () => {
    const store = workspacesStore();
    listWorkspaces.mockResolvedValue([]);
    await removeWorkspace(app.id);
    showChat('old', '/app-fix');
    await vi.waitFor(() => expect(listWorkspaces).toHaveBeenCalledOnce());
    await loadWorkspaces();
    showChat('older', '/app');
    await nextTick();
    await nextTick();

    expect(listWorkspaces).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual([]);
    expect(store.hiddenWorkspaceIds).toEqual([app.id]);
  });

  it('come back when a search finds a new chat in them', async () => {
    const store = workspacesStore();
    showChat('old', '/app');
    await removeWorkspace(app.id);
    await nextTick();
    expect(shown()).toEqual([]);
    expect(listWorkspaces).not.toHaveBeenCalled();

    listWorkspaces.mockResolvedValue([app]);
    showChat('new', '/app-feat');
    await vi.waitFor(() => expect(shown()).toEqual([app.id]));

    expect(listWorkspaces).toHaveBeenCalledOnce();
    expect(store.workspaces).toEqual([app]);
    expect(loadHiddenWorkspaceIds()).toEqual([]);
  });

  it('do not pop up from a list that was requested before the removal finished', async () => {
    const removal = deferred<void>();
    const before = deferred<AppWorkspace[]>();
    const during = deferred<AppWorkspace[]>();
    deleteWorkspace.mockReturnValue(removal.promise);
    listWorkspaces.mockReturnValueOnce(before.promise).mockReturnValueOnce(during.promise);

    const firstLoad = loadWorkspaces();
    const removing = removeWorkspace(app.id);
    const secondLoad = loadWorkspaces();
    before.resolve([app]);
    await firstLoad;
    expect(shown()).toEqual([]);

    removal.resolve();
    await removing;
    during.resolve([app]);
    await secondLoad;
    expect(shown()).toEqual([]);
    expect(loadHiddenWorkspaceIds()).toEqual([app.id]);

    listWorkspaces.mockResolvedValue([app]);
    await loadWorkspaces();
    expect(shown()).toEqual([app.id]);
  });

  it('do not pop up from a list that was requested before another client removed them', async () => {
    const stale = deferred<AppWorkspace[]>();
    listWorkspaces.mockReturnValueOnce(stale.promise);
    const load = loadWorkspaces();
    applyWorkspaceEvent({ type: 'workspaceDeleted', workspaceId: app.id, root: app.root });
    stale.resolve([app]);
    await load;
    expect(shown()).toEqual([]);

    listWorkspaces.mockResolvedValue([app]);
    await loadWorkspaces();
    expect(shown()).toEqual([app.id]);
  });

  it('stay hidden for this run when the server could not be told about the removal', async () => {
    const store = workspacesStore();
    const unreachable = makeWorkspace('wd_unreachable', '/unreachable');
    store.workspaces = [unreachable];
    deleteWorkspace.mockRejectedValue(new Error('offline'));
    listWorkspaces.mockResolvedValue([unreachable]);
    await removeWorkspace(unreachable.id);
    await loadWorkspaces();

    expect(shown()).toEqual([]);
    expect(store.hiddenWorkspaceIds).toEqual([unreachable.id]);
  });

  it('stay hidden when they are projects the user created, which only an unreachable host still lists', async () => {
    const store = workspacesStore();
    const remote = makeWorkspace('wm_remote', '/srv/app', { hostId: 'devbox' });
    store.hiddenWorkspaceIds = [remote.id];
    listWorkspaces.mockResolvedValue([app, remote]);

    await loadWorkspaces();

    expect(shown()).toEqual([app.id]);
    expect(store.hiddenWorkspaceIds).toEqual([remote.id]);
  });
});

describe('recency floor fold', () => {
  let stopObservingRecency: () => void = () => {};

  beforeEach(() => {
    stopObservingRecency = observeWorkspaceRecency();
  });

  afterEach(() => {
    stopObservingRecency();
  });

  const orderedIds = () => workspacesView.value.map((w) => w.id);
  const day = (d: number) => `2026-01-0${d}T00:00:00.000Z`;

  it('folds the pool max(updatedAt) per workspace and persists it', async () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    sessionsStore().setSessions([
      makeSession('s1', day(2), { cwd: '/a' }),
      makeSession('s2', day(3), { cwd: '/a' }),
      makeSession('s3', day(4), { cwd: '/a', archived: true }),
    ]);
    await nextTick();
    const expected = { a: { at: Date.parse(day(3)), sessionId: 's2' } };
    expect(store.workspaceRecencyFloor).toEqual(expected);
    expect(loadWorkspaceRecencyFloor()).toEqual(expected);
  });

  it('never decreases the floor on later folds', async () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    store.workspaceRecencyFloor = { a: { at: Date.parse(day(5)), sessionId: 'gone' } };
    sessionsStore().setSessions([makeSession('s1', day(2), { cwd: '/a' })]);
    await nextTick();
    expect(store.workspaceRecencyFloor.a?.at).toBe(Date.parse(day(5)));
  });

  it('keeps recent order by visible sessions when the latest activity belongs to a pinned session', async () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.workspaceSortMode = 'recent';
    sessionsStore().setPinnedSessionIds(['a-pin']);
    sessionsStore().setSessions([
      makeSession('a-old', day(2), { cwd: '/a' }),
      makeSession('a-pin', day(5), { cwd: '/a' }),
      makeSession('b-new', day(4), { cwd: '/b' }),
    ]);
    await nextTick();
    expect(orderedIds()).toEqual(['b', 'a']);
    expect(loadWorkspaceRecencyFloor()).toEqual({
      a: { at: Date.parse(day(2)), sessionId: 'a-old' },
      b: { at: Date.parse(day(4)), sessionId: 'b-new' },
    });
  });

  it('re-ranks when pinning or unpinning the newest visible session without session list changes', async () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.workspaceSortMode = 'recent';
    sessionsStore().setSessions([
      makeSession('a-new', day(4), { cwd: '/a' }),
      makeSession('a-old', day(2), { cwd: '/a' }),
      makeSession('b-1', day(3), { cwd: '/b' }),
    ]);
    await nextTick();
    expect(orderedIds()).toEqual(['a', 'b']);

    sessionsStore().setPinnedSessionIds(['a-new']);
    await nextTick();
    expect(orderedIds()).toEqual(['b', 'a']);
    expect(store.workspaceRecencyFloor.a).toEqual({ at: Date.parse(day(2)), sessionId: 'a-old' });

    sessionsStore().setPinnedSessionIds([]);
    await nextTick();
    expect(orderedIds()).toEqual(['a', 'b']);
  });

  it('re-sorts projects whose stored legacy floor was raised by pinned activity', async () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.workspaceSortMode = 'recent';
    store.workspaceRecencyFloor = { a: { at: Date.parse(day(5)) } };
    sessionsStore().setPinnedSessionIds(['a-pin']);
    sessionsStore().setSessions([
      makeSession('a-old', day(2), { cwd: '/a' }),
      makeSession('a-pin', day(5), { cwd: '/a' }),
      makeSession('b-new', day(4), { cwd: '/b' }),
    ]);
    await nextTick();
    expect(orderedIds()).toEqual(['b', 'a']);
    expect(loadWorkspaceRecencyFloor().a).toEqual({ at: Date.parse(day(2)), sessionId: 'a-old' });
  });

  it('keeps the recency rank when the newest visible session is archived, falling back to lastOpenedAt only when nothing is left', async () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('a', '/a'),
      makeWorkspace('b', '/b'),
      makeWorkspace('pinned-only', '/p', { lastOpenedAt: day(1) }),
    ];
    store.workspaceSortMode = 'recent';
    sessionsStore().setPinnedSessionIds(['p-1']);
    sessionsStore().setSessions([
      makeSession('a-new', day(4), { cwd: '/a' }),
      makeSession('a-old', day(1), { cwd: '/a' }),
      makeSession('b-1', day(3), { cwd: '/b' }),
      makeSession('p-1', day(6), { cwd: '/p' }),
    ]);
    await nextTick();
    expect(orderedIds()).toEqual(['a', 'b', 'pinned-only']);

    sessionsStore().updateSession('a-new', (s) => ({ ...s, archived: true }));
    await nextTick();
    expect(orderedIds()).toEqual(['a', 'b', 'pinned-only']);
  });
});

describe('grouped pagination actions', () => {
  it('commitSessionGroupPagination replaces all three records without a prior', () => {
    const store = workspacesStore();
    store.sessionsLoadingMoreByWorkspace = { a: true };
    store.commitSessionGroupPagination(
      makeMapping({ a: { hasMore: true, cursor: 'cur-a', count: 5 } }),
    );
    expect(store.sessionsHasMoreByWorkspace).toEqual({ a: true });
    expect(store.sessionsCursorByWorkspace).toEqual({ a: 'cur-a' });
    expect(store.sessionsInitialCountByWorkspace).toEqual({ a: 5 });
  });

  it('commitSessionGroupPagination skips workspaces whose cursor moved since the prior mapping', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    const prior = makeMapping({
      a: { hasMore: true, cursor: 'cur-a' },
      b: { hasMore: true, cursor: 'cur-b' },
    });
    store.commitSessionGroupPagination(prior);
    store.sessionsCursorByWorkspace = { a: 'reanchored', b: 'cur-b' };
    store.commitSessionGroupPagination(
      makeMapping({
        a: { hasMore: false, cursor: 'cur-a2' },
        b: { hasMore: false, cursor: 'cur-b2' },
      }),
      prior,
    );
    expect(store.sessionsCursorByWorkspace).toEqual({ a: 'reanchored', b: 'cur-b2' });
    expect(store.sessionsHasMoreByWorkspace).toEqual({ a: true, b: false });
  });

  it('resetSessionGroupPagination clears all records', () => {
    const store = workspacesStore();
    store.commitSessionGroupPagination(makeMapping({ a: { hasMore: true, cursor: 'cur-a' } }));
    store.resetSessionGroupPagination();
    expect(store.sessionsHasMoreByWorkspace).toEqual({});
    expect(store.sessionsCursorByWorkspace).toEqual({});
    expect(store.sessionsInitialCountByWorkspace).toEqual({});
  });

  it('clearSessionsHasMore marks every known workspace fully loaded', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a'), makeWorkspace('b', '/b')];
    store.sessionsHasMoreByWorkspace = { a: true, stale: true };
    store.clearSessionsHasMore();
    expect(store.sessionsHasMoreByWorkspace).toEqual({ a: false, b: false });
  });

  it('per-key setters write single keys without replacing the records', () => {
    const store = workspacesStore();
    store.setSessionHasMore('a', true);
    store.setSessionLoadingMore('a', true);
    store.setSessionCursor('a', 'cur-a');
    const hasMoreRef = store.sessionsHasMoreByWorkspace;
    store.setSessionHasMore('b', false);
    expect(store.sessionsHasMoreByWorkspace).toBe(hasMoreRef);
    expect(store.sessionsHasMoreByWorkspace).toEqual({ a: true, b: false });
    expect(store.sessionsLoadingMoreByWorkspace).toEqual({ a: true });
    expect(store.sessionsCursorByWorkspace).toEqual({ a: 'cur-a' });
  });
});

describe('loadWorkspaces', () => {
  beforeEach(() => {
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  const apiMock: Record<string, unknown> = {};

  it('loads the registry, applies name overrides and stores fs home', async () => {
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([makeWorkspace('a', '/a')]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '/Users/x', recentRoots: ['/a'] });
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ a: 'Overridden' }));
    const store = workspacesStore();
    await loadWorkspaces();
    expect(store.workspaces[0]!.name).toBe('Overridden');
    expect(store.fsHome).toBe('/Users/x');
    expect(store.recentRoots).toEqual(['/a']);
  });

  it('moves a rename this browser kept locally to the server and forgets the local copy', async () => {
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([makeWorkspace('a', '/a')]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });
    apiMock.updateWorkspace = vi.fn().mockResolvedValue(makeWorkspace('a', '/a', { name: 'Mine' }));
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ a: 'Mine' }));
    const store = workspacesStore();

    await loadWorkspaces();

    await vi.waitFor(() => expect(loadWorkspaceNameOverridesById()).toEqual({}));
    expect(apiMock.updateWorkspace).toHaveBeenCalledWith('a', { name: 'Mine' });
    expect(store.workspaces[0]!.name).toBe('Mine');
  });

  it('keeps a name the server already has and drops the older local rename', async () => {
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([makeWorkspace('a', '/a', { name: 'From desktop' })]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });
    apiMock.updateWorkspace = vi.fn();
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ a: 'Old local' }));
    const store = workspacesStore();

    await loadWorkspaces();

    await vi.waitFor(() => expect(store.workspaces[0]!.name).toBe('From desktop'));
    expect(apiMock.updateWorkspace).not.toHaveBeenCalled();
    expect(loadWorkspaceNameOverridesById()).toEqual({});
  });

  it('keeps the local rename when the server cannot take it yet', async () => {
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([makeWorkspace('a', '/a')]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });
    apiMock.updateWorkspace = vi.fn().mockRejectedValue(new Error('down'));
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ a: 'Mine' }));
    const store = workspacesStore();

    await loadWorkspaces();

    await vi.waitFor(() => expect(apiMock.updateWorkspace).toHaveBeenCalled());
    expect(loadWorkspaceNameOverridesById()).toEqual({ a: 'Mine' });
    expect(store.workspaces[0]!.name).toBe('Mine');
  });

  it('clears the registry when the daemon calls fail (derived workspaces still work)', async () => {
    apiMock.listWorkspaces = vi.fn().mockRejectedValue(new Error('down'));
    apiMock.getFsHome = vi.fn().mockRejectedValue(new Error('down'));
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('a', '/a')];
    await loadWorkspaces();
    expect(store.workspaces).toEqual([]);
  });

  it('keeps cached sessions on their disabled host after refreshing the available projects', async () => {
    const store = workspacesStore();
    const local = makeWorkspace('wm_local', '/ws');
    store.workspaces = [local, makeWorkspace('wm_remote', '/srv/project', { hostId: 'devbox' })];
    sessionsStore().setSessions([makeSession('s_remote', '2026-01-01T00:00:00.000Z', {
      workspaceId: 'wm_remote', cwd: '/srv/project', hostId: 'devbox',
    })]);
    hostsStore().applySnapshot([{ id: 'devbox', host: 'example.test', status: 'disconnected', enabled: false }]);
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([local]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });

    const { openWorkspaceDraft } = createWorkspaceNavigation(createWorkspaceNavigationStub());

    try {
      await loadWorkspaces();
      expect(workspaceById.value.get('wm_remote')?.hostId).toBe('devbox');
      expect(visibleWorkspaceIds.value.has('wm_remote')).toBe(false);
      expect(openWorkspaceDraft('wm_remote')).toBe(false);
    } finally {
      hostsStore().byId = {};
      hostsStore().loaded = false;
    }
  });

  it('keeps legacy local overrides when the registry request fails', async () => {
    apiMock.listWorkspaces = vi.fn().mockRejectedValue(new Error('down'));
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });
    memStorage.set(STORAGE_KEYS.hiddenWorkspaces, JSON.stringify(['/a']));
    memStorage.set(STORAGE_KEYS.workspaceNameOverrides, JSON.stringify({ '/b': 'Bee' }));

    await loadWorkspaces();

    expect(memStorage.get(STORAGE_KEYS.hiddenWorkspaces)).toBe(JSON.stringify(['/a']));
    expect(memStorage.get(STORAGE_KEYS.workspaceNameOverrides)).toBe(JSON.stringify({ '/b': 'Bee' }));
    expect(loadHiddenWorkspaceIds()).toEqual([]);
    expect(loadWorkspaceNameOverridesById()).toEqual({});
  });

  it('migrates legacy root-keyed hidden list and name overrides to workspace ids once', async () => {
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([
      makeWorkspace('wd_a', '/a'),
      makeWorkspace('wm_b', '/b'),
    ]);
    apiMock.getFsHome = vi.fn().mockResolvedValue({ home: '', recentRoots: [] });
    memStorage.set(STORAGE_KEYS.hiddenWorkspaces, JSON.stringify(['/a', '/gone']));
    memStorage.set(
      STORAGE_KEYS.workspaceNameOverrides,
      JSON.stringify({ '/b': 'Bee', '/gone': 'Lost' }),
    );
    const store = workspacesStore();

    await loadWorkspaces();

    expect(store.hiddenWorkspaceIds).toEqual(['wd_a']);
    expect(loadHiddenWorkspaceIds()).toEqual(['wd_a']);
    expect(loadWorkspaceNameOverridesById()).toEqual({ wm_b: 'Bee' });
    expect(store.workspaces.find((w) => w.id === 'wm_b')!.name).toBe('Bee');
    expect(memStorage.has(STORAGE_KEYS.hiddenWorkspaces)).toBe(false);
    expect(memStorage.has(STORAGE_KEYS.workspaceNameOverrides)).toBe(false);

    memStorage.set(STORAGE_KEYS.hiddenWorkspaces, JSON.stringify(['/b']));
    store.hiddenWorkspaceIds = ['wd_a'];
    apiMock.listWorkspaces = vi.fn().mockResolvedValue([makeWorkspace('wm_b', '/b')]);
    await loadWorkspaces();
    expect(loadHiddenWorkspaceIds()).toEqual(['wd_a', 'wm_b']);
  });
});


describe('workspace navigation and lifecycle', () => {
  const apiMock: Record<string, unknown> = {};
  const navigation = {
    selectSession: vi.fn(async () => {}),
    openDraft: vi.fn(() => sessionsStore().setActiveSessionId(undefined)),
    leaveToDraft: vi.fn(() => sessionsStore().setActiveSessionId(undefined)),
  };
  const { openWorkspace, openWorkspaceDraft, openMostRecentWorkspaceByRoot } =
    createWorkspaceNavigation(createWorkspaceNavigationStub(navigation));
  const { applyWorkspaceEvent, deleteWorkspace, handleUnavailableHosts, removeHostWorkspaces } =
    createWorkspaceLifecycle(createWorkspaceNavigationStub(navigation));
  const { activeWorkspaceId } = useWorkspaceViews();

  beforeEach(() => {
    for (const mock of Object.values(apiMock)) mock.mockReset();
    for (const mock of Object.values(navigation)) mock.mockClear();
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  it('openWorkspace selects the most recent session of the workspace', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws')];
    sessionsStore().setSessions([
      makeSession('s1', '2026-01-02T00:00:00.000Z'),
      makeSession('s2', '2026-01-01T00:00:00.000Z'),
    ]);

    openWorkspace('wd_1');

    expect(store.storedActiveWorkspaceId).toBe('wd_1');
    expect(navigation.selectSession).toHaveBeenCalledWith('s1', { skipTrack: true });
  });

  it('openWorkspace opens a draft when the workspace has no sessions', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws')];
    sessionsStore().setSessions([]);

    openWorkspace('wd_1');

    expect(navigation.openDraft).toHaveBeenCalledWith();
    expect(navigation.selectSession).not.toHaveBeenCalled();
  });

  it('openWorkspace selects its most recent session again even when it is already open', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws')];
    sessionsStore().setSessions([makeSession('s1', '2026-01-02T00:00:00.000Z')]);
    sessionsStore().setActiveSessionId('s1');

    openWorkspace('wd_1');

    expect(navigation.selectSession).toHaveBeenCalledWith('s1', { skipTrack: true });
  });

  it('applyWorkspaceEvent upserts created and updated workspaces', () => {
    const store = workspacesStore();

    applyWorkspaceEvent({ type: 'workspaceCreated', workspace: makeWorkspace('wd_1', '/ws') });
    expect(store.workspaces).toHaveLength(1);

    applyWorkspaceEvent({
      type: 'workspaceUpdated',
      workspace: { ...makeWorkspace('wd_1', '/ws'), name: 'renamed' },
    });
    expect(store.workspaces).toHaveLength(1);
    expect(store.workspaces[0]!.name).toBe('renamed');
  });

  it('re-evaluates empty implicit visibility on workspace lifecycle events', () => {
    applyWorkspaceEvent({
      type: 'workspaceCreated',
      workspace: makeWorkspace('wd_empty', '/empty', { sessionCount: 0 }),
    });
    expect(workspacesView.value).toEqual([]);

    applyWorkspaceEvent({
      type: 'workspaceUpdated',
      workspace: makeWorkspace('wd_empty', '/empty', { sessionCount: 1 }),
    });
    expect(workspacesView.value.map((workspace) => workspace.id)).toEqual(['wd_empty']);

    applyWorkspaceEvent({
      type: 'workspaceUpdated',
      workspace: makeWorkspace('wd_empty', '/empty', { sessionCount: 0 }),
    });
    expect(workspacesView.value).toEqual([]);
  });

  it('applyWorkspaceEvent deleted migrates the active workspace and clears the session', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws'), makeWorkspace('wd_2', '/ws2')];
    store.storedActiveWorkspaceId = 'wd_1';
    sessionsStore().setSessions([makeSession('s1', '2026-01-02T00:00:00.000Z')]);
    sessionsStore().setActiveSessionId('s1');

    applyWorkspaceEvent({ type: 'workspaceDeleted', workspaceId: 'wd_1', root: '/ws' });

    expect(store.workspaces.map((w) => w.id)).toEqual(['wd_2']);
    expect(store.hiddenWorkspaceIds).toContain('wd_1');
    expect(store.storedActiveWorkspaceId).toBe('wd_2');
    expect(navigation.leaveToDraft).toHaveBeenCalled();
  });

  it('applyWorkspaceEvent deleted keeps the active workspace when another one is removed', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws'), makeWorkspace('wd_2', '/ws2')];
    store.storedActiveWorkspaceId = 'wd_1';
    sessionsStore().setSessions([makeSession('s1', '2026-01-02T00:00:00.000Z')]);
    sessionsStore().setActiveSessionId('s1');

    applyWorkspaceEvent({ type: 'workspaceDeleted', workspaceId: 'wd_2', root: '/ws2' });

    expect(store.storedActiveWorkspaceId).toBe('wd_1');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(navigation.leaveToDraft).not.toHaveBeenCalled();
  });

  it('openWorkspaceDraft sets the entry, selects the workspace, and clears the session', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wd_1', '/ws')];
    sessionsStore().setActiveSessionId('s1');

    sessionsStore().setSessions([makeSession('recent', '2026-01-02T00:00:00.000Z', { workspaceId: 'wd_1' })]);

    openWorkspaceDraft('wd_1', { entry: 'newChat' });

    expect(store.storedActiveWorkspaceId).toBe('wd_1');
    expect(navigation.selectSession).not.toHaveBeenCalled();
    expect(navigation.openDraft).toHaveBeenCalledWith('newChat');
  });

  it('openWorkspaceDraft refuses projects on a host that is disabled or failed to connect', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('wd_local', '/ws'),
      makeWorkspace('wd_failed', '/srv/a', { hostId: 'broken' }),
      makeWorkspace('wd_disabled', '/srv/b', { hostId: 'paused' }),
    ];
    store.storedActiveWorkspaceId = 'wd_local';
    hostsStore().loaded = true;
    hostsStore().byId = {
      broken: { id: 'broken', host: 'broken.test', status: 'disconnected', connectError: 'Connection refused' },
      paused: { id: 'paused', host: 'paused.test', status: 'disconnected', enabled: false },
    };

    expect(openWorkspaceDraft('wd_failed', { entry: 'newChat' })).toBe(false);
    expect(openWorkspaceDraft('wd_disabled', { entry: 'workspace' })).toBe(false);
    expect(store.storedActiveWorkspaceId).toBe('wd_local');
    expect(openWorkspaceDraft('wd_local')).toBe(true);
    hostsStore().byId = {};
    hostsStore().loaded = false;
  });

  it('records the remaining project in the draft entry when the host of the draft goes away', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('wd_remote', '/srv/a', { hostId: 'devbox' }),
      makeWorkspace('wd_local', '/ws'),
    ];
    store.storedActiveWorkspaceId = 'wd_remote';
    sessionsStore().setSessions([]);
    sessionsStore().setActiveSessionId(undefined);
    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'disconnected', enabled: false }]);

    handleUnavailableHosts(['devbox']);

    expect(store.storedActiveWorkspaceId).toBe('wd_local');
    expect(navigation.leaveToDraft).toHaveBeenCalled();
    hostsStore().applySnapshot([]);
  });

  it('exits the active session and clears host state when a host is disabled or removed, but stays on connection failure', async () => {
    initClientApi(createFakeKimiWebApi({ ...apiMock, deviceApi: () => createFakeKimiWebApi() } as never));
    const store = workspacesStore();
    const { ensureWorkspaceTrust } = useWorkspaceTrustActions((key) => key);
    store.workspaces = [
      makeWorkspace('wd_remote', '/srv/a', { hostId: 'devbox' }),
      makeWorkspace('wd_local', '/ws'),
    ];
    store.storedActiveWorkspaceId = 'wd_remote';
    sessionsStore().setSessions([makeSession('s_remote', '2026-01-02T00:00:00.000Z', { workspaceId: 'wd_remote' })]);
    sessionsStore().setActiveSessionId('s_remote');
    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'ready' }]);

    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'disconnected', connectError: 'Connection refused' }]);
    expect(sessionsStore().activeSessionId).toBe('s_remote');
    expect(store.storedActiveWorkspaceId).toBe('wd_remote');

    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'disconnected', enabled: false }]);
    handleUnavailableHosts(['devbox']);
    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(store.storedActiveWorkspaceId).toBe('wd_local');
    expect(store.workspaces.map((w) => w.id)).toEqual(['wd_remote', 'wd_local']);
    await expect(ensureWorkspaceTrust('wd_remote')).resolves.toEqual({ status: 'aborted' });
    expect(navigation.leaveToDraft).toHaveBeenCalled();

    sessionsStore().setSessions([]);
    store.workspaces = [makeWorkspace('wd_remote', '/srv/a', { hostId: 'devbox' })];
    store.storedActiveWorkspaceId = 'wd_remote';
    store.trustByWorkspaceId = { wd_remote: true };
    store.trustErrorByWorkspaceId = {
      wd_remote: { operation: 'read', message: 'not configured', originalError: new Error('not configured') },
    };
    store.setSessionCursor('wd_remote', 's_remote');
    store.setSessionHasMore('wd_remote', true);
    hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.test', status: 'ready' }]);
    expect(activeWorkspaceId.value).toBe('wd_remote');

    hostsStore().applySnapshot([]);
    expect(removeHostWorkspaces(['devbox'])).toEqual(['wd_remote']);
    expect(store.workspaces).toEqual([]);
    expect(store.storedActiveWorkspaceId).toBeNull();
    expect(activeWorkspaceId.value).toBeNull();
    expect(store.trustByWorkspaceId.wd_remote).toBeUndefined();
    expect(store.trustErrorByWorkspaceId.wd_remote).toBeUndefined();
    expect(store.sessionsCursorByWorkspace.wd_remote).toBeUndefined();
    expect(store.sessionsHasMoreByWorkspace.wd_remote).toBeUndefined();

    store.workspaces = [
      makeWorkspace('wd_local', '/local'),
      makeWorkspace('wd_other', '/srv/b', { hostId: 'otherbox' }),
    ];
    store.storedActiveWorkspaceId = 'wd_local';
    store.trustErrorByWorkspaceId = {
      wd_other: { operation: 'read', message: 'not configured', originalError: new Error('not configured') },
    };
    store.trustLoadingByWorkspaceId = { wd_other: true };
    hostsStore().applySnapshot([{ id: 'otherbox', host: 'other.test', status: 'ready' }]);
    expect(activeWorkspaceId.value).toBe('wd_local');

    hostsStore().applySnapshot([]);
    expect(removeHostWorkspaces(['otherbox'])).toEqual(['wd_other']);
    expect(store.workspaces.map((w) => w.id)).toEqual(['wd_local']);
    expect(activeWorkspaceId.value).toBe('wd_local');
    expect(store.trustErrorByWorkspaceId.wd_other).toBeUndefined();
    expect(store.trustLoadingByWorkspaceId.wd_other).toBe(false);
    hostsStore().byId = {};
    hostsStore().loaded = false;
  });

  it('uses explicit workspace ids before root when checking session ownership', () => {
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/ws'), makeWorkspace('wm_2', '/ws')];
    const explicit = makeSession('explicit', '2026-01-01T00:00:00.000Z', { workspaceId: 'wm_2' });
    const legacy = makeSession('legacy', '2026-01-01T00:00:00.000Z');

    expect(store.sessionBelongsToWorkspace(explicit, 'wm_1')).toBe(false);
    expect(store.sessionBelongsToWorkspace(explicit, 'wm_2')).toBe(true);
    expect(store.sessionBelongsToWorkspace(legacy, 'wm_1')).toBe(true);
    expect(store.sessionBelongsToWorkspace(legacy, 'wm_2')).toBe(false);
  });

  it('opens the most recent workspace instead of the first same-root match', () => {
    const store = workspacesStore();
    store.workspaces = [
      makeWorkspace('wm_1', '/ws', { lastOpenedAt: '2026-01-01T00:00:00.000Z' }),
      makeWorkspace('wm_2', '/ws', { lastOpenedAt: '2026-01-02T00:00:00.000Z' }),
      makeWorkspace('wm_remote', '/ws', { hostId: 'devbox', lastOpenedAt: '2026-03-01T00:00:00.000Z' }),
    ];

    expect(openMostRecentWorkspaceByRoot('/ws')?.id).toBe('wm_2');
    store.workspaceRecencyFloor = { wm_1: { at: Date.parse('2026-02-01T00:00:00.000Z'), sessionId: 's1' } };
    expect(openMostRecentWorkspaceByRoot('/ws')?.id).toBe('wm_1');
  });

  it('deleteWorkspace keeps the active session of a same-root sibling', async () => {
    apiMock.deleteWorkspace = vi.fn().mockResolvedValue({ deleted: true });
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/ws'), makeWorkspace('wm_2', '/ws')];
    store.storedActiveWorkspaceId = 'wm_2';
    sessionsStore().setSessions([
      makeSession('sibling', '2026-01-01T00:00:00.000Z', { workspaceId: 'wm_2' }),
    ]);
    sessionsStore().setActiveSessionId('sibling');

    await deleteWorkspace('wm_1');

    expect(sessionsStore().activeSessionId).toBe('sibling');
    expect(store.storedActiveWorkspaceId).toBe('wm_2');
    expect(store.workspaces.map((workspace) => workspace.id)).toEqual(['wm_2']);
  });
});

describe('createWorkspace', () => {
  const apiMock: Record<string, unknown> = {};
  const navigation = {
    selectSession: vi.fn(async () => {}),
    openDraft: vi.fn(() => sessionsStore().setActiveSessionId(undefined)),
    leaveToDraft: vi.fn(() => sessionsStore().setActiveSessionId(undefined)),
  };
  const { createWorkspace } = createWorkspaceActions({
    t: (key) => key,
    refreshWorkspaceSkills: vi.fn(),
    navigation: createWorkspaceNavigationStub(navigation),
  });
  let pushOperationFailure: MockInstance<ReturnType<typeof warningsStore>['pushOperationFailure']>;

  beforeEach(() => {
    pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
    for (const mock of Object.values(navigation)) mock.mockClear();
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
    workspacesStore().resetCreateWorkspaceAttempt();
  });

  afterEach(() => {
    pushOperationFailure.mockRestore();
    resetClientApi();
    resetKimiClientDeps();
    workspacesStore().resetCreateWorkspaceAttempt();
  });

  it('posts root, additionalDirs and an idempotency key, then opens a draft', async () => {
    const created = makeWorkspace('wm_1', '/a', { additionalDirs: ['/b', '/c'] });
    const addWorkspace = vi.fn().mockResolvedValue(created);
    apiMock.addWorkspace = addWorkspace;
    const store = workspacesStore();

    const ws = await createWorkspace({ paths: ['/a', '/b', '/c'], name: 'Team' });

    expect(ws).toEqual(created);
    expect(addWorkspace).toHaveBeenCalledTimes(1);
    expect(addWorkspace.mock.calls[0]![0]).toEqual({
      root: '/a',
      additionalDirs: ['/b', '/c'],
      name: 'Team',
      idempotencyKey: expect.any(String),
    });
    expect(store.workspaces.map((w) => w.id)).toEqual(['wm_1']);
    expect(store.storedActiveWorkspaceId).toBe('wm_1');
    expect(navigation.openDraft).toHaveBeenCalledWith('workspace');
  });

  it('omits additionalDirs for a single path and skips the daemon for empty paths', async () => {
    const created = makeWorkspace('wm_2', '/a');
    const addWorkspace = vi.fn().mockResolvedValue(created);
    apiMock.addWorkspace = addWorkspace;

    await createWorkspace({ paths: ['/a'] });

    expect(addWorkspace.mock.calls[0]![0]).toEqual({
      root: '/a',
      idempotencyKey: expect.any(String),
    });

    addWorkspace.mockClear();
    const ws = await createWorkspace({ paths: [] });
    expect(ws).toBeUndefined();
    expect(addWorkspace).not.toHaveBeenCalled();
  });

  it('reports daemon failures and returns undefined', async () => {
    apiMock.addWorkspace = vi.fn().mockRejectedValue(new Error('boom'));

    const ws = await createWorkspace({ paths: ['/a'] });

    expect(ws).toBeUndefined();
    expect(pushOperationFailure).toHaveBeenCalledWith('createWorkspace', expect.any(Error), { message: undefined }, expect.anything());
  });

  it('reports duplicate directories with the localized path-aware message', async () => {
    const translate = vi.fn((key: string) => key);
    const { createWorkspace: createTranslated } = createWorkspaceActions({
      t: translate,
      refreshWorkspaceSkills: vi.fn(),
      navigation: createWorkspaceNavigationStub(navigation),
    });
    const error = new DaemonApiError({
      code: 40006,
      msg: 'Duplicate source folder: /b',
      requestId: 'r',
      details: [{ path: 'additional_dirs.1', directory: '/b' }],
    });
    apiMock.addWorkspace = vi.fn().mockRejectedValue(error);

    const ws = await createTranslated({ paths: ['/a', '/b', '/b/'] });

    expect(ws).toBeUndefined();
    expect(pushOperationFailure).toHaveBeenCalledWith('createWorkspace', error, { message: 'workspace.dialog.duplicateDir' }, expect.anything());
    expect(translate).toHaveBeenCalledWith('workspace.dialog.duplicateDir', { directory: '/b' });
  });
});

describe('saveWorkspace', () => {
  const apiMock: Record<string, unknown> = {};
  const refreshWorkspaceSkills = vi.fn();
  const { saveWorkspace } = createWorkspaceActions({
    t: (key) => key,
    refreshWorkspaceSkills,
    navigation: createWorkspaceNavigationStub(),
  });
  const { deleteWorkspace } = createWorkspaceLifecycle(createWorkspaceNavigationStub());
  let pushOperationFailure: MockInstance<ReturnType<typeof warningsStore>['pushOperationFailure']>;

  beforeEach(() => {
    pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
    refreshWorkspaceSkills.mockReset();
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    pushOperationFailure.mockRestore();
    resetClientApi();
    resetKimiClientDeps();
    setProductTracker(noopProductTracker);
  });

  it('patches name and additionalDirs, upserts the result and clears the override', async () => {
    memStorage.set(STORAGE_KEYS.workspaceNameOverridesById, JSON.stringify({ wm_1: 'Draft' }));
    const updated = makeWorkspace('wm_1', '/a', { name: 'Team', additionalDirs: ['/b'] });
    const updateWorkspace = vi.fn().mockResolvedValue(updated);
    apiMock.updateWorkspace = updateWorkspace;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a', { name: 'Old' })];

    const ok = await saveWorkspace({ id: 'wm_1', name: 'Team', additionalDirs: ['/b'] });

    expect(ok).toBe(true);
    expect(updateWorkspace).toHaveBeenCalledWith('wm_1', {
      name: 'Team',
      additionalDirs: ['/b'],
    });
    expect(store.workspaces[0]).toEqual(updated);
    expect(loadWorkspaceNameOverridesById()).toEqual({});
  });

  it('registers a newly added directory before promoting it to primary', async () => {
    const staged = makeWorkspace('wm_1', '/a', { name: 'Old', additionalDirs: ['/b'] });
    const promoted = makeWorkspace('wm_1', '/b', { name: 'Old', additionalDirs: ['/a'] });
    const updated = makeWorkspace('wm_1', '/b', { name: 'New', additionalDirs: ['/a'] });
    const updateWorkspace = vi.fn()
      .mockResolvedValueOnce(staged)
      .mockResolvedValueOnce(updated);
    const setWorkspacePrimary = vi.fn().mockResolvedValue(promoted);
    apiMock.updateWorkspace = updateWorkspace;
    apiMock.setWorkspacePrimary = setWorkspacePrimary;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a', { name: 'Old', additionalDirs: [] })];

    const ok = await saveWorkspace({
      id: 'wm_1',
      name: 'New',
      additionalDirs: ['/a'],
      primary: '/b',
    });

    expect(ok).toBe(true);
    expect(updateWorkspace).toHaveBeenNthCalledWith(1, 'wm_1', { additionalDirs: ['/b'] });
    expect(setWorkspacePrimary).toHaveBeenCalledWith('wm_1', '/b');
    expect(updateWorkspace).toHaveBeenNthCalledWith(2, 'wm_1', {
      name: 'New',
      additionalDirs: ['/a'],
    });
    expect(updateWorkspace.mock.invocationCallOrder[0]).toBeLessThan(setWorkspacePrimary.mock.invocationCallOrder[0]!);
    expect(setWorkspacePrimary.mock.invocationCallOrder[0]).toBeLessThan(updateWorkspace.mock.invocationCallOrder[1]!);
    expect(store.workspaces[0]).toEqual(updated);
  });

  it('does not pre-register an existing additional directory before promoting it', async () => {
    const promoted = makeWorkspace('wm_1', '/b', { name: 'Old', additionalDirs: ['/a'] });
    const updated = makeWorkspace('wm_1', '/b', { name: 'New', additionalDirs: ['/a'] });
    const updateWorkspace = vi.fn().mockResolvedValue(updated);
    const setWorkspacePrimary = vi.fn().mockResolvedValue(promoted);
    apiMock.updateWorkspace = updateWorkspace;
    apiMock.setWorkspacePrimary = setWorkspacePrimary;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a', { name: 'Old', additionalDirs: ['/b'] })];

    const ok = await saveWorkspace({
      id: 'wm_1',
      name: 'New',
      additionalDirs: ['/a'],
      primary: '/b',
    });

    expect(ok).toBe(true);
    expect(updateWorkspace).toHaveBeenCalledOnce();
    expect(updateWorkspace).toHaveBeenCalledWith('wm_1', {
      name: 'New',
      additionalDirs: ['/a'],
    });
    expect(setWorkspacePrimary).toHaveBeenCalledWith('wm_1', '/b');
    expect(setWorkspacePrimary.mock.invocationCallOrder[0]).toBeLessThan(updateWorkspace.mock.invocationCallOrder[0]!);
  });

  it('promotes a picked directory that is registered under the other separator form without adding it again', async () => {
    const promoted = makeWorkspace('wm_1', 'C:/repo/b', { name: 'Old', additionalDirs: ['C:/repo/a'] });
    const updated = makeWorkspace('wm_1', 'C:/repo/b', { name: 'New', additionalDirs: ['C:/repo/a'] });
    const updateWorkspace = vi.fn().mockResolvedValue(updated);
    const setWorkspacePrimary = vi.fn().mockResolvedValue(promoted);
    apiMock.updateWorkspace = updateWorkspace;
    apiMock.setWorkspacePrimary = setWorkspacePrimary;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', 'C:/repo/a', { name: 'Old', additionalDirs: ['C:/repo/b'] })];

    const ok = await saveWorkspace({
      id: 'wm_1',
      name: 'New',
      additionalDirs: ['C:/repo/a'],
      primary: 'C:\\repo\\b',
    });

    expect(ok).toBe(true);
    expect(updateWorkspace).toHaveBeenCalledOnce();
    expect(updateWorkspace).toHaveBeenCalledWith('wm_1', { name: 'New', additionalDirs: ['C:/repo/a'] });
    expect(setWorkspacePrimary).toHaveBeenCalledWith('wm_1', 'C:\\repo\\b');
  });

  it('keeps the primary when the picked primary is the current root under the other separator form', async () => {
    const updated = makeWorkspace('wm_1', 'C:/repo/a', { name: 'New', additionalDirs: [] });
    const updateWorkspace = vi.fn().mockResolvedValue(updated);
    const setWorkspacePrimary = vi.fn();
    apiMock.updateWorkspace = updateWorkspace;
    apiMock.setWorkspacePrimary = setWorkspacePrimary;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', 'C:/repo/a', { name: 'Old', additionalDirs: [] })];

    const ok = await saveWorkspace({ id: 'wm_1', name: 'New', primary: 'C:\\repo\\a' });

    expect(ok).toBe(true);
    expect(setWorkspacePrimary).not.toHaveBeenCalled();
    expect(updateWorkspace).toHaveBeenCalledExactlyOnceWith('wm_1', { name: 'New' });
  });

  it('falls back to an id-keyed local override on 40410 rename-only', async () => {
    const updateWorkspace = vi.fn().mockRejectedValue(
      new DaemonApiError({ code: 40410, msg: 'workspace not found', requestId: 'r' }),
    );
    apiMock.updateWorkspace = updateWorkspace;
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a', { name: 'Old' })];

    const ok = await saveWorkspace({ id: 'wm_1', name: 'New' });

    expect(ok).toBe(true);
    expect(updateWorkspace).toHaveBeenCalledWith('wm_1', { name: 'New' });
    expect(store.workspaces[0]!.name).toBe('New');
    expect(loadWorkspaceNameOverridesById()).toEqual({ wm_1: 'New' });
  });

  it('reports 40410 instead of falling back when additionalDirs are included', async () => {
    apiMock.updateWorkspace = vi.fn().mockRejectedValue(
      new DaemonApiError({ code: 40410, msg: 'workspace not found', requestId: 'r' }),
    );
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a', { name: 'Old' })];

    const ok = await saveWorkspace({ id: 'wm_1', name: 'New', additionalDirs: ['/b'] });

    expect(ok).toBe(false);
    expect(pushOperationFailure).toHaveBeenCalledWith('saveWorkspace', expect.any(DaemonApiError), { message: undefined }, expect.anything());
    expect(loadWorkspaceNameOverridesById()).toEqual({});
    expect(store.workspaces[0]!.name).toBe('Old');
  });

  it('reports duplicate directories with the localized path-aware message', async () => {
    const translate = vi.fn((key: string) => key);
    const { saveWorkspace: saveTranslated } = createWorkspaceActions({
      t: translate,
      refreshWorkspaceSkills,
      navigation: createWorkspaceNavigationStub(),
    });
    const error = new DaemonApiError({
      code: 40006,
      msg: 'Duplicate source folder: /b',
      requestId: 'r',
      details: [{ path: 'additional_dirs.0', directory: '/b' }],
    });
    apiMock.updateWorkspace = vi.fn().mockRejectedValue(error);
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a')];

    const ok = await saveTranslated({ id: 'wm_1', additionalDirs: ['/b', '/b/'] });

    expect(ok).toBe(false);
    expect(pushOperationFailure).toHaveBeenCalledWith('saveWorkspace', error, { message: 'workspace.dialog.duplicateDir' }, expect.anything());
    expect(translate).toHaveBeenCalledWith('workspace.dialog.duplicateDir', { directory: '/b' });
  });

  it('tracks project-config and manually added directories with distinct sources', async () => {
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    const updated = makeWorkspace('wm_1', '/a', { additionalDirs: ['/b', '/c', '/d'] });
    apiMock.updateWorkspace = vi.fn().mockResolvedValue(updated);
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_1', '/a')];

    expect(await saveWorkspace({
      id: 'wm_1',
      additionalDirs: ['/b', '/c', '/d'],
      projectConfigDirs: ['/b', '/c'],
    })).toBe(true);

    expect(trackMock.mock.calls).toEqual([
      ['workspace_dir_added', { source: 'project-config' }],
      ['workspace_dir_added', { source: 'project-config' }],
      ['workspace_dir_added', { source: 'registry' }],
    ]);
  });

  it('searches one root on the picked host and resolves relative directory results', async () => {
    const { searchFs } = useDeviceFs();
    const controller = new AbortController();
    const hostApi = { suggestFilesAtRoots: vi.fn() };
    apiMock.deviceApi = vi.fn(() => hostApi);
    hostApi.suggestFilesAtRoots.mockResolvedValue({
      items: [
        { path: 'apps/frontend', name: 'frontend', kind: 'directory' },
        { path: 'apps/frontend/index.ts', name: 'index.ts', kind: 'file' },
        { path: '/srv/backend', name: 'backend', kind: 'directory' },
      ],
      truncated: false,
    });

    await expect(searchFs('/srv/project', 'front', controller.signal, 'devbox')).resolves.toEqual([
      { path: '/srv/project/apps/frontend', label: 'apps/frontend' },
      { path: '/srv/backend', label: '/srv/backend' },
    ]);
    expect(apiMock.deviceApi).toHaveBeenCalledExactlyOnceWith('devbox');
    expect(hostApi.suggestFilesAtRoots).toHaveBeenCalledExactlyOnceWith(['/srv/project'], {
      query: 'front',
      limit: 150,
      showHidden: true,
    }, { signal: controller.signal });
    delete apiMock.deviceApi;
  });

  it('resolves Windows search results with the root separator', async () => {
    const { searchFs } = useDeviceFs();
    apiMock.suggestFilesAtRoots = vi.fn().mockResolvedValue({
      items: [
        { path: 'apps/frontend', name: 'frontend', kind: 'directory' },
        { path: 'C:\\srv\\backend', name: 'backend', kind: 'directory' },
      ],
      truncated: false,
    });

    await expect(searchFs('C:\\srv\\project', 'front', new AbortController().signal)).resolves.toEqual([
      { path: 'C:\\srv\\project\\apps\\frontend', label: 'apps/frontend' },
      { path: 'C:\\srv\\backend', label: 'C:\\srv\\backend' },
    ]);
  });

  it('surfaces remote browseFs errors while keeping local browseFs fallbacks quiet', async () => {
    const { browseFs } = useDeviceFs();
    const localApi = { browseFs: vi.fn().mockRejectedValue(new Error('local boom')) };
    const remoteApi = { browseFs: vi.fn().mockRejectedValue(new Error('ssh handshake failed')) };
    apiMock.deviceApi = vi.fn((hostId?: string) => (hostId === undefined ? localApi : remoteApi));

    await expect(browseFs('/Users/x')).resolves.toEqual({ path: '', parent: null, entries: [] });
    await expect(browseFs(undefined, undefined, 'devbox')).rejects.toThrow('ssh handshake failed');
    delete apiMock.deviceApi;
  });

  it.each([
    { kind: 'implicit' as const, expected: 'wd' },
    { kind: 'managed' as const, expected: 'wm' },
  ])('uses the registry $kind kind for removal telemetry', async ({ kind, expected }) => {
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    apiMock.deleteWorkspace = vi.fn().mockResolvedValue({ deleted: true });
    const store = workspacesStore();
    store.workspaces = [makeWorkspace('wm_review', '/a', { kind })];

    await deleteWorkspace('wm_review');

    expect(trackMock).toHaveBeenCalledWith('workspace_removed', {
      workspace_count: 0,
      kind: expected,
    });
  });

  it('forwards mkdirFs to the daemon API and surfaces rejections', async () => {
    initClientApi(createFakeKimiWebApi(apiMock as never));
    setKimiClientDeps({ t: (key) => key });
    apiMock.mkdirFs = vi.fn().mockResolvedValueOnce({ path: '/Users/x/fresh' });
    const { mkdirFs } = useDeviceFs();

    await expect(mkdirFs('/Users/x/fresh')).resolves.toEqual({ path: '/Users/x/fresh' });
    expect(apiMock.mkdirFs).toHaveBeenCalledWith('/Users/x/fresh');

    const conflict = Object.assign(new Error('exists'), { name: 'DaemonApiError', code: 40919 });
    apiMock.mkdirFs = vi.fn().mockRejectedValueOnce(conflict);
    await expect(mkdirFs('/Users/x/fresh')).rejects.toBe(conflict);
  });

  it('routes home and project config requests to the target SSH host', async () => {
    const remoteApi = {
      getFsHome: vi.fn().mockResolvedValue({ home: '/home/ubuntu', recentRoots: ['/home/ubuntu/app'] }),
      getWorkspaceProjectConfigDirs: vi.fn().mockResolvedValue(['/home/ubuntu/shared']),
    };
    apiMock.deviceApi = vi.fn(() => remoteApi);
    const { getFsHome, fetchWorkspaceProjectConfigDirs } = useDeviceFs();

    await expect(getFsHome('devbox')).resolves.toEqual({ home: '/home/ubuntu', recentRoots: ['/home/ubuntu/app'] });
    await expect(fetchWorkspaceProjectConfigDirs('/home/ubuntu/app', 'devbox')).resolves.toEqual(['/home/ubuntu/shared']);
    expect(remoteApi.getWorkspaceProjectConfigDirs).toHaveBeenCalledExactlyOnceWith('/home/ubuntu/app');
    expect(apiMock.deviceApi).toHaveBeenCalledWith('devbox');
    delete apiMock.deviceApi;
  });

  it('uses offline removal copy for a missing host without exposing its id', () => {
    hostsStore().loaded = true;
    hostsStore().byId = {};
    workspacesStore().workspaces = [makeWorkspace('wm_gone', '/srv/app', { name: 'trainer', hostId: 'host-a1b2c3d4' })];
    const tr = (key: string, params?: Record<string, unknown>) => key === 'workspace.deletedHost' ? 'Removed host' : `${key}:${String(params?.device)}`;
    const { removeWorkspaceMessage } = useWorkspaceViews();
    expect(removeWorkspaceMessage('wm_gone', tr)).toBe('workspace.removeWorkspaceConfirmHostOffline:Removed host');
    hostsStore().loaded = false;
  });
});
