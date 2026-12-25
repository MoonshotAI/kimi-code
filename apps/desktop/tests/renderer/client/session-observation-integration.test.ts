import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { nextTick } from 'vue';
import type { AppAgentState, AppConfig, AppEvent, AppGoal, AppSession, AppSkill, KimiEventHandlers, KimiWebApi, PromptSubmission, PromptSubmitResult, ReadRequestOptions } from '../../../src/renderer/core/api';
import type { CompactionItem, ConversationFrame, ConversationTurn, ToolCallItem } from '../../../src/renderer/core/conversation';
import clientSource from '../../../src/renderer/client/client/startKimiClient.ts?raw';
import { agentState } from './agentFrames';

const AT = '2026-01-01T00:00:00.000Z';

function compactionItem(trigger: 'manual' | 'auto'): CompactionItem {
  return { type: 'system', kind: 'compaction', item_id: 'compaction-1', status: 'ended', outcome: 'completed', created_at: AT, trigger };
}

function waitForItem(callId: string, input: unknown): ToolCallItem {
  return { type: 'tool_call', item_id: callId, status: 'running', created_at: AT, started_at: AT, name: 'TaskOutput', input };
}

const goalDefaults = {
  goalId: 'goal-a',
  tokensUsed: 0,
  budget: {
    tokenBudget: null, remainingTokens: null, turnBudget: null, remainingTurns: null,
    wallClockBudgetMs: null, remainingWallClockMs: null, overBudget: false,
  },
};

function echoPromptSubmit(status: PromptSubmitResult['status']) {
  return async (_sid: string, input: PromptSubmission): Promise<PromptSubmitResult> => ({
    promptId: input.promptId!,
    userMessageId: input.promptId!,
    status,
    acceptedAs: input.delivery === 'steer' ? 'steer' : status === 'queued' ? 'queue' : 'turn',
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const cleanups: (() => void)[] = [];

beforeAll(async () => {
  await import('../../../src/renderer/client/client/startKimiClient');
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

async function setup() {
  vi.resetModules();
  vi.stubGlobal('WebSocket', class {});
  const { setKimiClientDeps, resetKimiClientDeps } = await import('../../../src/renderer/client/client/deps');
  const { initClientApi, resetClientApi } = await import('../../../src/renderer/client/client/api');
  const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
  const { sessionListStore } = await import('../../../src/renderer/client/stores/sessionList');
  const { configStore } = await import('../../../src/renderer/client/stores/config');
  const { sessionViewsStore } = await import('../../../src/renderer/client/stores/sessionViews');
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  const { filesStore } = await import('../../../src/renderer/client/stores/files');
  const { goalStore } = await import('../../../src/renderer/client/stores/goal');
  const { approvalsStore } = await import('../../../src/renderer/client/stores/approvals');
  const { modelsStore } = await import('../../../src/renderer/client/stores/models');
  const { tasksStore } = await import('../../../src/renderer/client/stores/tasks');
  const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
  const scopes = await import('../../../src/renderer/client/client/observationScope');
  const clockModule = await import('../../../src/renderer/client/client/useTaskClock');
  const createClock = vi.spyOn(clockModule, 'useTaskClock');
  const sessions = ['a', 'b', 'c'].map((id): AppSession => ({
    id, title: id, cwd: '/workspace', workspaceId: 'ws1', busy: false,
    archived: false, model: 'model', messageCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
      totalCostUsd: 0, contextTokens: 0, contextLimit: 0, turnCount: 0 },
  }));
  let handlers!: KimiEventHandlers;
  const baselines = new Map<string, ConversationTurn[]>();
  const hostApi = {
    listModels: vi.fn(async () => [{ id: 'remote-model', model: 'remote-model', provider: 'managed:kimi-code' }]),
    getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'remote-model' })),
    listProviders: vi.fn(async () => []),
  };
  const hostDeviceApi = createFakeKimiWebApi(hostApi as never);
  const api = {
    deviceApi: (hostId: string | undefined) => (hostId === 'dev' ? hostDeviceApi : clientApi),
    connectEvents: vi.fn((next: KimiEventHandlers) => {
      handlers = next;
      return {
        subscribeConversation: vi.fn((sid: string, agentId: string) => {
          queueMicrotask(() => handlers.onConversation?.(sid, agentId, {
            type: 'turns',
            turns: agentId === 'main' ? baselines.get(sid) ?? [] : [],
            has_more: false,
          }));
        }),
        unsubscribeConversation: vi.fn(),
        health: () => ({ connected: true, open: true, stale: false }), close: vi.fn(),
      };
    }),
    getSession: vi.fn(async (id: string) => sessions.find(s => s.id === id)!),
    listSkills: vi.fn().mockResolvedValue([]),
    listSkillsForWorkspace: vi.fn().mockResolvedValue([]),
    updateWorkspace: vi.fn(),
    setWorkspacePrimary: vi.fn(),
    trustWorkspace: vi.fn().mockResolvedValue({ trusted: true }),
    getGitStatus: vi.fn().mockResolvedValue({ available: true, entries: [], pullRequest: null }),
    respondApproval: vi.fn().mockResolvedValue({}),
    getSessionWarnings: vi.fn().mockResolvedValue([]),
    generateSessionTitle: vi.fn<KimiWebApi['generateSessionTitle']>().mockResolvedValue(null),
    getFileUrl: (id: string) => `file:${id}`,
  };
  const clientApi = createFakeKimiWebApi(api as never);
  initClientApi(clientApi);
  setKimiClientDeps({ t: key => key });
  sessionsStore().setSessions(sessions);
  workspacesStore().workspaces = [{ id: 'ws1', root: '/workspace', name: 'workspace', sessionCount: 3 }];
  workspacesStore().storedActiveWorkspaceId = 'ws1';
  vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
  const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
  const stopClient = startKimiClient();
  const stores = await import('../../../src/renderer/client/stores');
  const hooks = await import('../../../src/renderer/client/composables');
  const { useWorkspaceViews } = await import('../../../src/renderer/client/composables/useWorkspaceViews');
  const { activeWorkspaceId } = useWorkspaceViews();
  const { useWorkspaceActions } = await import('../../../src/renderer/client/composables/useWorkspaceActions');
  const { useWorkspaceNavigation } = await import('../../../src/renderer/client/composables/useWorkspaceNavigation');
  const { useWorkspaceTrustState } = await import('../../../src/renderer/client/composables/useWorkspaceTrustState');
  const workspace = {
    ...useWorkspaceActions(),
    ...useWorkspaceNavigation(),
    ...useWorkspaceTrustState(),
    selectWorkspace: workspacesStore().selectWorkspace,
  };
  const { useSessionViews } = await import('../../../src/renderer/client/composables/useSessionViews');
  const { workspaceGroups } = useSessionViews();
  const clock = createClock.mock.results[0]!.value as ReturnType<typeof clockModule.useTaskClock>;
  cleanups.push(() => {
    clock.dispose();
    sessionsStore().setActiveSessionId(undefined);
    sessionListStore().cancelBackgroundReads();
    sessionViewsStore().stopSessionTimeClock();
    resetClientApi();
    resetKimiClientDeps();
  });
  const turn = async (
    state: 'running' | 'completed',
    options: { turnId?: string; ordinal?: number } = {},
  ) => {
    const ordinal = (options.ordinal ?? 1) - 1;
    const header = {
      turn_id: options.turnId ?? 'turn-a', ordinal, turn_number: ordinal + 1, kind: 'agent' as const,
      status: state === 'running' ? 'running' as const : 'ended' as const,
      ...(state === 'completed' ? { outcome: 'completed' as const, ended_at: '2026-01-01T00:00:01.000Z' } : {}),
      started_at: '2026-01-01T00:00:00.000Z', steps: [],
    };
    if (state === 'running') handlers.onAgentState?.('a', 'main', agentState('running'));
    handlers.onConversation?.('a', 'main', { type: state === 'running' ? 'turn.started' : 'turn.ended', turn: header });
    if (state === 'completed') handlers.onAgentState?.('a', 'main', agentState('idle'));
    await new Promise(resolve => setTimeout(resolve, 60));
  };
  const conversation = (sid: string, frame: ConversationFrame, agentId = 'main') => {
    handlers.onConversation?.(sid, agentId, frame);
  };
  const agent = (sid: string, state: AppAgentState) => {
    handlers.onAgentState?.(sid, 'main', state);
  };
  const compaction = (sid: string, phase: 'started' | 'completed' | 'cancelled', trigger: 'manual' | 'auto' = 'manual') => {
    if (phase === 'started') {
      handlers.onAgentState?.(sid, 'main', agentState('idle', { compacting: true, compactingStartedAt: Date.now() }));
      return;
    }
    if (phase === 'completed') {
      const header = { turn_id: 'compaction-turn', ordinal: 50, kind: 'system' as const, started_at: AT, steps: [] };
      conversation(sid, { type: 'turn.started', turn: { ...header, status: 'running' } });
      conversation(sid, { type: 'item.ended', turn_id: 'compaction-turn', item: compactionItem(trigger) });
      conversation(sid, { type: 'turn.ended', turn: { ...header, status: 'ended', outcome: 'completed' } });
    } else {
      conversation(sid, { type: 'notice', level: 'warning', title: 'Context compaction did not finish', code: 'compaction.cancelled' });
    }
    handlers.onAgentState?.(sid, 'main', agentState('idle'));
  };
  const waitFor = (sid: string, callId: string, waiting: boolean, agentId = 'main') => {
    conversation(sid, { type: 'turn.started', turn: { turn_id: 'turn-a', ordinal: 0, turn_number: 1, kind: 'agent', status: 'running', started_at: AT, steps: [] } }, agentId);
    handlers.onAgentState?.(sid, agentId, agentState('running'));
    conversation(sid, {
      type: 'item.started',
      turn_id: 'turn-a',
      item: waitForItem(callId, waiting ? { timeout: 60 } : undefined),
    }, agentId);
  };
  const event = (sid: string, appEvent: AppEvent) => {
    handlers.onEvent(appEvent, { sessionId: sid });
  };
  const hostEvent = (hostId: string, appEvent: AppEvent) => {
    handlers.onEvent(appEvent, { sessionId: '', hostId });
  };
  const goal = (sid: string, next: AppGoal | null) => {
    handlers.onAgentGoal?.(sid, 'main', next);
  };
  const connection = (connected: boolean) => {
    handlers.onConnectionChange(connected);
  };
  return { stores, hooks, workspace, stopClient, startKimiClient, activeWorkspaceId, workspaceGroups, api, hostApi, clock, scopes, goal, hostEvent, connection, turn, conversation, agent, compaction, waitFor, baselines, event, filesStore, goalStore, approvalsStore, modelsStore, tasksStore, warningsStore, sessionsStore, sessionListStore, sessionViewsStore, configStore };
}

async function addRemoteWorkspace() {
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  const { hostsStore } = await import('../../../src/renderer/client/stores/hosts');
  hostsStore().applySnapshot([{ id: 'dev', host: 'dev', status: 'ready' }]);
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'remote-ws', root: '/srv/project', name: 'remote', sessionCount: 0, hostId: 'dev' },
  ];
  return workspacesStore();
}

async function connectWithUiPreferences(h: Awaited<ReturnType<typeof setup>>, values: Record<string, unknown>) {
  const { uiPreferences } = await import('../../../src/renderer/core/lib');
  const { uiPreferencesStore } = await import('../../../src/renderer/client/stores/uiPreferences');
  const { useKimiConnection } = await import('../../../src/renderer/client/composables');
  const { connectEventsIfNeeded } = useKimiConnection();
  Object.assign(h.api, { getUiPreferences: vi.fn(async () => ({ revision: 1, values })) });
  uiPreferences.bind('http://127.0.0.1:58627');
  await uiPreferencesStore().refresh();
  connectEventsIfNeeded();
}

it('shows a session that another client pinned on the same server', async () => {
  const h = await setup();
  await connectWithUiPreferences(h, { 'sidebar.pinned_sessions': ['a'] });
  expect(h.sessionsStore().pinnedSessionIds).toEqual(['a']);

  h.event('', { type: 'uiPreferencesChanged', revision: 2, changed: { 'sidebar.pinned_sessions': ['a', 'b'] } });

  expect(h.sessionsStore().pinnedSessionIds).toEqual(['a', 'b']);
});

it('keeps the local pins when an SSH host reports its own UI preferences', async () => {
  const h = await setup();
  await connectWithUiPreferences(h, { 'sidebar.pinned_sessions': ['a'] });

  h.hostEvent('dev', { type: 'uiPreferencesChanged', revision: 2, changed: { 'sidebar.pinned_sessions': ['b'] } });

  expect(h.sessionsStore().pinnedSessionIds).toEqual(['a']);
});

it('shows the model catalog of the selected host without reloading local settings', async () => {
  const h = await setup();
  await addRemoteWorkspace();

  h.workspace.selectWorkspace('remote-ws');
  await vi.waitFor(() => expect(h.modelsStore().activeModels.map((model) => model.id)).toEqual(['remote-model']));
  expect(h.modelsStore().resolveSendModel(null)).toBe('remote-model');
  expect(h.hostApi.listModels).toHaveBeenCalledTimes(1);
  await nextTick();
  expect(h.api.getConfig).toBeUndefined();
});

it('applies account events from a host to that host only', async () => {
  const h = await setup();
  await addRemoteWorkspace();
  h.modelsStore().setDefaultModel('local-model');
  await h.hooks.useSessionSelection().selectSession('a');
  h.workspace.selectWorkspace('remote-ws');
  await vi.waitFor(() => expect(h.modelsStore().activeModels.map((model) => model.id)).toEqual(['remote-model']));
  const configWrites = vi.spyOn(h.configStore(), 'noteConfigWrite');

  h.hostApi.listModels.mockResolvedValue([{ id: 'remote-next', model: 'remote-next', provider: 'managed:kimi-code' }]);
  h.hostEvent('dev', { type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] });
  await vi.waitFor(() => expect(h.modelsStore().activeModels.map((model) => model.id)).toEqual(['remote-next']));

  h.hostEvent('dev', { type: 'configChanged', changedFields: ['defaultModel'], config: { providers: {}, defaultModel: 'remote-next' } });
  expect(h.modelsStore().activeDefaultModel).toBe('remote-next');
  expect(h.modelsStore().defaultModel).toBe('local-model');
  expect(configWrites).not.toHaveBeenCalled();
});

it('shows config warnings from the list the server sends, and forgets them when the local connection drops', async () => {
  const h = await setup();
  const permission = { domain: 'permission', message: 'Ignored invalid config section [permission]: rules[0]: bad' };
  const configEvent = (warnings: readonly { domain?: string; message: string }[]): AppEvent => ({
    type: 'configChanged',
    changedFields: [],
    config: { providers: {} },
    warnings,
  });
  const shownConfigWarnings = () => h.warningsStore().warnings.filter((notice) => notice.persistent === true).map((notice) => notice.message);
  await h.hooks.useSessionSelection().selectSession('a');
  h.connection(true);

  h.event('', configEvent([permission]));
  h.event('', configEvent([permission]));
  expect(shownConfigWarnings()).toEqual([permission.message]);
  expect(h.warningsStore().warnings.find((notice) => notice.persistent === true)?.position).toBe('top-right');

  h.event('', { type: 'configChanged', changedFields: ['defaultModel'], config: { providers: {} } });
  expect(shownConfigWarnings()).toEqual([permission.message]);

  h.connection(true);
  expect(shownConfigWarnings()).toEqual([permission.message]);

  h.warningsStore().dismissWarning(h.warningsStore().warnings.find((notice) => notice.persistent === true)!);
  h.connection(false);
  h.connection(true);
  h.event('', configEvent([permission]));
  expect(shownConfigWarnings()).toEqual([permission.message]);

  h.connection(false);
  h.connection(true);
  expect(shownConfigWarnings()).toEqual([]);

  h.event('', configEvent([permission]));
  h.event('', configEvent([]));
  expect(shownConfigWarnings()).toEqual([]);
});

it('keeps the order of projects on a host that cannot be reached', async () => {
  await setup();
  const { hostsStore } = await import('../../../src/renderer/client/stores/hosts');
  const workspacesStore = await addRemoteWorkspace();
  const [local] = workspacesStore.workspaces;
  workspacesStore.reorderWorkspaces(['remote-ws', 'ws1']);

  hostsStore().applySnapshot([{ id: 'dev', host: 'dev', status: 'disconnected' }]);
  workspacesStore.workspaces = [local!];
  await nextTick();
  expect(workspacesStore.workspaceOrder).toEqual(['remote-ws', 'ws1']);

  hostsStore().applySnapshot([{ id: 'dev', host: 'dev', status: 'ready' }]);
  await nextTick();
  expect(workspacesStore.workspaceOrder).toEqual(['ws1']);
});

it('lists the projects and sessions of a host again once it is reachable', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  await h.hooks.useSessionSelection().selectSession('a');
  const [local] = workspacesStore().workspaces;
  const remote = { id: 'remote-ws', root: '/srv/project', name: 'remote', sessionCount: 1, hostId: 'dev' };
  const remoteSession: AppSession = {
    ...h.sessionsStore().sessions[0]!,
    id: 's-remote',
    title: 's-remote',
    cwd: '/srv/project',
    workspaceId: 'remote-ws',
    hostId: 'old-dev',
    lastPrompt: 'hi',
  };
  h.sessionsStore().setSessions([...h.sessionsStore().sessions, remoteSession]);
  const listSessions = vi.fn(async () => ({
    items: [{ ...remoteSession, hostId: 'dev', title: '' }],
    hasMore: false,
  }));
  Object.assign(h.api, {
    listWorkspaces: vi.fn(async () => [local!, remote]),
    getFsHome: vi.fn(async () => ({ home: '/home', recentRoots: [] })),
    listSessions,
  });

  h.event('', { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev', status: 'ready' }] });
  h.hostApi.listModels.mockClear();

  await vi.waitFor(() => expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'remote-ws' })));
  expect(workspacesStore().workspaces.map((workspace) => workspace.id)).toEqual(['ws1', 'remote-ws']);
  expect(h.sessionsStore().sessions.find((s) => s.id === 's-remote')?.hostId).toBe('dev');
  expect(
    h.workspaceGroups.value.find((g) => g.workspace.id === 'remote-ws')?.sessions.map((s) => s.id),
  ).toEqual(['s-remote']);
  expect(h.hostApi.listModels).not.toHaveBeenCalled();

  h.workspace.selectWorkspace('remote-ws');
  await vi.waitFor(() => expect(h.hostApi.listModels).toHaveBeenCalledTimes(1));
});

it('reads trust for the active project when its failed SSH host becomes reachable', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  await h.hooks.useSessionSelection().selectSession('a');
  const store = workspacesStore();
  const [local] = store.workspaces;
  const remote = { id: 'remote-ws', root: '/srv/project', name: 'remote', sessionCount: 0, hostId: 'dev' };
  const trust = vi.fn(async () => ({ trusted: true }));
  Object.assign(h.api, {
    getWorkspaceTrust: trust,
    listWorkspaces: vi.fn(async () => [local!, remote]),
    getFsHome: vi.fn(async () => ({ home: '/home', recentRoots: [] })),
    listSessions: vi.fn(async () => ({ items: [], hasMore: false })),
  });

  h.event('', { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev', status: 'disconnected', connectError: 'SSH unavailable' }] });
  store.workspaces = [local!, remote];
  store.storedActiveWorkspaceId = remote.id;
  await nextTick();
  expect(h.activeWorkspaceId.value).toBe(remote.id);
  expect(h.workspace.activeWorkspaceTrust.value).toBeUndefined();
  expect(trust).not.toHaveBeenCalled();

  h.event('', { type: 'hostsChanged', hosts: [{ id: 'dev', host: 'dev', status: 'ready' }] });
  await vi.waitFor(() => expect(h.workspace.activeWorkspaceTrust.value).toBe(true));
  expect(h.activeWorkspaceId.value).toBe(remote.id);
  expect(trust).toHaveBeenCalledExactlyOnceWith(remote.id, expect.anything());
});

it('cascades cleanup when an SSH host is removed and restores sessions when re-added with a new host id', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  const { sessionListStore } = await import('../../../src/renderer/client/stores/sessionList');
  await h.hooks.useSessionSelection().selectSession('a');
  const [local] = workspacesStore().workspaces;
  const remote = { id: 'remote-ws', root: '/srv/project', name: 'remote', sessionCount: 2, hostId: 'old-dev' };
  const remoteSession: AppSession = {
    ...h.sessionsStore().sessions[0]!,
    id: 's-remote',
    title: 's-remote',
    cwd: '/srv/project',
    workspaceId: 'remote-ws',
    hostId: 'old-dev',
    lastPrompt: 'hi',
  };
  const remoteDone: AppSession = {
    ...remoteSession,
    id: 's-remote-done',
    title: 's-remote-done',
  };
  h.event('', { type: 'hostsChanged', hosts: [{ id: 'old-dev', host: 'dev', status: 'ready' }] });
  workspacesStore().workspaces = [local!, remote];
  workspacesStore().storedActiveWorkspaceId = 'remote-ws';
  workspacesStore().trustErrorByWorkspaceId = {
    'remote-ws': { operation: 'read', message: 'boom', originalError: new Error('boom') },
  };
  workspacesStore().trustLoadingByWorkspaceId = { 'remote-ws': true };
  h.sessionsStore().setSessions([...h.sessionsStore().sessions, remoteSession]);
  sessionListStore().doneSessions = [remoteDone];
  h.modelsStore().setSkillsForSession('s-remote', [{ name: 'old-skill', description: '', source: 'project' } as never]);
  h.sessionsStore().setActiveSessionId('s-remote');

  let resolveStalePage!: (value: { items: AppSession[]; hasMore: boolean }) => void;
  Object.assign(h.api, {
    listSessions: vi.fn(() => new Promise((resolve) => { resolveStalePage = resolve; })),
  });
  const stalePage = sessionListStore().loadFirstWorkspacePage('remote-ws');

  h.event('', { type: 'hostsChanged', hosts: [] });
  expect(h.sessionsStore().activeSessionId).toBeUndefined();
  expect(h.activeWorkspaceId.value).toBe('ws1');
  expect(workspacesStore().workspaces.map((w) => w.id)).toEqual(['ws1']);
  expect(workspacesStore().trustErrorByWorkspaceId['remote-ws']).toBeUndefined();
  expect(workspacesStore().trustLoadingByWorkspaceId['remote-ws']).toBe(false);
  expect(h.sessionsStore().sessions.some((s) => s.id === 's-remote')).toBe(false);
  expect(sessionListStore().doneSessions).toEqual([]);
  expect(h.modelsStore().skillsBySession['s-remote']).toBeUndefined();

  resolveStalePage({ items: [remoteSession], hasMore: false });
  await expect(stalePage).resolves.toBe(false);
  expect(h.sessionsStore().sessions.some((s) => s.id === 's-remote')).toBe(false);

  const readdedRemote = { ...remote, hostId: 'new-dev' };
  const listSessions = vi.fn(async () => ({
    items: [{ ...remoteSession, hostId: 'new-dev', title: '' }],
    hasMore: false,
  }));
  Object.assign(h.api, {
    listWorkspaces: vi.fn(async () => [local!, readdedRemote]),
    getFsHome: vi.fn(async () => ({ home: '/home', recentRoots: [] })),
    listSessions,
  });

  h.event('', { type: 'hostsChanged', hosts: [{ id: 'new-dev', host: 'dev', status: 'ready' }] });
  await vi.waitFor(() => expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'remote-ws' })));
  expect(workspacesStore().workspaces.map((w) => w.id)).toEqual(['ws1', 'remote-ws']);
  expect(h.sessionsStore().sessions.find((s) => s.id === 's-remote')?.hostId).toBe('new-dev');
  expect(
    h.workspaceGroups.value.find((g) => g.workspace.id === 'remote-ws')?.sessions.map((s) => s.id),
  ).toEqual(['s-remote']);
});

it.each(['revisit', 'stay-offscreen'] as const)('owns background turn-end sidecars through %s without stale writes', async (action) => {
  const h = await setup();
  h.api.listSkills.mockRejectedValueOnce(new Error('initial skills unavailable'));
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.hooks.useSessionSelection().selectSession('b');
  h.goal('a', { ...goalDefaults, objective: 'initial', status: 'active', turnsUsed: 0, wallClockMs: 0 });
  await h.turn('running');
  const oldGit = deferred<unknown>();
  const oldSkills = deferred<AppSkill[]>();
  const oldWarnings = deferred<unknown[]>();
  h.api.getGitStatus.mockReturnValueOnce(oldGit.promise);
  h.api.listSkills.mockReturnValueOnce(oldSkills.promise);
  h.api.getSessionWarnings.mockReturnValueOnce(oldWarnings.promise);
  await h.turn('completed');
  const backgroundOptions = h.api.getSessionWarnings.mock.calls.at(-1)![1] as ReadRequestOptions;
  expect(backgroundOptions).toEqual({ background: true, signal: expect.any(AbortSignal) });
  expect(backgroundOptions.signal).toBe(h.scopes.sessionReadScope.offscreenOptions('a').signal);
  expect(backgroundOptions.signal?.aborted).toBe(false);
  expect(h.api.getGitStatus).toHaveBeenLastCalledWith('a', undefined, backgroundOptions);
  expect(h.api.listSkills).toHaveBeenLastCalledWith('a', backgroundOptions);

  await h.hooks.useSessionSelection().selectSession('c');
  expect(backgroundOptions.signal?.aborted).toBe(false);
  const freshGit = { available: true, branch: 'fresh', entries: [], pullRequest: null };
  const freshSkills = [{ name: 'current' } as AppSkill];
  h.api.getGitStatus.mockResolvedValue(freshGit);
  h.api.listSkills.mockResolvedValue(freshSkills);
  h.api.getSessionWarnings.mockResolvedValue([{ code: 'current', message: 'current', severity: 'warning' }]);
  if (action === 'revisit') {
    await h.hooks.useSessionSelection().selectSession('a');
    expect(backgroundOptions.signal?.aborted).toBe(true);
    const currentOptions = h.api.listSkills.mock.calls.at(-1)![1] as ReadRequestOptions;
    expect(currentOptions.signal).toBe(h.scopes.sessionReadScope.options('a').signal);
    expect(currentOptions.signal).not.toBe(backgroundOptions.signal);
    expect(currentOptions.signal?.aborted).toBe(false);
    await vi.waitFor(() => expect(h.filesStore().gitStatusBySession.a).toEqual(freshGit));
  }
  const backgroundGit = { available: true, branch: 'background', entries: [], pullRequest: null };
  const backgroundSkills = [{ name: 'background' } as AppSkill];
  oldGit.resolve(backgroundGit);
  oldSkills.resolve(backgroundSkills);
  oldWarnings.resolve([{ code: 'background', message: 'background', severity: 'warning' }]);
  await Promise.all([oldGit.promise, oldSkills.promise, oldWarnings.promise]);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(h.filesStore().gitStatusBySession.a).toEqual(action === 'revisit' ? freshGit : backgroundGit);
  expect(h.modelsStore().skillsBySession.a).toEqual(action === 'revisit' ? freshSkills : backgroundSkills);
  expect(h.warningsStore().warnings.map(w => typeof w === 'string' ? w : w.title)).toContain(`warnings.noteLabel: ${action === 'revisit' ? 'current' : 'background'}`);
  if (action === 'revisit') expect(h.warningsStore().warnings.map(w => typeof w === 'string' ? w : w.title)).not.toContain('warnings.noteLabel: background');
});

it('requests an auto session title only when the first turn ends', async () => {
  const h = await setup();
  h.configStore().config = {} as AppConfig;
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.turn('running', { turnId: 'turn-0', ordinal: 1 });
  await h.turn('completed', { turnId: 'turn-0', ordinal: 1 });
  expect(h.api.generateSessionTitle).toHaveBeenCalledExactlyOnceWith('a', { source: 'first_turn' });

  h.api.generateSessionTitle.mockClear();
  await h.turn('running', { turnId: 'turn-1', ordinal: 2 });
  await h.turn('completed', { turnId: 'turn-1', ordinal: 2 });
  expect(h.api.generateSessionTitle).not.toHaveBeenCalled();
});

it('applies goal frames for an offscreen session', async () => {
  const h = await setup();
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.hooks.useSessionSelection().selectSession('b');
  const goal = { ...goalDefaults, objective: 'background goal', status: 'active' as const, turnsUsed: 2, wallClockMs: 20 };
  h.goal('a', goal);
  expect(h.goalStore().goalBySession.a).toEqual(goal);
  h.goal('a', null);
  expect(h.goalStore().goalBySession.a).toBeUndefined();
});

it('executes the registered HMR cleanup against the real client runtime and module-owned task clock', async () => {
  const h = await setup();
  await h.hooks.useSessionSelection().selectSession('a');
  const offscreen = h.scopes.sessionReadScope.offscreenOptions('background');
  const dispose = vi.spyOn(h.clock, 'dispose');
  const cancelBackgroundReads = vi.spyOn(h.sessionListStore(), 'cancelBackgroundReads');
  const match = clientSource.match(/if \(import\.meta\.hot\) \{\s*import\.meta\.hot\.dispose\(\(\) => \{([\s\S]*?)\n  \}\);/);
  expect(match).not.toBeNull();
  const cleanup = new Function('stopKimiClient', 'taskClock', match![1]!);
  cleanup(h.stopClient, h.clock);
  expect(dispose).toHaveBeenCalledOnce();
  expect(cancelBackgroundReads).toHaveBeenCalledOnce();
  expect(offscreen.signal?.aborted).toBe(true);
  const restarted = h.startKimiClient();
  expect(restarted).not.toBe(h.stopClient);
  restarted();
});

it('keeps sends queued while the main agent’s TaskOutput waits and steers only on request', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & { submitPrompt: ReturnType<typeof vi.fn>; steerPrompts: ReturnType<typeof vi.fn> };
  api.submitPrompt = vi.fn(echoPromptSubmit('queued'));
  api.steerPrompts = vi.fn(async (_sid: string, promptIds: string[]) => ({ steered: true, promptIds }));
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
  promptStore().setQueue('a', [{ promptId: 'p_note', content: [{ type: 'text', text: 'queued note' }], createdAt: AT }]);

  h.waitFor('a', 'call-wait', true);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(api.steerPrompts).not.toHaveBeenCalled();

  expect(await h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'later note' }))).toBe('queued');
  expect(api.submitPrompt).toHaveBeenCalledWith('a', expect.objectContaining({
    content: [{ type: 'text', text: 'later note' }],
    delivery: 'queue',
  }));
  expect(api.steerPrompts).not.toHaveBeenCalled();

  expect(await h.hooks.usePromptPipeline().steerQueued('p_note')).toBe('ok');
  expect(api.steerPrompts).toHaveBeenCalledWith('a', ['p_note']);
});

it('tracks session busy windows across active session changes', async () => {
  const h = await setup();
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  const { nextTick } = await import('vue');
  const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
  const { setProductTracker, noopProductTracker } = await import('../../../src/renderer/client/contracts');
  const trackMock = vi.fn();
  let now = 0;
  let longtaskCallback!: (list: { getEntries(): Array<{ duration: number }> }) => void;
  const emitLongtask = (duration: number) => longtaskCallback({ getEntries: () => [{ duration }] });
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['longtask'];
    constructor(callback: typeof longtaskCallback) {
      longtaskCallback = callback;
    }
    observe() {}
  });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  setProductTracker({ track: trackMock });
  cleanups.push(() => setProductTracker(noopProductTracker));
  const busyEvents = () => trackMock.mock.calls.filter(([event]) => event === 'session_busy_longtasks');

  promptStore().setInFlight('a', true);
  await nextTick();
  now = 100;
  emitLongtask(80);
  await h.hooks.useSessionSelection().selectSession('b');
  await nextTick();

  expect(busyEvents()).toEqual([]);

  promptStore().setInFlight('b', true);
  await nextTick();

  expect(busyEvents()).toEqual([[
    'session_busy_longtasks',
    { session_id: 'a', longtask_count: 1, longtask_total_ms: 80, longtask_max_ms: 80, busy_duration_ms: 100 },
  ]]);

  now = 250;
  emitLongtask(50);
  await h.hooks.useSessionSelection().selectSession('a');
  await nextTick();

  expect(busyEvents()[1]).toEqual([
    'session_busy_longtasks',
    { session_id: 'b', longtask_count: 1, longtask_total_ms: 50, longtask_max_ms: 50, busy_duration_ms: 150 },
  ]);
  promptStore().setInFlight('b', false);

  now = 400;
  emitLongtask(60);
  promptStore().setInFlight('a', false);
  await nextTick();
  now = 500;
  promptStore().setInFlight('a', true);
  await nextTick();
  now = 700;
  emitLongtask(40);
  await h.hooks.useSessionSelection().selectSession('b');
  await nextTick();

  expect(busyEvents()).toHaveLength(2);

  promptStore().setInFlight('b', true);
  await nextTick();

  expect(busyEvents()).toHaveLength(3);
  expect(busyEvents()[2]).toEqual([
    'session_busy_longtasks',
    { session_id: 'a', longtask_count: 2, longtask_total_ms: 100, longtask_max_ms: 60, busy_duration_ms: 450 },
  ]);
});

it('rejects /compact locally while a compaction is running and sends it once idle', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & { compactSession: ReturnType<typeof vi.fn> };
  api.compactSession = vi.fn().mockResolvedValue({ acceptedAs: 'compact' as const, promptId: 'p_compact' });
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  h.compaction('a', 'started');
  expect(h.hooks.useSessionActions().compact()).toBe('compacting');
  expect(api.compactSession).not.toHaveBeenCalled();

  h.compaction('a', 'completed');
  expect(h.hooks.useSessionActions().compact('shorter')).toBe('sent');
  await vi.waitFor(() => expect(api.compactSession).toHaveBeenLastCalledWith('a', 'shorter'));
});

it('shows a compacting session as busy in both sidebar layouts until compaction ends', async () => {
  const h = await setup();
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  const groupedRow = () => h.workspaceGroups.value[0]?.sessions.find((s) => s.id === 'a');
  const flatRow = () => h.hooks.useSidebarSessionLists().sidebarFlatSessions.value.find((s) => s.id === 'a');

  h.compaction('a', 'started');
  expect(groupedRow()).toMatchObject({ busy: true });
  expect(flatRow()).toMatchObject({ busy: true });

  await h.hooks.useSessionSelection().selectSession('b');
  expect(groupedRow()).toMatchObject({ busy: true });
  h.compaction('a', 'completed');
  expect(groupedRow()).toMatchObject({ busy: false });
  expect(flatRow()).toMatchObject({ busy: false });
});

it('clears the sidebar loading of a background session when compaction ends after a plugin stops watching it', async () => {
  const h = await setup();
  const { attachUiPluginPort, teardownUiPlugin } = await import('../../../src/renderer/client/plugins/uiPluginHost');
  const { getEventConn } = await import('../../../src/renderer/client/stores/connection');

  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  const conn = getEventConn()!;
  const subscribed = new Set<string>(['a\0main']);
  const rawSubscribe = conn.subscribeConversation.bind(conn);
  const rawUnsubscribe = conn.unsubscribeConversation.bind(conn);
  conn.subscribeConversation = (sid, aid) => {
    subscribed.add(`${sid}\0${aid}`);
    rawSubscribe(sid, aid);
  };
  conn.unsubscribeConversation = (sid, agentIds) => {
    for (const aid of agentIds ?? ['main']) subscribed.delete(`${sid}\0${aid}`);
    rawUnsubscribe(sid, agentIds);
  };
  const pushAgentState = (sid: string, state: AppAgentState) => {
    if (subscribed.has(`${sid}\0main`)) h.agent(sid, state);
  };

  const channel = new MessageChannel();
  cleanups.push(() => {
    teardownUiPlugin('watcher-ext');
    channel.port1.close();
    channel.port2.close();
  });
  attachUiPluginPort(
    {
      pluginId: 'watcher-ext',
      declaredPermissions: { scopes: ['session:read'] },
      effectivePermissions: { scopes: ['session:read'] },
    },
    channel.port1 as never,
  );
  const rpc = (id: string, method: string, params: Record<string, unknown>) => {
    channel.port2.postMessage({ type: 'rpc.request', id, method, params });
  };

  rpc('1', 'session.subscribeEvents', { sessionId: 'a' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const groupedRow = () => h.workspaceGroups.value[0]?.sessions.find((s) => s.id === 'a');
  const flatRow = () => h.hooks.useSidebarSessionLists().sidebarFlatSessions.value.find((s) => s.id === 'a');

  pushAgentState('a', agentState('idle', { compacting: true, compactingStartedAt: Date.now() }));
  expect(groupedRow()).toMatchObject({ busy: true });
  expect(flatRow()).toMatchObject({ busy: true });

  await h.hooks.useSessionSelection().selectSession('b');
  rpc('2', 'session.unsubscribeEvents', { sessionId: 'a' });
  await vi.waitFor(() => expect(h.stores.sessionsStore().activeSessionId).toBe('b'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(groupedRow()).toMatchObject({ busy: true });

  pushAgentState('a', agentState('idle'));
  expect(groupedRow()).toMatchObject({ busy: false });
  expect(flatRow()).toMatchObject({ busy: false });
});

it('reports compaction as running immediately while compactSession is in flight, then clears and reports a failure', async () => {
  const h = await setup();
  let rejectCompact!: (error: Error) => void;
  const api = h.api as typeof h.api & { compactSession: ReturnType<typeof vi.fn> };
  api.compactSession = vi.fn(
    () =>
      new Promise((_resolve, reject) => {
        rejectCompact = reject;
      }),
  );
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  expect(h.hooks.useCompactionStatus().compaction.value).toBeNull();
  expect(h.hooks.usePromptPipeline().wouldEnqueuePrompt()).toBe(false);
  expect(h.hooks.useSessionActions().compact()).toBe('sent');
  expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running' });
  const sidebarRow = () => h.hooks.useSidebarSessionLists().sidebarFlatSessions.value.find((s) => s.id === 'a');
  expect(sidebarRow()).toMatchObject({ busy: true });
  expect(h.hooks.usePromptPipeline().wouldEnqueuePrompt()).toBe(true);
  expect(h.hooks.useSessionActions().compact()).toBe('compacting');
  expect(api.compactSession).toHaveBeenCalledTimes(1);

  const failure = new Error('network down');
  rejectCompact(failure);
  await vi.waitFor(() => expect(h.hooks.useCompactionStatus().compaction.value).toBeNull());
  expect(sidebarRow()).toMatchObject({ busy: false });
  expect(h.hooks.usePromptPipeline().wouldEnqueuePrompt()).toBe(false);
  expect(vi.mocked(h.warningsStore().pushOperationFailure).mock.calls.map(([operation, error]) => [operation, error])).toEqual([['compact', failure]]);
});

it('uses the server compaction start time across session switches and cold opens, and refreshes it for the next compaction', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & { compactSession: ReturnType<typeof vi.fn> };
  api.compactSession = vi.fn().mockResolvedValue({ acceptedAs: 'compact' as const, promptId: 'p_compact' });
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    expect(h.hooks.useSessionActions().compact()).toBe('sent');
    expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running' });
    await vi.advanceTimersByTimeAsync(100);
    const startedAt = Date.now();
    h.compaction('a', 'started');
    expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running', startedAt });

    await vi.advanceTimersByTimeAsync(6_000);
    const coldStartedAt = Date.now();
    h.compaction('c', 'started');
    await h.hooks.useSessionSelection().selectSession('b');
    await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
    expect(h.hooks.useCompactionStatus().compaction.value).toBeNull();

    await vi.advanceTimersByTimeAsync(4_000);
    await h.hooks.useSessionSelection().selectSession('c');
    await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
    expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running', startedAt: coldStartedAt });

    await h.hooks.useSessionSelection().selectSession('a');
    await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
    expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running', startedAt });

    h.compaction('a', 'completed');
    await vi.waitFor(() => expect(h.hooks.useCompactionStatus().compaction.value).toBeNull());

    await vi.advanceTimersByTimeAsync(5_000);
    const restartedAt = Date.now();
    h.compaction('a', 'started');
    expect(h.hooks.useCompactionStatus().compaction.value).toEqual({ status: 'running', startedAt: restartedAt });
    expect(restartedAt).toBeGreaterThan(startedAt + 15_000);
  } finally {
    vi.useRealTimers();
  }
});

it('mirrors pending_compaction from agent frames separately from queued prompts and cancels only that reservation', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & {
    compactSession: ReturnType<typeof vi.fn>;
    abortPrompt: ReturnType<typeof vi.fn>;
    submitPrompt: ReturnType<typeof vi.fn>;
  };
  api.compactSession = vi.fn().mockResolvedValue({ acceptedAs: 'queue' as const, promptId: 'p_compact' });
  api.abortPrompt = vi.fn().mockResolvedValue({ aborted: true });
  api.submitPrompt = vi.fn(echoPromptSubmit('queued'));
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  h.agent('a', agentState('running'));
  expect(h.hooks.useSessionActions().compact('keep decisions')).toBe('queued');
  await vi.waitFor(() => expect(h.hooks.useCompactionStatus().pendingCompaction.value).toEqual({ promptId: 'p_compact', instruction: 'keep decisions' }));
  expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);

  h.agent('a', agentState('running', { pendingCompaction: { promptId: 'p_compact', instruction: 'updated' } }));
  expect(h.hooks.useCompactionStatus().pendingCompaction.value).toEqual({ promptId: 'p_compact', instruction: 'updated' });

  await h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'queued prompt' }));
  const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
  const { promptId } = api.submitPrompt.mock.calls[0]![1] as { promptId: string };
  promptStore().setQueue('a', [{ promptId, content: [{ type: 'text', text: 'queued prompt' }], createdAt: AT }]);
  expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.id)).toEqual([promptId]);

  await expect(h.hooks.usePromptPipeline().cancelScheduledCompaction()).resolves.toBe(true);
  expect(api.abortPrompt).toHaveBeenCalledWith('a', 'p_compact');
  expect(h.hooks.useCompactionStatus().pendingCompaction.value).toBeUndefined();
  expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.id)).toEqual([promptId]);
});

it('keeps a message sent during a turn on the page once, in the queue, while the server is slow to answer', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & { submitPrompt: ReturnType<typeof vi.fn> };
  const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
  const answers: { accept: () => void; refuse: () => void }[] = [];
  api.submitPrompt = vi.fn((_sid: string, input: { promptId: string }) => new Promise((resolve, reject) => {
    answers.push({
      accept: () => resolve({ promptId: input.promptId, userMessageId: input.promptId, acceptedAs: 'queue' }),
      refuse: () => reject(new Error('refused')),
    });
  }));
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.agent('a', agentState('running'));
  const send = (text: string) => h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }));
  const queue = () => h.hooks.useQueuedPrompts().queued.value.map(({ text, sending }) => [text, sending === true]);
  const inConversation = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);

  const first = send('first');
  const second = send('second');
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  expect(queue()).toEqual([['first', true], ['second', true]]);
  expect(inConversation()).toEqual([]);

  answers[0]!.accept();
  await first;
  expect(queue()).toEqual([['first', true], ['second', true]]);

  const { promptId } = api.submitPrompt.mock.calls[0]![1] as { promptId: string };
  promptStore().setQueue('a', [{ promptId, content: [{ type: 'text', text: 'first' }], createdAt: AT }]);
  expect(queue()).toEqual([['first', false], ['second', true]]);

  answers[1]!.refuse();
  await expect(second).resolves.toBe('rejected');
  expect(queue()).toEqual([['first', false]]);

  promptStore().setQueue('a', []);
  expect(queue()).toEqual([]);
  expect(inConversation()).toEqual(['first']);
});

it('keeps accepted steer bubbles across the turn-to-compaction gap and compaction turns refresh', async () => {
  const h = await setup();
  const api = h.api as typeof h.api & { submitPrompt: ReturnType<typeof vi.fn> };
  api.submitPrompt = vi.fn(echoPromptSubmit('running'));
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.agent('a', agentState('running', { pendingCompaction: { promptId: 'p_compact' } }));

  await h.hooks.usePromptPipeline().steerPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'steer one' }));
  const hasSteer = () => h.hooks.useMainTranscript().turns.value.some((t) => t.text === 'steer one' && t.steered === true);
  expect(hasSteer()).toBe(true);

  h.agent('a', agentState('idle', { pendingCompaction: { promptId: 'p_compact' } }));
  await nextTick();
  expect(hasSteer()).toBe(true);

  h.agent('a', agentState('idle', { compacting: true, compactingStartedAt: Date.now() }));
  h.conversation('a', { type: 'turns', turns: [], has_more: false });
  await nextTick();
  expect(hasSteer()).toBe(true);

  h.conversation('a', { type: 'turns', turns: [], has_more: false });
  await nextTick();
  expect(hasSteer()).toBe(true);
});

it('refreshes workspace and active session skills with scoped reads when source dirs change', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true, ws2: true };
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'ws2', root: '/other', name: 'other', sessionCount: 0 },
  ];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/additional'],
    },
  });

  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledWith('ws1', expect.anything());
    expect(h.api.listSkills).toHaveBeenCalledWith('a', expect.anything());
  });
  const workspaceOptions = h.api.listSkillsForWorkspace.mock.calls.at(-1)![1] as ReadRequestOptions;
  const sessionOptions = h.api.listSkills.mock.calls.at(-1)![1] as ReadRequestOptions;
  expect(workspaceOptions.signal).toBe(h.scopes.workspaceReadScope.options('ws1').signal);
  expect(sessionOptions.signal).toBe(h.scopes.sessionReadScope.options('a').signal);

  h.workspace.selectWorkspace('ws2');
  await vi.waitFor(() => expect(workspaceOptions.signal?.aborted).toBe(true));
});

it('refreshes skills once when a local save responds before its workspace event', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  const current = workspacesStore().workspaces.find((workspace) => workspace.id === 'ws1')!;
  const updated = { ...current, additionalDirs: ['/rest-first'] };
  h.api.updateWorkspace.mockResolvedValue(updated);

  await expect(
    h.workspace.saveWorkspace({ id: 'ws1', additionalDirs: ['/rest-first'] }),
  ).resolves.toBe(true);
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1);
    expect(h.api.listSkills).toHaveBeenCalledTimes(1);
  });
  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1);
  expect(h.api.listSkills).toHaveBeenCalledTimes(1);
});

it('refreshes skills once when a workspace event precedes a local primary response', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  const current = {
    ...workspacesStore().workspaces.find((workspace) => workspace.id === 'ws1')!,
    additionalDirs: ['/primary'],
  };
  workspacesStore().workspaces = [current];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  const updated = { ...current, root: '/primary', additionalDirs: ['/workspace'] };
  const response = deferred<Awaited<ReturnType<KimiWebApi['setWorkspacePrimary']>>>();
  h.api.setWorkspacePrimary.mockReturnValue(response.promise);
  const saving = h.workspace.setWorkspacePrimary({ id: 'ws1', path: '/primary' });
  await vi.waitFor(() => expect(h.api.setWorkspacePrimary).toHaveBeenCalledOnce());

  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1);
    expect(h.api.listSkills).toHaveBeenCalledTimes(1);
  });
  response.resolve(updated);
  await expect(saving).resolves.toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1);
  expect(h.api.listSkills).toHaveBeenCalledTimes(1);
});

it('keeps the project recency floor following session activity once the client starts', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  const later = '2026-03-01T00:00:00.000Z';

  h.sessionsStore().updateSession('b', (session) => ({ ...session, updatedAt: later }));
  await nextTick();

  expect(workspacesStore().workspaceRecencyFloor.ws1).toBe(Date.parse(later));
});

it('leaves the open chat when another client removes its project', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'ws2', root: '/other', name: 'other', sessionCount: 1 },
  ];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.filesStore().selectedDiffPath = 'a.ts';

  h.event('', { type: 'workspaceDeleted', workspaceId: 'ws1', root: '/workspace' });

  expect(h.sessionsStore().activeSessionId).toBeUndefined();
  expect(h.stores.sessionShellStore().sessionLoading).toBe(false);
  expect(h.filesStore().selectedDiffPath).toBeNull();
  expect(workspacesStore().storedActiveWorkspaceId).toBe('ws2');
  expect(workspacesStore().workspaces.map((workspace) => workspace.id)).toEqual(['ws2']);
});

it('drops the projects of a removed host and moves off its draft', async () => {
  const h = await setup();
  const store = await addRemoteWorkspace();
  const { hostsStore } = await import('../../../src/renderer/client/stores/hosts');
  expect(h.workspace.openWorkspaceDraft('remote-ws')).toBe(true);
  expect(store.storedActiveWorkspaceId).toBe('remote-ws');

  hostsStore().applySnapshot([]);

  expect(store.workspaces.map((workspace) => workspace.id)).toEqual(['ws1']);
  expect(store.storedActiveWorkspaceId).toBe('ws1');
});

it('opens new chat drafts and existing projects through the client', async () => {
  const h = await setup();
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

  expect(h.workspace.openNewSessionDraft()).toBe(true);
  expect(h.sessionsStore().activeSessionId).toBeUndefined();

  expect(h.workspace.openMostRecentWorkspaceByRoot('/workspace')?.id).toBe('ws1');
  await vi.waitFor(() => expect(h.sessionsStore().activeSessionId).toBe('a'));
  expect(h.stores.sessionShellStore().mainView).toBe('chat');
  expect(h.workspace.openMostRecentWorkspaceByRoot('/missing')).toBeUndefined();
});

it('reloads stale workspace and session skills when revisiting a background workspace', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true, ws2: true };
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'ws2', root: '/other', name: 'other', sessionCount: 0 },
  ];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.modelsStore().loadSkillsForWorkspace('ws1');
  await h.modelsStore().loadSkillsForSession('a');
  h.workspace.selectWorkspace('ws2');
  await vi.waitFor(() => expect(h.activeWorkspaceId.value).toBe('ws2'));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/background'],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.api.listSkillsForWorkspace).not.toHaveBeenCalledWith('ws1', expect.anything());
  expect(h.api.listSkills).not.toHaveBeenCalledWith('a', expect.anything());

  h.workspace.selectWorkspace('ws1');
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledWith('ws1', expect.anything());
    expect(h.api.listSkills).toHaveBeenCalledWith('a', expect.anything());
  });
});

it('retries stale workspace skills after a roots refresh is cancelled by a workspace switch', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true, ws2: true };
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'ws2', root: '/other', name: 'other', sessionCount: 0 },
  ];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.modelsStore().loadSkillsForWorkspace('ws1');
  h.api.listSkillsForWorkspace.mockClear();
  const workspaceRequest = deferred<AppSkill[]>();
  h.api.listSkillsForWorkspace.mockReturnValueOnce(workspaceRequest.promise);

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/cancelled'],
    },
  });
  await vi.waitFor(() => expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1));
  h.workspace.selectWorkspace('ws2');
  await vi.waitFor(() => expect(h.activeWorkspaceId.value).toBe('ws2'));
  workspaceRequest.resolve([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.api.listSkillsForWorkspace.mockClear();

  h.workspace.selectWorkspace('ws1');
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledWith('ws1', expect.anything());
  });
});

it('retries stale session skills after a roots refresh is cancelled by a session switch', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.modelsStore().loadSkillsForSession('a');
  h.api.listSkills.mockClear();
  const sessionRequest = deferred<AppSkill[]>();
  h.api.listSkills.mockReturnValueOnce(sessionRequest.promise);

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/session-cancelled'],
    },
  });
  await vi.waitFor(() => expect(h.api.listSkills).toHaveBeenCalledTimes(1));
  const cancelledOptions = h.api.listSkills.mock.calls[0]![1] as ReadRequestOptions;
  await h.hooks.useSessionSelection().selectSession('b');
  await vi.waitFor(() => expect(cancelledOptions.signal?.aborted).toBe(true));
  sessionRequest.resolve([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.api.listSkills.mockClear();

  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => {
    expect(h.api.listSkills).toHaveBeenCalledWith('a', expect.anything());
  });
});

it('does not reuse stale in-flight skills requests after roots change', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.modelsStore().loadSkillsForWorkspace('ws1');
  await h.modelsStore().loadSkillsForSession('a');
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  const oldWorkspaceRequest = deferred<AppSkill[]>();
  const oldSessionRequest = deferred<AppSkill[]>();
  h.api.listSkillsForWorkspace.mockReturnValueOnce(oldWorkspaceRequest.promise);
  h.api.listSkills.mockReturnValueOnce(oldSessionRequest.promise);
  const oldWorkspaceLoad = h.modelsStore().loadSkillsForWorkspace(
    'ws1',
    h.scopes.workspaceReadScope.options('ws1'),
  );
  const oldSessionLoad = h.modelsStore().loadSkillsForSession(
    'a',
    h.scopes.sessionReadScope.options('a'),
  );

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/fresh'],
    },
  });
  oldWorkspaceRequest.resolve([{ name: 'stale-workspace' } as AppSkill]);
  oldSessionRequest.resolve([{ name: 'stale-session' } as AppSkill]);
  await Promise.all([oldWorkspaceLoad, oldSessionLoad]);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(2);
  expect(h.api.listSkills).toHaveBeenCalledTimes(2);
  expect(h.modelsStore().skillsByWorkspace.ws1?.map((skill) => skill.name)).not.toContain(
    'stale-workspace',
  );
  expect(h.modelsStore().skillsBySession.a?.map((skill) => skill.name)).not.toContain(
    'stale-session',
  );
});

it('retries failed skills refreshes for the same roots and dedupes after success', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  const updated = {
    id: 'ws1',
    root: '/workspace',
    name: 'workspace',
    sessionCount: 3,
    additionalDirs: ['/retry'],
  };
  h.api.listSkillsForWorkspace.mockRejectedValueOnce(new Error('workspace unavailable'));
  h.api.listSkills.mockRejectedValueOnce(new Error('session unavailable'));

  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(1);
    expect(h.api.listSkills).toHaveBeenCalledTimes(1);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(2);
    expect(h.api.listSkills).toHaveBeenCalledTimes(2);
  });
  expect(Object.prototype.hasOwnProperty.call(h.modelsStore().skillsByWorkspace, 'ws1')).toBe(true);
  expect(Object.prototype.hasOwnProperty.call(h.modelsStore().skillsBySession, 'a')).toBe(true);

  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.api.listSkillsForWorkspace).toHaveBeenCalledTimes(2);
  expect(h.api.listSkills).toHaveBeenCalledTimes(2);
});

it('refreshes the active session after trusting a workspace with invalidated roots', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: false };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  await h.modelsStore().loadSkillsForSession('a');
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  const updated = {
    id: 'ws1',
    root: '/workspace',
    name: 'workspace',
    sessionCount: 3,
    additionalDirs: ['/pending-trust'],
  };
  h.event('a', { type: 'workspaceUpdated', workspace: updated });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.api.listSkillsForWorkspace).not.toHaveBeenCalled();
  expect(h.api.listSkills).not.toHaveBeenCalled();

  await h.workspace.trustWorkspace('ws1');

  await vi.waitFor(() => {
    expect(h.api.listSkillsForWorkspace).toHaveBeenCalledWith('ws1');
    expect(h.api.listSkills).toHaveBeenCalledWith('a', expect.anything());
  });
});

it('does not refresh skills for metadata-only workspace updates', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: true };
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'renamed',
      sessionCount: 4,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(h.api.listSkillsForWorkspace).not.toHaveBeenCalled();
  expect(h.api.listSkills).not.toHaveBeenCalled();
});

it('does not refresh skills for untrusted or non-current workspaces', async () => {
  const h = await setup();
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  workspacesStore().trustByWorkspaceId = { ws1: false, ws2: true };
  workspacesStore().workspaces = [
    ...workspacesStore().workspaces,
    { id: 'ws2', root: '/other', name: 'other', sessionCount: 0 },
  ];
  await h.hooks.useSessionSelection().selectSession('a');
  await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();

  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/additional'],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.api.listSkillsForWorkspace).not.toHaveBeenCalled();
  expect(h.api.listSkills).not.toHaveBeenCalled();

  workspacesStore().trustByWorkspaceId = { ws1: true, ws2: true };
  h.workspace.selectWorkspace('ws2');
  await vi.waitFor(() => expect(h.activeWorkspaceId.value).toBe('ws2'));
  await vi.waitFor(() => expect(h.api.listSkillsForWorkspace).toHaveBeenCalledWith('ws2', expect.anything()));
  h.api.listSkillsForWorkspace.mockClear();
  h.api.listSkills.mockClear();
  h.event('a', {
    type: 'workspaceUpdated',
    workspace: {
      id: 'ws1',
      root: '/workspace',
      name: 'workspace',
      sessionCount: 3,
      additionalDirs: ['/additional'],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.api.listSkillsForWorkspace).not.toHaveBeenCalled();
  expect(h.api.listSkills).not.toHaveBeenCalled();
});
