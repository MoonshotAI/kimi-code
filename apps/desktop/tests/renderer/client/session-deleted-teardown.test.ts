
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSession,
  AppSessionSnapshot,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';

function listedOf(s: AppSession): AppSession {
  return { ...s, lastPrompt: s.lastPrompt ?? 'prompt' };
}

const clientApiMock: Record<string, unknown> = {};

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(clientApiMock as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

const sessionId = 'session-1';

const session: AppSession = {
  id: sessionId,
  title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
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
    turnCount: 1,
  },
  messageCount: 1,
  workspaceId: 'workspace-1',
};

const initialSnapshot: AppSessionSnapshot = {
  asOfSeq: 10,
  epoch: 'epoch-1',
  session,
  messages: [
    {
      id: 'message-1',
      sessionId,
      role: 'assistant',
      content: [{ type: 'text', text: 'seed' }],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  hasMoreMessages: false,
  inFlightTurn: null,
  subagents: [],
  pendingApprovals: [],
  pendingQuestions: [],
};

describe('useKimiWebClient — remote sessionDeleted teardown', () => {
  it('cleans session state and lists after a sessionDeleted event', async () => {
    vi.resetModules();
    const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
    initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
    vi.stubGlobal('WebSocket', class {});

    let handlers: KimiEventHandlers | undefined;
    const unsubscribeConversationMock: KimiEventConnection['unsubscribeConversation'] = vi.fn();
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn(),
      unsubscribeConversation: unsubscribeConversationMock,
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    const api: Partial<KimiWebApi> = {
      getAuth: vi.fn(async () => ({ modelsReady: true, providersCount: 1, managedProvider: null })),
      getHealth: vi.fn(async () => ({ status: 'ok', uptimeSec: 1 })),
      getMeta: vi.fn(async () => ({
        serverVersion: '0.0.0',
        serverId: 'server-1',
        startedAt: '2026-01-01T00:00:00.000Z',
        capabilities: {},
        openInApps: [],
        dangerousBypassAuth: false,
        backend: 'v2',
      })),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'model-1' })),
      listModels: vi.fn(async () => []),
      listProviders: vi.fn(async () => []),
      listWorkspaces: vi.fn(async () => [
        { id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: 1 },
      ]),
      getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn(async () => ({ items: [session], hasMore: false, nextPageToken: null, total: 1 })),
      listSessionGroups: vi.fn(async () => ({
        groups: [
          {
            workspaceId: 'workspace-1',
            sessions: [listedOf(session)],
            total: 1,
          },
        ],
        hasMore: false,
        nextPageToken: null,
        total: 1,
      })),
      getSessionSnapshot: vi.fn(async () => initialSnapshot),
      getSessionGoal: vi.fn(async () => null),
      getSessionWarnings: vi.fn(async () => []),
      getGitStatus: vi.fn(async () => ({
        branch: '',
        ahead: 0,
        behind: 0,
        entries: {},
        additions: 0,
        deletions: 0,
        pullRequest: null,
      })),
      listSkills: vi.fn(async () => []),
      listSkillsForWorkspace: vi.fn(async () => []),
      startBtw: vi.fn(async () => ({ agentId: 'agent-btw-1' })),
      getFileUrl: (fileId) => `file:${fileId}`,
      connectEvents: vi.fn((nextHandlers) => {
        handlers = nextHandlers;
        return connection;
      }),
    };
    for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
    Object.assign(clientApiMock, api);

    try {
      const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
      startKimiClient();
      const client = useKimiWebClient();
      const hooks = await import('../../../src/renderer/client/composables');
      await client.load();
      expect(handlers).toBeDefined();

      await hooks.useSideChat().openSideChat();
      expect(hooks.useSideChat().sideChatVisible.value).toBe(true);
      expect(hooks.useConversations().auxiliaryConversations.getEntry(sessionId, 'agent-btw-1')).toBeDefined();
      handlers!.onConversation?.(sessionId, 'agent-btw-1', {
        type: 'turns',
        turns: [{
          turn_id: 't0',
          ordinal: 0,
          turn_number: 1,
          kind: 'agent',
          status: 'ended',
          outcome: 'completed',
          started_at: '2026-01-01T00:00:01.000Z',
          steps: [],
          items: [{
            type: 'user_message',
            item_id: 'prompt-btw-1',
            status: 'ended',
            outcome: 'completed',
            created_at: '2026-01-01T00:00:01.000Z',
            placement: 'opener',
            prompt_ids: ['prompt-btw-1'],
            origin: { kind: 'user' },
            text: 'side question',
            attachments: [],
            skills: [],
          }],
        }],
        has_more: false,
      });
      await vi.waitFor(() => expect(hooks.useSideChat().sideChatTurns.value).toHaveLength(1));

      const { sessionListStore } = await import('../../../src/renderer/client/stores/sessionList');
      const { approvalsStore } = await import('../../../src/renderer/client/stores/approvals');
      const { tasksStore } = await import('../../../src/renderer/client/stores/tasks');
      const { agentStatesStore } = await import('../../../src/renderer/client/stores/agentStates');
      const { goalStore } = await import('../../../src/renderer/client/stores/goal');
      const { sessionRuntimeStore } = await import('../../../src/renderer/client/stores/sessionRuntime');
      const { sessionInfoStore } = await import('../../../src/renderer/client/stores/sessionInfo');
      const survivorId = 'session-survivor';

      approvalsStore().setSessionApprovals(sessionId, [{
        approvalId: 'a1',
        sessionId,
        toolCallId: 'tc-a1',
        toolName: 'Bash',
        action: 'run',
        display: {},
      }]);
      approvalsStore().setSessionQuestions(sessionId, [{ questionId: 'q1', sessionId, questions: [] }]);
      approvalsStore().markApprovalAnswered(sessionId, 'a1');
      approvalsStore().setSessionApprovals(survivorId, [{
        approvalId: 'a2',
        sessionId: survivorId,
        toolCallId: 'tc-a2',
        toolName: 'Bash',
        action: 'run',
        display: {},
      }]);
      tasksStore().upsertTask(sessionId, 'main', { taskId: 't1', kind: 'shell', state: 'running', detached: true });
      tasksStore().upsertTask(survivorId, 'main', { taskId: 't2', kind: 'shell', state: 'running', detached: true });
      agentStatesStore().setState(sessionId, 'main', {
        status: 'running',
        compacting: false,
        planMode: false,
        swarmMode: false,
        towerMode: false,
      });
      agentStatesStore().setState(survivorId, 'main', {
        status: 'running',
        compacting: false,
        planMode: false,
        swarmMode: false,
        towerMode: false,
      });
      goalStore().applyGoalFrame(sessionId, { objective: 'goal-1', status: 'active', turnsUsed: 1, wallClockMs: 100 });
      goalStore().applyGoalFrame(survivorId, { objective: 'goal-2', status: 'active', turnsUsed: 1, wallClockMs: 100 });
      sessionInfoStore().setObservedFolders(sessionId, [{ path: '/workspace', primary: true }]);
      sessionInfoStore().setObservedFolders(survivorId, [{ path: '/other', primary: true }]);
      sessionRuntimeStore().runtimeFor(sessionId);
      sessionRuntimeStore().runtimeFor(survivorId);
      sessionRuntimeStore().noteLastTurnReasonChange(sessionId);
      sessionRuntimeStore().noteLastTurnReasonChange(survivorId);

      sessionListStore().doneSessions = [{ ...session, archived: true }];
      hooks.useSessionAdmin().state.items.push(listedOf(session));
      hooks.useSessionAdmin().state.selectedIds.add(sessionId);
      handlers!.onEvent({ type: 'sessionDeleted', sessionId }, { sessionId });
      expect(sessionListStore().doneSessions).toEqual([]);
      expect(hooks.useSessionAdmin().state.items).toEqual([]);
      expect(hooks.useSessionAdmin().state.selectedIds.has(sessionId)).toBe(false);

      expect(approvalsStore().approvalsBySession[sessionId]).toBeUndefined();
      expect(approvalsStore().questionsBySession[sessionId]).toBeUndefined();
      expect(approvalsStore().isApprovalAnswered(sessionId, 'a1')).toBe(false);
      expect(approvalsStore().approvalsBySession[survivorId]).toHaveLength(1);
      expect(tasksStore().tasksOf(sessionId, 'main')).toEqual([]);
      expect(tasksStore().tasksOf(survivorId, 'main')).toHaveLength(1);
      expect(agentStatesStore().stateOf(sessionId, 'main')).toBeUndefined();
      expect(agentStatesStore().stateOf(survivorId, 'main')?.status).toBe('running');
      expect(goalStore().goalBySession[sessionId]).toBeUndefined();
      expect(goalStore().goalVersionBySession[sessionId]).toBeUndefined();
      expect(goalStore().goalBySession[survivorId]?.objective).toBe('goal-2');
      expect(goalStore().goalVersionBySession[survivorId]).toBe(1);
      expect(sessionInfoStore().rows(sessionId)).toEqual([]);
      expect(sessionInfoStore().rows(survivorId)).toHaveLength(1);
      expect(sessionRuntimeStore().peekRuntime(sessionId)).toBeUndefined();
      expect(sessionRuntimeStore().lastTurnReasonChangeBySession[sessionId]).toBeUndefined();
      expect(sessionRuntimeStore().peekRuntime(survivorId)).toBeDefined();
      expect(sessionRuntimeStore().lastTurnReasonChangeBySession[survivorId]).toBe(1);

      expect(hooks.useSessionViews().sessions.value.some((s) => s.id === sessionId)).toBe(false);
      expect(unsubscribeConversationMock).toHaveBeenCalledWith(sessionId, ['agent-btw-1']);
      expect(hooks.useSideChat().sideChatVisible.value).toBe(false);
      expect(hooks.useSideChat().sideChatTurns.value).toEqual([]);
      expect(hooks.useConversations().auxiliaryConversations.getEntry(sessionId, 'agent-btw-1')).toBeUndefined();
    } finally {
      connection.close();
    }
  });
});
