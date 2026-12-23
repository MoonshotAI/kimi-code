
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

import type { AppSession } from '../../../src/renderer/core/api';
import { loadPinnedSessions } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

function makeSession(id: string, updatedAt: string): AppSession {
  return { id, title: `Session ${id}`, createdAt: updatedAt, updatedAt, cwd: '/workspace' } as AppSession;
}

beforeEach(() => {
  memStorage.clear();
  const store = sessionsStore();
  store.setSessions([]);
  store.setActiveSessionId(undefined);
  store.setPinnedSessionIds([]);
});

describe('sessionsStore (mutation funnel)', () => {
  it('starts empty', () => {
    const store = sessionsStore();
    expect(store.sessions).toEqual([]);
    expect(store.activeSessionId).toBeUndefined();
    expect(store.pinnedSessionIds).toEqual([]);
  });

  it('sets and replaces the session list', () => {
    const store = sessionsStore();
    store.setSessions([makeSession('a', '2026-01-02T00:00:00.000Z')]);
    expect(store.sessions.map((s) => s.id)).toEqual(['a']);
    store.setSessions([makeSession('b', '2026-01-01T00:00:00.000Z')]);
    expect(store.sessions.map((s) => s.id)).toEqual(['b']);
  });

  it('updates one session in place and ignores unknown ids', () => {
    const store = sessionsStore();
    store.setSessions([makeSession('a', '2026-01-01T00:00:00.000Z')]);
    store.updateSession('a', (s) => ({ ...s, title: 'renamed' }));
    expect(store.sessions[0]!.title).toBe('renamed');
    const before = store.sessions;
    store.updateSession('missing', (s) => ({ ...s, title: 'nope' }));
    expect(store.sessions.map((s) => s.id)).toEqual(['a']);
    expect(store.sessions).not.toBe(before);
  });

  it('upserts sorted by recency and dedupes by id', () => {
    const store = sessionsStore();
    store.setSessions([
      makeSession('new', '2026-01-03T00:00:00.000Z'),
      makeSession('old', '2026-01-01T00:00:00.000Z'),
    ]);
    store.upsertSessionSorted(makeSession('mid', '2026-01-02T00:00:00.000Z'));
    expect(store.sessions.map((s) => s.id)).toEqual(['new', 'mid', 'old']);
    store.upsertSessionSorted(makeSession('old', '2026-01-04T00:00:00.000Z'));
    expect(store.sessions.map((s) => s.id)).toEqual(['old', 'new', 'mid']);
  });

  it('appends to the end and removes by id', () => {
    const store = sessionsStore();
    store.setSessions([makeSession('a', '2026-01-02T00:00:00.000Z')]);
    store.appendSession(makeSession('deep', '2026-01-01T00:00:00.000Z'));
    expect(store.sessions.map((s) => s.id)).toEqual(['a', 'deep']);
    store.removeSession('a');
    expect(store.sessions.map((s) => s.id)).toEqual(['deep']);
  });

  it('sets and clears the active session id', () => {
    const store = sessionsStore();
    store.setActiveSessionId('a');
    expect(store.activeSessionId).toBe('a');
    store.setActiveSessionId(undefined);
    expect(store.activeSessionId).toBeUndefined();
  });
});

describe('sessionsStore (pinnedSessionIds)', () => {
  it('replaces pinned session ids and persists them', () => {
    const store = sessionsStore();
    store.setPinnedSessionIds(['a', 'b']);
    expect(store.pinnedSessionIds).toEqual(['a', 'b']);
    expect(loadPinnedSessions()).toEqual(['a', 'b']);

    store.setPinnedSessionIds(['b']);
    expect(store.pinnedSessionIds).toEqual(['b']);
    expect(loadPinnedSessions()).toEqual(['b']);
  });
});

describe('facade bridge (rawState accessors → store)', () => {
  const clientApiMock: Record<string, unknown> = {};

  beforeEach(() => {
    initClientApi(createFakeKimiWebApi(clientApiMock as never));
    setKimiClientDeps({ t: (key) => key });
    clientApiMock.connectEvents = vi.fn(() => ({
      subscribeConversation: vi.fn(),
      unsubscribeConversation: vi.fn(),
      health: () => ({ connected: false, open: false, stale: false }),
      close: vi.fn(),
    }));
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  it('facade view computeds track store state (read direction)', async () => {
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
    startKimiClient();
    const { sessionsStore: freshSessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const client = useKimiWebClient();
    const hooks = await import('../../../src/renderer/client/composables');

    expect(hooks.useSessionViews().sessions.value).toEqual([]);
    expect(client.activeSessionId.value).toBe('');

    freshSessionsStore().setSessions([makeSession('a', '2026-01-01T00:00:00.000Z')]);
    freshSessionsStore().setActiveSessionId('a');

    expect(hooks.useSessionViews().sessions.value.map((s) => s.id)).toEqual(['a']);
    expect(client.activeSessionId.value).toBe('a');
  });

  it('preserves updatedAt and archived metadata on projected client sessions', async () => {
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    const { startKimiClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
    startKimiClient();
    const { sessionsStore: freshSessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');

    freshSessionsStore().setSessions([
      { ...makeSession('archived', '2026-01-03T00:00:00.000Z'), archived: true },
      { ...makeSession('active', '2026-01-02T00:00:00.000Z'), archived: false },
    ]);

    expect(hooks.useSessionViews().sessions.value.map((s) => ({ id: s.id, updatedAt: s.updatedAt, archived: s.archived }))).toEqual([
      { id: 'archived', updatedAt: '2026-01-03T00:00:00.000Z', archived: true },
      { id: 'active', updatedAt: '2026-01-02T00:00:00.000Z', archived: false },
    ]);
  });

  it('facade actions write through to the store (write direction)', async () => {
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    const { startKimiClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
    startKimiClient();
    const { sessionsStore: freshSessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const { usePinnedOrdering } = await import('../../../src/renderer/client/composables/usePinnedOrdering');
    const stores = await import('../../../src/renderer/client/stores');
    const { pinSession, togglePinSession } = usePinnedOrdering();

    clientApiMock.updateSession = vi.fn().mockResolvedValue({});
    freshSessionsStore().setSessions([makeSession('a', '2026-01-01T00:00:00.000Z')]);

    await stores.sessionListStore().renameSession('a', 'new title');
    expect(freshSessionsStore().sessions[0]!.title).toBe('new title');

    pinSession('a');
    expect(freshSessionsStore().pinnedSessionIds).toEqual(['a']);
    togglePinSession('a');
    expect(freshSessionsStore().pinnedSessionIds).toEqual([]);
  });
});
