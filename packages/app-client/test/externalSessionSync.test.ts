import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type {
  AppEvent,
  AppSession,
  ExternalSessionOwner,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  PromptSubmission,
  PromptSubmitResult,
} from '@moonshot-ai/app-core/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';

const KEY_SYNC = 'kimi-web.external-session-sync';
const AT = '2026-01-01T00:00:00.000Z';

beforeAll(async () => {
  vi.resetModules();
  await import('../src/client/useKimiWebClient');
});

beforeEach(() => {
  setKimiClientDeps({ api: () => clientApiMock as unknown as KimiWebApi, t: (key) => key });
});

afterEach(() => {
  resetKimiClientDeps();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function stubStorage(initial: Record<string, string> = {}): Map<string, string> {
  const map = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  });
  return map;
}

describe('useExternalSessionSync', () => {
  it('defaults to enabled, persists toggles and reloads the stored value', async () => {
    const map = stubStorage();
    const first = await import('../src/composables/useExternalSessionSync');
    const state = first.useExternalSessionSync();
    expect(state.externalSessionSyncEnabled.value).toBe(true);

    state.setExternalSessionSyncEnabled(false);
    expect(state.externalSessionSyncEnabled.value).toBe(false);
    expect(map.get(KEY_SYNC)).toBe('0');

    vi.resetModules();
    const reloaded = await import('../src/composables/useExternalSessionSync');
    expect(reloaded.useExternalSessionSync().externalSessionSyncEnabled.value).toBe(false);
    expect(reloaded.useExternalSessionSync().toggleExternalSessionSync()).toBe(true);
    expect(map.get(KEY_SYNC)).toBe('1');
  });

  it('degrades to the default when localStorage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    const { useExternalSessionSync } = await import('../src/composables/useExternalSessionSync');
    const state = useExternalSessionSync();
    expect(state.externalSessionSyncEnabled.value).toBe(true);
    expect(() => {
      state.setExternalSessionSyncEnabled(false);
    }).not.toThrow();
    expect(state.externalSessionSyncEnabled.value).toBe(false);
  });
});

function externalOwner(pid = 42, clientDisplayName = 'Kimi Code CLI'): ExternalSessionOwner {
  return { clientIdentity: 'kimi_code_cli', clientDisplayName, pid };
}

function session(id: string, extra: Partial<AppSession> = {}): AppSession {
  return {
    id,
    title: id,
    createdAt: AT,
    updatedAt: AT,
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: false,
    cwd: '/workspace',
    model: 'model-1',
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
    workspaceId: 'workspace-1',
    ...extra,
  };
}

const clientApiMock: Record<string, unknown> = {};

interface BootOptions {
  sessions?: AppSession[];
  syncEnabled?: boolean;
  rowFor?: (id: string) => Partial<AppSession>;
}

async function boot(opts: BootOptions = {}) {
  stubStorage(opts.syncEnabled === false ? { [KEY_SYNC]: '0' } : {});
  vi.resetModules();

  const sessions = opts.sessions ?? [session('s1'), session('s2')];
  const subscribed = new Map<string, Set<string>>();
  let handlers: KimiEventHandlers | undefined;
  const subscribeConversation = vi.fn<(sid: string, agentId: string) => void>((sid, agentId) => {
    const agents = subscribed.get(sid) ?? new Set<string>();
    agents.add(agentId);
    subscribed.set(sid, agents);
    queueMicrotask(() => {
      handlers?.onConversation?.(sid, agentId, { type: 'turns', turns: [], has_more: false });
    });
  });
  const unsubscribeConversation = vi.fn<(sid: string, agentIds?: string[]) => void>((sid, agentIds) => {
    const agents = subscribed.get(sid);
    if (agents === undefined) return;
    if (agentIds === undefined) {
      subscribed.delete(sid);
      return;
    }
    for (const agentId of agentIds) agents.delete(agentId);
    if (agents.size === 0) subscribed.delete(sid);
  });
  const connection: KimiEventConnection = {
    subscribeConversation,
    unsubscribeConversation,
    watchTaskOutput: vi.fn<(sessionId: string, agentId: string, taskId: string) => void>(),
    unwatchTaskOutput: vi.fn<(sessionId: string, agentId: string, taskId: string) => void>(),
    stopTask: vi.fn<() => Promise<{ code: number }>>(() => Promise.resolve({ code: 0 })),
    backgroundTask: vi.fn<() => Promise<{ code: number }>>(() => Promise.resolve({ code: 0 })),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn<() => void>(),
    close: vi.fn<() => void>(),
  };

  let rowCalls = 0;
  let deferredSessionId: string | undefined;
  let deferredResolver: ((row: Partial<AppSession>) => void) | undefined;
  const defaultRow = (id: string): Partial<AppSession> =>
    sessions.find((value) => value.id === id) ?? session(id);
  const getSession = vi.fn<(id: string) => Promise<Partial<AppSession>>>((id) => {
    rowCalls += 1;
    if (deferredSessionId !== undefined && id === deferredSessionId) {
      if (deferredResolver === undefined) {
        return new Promise<Partial<AppSession>>((resolve) => {
          deferredResolver = resolve;
        });
      }
      return new Promise<Partial<AppSession>>(() => {});
    }
    return Promise.resolve((opts.rowFor ?? defaultRow)(id));
  });
  const takeoverSessionLock = vi.fn<(sessionId: string) => Promise<void>>(() => Promise.resolve());
  const submitPrompt = vi.fn<(sid: string, input: PromptSubmission) => Promise<PromptSubmitResult>>(
    (_sid, input) => Promise.resolve({ promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' }),
  );

  const api = {
    getAuth: vi.fn<() => Promise<unknown>>(() => Promise.resolve(({ modelsReady: true, providersCount: 1, managedProvider: null }))),
    getHealth: vi.fn<() => Promise<unknown>>(() => Promise.resolve(({ status: 'ok', uptimeSec: 1 }))),
    getMeta: vi.fn<() => Promise<unknown>>(() => Promise.resolve({
      serverVersion: '0.0.0',
      serverId: 'server-1',
      startedAt: AT,
      capabilities: {},
      openInApps: [],
      dangerousBypassAuth: false,
      experimentalFlags: {},
      backend: 'v2' as const,
    })),
    getConfig: vi.fn<() => Promise<unknown>>(() => Promise.resolve(({ providers: {}, defaultModel: 'model-1' }))),
    listModels: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    listProviders: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    listWorkspaces: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([
      { id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: sessions.length },
    ])),
    getWorkspaceTrust: vi.fn<() => Promise<unknown>>(() => Promise.resolve(({ trusted: true }))),
    getFsHome: vi.fn<() => Promise<unknown>>(() => Promise.resolve(({ home: '/home/test', recentRoots: [] }))),
    listSessions: vi.fn<() => Promise<unknown>>(() => Promise.resolve({
      items: sessions,
      hasMore: false,
      nextPageToken: null,
      total: sessions.length,
    })),
    listSessionGroups: vi.fn<() => Promise<unknown>>(() => Promise.resolve({
      groups: [{ workspaceId: 'workspace-1', sessions, total: sessions.length }],
      hasMore: false,
      nextPageToken: null,
      total: sessions.length,
    })),
    getSession,
    submitPrompt,
    getSessionGoal: vi.fn<() => Promise<null>>(() => Promise.resolve(null)),
    getSessionWarnings: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    getGitStatus: vi.fn<() => Promise<unknown>>(() => Promise.resolve({
      branch: '',
      ahead: 0,
      behind: 0,
      entries: {},
      additions: 0,
      deletions: 0,
      pullRequest: null,
    })),
    listSkills: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    listSkillsForWorkspace: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    generateSessionTitle: vi.fn<() => Promise<null>>(() => Promise.resolve(null)),
    predictNextPrompt: vi.fn<() => Promise<null>>(() => Promise.resolve(null)),
    cancelPromptPrediction: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
    getFileUrl: (fileId: string) => `file:${fileId}`,
    takeoverSessionLock,
    connectEvents: vi.fn<(next: KimiEventHandlers) => KimiEventConnection>((next) => {
      handlers = next;
      return connection;
    }),
  };
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
  Object.assign(clientApiMock, api);

  const { useKimiWebClient } = await import('../src/client/useKimiWebClient');
  const { warningsStore } = await import('../src/stores/warnings');
  const client = useKimiWebClient();
  await client.load();
  await client.selectSession('s1');
  await vi.waitFor(() => { expect(client.sessionLoading.value).toBe(false); });
  await nextTick();

  const isSubscribed = (sid: string): boolean =>
    (subscribed.get(sid)?.size ?? 0) > 0;

  return {
    client,
    api: clientApiMock as unknown as Partial<KimiWebApi>,
    takeoverSessionLock,
    getSession,
    warningsStore,
    subscribed,
    isSubscribed,
    emit: (event: AppEvent) => {
      handlers?.onEvent(event, { sessionId: 's1' });
    },
    rowCalls: () => rowCalls,
    armDeferredRow: (sessionId: string) => {
      deferredSessionId = sessionId;
      deferredResolver = undefined;
    },
    deferredRowPending: () => deferredResolver !== undefined,
    resolveDeferredRow: (row: Partial<AppSession>) => {
      deferredResolver?.(row);
    },
  };
}

function rowOf(client: { sessions: { value: Array<{ id: string; busy: boolean }> } }, id: string) {
  return client.sessions.value.find((row) => row.id === id);
}

function externalRowFor(stale: Partial<AppSession>): (id: string) => Partial<AppSession> {
  return (id) => (id === 's1' ? { ...stale } : { ...session(id), busy: false, mainTurnActive: false });
}

function ownedRowFor(external: AppSession, isOwned: () => boolean): (id: string) => Partial<AppSession> {
  return (id) =>
    id === 's1' && isOwned() ? { ...external } : { ...session(id), busy: false, mainTurnActive: false };
}

describe('external session sync in the client', () => {
  it('keeps the live conversation subscribed while sync is on and drops it while paused', async () => {
    const h = await boot({ sessions: [session('s1', { externalOwner: externalOwner() }), session('s2')] });
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(true); });

    h.client.setExternalSessionSyncEnabled(false);
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(false); });

    h.client.setExternalSessionSyncEnabled(true);
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(true); });
  });

  it('pauses an external session on selection with sync off and resumes it after leaving', async () => {
    const h = await boot({
      syncEnabled: false,
      sessions: [session('s1', { externalOwner: externalOwner() }), session('s2')],
    });
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(false); });

    await h.client.selectSession('s2');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s2'); });
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(true); });

    await h.client.selectSession('s1');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s1'); });
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(false); });
  });

  it('takes over a paused session, resumes the feed and ignores a row that was already in flight', async () => {
    const owner = externalOwner(7, 'Kimi Code CLI');
    const stale = session('s1', { externalOwner: owner, busy: true, mainTurnActive: true });
    const h = await boot({
      syncEnabled: false,
      sessions: [session('s1', { externalOwner: owner }), session('s2')],
      rowFor: externalRowFor(stale),
    });
    await vi.waitFor(() => { expect(h.client.activeExternalOwner.value).toEqual(owner); });
    await vi.waitFor(() => { expect(h.isSubscribed('s1')).toBe(false); });

    await h.client.selectSession('s2');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s2'); });
    h.armDeferredRow('s1');
    await h.client.selectSession('s1');
    await vi.waitFor(() => { expect(h.deferredRowPending()).toBe(true); });

    await expect(h.client.takeoverExternalSession('s1')).resolves.toBe(true);
    expect(h.takeoverSessionLock).toHaveBeenCalledExactlyOnceWith('s1');
    expect(h.client.activeExternalOwner.value).toBeUndefined();
    expect(h.isSubscribed('s1')).toBe(true);

    h.resolveDeferredRow(stale);
    await nextTick();
    await nextTick();
    expect(h.client.activeExternalOwner.value).toBeUndefined();
  });

  it('reports a failed takeover and keeps the current owner', async () => {
    const h = await boot({ sessions: [session('s1', { externalOwner: externalOwner() }), session('s2')] });
    h.api.takeoverSessionLock = vi.fn<(sessionId: string) => Promise<void>>(() =>
      Promise.reject(new Error('lock is still held')),
    );

    await expect(h.client.takeoverExternalSession('s1')).resolves.toBe(false);
    expect(h.client.activeExternalOwner.value).toEqual(externalOwner());
    expect(
      h.warningsStore().warnings.some(
        (warning) => warning.message === 'conversation.externalSync.takeoverFailed',
      ),
    ).toBe(true);
  });

  it('does not take over without a session', async () => {
    const h = await boot({ sessions: [session('s1'), session('s2')] });
    await expect(h.client.takeoverExternalSession('')).resolves.toBe(false);
    expect(h.takeoverSessionLock).not.toHaveBeenCalled();
  });

  it('adopts the durable activity of an external session and drops it once the lock is released', async () => {
    const external = session('s1', {
      externalOwner: externalOwner(),
      busy: true,
      mainTurnActive: true,
    });
    let owned = true;
    const h = await boot({
      sessions: [external, session('s2')],
      rowFor: ownedRowFor(external, () => owned),
    });
    await vi.waitFor(() => { expect(rowOf(h.client, 's1')?.busy).toBe(true); });

    owned = false;
    await h.client.selectSession('s2');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s2'); });
    await h.client.selectSession('s1');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s1'); });
    await vi.waitFor(() => { expect(rowOf(h.client, 's1')?.busy).toBe(false); });
    expect(h.client.activeExternalOwner.value).toBeUndefined();
  });

  it('keeps the owner carried by a work change over an in-flight row refresh', async () => {
    const h = await boot({ sessions: [session('s1'), session('s2')] });
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s1'); });

    h.armDeferredRow('s1');
    await h.client.selectSession('s2');
    await vi.waitFor(() => { expect(h.client.activeSessionId.value).toBe('s2'); });
    await h.client.selectSession('s1');
    await vi.waitFor(() => { expect(h.deferredRowPending()).toBe(true); });

    const owner = externalOwner();
    h.emit({
      type: 'sessionWorkChanged',
      sessionId: 's1',
      busy: false,
      mainTurnActive: false,
      externalOwner: owner,
    });
    await nextTick();
    expect(h.client.activeExternalOwner.value).toEqual(owner);

    h.resolveDeferredRow(session('s1'));
    await nextTick();
    await nextTick();
    expect(h.client.activeExternalOwner.value).toEqual(owner);

    h.emit({
      type: 'sessionWorkChanged',
      sessionId: 's1',
      busy: false,
      mainTurnActive: false,
      externalOwner: null,
    });
    await nextTick();
    expect(h.client.activeExternalOwner.value).toBeUndefined();
  });
});
