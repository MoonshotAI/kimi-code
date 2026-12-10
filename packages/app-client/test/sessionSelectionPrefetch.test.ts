import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { createSessionSelection } from '../src/client/sessionSelection';
import type { ConversationTurnsPage } from '@moonshot-ai/app-core/conversation';
import { createConversationPool, findTaskConversationTurn } from '../src/composables/useConversations';
import { noopProductTracker, setProductTracker } from '../src/contracts';
import { warningsStore } from '../src/stores/warnings';
import { sessionsStore } from '../src/stores/sessions';
import { setWorkspacesHooks, workspacesStore } from '../src/stores/workspaces';

function session(id: string): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    busy: false,
    archived: false,
    cwd: '/workspace',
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
    messageCount: 1,
    workspaceId: 'workspace',
  };
}

describe('session selection transcript prefetch', () => {
  beforeEach(() => {
    sessionsStore().setSessions([session('a'), session('b')]);
    sessionsStore().setActiveSessionId('a');
    initClientApi(createFakeKimiWebApi({
        getGitStatus: vi.fn().mockRejectedValue(new Error('not needed')),
        getSessionGoal: vi.fn(async () => null),
        getSessionWarnings: vi.fn(async () => []),
      } as never));
    setKimiClientDeps({
      t: (key) => key,
    });
    setProductTracker({ track: vi.fn() });
  });

  afterEach(() => {
    setWorkspacesHooks(null);
    resetClientApi();
    resetKimiClientDeps();
    setProductTracker(noopProductTracker);
    vi.restoreAllMocks();
  });

  it.each(['cached-host', 'unowned-transcript', 'moved-workspace', 'archived-compose', 'valid'] as const)(
    'checks task source identity before prefetch or focus (%s)', async situation => {
      const source = { workspaceId: 'workspace', expectedHostId: 'dev', sessionId: 'b' };
      const fresh = { ...session('b'), hostId: 'dev', archived: situation === 'archived-compose' };
      sessionsStore().setSessions(situation === 'unowned-transcript' ? [] : [situation === 'cached-host' ? session('b') : fresh]);
      const listSessions = vi.fn(async () => ({ items: situation === 'moved-workspace' ? [] : [fresh], nextPageToken: null }));
      const prefetch = vi.fn();
      const bind = vi.fn(() => vi.fn());
      const genericGet = vi.fn();
      const api = Object.assign(createFakeKimiWebApi({ listSessions, getSession: genericGet } as never), {
        prepareTaskSource: async () => bind,
      });
      initClientApi(api);
      const warning = vi.spyOn(warningsStore(), 'pushWarning');
      const setMainView = vi.fn();
      const selection = createSessionSelection({
        modelProvider: { skillsBySession: ref({}), loadSkillsForSession: vi.fn() } as never,
        appendSession: sessionsStore().appendSession, setActiveSessionId: sessionsStore().setActiveSessionId,
        markSessionStatusSettled: vi.fn(), writeSessionUrl: vi.fn(), setMainView, setSessionLoading: vi.fn(),
        hasLoadedMessages: () => situation === 'unowned-transcript', prefetchMainConversation: prefetch,
      });
      const generation = await selection.openTaskSession(source, situation === 'archived-compose', vi.fn());
      const valid = situation === 'valid';
      expect(generation).toBe(valid ? selection.navigationGeneration() : undefined);
      expect(prefetch.mock.calls).toEqual(valid ? [['b']] : []);
      expect(setMainView.mock.calls).toEqual(valid ? [['chat']] : []);
      expect(sessionsStore().activeSessionId).toBe(valid ? 'b' : 'a');
      expect(warning.mock.calls.map(([notice]) => typeof notice === 'string' ? notice : notice.title)).toEqual(valid ? [] : ['workspace.taskCenter.sourceChanged']);
      expect(genericGet).not.toHaveBeenCalled();
    },
  );

  it.each(['prepare', 'list'] as const)('does not activate a task source after another navigation during %s', async stage => {
    const source = { workspaceId: 'workspace', expectedHostId: 'dev', sessionId: 'b' };
    const fresh = { ...session('b'), hostId: 'dev' };
    sessionsStore().setSessions([session('a'), fresh]);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const bind = vi.fn(() => vi.fn());
    const listSessions = vi.fn(async () => {
      if (stage === 'list') {
        entered.resolve();
        await release.promise;
      }
      return { items: [fresh], nextPageToken: null };
    });
    initClientApi(Object.assign(createFakeKimiWebApi({ listSessions }), {
      prepareTaskSource: async () => {
        if (stage === 'prepare') {
          entered.resolve();
          await release.promise;
        }
        return bind;
      },
    }));
    const prefetch = vi.fn();
    const writeSessionUrl = vi.fn();
    const selection = createSessionSelection({
      modelProvider: { skillsBySession: ref({}), loadSkillsForSession: vi.fn() } as never,
      appendSession: sessionsStore().appendSession,
      setActiveSessionId: sessionsStore().setActiveSessionId,
      markSessionStatusSettled: vi.fn(),
      writeSessionUrl,
      setMainView: vi.fn(),
      setSessionLoading: vi.fn(),
      hasLoadedMessages: () => false,
      prefetchMainConversation: prefetch,
    });

    const opening = selection.openTaskSession(source, false, vi.fn());
    await entered.promise;
    const navigation = selection.beginNavigation();
    release.resolve();

    expect(await opening).toBeUndefined();
    expect(selection.isCurrentNavigation(navigation)).toBe(true);
    expect(sessionsStore().activeSessionId).toBe('a');
    expect(bind).not.toHaveBeenCalled();
    expect(prefetch).not.toHaveBeenCalled();
    expect(writeSessionUrl).not.toHaveBeenCalled();
  });

  it('subscribes the conversation before the active session flips', async () => {
    const order: string[] = [];
    const selection = createSessionSelection({
      modelProvider: { skillsBySession: ref({}), loadSkillsForSession: vi.fn() } as never,
      appendSession: sessionsStore().appendSession,
      setActiveSessionId: (id) => {
        order.push(`activate:${id}`);
        sessionsStore().setActiveSessionId(id);
      },
      noteSessionWatermark: vi.fn(),
      hasLoadedMessages: () => false,
      whenMainConversationLoaded: () => new Promise<void>(() => {}),
      prefetchMainConversation: (id) => {
        order.push(`prefetch:${id}`);
      },
      markSessionStatusSettled: vi.fn(),
      writeSessionUrl: vi.fn(),
      setMainView: vi.fn(),
      setSessionLoading: (loading) => {
        order.push(`loading:${loading}`);
      },
    });

    await selection.selectSession('b', { urlMode: 'none' });

    expect(order[0]).toBe('prefetch:b');
    expect(order).toEqual(['prefetch:b', 'loading:true', 'activate:b']);
  });
  it.each(['resolve', 'reject'] as const)('clears loading when opening a draft before the old transcript %ss', async (outcome) => {
    let loading = false;
    const oldBaseline = Promise.withResolvers<void>();
    const nextBaseline = Promise.withResolvers<void>();
    const setLoading = (value: boolean) => { loading = value; };
    const setActiveSessionId = (id: string | undefined) => sessionsStore().setActiveSessionId(id);
    const selection = createSessionSelection({
      modelProvider: { skillsBySession: ref({}), loadSkillsForSession: vi.fn() } as never,
      appendSession: sessionsStore().appendSession,
      setActiveSessionId,
      noteSessionWatermark: vi.fn(),
      hasLoadedMessages: () => false,
      whenMainConversationLoaded: (id) => id === 'a' ? oldBaseline.promise : nextBaseline.promise,
      markSessionStatusSettled: vi.fn(),
      writeSessionUrl: vi.fn(),
      setMainView: vi.fn(),
      setSessionLoading: setLoading,
    });
    setWorkspacesHooks({
      selectSession: selection.selectSession,
      openDraft: () => {
        setActiveSessionId(undefined);
        setLoading(false);
      },
      leaveToDraft: vi.fn(),
    });

    await selection.selectSession('a', { urlMode: 'none' });
    expect(loading).toBe(true);
    workspacesStore().openWorkspaceDraft('workspace', { entry: 'newChat' });
    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(loading).toBe(false);

    await selection.selectSession('b', { urlMode: 'none' });
    expect(loading).toBe(true);
    if (outcome === 'resolve') oldBaseline.resolve();
    else oldBaseline.reject(new Error('old transcript failed'));
    await Promise.resolve();
    expect(sessionsStore().activeSessionId).toBe('b');
    expect(loading).toBe(true);

    nextBaseline.resolve();
    await Promise.resolve();
    expect(loading).toBe(false);
  });

  it('ends loading without retrying when the conversation fails', async () => {
    const pool = createConversationPool({
      api: () => { throw new Error('not used'); },
      connection: () => null,
      maxParked: 3,
    });
    const whenMainConversationLoaded = vi.fn((sessionId: string) => {
      const entry = pool.getEntry(sessionId, 'main');
      return entry === undefined ? Promise.resolve() : pool.whenLoaded(entry);
    });
    const setSessionLoading = vi.fn();
    const trackMock = vi.fn();
    setProductTracker({ track: trackMock });
    vi.spyOn(performance, 'now').mockReturnValue(0);
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
    const selection = createSessionSelection({
      modelProvider: { skillsBySession: ref({}), loadSkillsForSession: vi.fn() } as never,
      appendSession: sessionsStore().appendSession,
      setActiveSessionId: sessionsStore().setActiveSessionId,
      noteSessionWatermark: vi.fn(),
      hasLoadedMessages: (sessionId) => pool.getEntry(sessionId, 'main')?.loaded === true,
      whenMainConversationLoaded,
      prefetchMainConversation: (sessionId) => { pool.prefetch(sessionId, 'main'); },
      markSessionStatusSettled: vi.fn(),
      writeSessionUrl: vi.fn(),
      setMainView: vi.fn(),
      setSessionLoading,
    });
    const openEvents = () => trackMock.mock.calls.filter(([event]) => event === 'session_open_timing');

    await selection.selectSession('b', { urlMode: 'none' });
    pool.failSession('b', { code: 40932, msg: 'session stale' });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(whenMainConversationLoaded).toHaveBeenCalledTimes(1);
    expect(setSessionLoading).toHaveBeenLastCalledWith(false);
    expect(openEvents()).toEqual([]);
  });

});

it.each([true, false])('joins older history reads and checks the navigation generation before returning a task turn (current=%s)', async current => {
  const page = Promise.withResolvers<ConversationTurnsPage>();
  const getAgentTurns = vi.fn(() => page.promise);
  const api = createFakeKimiWebApi({ getAgentTurns });
  const pool = createConversationPool({ api: () => api, connection: () => null, maxParked: 1 });
  const entry = pool.activate('s', 'main');
  const turn = { turn_id: 't_latest', ordinal: 8, turn_number: 4, kind: 'agent', status: 'ended', started_at: '', steps: [], items: [] } as const;
  pool.handleFrame('s', 'main', { type: 'turns', turns: [turn], has_more: true });
  const previous = pool.loadOlder(entry);
  let valid = true;
  const result = findTaskConversationTurn(pool, entry, { turnNumber: 3 }, () => valid);
  await Promise.resolve();
  valid = current;
  page.resolve({ turns: [{ ...turn, turn_id: 't_prior', ordinal: 6, turn_number: 3 }], has_more: false });
  await previous;
  expect(await result).toBe(current ? 't_prior' : undefined);
  expect(getAgentTurns).toHaveBeenCalledTimes(1);
  expect(await findTaskConversationTurn(pool, entry, { turnNumber: 999 }, () => true)).toBeUndefined();
});
