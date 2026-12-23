import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetKimiClientDeps,
  setKimiClientDeps, initClientApi, resetClientApi,
} from '../../src/renderer/client/client';
import { createFakeKimiWebApi, createWorkspaceRig } from '../../src/renderer/client/testing';
import type { AppSession, SessionsPage } from '../../src/renderer/core/api';
import { sessionListStore, sessionsStore, setSessionListHooks } from '../../src/renderer/client/stores';


beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  sessionListStore().resetSessionList();
});
afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

function doneRow(id: string, opts: { empty?: boolean; ws?: string } = {}): AppSession {
  const ws = opts.ws ?? 'ws1';
  return {
    id,
    workspaceId: ws,
    cwd: `/repo/${ws}`,
    title: `title-${id}`,
    lastPrompt: opts.empty === true ? undefined : `prompt-${id}`,
    createdAt: new Date(1).toISOString(),
    updatedAt: new Date(2000).toISOString(),
    busy: false,
    archived: true,
    archivedAt: new Date(3000).toISOString(),
    model: '',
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

function page(items: AppSession[], hasMore: boolean, nextToken: string | null): SessionsPage {
  return { items, hasMore, nextPageToken: hasMore ? nextToken : null, total: items.length };
}

function pooledSession(id: string) {
  return {
    id,
    workspaceId: 'ws1',
    cwd: '/repo/ws1',
    updatedAt: new Date(1_700_000_000_000).toISOString(),
    archived: false,
  };
}

interface SetupOptions {
  pages?: SessionsPage[];
  pooled?: ReturnType<typeof pooledSession>[];
}

function createState({ pages = [], pooled = [] }: SetupOptions = {}) {
  const listSessions = vi.fn();
  for (const p of pages) listSessions.mockResolvedValueOnce(p);
  listSessions.mockResolvedValue(page([], false, null));
  const archiveSessionMock = vi.fn().mockResolvedValue({ archived: true });
  const restoreSessionMock = vi.fn().mockImplementation((id: string) =>
    Promise.resolve({ ...pooledSession(id), title: `title-${id}` }),
  );
  initClientApi(createFakeKimiWebApi({
    listSessions,
    archiveSession: archiveSessionMock,
    restoreSession: restoreSessionMock,
    connectEvents: vi.fn(() => ({
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: false, open: false, stale: false }),
      close: vi.fn(),
    })),
  } as never));

  sessionsStore().setSessions([...pooled] as never);
  sessionsStore().setActiveSessionId(undefined);
  const deps = {
    upsertSessionSorted: (s: AppSession) => {
      sessionsStore().setSessions([s, ...sessionsStore().sessions.filter((x) => x.id !== s.id)]);
    },
    forgetSession: (id: string) => {
      sessionsStore().setSessions(sessionsStore().sessions.filter((s) => s.id !== id));
    },
    setActiveSessionId: (id: string | undefined) => {
      sessionsStore().setActiveSessionId(id);
    },
    workspaceIdForSession: (s: { workspaceId?: string; cwd: string }) => s.workspaceId ?? s.cwd,
    sideChat: { clearSideChatForSession: vi.fn() },
    pushOperationFailure: vi.fn(),
  };
  setSessionListHooks({
    pushOperationFailure: vi.fn(),
    onSessionsArchivedLocally: async (ids) => {
      for (const id of ids) sessionsStore().removeSession(id);
      const activeSessionId = sessionsStore().activeSessionId;
      if (activeSessionId !== undefined && ids.includes(activeSessionId)) {
        const next = sessionsStore().sessions[0];
        sessionsStore().setActiveSessionId(next?.id);
      }
    },
  });
  return {
    listSessions,
    archiveSessionMock,
    restoreSessionMock,
    ws: createWorkspaceRig(deps as never),
  };
}

describe('done sessions (status view 已完成 tab)', () => {
  beforeEach(() => {
  });

  it('ensureDoneSessions seeds the first page with the archived filter', async () => {
    const { listSessions, ws } = createState({
      pages: [page([doneRow('d1'), doneRow('d2'), doneRow('e1', { empty: true })], true, 'tok1')],
    });

    await ws.ensureDoneSessions();

    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(listSessions).toHaveBeenCalledWith({
      pageSize: 50,
      include: 'git',
      archived: true,
    }, { background: true, signal: expect.any(AbortSignal) });
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['d1', 'd2']);
    expect(sessionListStore().doneSessions[0]).toMatchObject({ archived: true });
    expect(sessionListStore().doneSessionsNextPageToken).toBe('tok1');
    expect(sessionListStore().doneSessionsSeeded).toBe(true);

    await ws.ensureDoneSessions();
    expect(listSessions).toHaveBeenCalledTimes(1);
  });

  it('loadMoreDoneSessions appends the next page, de-duped, cursor forwarded', async () => {
    const { listSessions, ws } = createState({
      pages: [
        page([doneRow('d1')], true, 'tok1'),
        page([doneRow('d1'), doneRow('d2')], false, null),
      ],
    });

    await ws.ensureDoneSessions();
    await ws.loadMoreDoneSessions();

    expect(listSessions).toHaveBeenCalledTimes(2);
    expect(listSessions).toHaveBeenLastCalledWith({
      pageSize: 50,
      pageToken: 'tok1',
      include: 'git',
      archived: true,
    }, { background: true, signal: expect.any(AbortSignal) });
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['d1', 'd2']);
    expect(sessionListStore().doneSessionsHasMore).toBe(false);
  });

  it('loadMoreDoneSessions keeps paging past all-filtered pages until visible rows land', async () => {
    const { listSessions, ws } = createState({
      pages: [
        page([doneRow('d1')], true, 'tok1'),
        page([doneRow('e1', { empty: true })], true, 'tok2'),
        page([doneRow('d2')], false, null),
      ],
    });

    await ws.ensureDoneSessions();
    await ws.loadMoreDoneSessions();

    expect(listSessions).toHaveBeenCalledTimes(3);
    expect(listSessions).toHaveBeenLastCalledWith({
      pageSize: 50,
      pageToken: 'tok2',
      include: 'git',
      archived: true,
    }, { background: true, signal: expect.any(AbortSignal) });
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['d1', 'd2']);
    expect(sessionListStore().doneSessionsHasMore).toBe(false);
  });

  it('archiveSession moves the session into the done list (front) and out of the pool', async () => {
    const { ws } = createState({ pooled: [pooledSession('s1'), pooledSession('s2')] });

    await ws.archiveSession('s1');

    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['s2']);
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['s1']);
    expect(sessionListStore().doneSessions[0]).toMatchObject({ archived: true });
    expect(typeof (sessionListStore().doneSessions[0] as { archivedAt?: unknown }).archivedAt).toBe('string');
  });

  it('restoreSession removes the session from the done list', async () => {
    const { ws } = createState({ pooled: [pooledSession('s1')] });
    await ws.archiveSession('s1');
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['s1']);

    const ok = await ws.restoreSession('s1');

    expect(ok).toBe(true);
    expect(sessionListStore().doneSessions).toEqual([]);
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['s1']);
  });

  it('applySessionsArchivedLocally archives ids: pool removal + done-list insert (front)', async () => {
    const { ws } = createState({
      pooled: [pooledSession('s1'), pooledSession('s2'), pooledSession('s3')],
    });

    await ws.applySessionsArchivedLocally(['s1', 's3'], true);

    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['s2']);
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['s1', 's3']);
    expect(sessionListStore().doneSessions[0]).toMatchObject({ archived: true });
    expect(typeof (sessionListStore().doneSessions[0] as { archivedAt?: unknown }).archivedAt).toBe('string');
  });

  it('applySessionsArchivedLocally clears the active session when it gets archived', async () => {
    const { ws } = createState({ pooled: [pooledSession('s1')] });
    sessionsStore().setActiveSessionId('s1');

    await ws.applySessionsArchivedLocally(['s1'], true);

    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(sessionsStore().sessions).toEqual([]);
  });

  it('applySessionsArchivedLocally restores ids from done-list copies back into the pool', async () => {
    const { ws } = createState({ pooled: [pooledSession('s1'), pooledSession('s2')] });
    await ws.archiveSession('s1');
    expect(sessionListStore().doneSessions.map((s) => s.id)).toEqual(['s1']);

    await ws.applySessionsArchivedLocally(['s1'], false);

    expect(sessionListStore().doneSessions).toEqual([]);
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(sessionsStore().sessions[1]).toMatchObject({ archived: false });
  });
});
