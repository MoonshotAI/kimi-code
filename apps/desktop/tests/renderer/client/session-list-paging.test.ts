import type { AppSession } from '../../../src/renderer/core/api';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { sessionListStore, setSessionListHooks } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const WS = 'ws1';
let updatedAt: Map<string, number>;
let towerChats: Set<string>;

beforeEach(async () => {
  towerChats = new Set();
  updatedAt = new Map(Array.from({ length: 20 }, (_, i) => [`s${i + 1}`, 1_700_000_000_000 - i * 1000]));
  setKimiClientDeps({ t: (key) => key });
  setSessionListHooks({
    pushOperationFailure: vi.fn(),
    onSessionsArchivedLocally: async (ids) => {
      for (const id of ids) sessionsStore().removeSession(id);
    },
  });
  initClientApi(createFakeKimiWebApi({
    archiveSession: async (id: string) => {
      updatedAt.delete(id);
      return { archived: true };
    },
    listSessionGroups: async () => ({
      groups: [{ workspaceId: WS, sessions: newestFirst().slice(0, 5), total: updatedAt.size }],
      hasMore: false,
      nextPageToken: null,
      total: 1,
    }),
    listSessions: async ({ pageSize, beforeId }: { pageSize: number; beforeId?: string }) => {
      const all = newestFirst();
      const start = beforeId === undefined ? 0 : all.findIndex((s) => s.id === beforeId) + 1;
      return { items: all.slice(start, start + pageSize), hasMore: start + pageSize < all.length };
    },
  } as never));
  sessionListStore().resetSessionList();
  workspacesStore().workspaces = [{ id: WS, root: '/repo', name: 'repo', sessionCount: 20 }];
  const initial = await sessionListStore().loadInitialSessionsByWorkspace(sessionListStore().fireFirstSessionGroupPage());
  sessionsStore().setSessions(initial!.sessions);
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
  setSessionListHooks(undefined);
  sessionListStore().resetSessionList();
  sessionsStore().setSessions([]);
  workspacesStore().workspaces = [];
  workspacesStore().resetSessionGroupPagination();
});

function newestFirst(): AppSession[] {
  return [...updatedAt]
    .toSorted(([, a], [, b]) => b - a)
    .map(([id, ms]) => ({ id, workspaceId: WS, cwd: '/repo', lastPrompt: 'hi', updatedAt: new Date(ms).toISOString(), ...(towerChats.has(id) ? { projectId: 'atlas-reader' } : {}) }) as AppSession);
}

function continueSession(id: string, seenHere = true): void {
  const latest = Math.max(...updatedAt.values()) + 1000;
  updatedAt.set(id, latest);
  if (seenHere) sessionsStore().updateSession(id, (s) => ({ ...s, updatedAt: new Date(latest).toISOString() }));
}

const showMore = () => sessionListStore().loadMoreSessions(WS);
const listed = () => sessionsStore().sessions.map((s) => s.id).toSorted((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
const upTo = (count: number) => Array.from({ length: count }, (_, i) => `s${i + 1}`);

it.each([
  ['here', true],
  ['in another window', false],
])('shows the next sessions after the last listed one is continued %s', async (_where, seenHere) => {
  continueSession('s5', seenHere);
  await showMore();
  expect(listed()).toEqual(upTo(10));
  continueSession('s10', seenHere);
  await showMore();
  expect(listed()).toEqual(upTo(15));
  await showMore();
  expect(listed()).toEqual(upTo(20));
  expect(workspacesStore().sessionsHasMoreByWorkspace[WS]).toBe(false);
});

it.each([
  ['last', ['s1', 's4', 's2', 's3', 's5']],
  ['first', ['s5', 's1', 's4', 's2', 's3']],
])('shows the next sessions after every listed one is continued, the last listed one %s', async (_when, order) => {
  for (const id of order) continueSession(id);
  await showMore();
  expect(listed()).toEqual(upTo(10));
});

it('shows a session started elsewhere before every listed one was continued', async () => {
  updatedAt.set('s21', Math.max(...updatedAt.values()) + 1000);
  for (const id of ['s5', 's1', 's4', 's2', 's3']) continueSession(id);
  await showMore();
  expect(listed()).toEqual([...upTo(9), 's21']);
  await showMore();
  expect(listed()).toEqual([...upTo(14), 's21']);
});

it('fills the gap with the next session after the last listed one is continued and archived', async () => {
  await showMore();
  continueSession('s10');
  await sessionListStore().archiveSession('s10');
  await vi.waitFor(() => expect(listed()).toEqual(upTo(15).filter((id) => id !== 's10')));
});

it('keeps loading past pages that hold only Tower chats until an ordinary session arrives', async () => {
  towerChats = new Set(['s6', 's7', 's8', 's9', 's10', 's11', 's12', 's13', 's14', 's15']);
  await showMore();
  expect(listed()).toEqual(upTo(20));
});

it('loads one page at a time when a page holds an ordinary session', async () => {
  towerChats = new Set(['s6', 's7', 's8', 's9']);
  await showMore();
  expect(listed()).toEqual(upTo(10));
});

it('also keeps loading past a page whose ordinary sessions were already listed elsewhere', async () => {
  towerChats = new Set(['s6', 's7', 's8', 's9']);
  sessionsStore().setSessions([...sessionsStore().sessions, newestFirst().find((s) => s.id === 's10')!]);
  await showMore();
  expect(listed()).toEqual(upTo(15));
});
