import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const memStorage = new Map<string, string>();
const setItemSpy = vi.fn((key: string, value: string) => void memStorage.set(key, value));
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: setItemSpy,
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
});

import type { AppSession, AppWorkspace, KimiEventConnection, KimiEventHandlers } from '../../../src/renderer/core/api';
import {
  loadPinnedOrder,
  loadPinnedSessions,
  loadPinnedWorkspaces,
  STORAGE_KEYS,
} from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { usePinnedOrdering } from '../../../src/renderer/client/composables/usePinnedOrdering';
import { pinnedOrderStore } from '../../../src/renderer/client/stores/pinnedOrder';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

function makeSession(id: string): AppSession {
  return {
    id,
    title: `Session ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    cwd: `/repo/${id}`,
    workspaceId: `ws-${id}`,
  } as AppSession;
}

function makeWorkspace(id: string): AppWorkspace {
  return { id, root: `/repo/${id}`, name: id, sessionCount: 1 } as AppWorkspace;
}

function storedArray(key: string): string[] {
  return JSON.parse(memStorage.get(key) ?? '[]') as string[];
}

beforeEach(() => {
  memStorage.clear();
  setItemSpy.mockClear();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionsStore().setPinnedSessionIds([]);
  const ws = workspacesStore();
  ws.workspaces = [];
  ws.storedActiveWorkspaceId = null;
  ws.setPinnedWorkspaceIds([]);
  pinnedOrderStore().commitOrder([]);
  setItemSpy.mockClear();
});

describe('usePinnedOrdering — sessions', () => {
  it('pins to the end of the section and persists both the ids and the order', () => {
    const { pinSession } = usePinnedOrdering();
    pinSession('a');
    pinSession('b');
    expect(sessionsStore().pinnedSessionIds).toEqual(['a', 'b']);
    expect(loadPinnedSessions()).toEqual(['a', 'b']);
    expect(pinnedOrderStore().pinnedOrder).toEqual(['session:a', 'session:b']);
    expect(loadPinnedOrder()).toEqual(['session:a', 'session:b']);
  });

  it('pinning twice without a target is a no-op and does not rewrite storage', () => {
    const { pinSession } = usePinnedOrdering();
    pinSession('a');
    setItemSpy.mockClear();
    pinSession('a');
    expect(sessionsStore().pinnedSessionIds).toEqual(['a']);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('unpins singly, in batch, and via toggle across both stores', () => {
    const { pinSession, unpinSession, unpinSessions, togglePinSession } = usePinnedOrdering();
    pinSession('a');
    pinSession('b');
    pinSession('c');
    unpinSession('b');
    expect(sessionsStore().pinnedSessionIds).toEqual(['a', 'c']);
    expect(pinnedOrderStore().pinnedOrder).toEqual(['session:a', 'session:c']);
    unpinSessions(['a', 'missing']);
    expect(sessionsStore().pinnedSessionIds).toEqual(['c']);
    expect(loadPinnedOrder()).toEqual(['session:c']);
    togglePinSession('c');
    expect(sessionsStore().pinnedSessionIds).toEqual([]);
    expect(pinnedOrderStore().pinnedOrder).toEqual([]);
    togglePinSession('a');
    expect(sessionsStore().pinnedSessionIds).toEqual(['a']);
    expect(loadPinnedSessions()).toEqual(['a']);
    expect(loadPinnedOrder()).toEqual(['session:a']);
  });
});

describe('usePinnedOrdering — workspaces', () => {
  it('pins, toggles and persists workspace ids without duplicates', () => {
    const { pinWorkspace, togglePinWorkspace } = usePinnedOrdering();
    pinWorkspace('a');
    setItemSpy.mockClear();
    pinWorkspace('a');
    expect(setItemSpy).not.toHaveBeenCalled();
    pinWorkspace('b');
    expect(workspacesStore().pinnedWorkspaceIds).toEqual(['a', 'b']);
    expect(loadPinnedWorkspaces()).toEqual(['a', 'b']);
    expect(loadPinnedOrder()).toEqual(['ws:a', 'ws:b']);

    togglePinWorkspace('a');
    expect(workspacesStore().pinnedWorkspaceIds).toEqual(['b']);
    expect(loadPinnedWorkspaces()).toEqual(['b']);
    expect(loadPinnedOrder()).toEqual(['ws:b']);

    togglePinWorkspace('a');
    expect(workspacesStore().pinnedWorkspaceIds).toEqual(['b', 'a']);
    expect(loadPinnedWorkspaces()).toEqual(['b', 'a']);
    expect(loadPinnedOrder()).toEqual(['ws:b', 'ws:a']);
  });
});

describe('usePinnedOrdering — mixed ordering and reconciliation', () => {
  it('supports targeted drop-pinning and cross-kind manual reordering with synced sublists', () => {
    const { pinSession, pinWorkspace, reorderPinned } = usePinnedOrdering();
    pinSession('s1');
    pinWorkspace('w1');
    pinSession('s2', { key: 'session:s1', position: 'before' });
    expect(pinnedOrderStore().pinnedOrder).toEqual(['session:s2', 'session:s1', 'ws:w1']);
    expect(sessionsStore().pinnedSessionIds).toEqual(['s2', 's1']);

    pinWorkspace('w2', { key: 'ws:w1', position: 'after' });
    expect(pinnedOrderStore().pinnedOrder).toEqual(['session:s2', 'session:s1', 'ws:w1', 'ws:w2']);

    reorderPinned('ws:w2', 'session:s2', 'before');
    expect(pinnedOrderStore().pinnedOrder).toEqual(['ws:w2', 'session:s2', 'session:s1', 'ws:w1']);
    expect(loadPinnedOrder()).toEqual(['ws:w2', 'session:s2', 'session:s1', 'ws:w1']);
    expect(sessionsStore().pinnedSessionIds).toEqual(['s2', 's1']);
    expect(loadPinnedSessions()).toEqual(['s2', 's1']);
    expect(workspacesStore().pinnedWorkspaceIds).toEqual(['w2', 'w1']);
    expect(loadPinnedWorkspaces()).toEqual(['w2', 'w1']);

    setItemSpy.mockClear();
    reorderPinned('ws:w2', 'session:s2', 'before');
    reorderPinned('ws:missing', 'session:s2', 'before');
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('reconciles legacy sublists missing from pinnedOrder and drops stale keys on the next write', () => {
    sessionsStore().pinnedSessionIds = ['s1'];
    workspacesStore().pinnedWorkspaceIds = ['w1'];
    pinnedOrderStore().pinnedOrder = ['session:gone', 'ws:w1'];

    const { pinSession } = usePinnedOrdering();
    pinSession('s2');

    expect(pinnedOrderStore().pinnedOrder).toEqual(['ws:w1', 'session:s1', 'session:s2']);
    expect(storedArray(STORAGE_KEYS.pinnedOrder)).toEqual(['ws:w1', 'session:s1', 'session:s2']);
  });

  it('syncs sublists even when the reconciled order already matches pinnedOrder', () => {
    pinnedOrderStore().pinnedOrder = ['session:s1', 'session:s2'];
    sessionsStore().pinnedSessionIds = ['s2', 's1'];

    const { pinSession } = usePinnedOrdering();
    pinSession('s1', { key: 'session:s2', position: 'before' });

    expect(pinnedOrderStore().pinnedOrder).toEqual(['session:s1', 'session:s2']);
    expect(sessionsStore().pinnedSessionIds).toEqual(['s1', 's2']);
    expect(loadPinnedSessions()).toEqual(['s1', 's2']);
  });
});

describe('usePinnedOrdering — facade lifecycle integration', () => {
  const clientApiMock: Record<string, unknown> = {};
  const originalWebSocket = globalThis.WebSocket;
  let handlers: KimiEventHandlers | undefined;
  let connection: KimiEventConnection;

  beforeEach(() => {
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    handlers = undefined;
    connection = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: false, open: false, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    Object.assign(clientApiMock, {
      connectEvents: vi.fn((nextHandlers: KimiEventHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
      archiveSession: vi.fn(async () => ({ archived: true })),
      listSessions: vi.fn(async () => ({ items: [], hasMore: false, nextPageToken: null, total: 0 })),
      listSessionGroups: vi.fn(async () => ({ groups: [], hasMore: false, nextPageToken: null, total: 0 })),
      deleteWorkspace: vi.fn(async () => undefined),
      inspectWorktrees: vi.fn(async () => ({ items: [], errors: {} })),
      listWorktrees: vi.fn(async () => ({ items: [] })),
      getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
    });
    initClientApi(createFakeKimiWebApi(clientApiMock as never));
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    connection.close();
    resetClientApi();
    resetKimiClientDeps();
    vi.stubGlobal('WebSocket', originalWebSocket);
  });

  async function freshFacade() {
    vi.stubGlobal('WebSocket', class { close(): void {} });
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    const { setKimiClientDeps: setFreshKimiClientDeps } = await import('../../../src/renderer/client/client/deps');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    setFreshKimiClientDeps({ t: (key) => key });
    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { loadPinnedOrder: loadFreshPinnedOrder, loadPinnedWorkspaces: loadFreshPinnedWorkspaces } = await import('../../../src/renderer/core/lib');
    const { usePinnedOrdering: useFreshPinnedOrdering } = await import('../../../src/renderer/client/composables/usePinnedOrdering');
    const { sessionsStore: freshSessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const { workspacesStore: freshWorkspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
    const { pinnedOrderStore: freshPinnedOrderStore } = await import('../../../src/renderer/client/stores/pinnedOrder');
    const { useWorkspaceLifecycle } = await import('../../../src/renderer/client/composables/useWorkspaceLifecycle');
    const { useKimiConnection } = await import('../../../src/renderer/client/composables/useKimiConnection');
    const { sessionListStore } = await import('../../../src/renderer/client/stores/sessionList');
    const { deleteWorkspace } = useWorkspaceLifecycle();
    const { connectEventsIfNeeded } = useKimiConnection();
    const { archiveSession } = sessionListStore();
    const { pinSession, pinWorkspace } = useFreshPinnedOrdering();
    freshSessionsStore().setPinnedSessionIds([]);
    freshWorkspacesStore().setPinnedWorkspaceIds([]);
    freshPinnedOrderStore().commitOrder([]);
    return {
      archiveSession,
      connectEventsIfNeeded,
      deleteWorkspace,
      loadPinnedOrder: loadFreshPinnedOrder,
      loadPinnedWorkspaces: loadFreshPinnedWorkspaces,
      pinSession,
      pinWorkspace,
      sessions: freshSessionsStore(),
      workspaces: freshWorkspacesStore(),
      order: freshPinnedOrderStore(),
    };
  }

  it('unpins an archived session through forgetSession', async () => {
    const { archiveSession, pinSession, sessions, order, loadPinnedOrder: loadFreshOrder } = await freshFacade();
    sessions.setSessions([makeSession('s1'), makeSession('s2')]);
    pinSession('s1');
    pinSession('s2');

    await archiveSession('s1');

    expect(sessions.pinnedSessionIds).toEqual(['s2']);
    expect(order.pinnedOrder).toEqual(['session:s2']);
    expect(loadFreshOrder()).toEqual(['session:s2']);
  });

  it('unpins a workspace before the delete request settles', async () => {
    let resolveDelete!: () => void;
    (clientApiMock.deleteWorkspace as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    const { deleteWorkspace, pinWorkspace, workspaces, order, loadPinnedOrder: loadFreshOrder, loadPinnedWorkspaces: loadFreshWorkspaces } = await freshFacade();
    workspaces.workspaces = [makeWorkspace('w1'), makeWorkspace('w2')];
    pinWorkspace('w1');
    pinWorkspace('w2');

    const pending = deleteWorkspace('w1');
    expect(workspaces.pinnedWorkspaceIds).toEqual(['w2']);
    expect(order.pinnedOrder).toEqual(['ws:w2']);
    expect(loadFreshWorkspaces()).toEqual(['w2']);
    expect(loadFreshOrder()).toEqual(['ws:w2']);

    resolveDelete();
    await pending;
    expect(workspaces.pinnedWorkspaceIds).toEqual(['w2']);
    expect(order.pinnedOrder).toEqual(['ws:w2']);
  });

  it('unpins a workspace again after delete settles if it was re-pinned while in flight', async () => {
    let resolveDelete!: () => void;
    (clientApiMock.deleteWorkspace as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    const { deleteWorkspace, pinWorkspace, workspaces, order, loadPinnedOrder: loadFreshOrder, loadPinnedWorkspaces: loadFreshWorkspaces } = await freshFacade();
    workspaces.workspaces = [makeWorkspace('w1'), makeWorkspace('w2')];
    pinWorkspace('w1');
    pinWorkspace('w2');

    const pending = deleteWorkspace('w1');
    pinWorkspace('w1');
    expect(order.pinnedOrder).toEqual(['ws:w2', 'ws:w1']);

    resolveDelete();
    await pending;
    expect(workspaces.pinnedWorkspaceIds).toEqual(['w2']);
    expect(order.pinnedOrder).toEqual(['ws:w2']);
    expect(loadFreshWorkspaces()).toEqual(['w2']);
    expect(loadFreshOrder()).toEqual(['ws:w2']);
  });

  it('unpins a workspace when a remote workspaceDeleted event arrives', async () => {
    const { connectEventsIfNeeded, pinWorkspace, workspaces, order, loadPinnedOrder: loadFreshOrder, loadPinnedWorkspaces: loadFreshWorkspaces } = await freshFacade();
    workspaces.workspaces = [makeWorkspace('w1'), makeWorkspace('w2')];
    pinWorkspace('w1');
    pinWorkspace('w2');
    connectEventsIfNeeded();
    expect(handlers).toBeDefined();

    handlers!.onEvent({ type: 'workspaceDeleted', workspaceId: 'w1', root: '/repo/w1' }, {});

    expect(workspaces.pinnedWorkspaceIds).toEqual(['w2']);
    expect(order.pinnedOrder).toEqual(['ws:w2']);
    expect(loadFreshWorkspaces()).toEqual(['w2']);
    expect(loadFreshOrder()).toEqual(['ws:w2']);
  });
});
