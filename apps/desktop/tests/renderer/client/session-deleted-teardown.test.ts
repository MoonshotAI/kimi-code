import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi, startKimiClient } from '../../../src/renderer/client/client';
import {
  useConversations, useSessionAdmin, useSessionViews, useSideChat, useWorkspaceBoot,
} from '../../../src/renderer/client/composables';
import {
  agentStatesStore, approvalsStore, goalStore, sessionInfoStore, sessionListStore, sessionRuntimeStore, tasksStore,
} from '../../../src/renderer/client/stores';
import { appSession, appWorkspace, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AppSession, KimiEventHandlers, KimiWebApi, SessionsPage } from '../../../src/renderer/core/api';

const sessionId = 'session-1';
const session = appSession({
  id: sessionId,
  title: 'Session',
  workspaceId: 'workspace-1',
  model: 'model-1',
  lastPrompt: 'prompt',
  messageCount: 1,
});
const unsubscribeConversation = vi.fn();
const listSessions = vi.fn<KimiWebApi['listSessions']>();
const archiveSessions = vi.fn<KimiWebApi['archiveSessions']>();
let handlers: KimiEventHandlers;
let stop = () => {};

function reportWork(id: string, suffix: number) {
  handlers.onEvent({
    type: 'approvalRequested',
    sessionId: id,
    approval: {
      approvalId: 'a' + suffix, sessionId: id, toolCallId: 'tc-a' + suffix, toolName: 'Bash', action: 'run', display: {},
    },
  }, { sessionId: id });
  handlers.onTask?.(id, 'main', { taskId: 't' + suffix, kind: 'shell', state: 'running', detached: true });
  handlers.onAgentState?.(id, 'main', {
    status: 'running', compacting: false, planMode: false, swarmMode: false, towerMode: false,
  });
  handlers.onAgentGoal?.(id, 'main', {
    goalId: 'g' + suffix, objective: 'goal-' + suffix, status: 'active', turnsUsed: 1, tokensUsed: 1, wallClockMs: 100,
    budget: {
      tokenBudget: null, remainingTokens: null, turnBudget: null, remainingTurns: null,
      wallClockBudgetMs: null, remainingWallClockMs: null, overBudget: false,
    },
  });
}

function page(items: AppSession[]) {
  return { items, hasMore: false, nextPageToken: null, total: items.length };
}

beforeAll(async () => {
  vi.stubGlobal('WebSocket', vi.fn());
  listSessions.mockResolvedValue(page([session]));
  initClientApi(createFakeKimiWebApi({
    getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: null }),
    getConfig: async () => ({ providers: {}, defaultModel: 'model-1' }),
    listWorkspaces: async () => [appWorkspace('workspace-1', { root: '/workspace', sessionCount: 1 })],
    listSessions,
    archiveSessions,
    listSessionGroups: async () => ({
      groups: [{ workspaceId: 'workspace-1', sessions: [session], total: 1 }],
      hasMore: false, nextPageToken: null, total: 1,
    }),
    getSession: async (id) => id === sessionId ? session : appSession({ id, workspaceId: 'workspace-1' }),
    getGitStatus: async () => ({
      branch: '', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null,
    }),
    startBtw: async () => ({ agentId: 'agent-btw-1' }),
    connectEvents: (next) => {
      handlers = next;
      return { ...createFakeKimiWebApi().connectEvents(next), unsubscribeConversation };
    },
  }));
  stop = startKimiClient();
  await useWorkspaceBoot().load();
});

afterAll(() => {
  stop();
  resetClientApi();
});

describe('Kimi client — remote sessionDeleted teardown', () => {
  it('cleans session state and lists after a sessionDeleted event', async () => {
    expect(handlers).toBeDefined();
    const { sessions } = useSessionViews();
    await useSideChat().openSideChat();
    expect(useSideChat().sideChatVisible.value).toBe(true);
    expect(useConversations().auxiliaryConversations.getEntry(sessionId, 'agent-btw-1')).toBeDefined();
    handlers.onConversation?.(sessionId, 'agent-btw-1', {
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
    await vi.waitFor(() => expect(useSideChat().sideChatTurns.value).toHaveLength(1));

    const survivorId = 'session-survivor';

    reportWork(sessionId, 1);
    reportWork(survivorId, 2);
    handlers.onEvent({
      type: 'questionRequested', sessionId, question: { questionId: 'q1', sessionId, questions: [] },
    }, { sessionId });
    approvalsStore().markApprovalAnswered(sessionId, 'a1');
    sessionInfoStore().setObservedFolders(sessionId, [{ path: '/workspace', primary: true }]);
    sessionInfoStore().setObservedFolders(survivorId, [{ path: '/other', primary: true }]);
    sessionRuntimeStore().runtimeFor(sessionId);
    sessionRuntimeStore().runtimeFor(survivorId);
    sessionRuntimeStore().noteLastTurnReasonChange(sessionId);
    sessionRuntimeStore().noteLastTurnReasonChange(survivorId);

    expect(sessions.value.some((row) => row.id === sessionId)).toBe(true);
    expect(approvalsStore().approvalsBySession[sessionId]).toHaveLength(1);
    expect(approvalsStore().questionsBySession[sessionId]).toHaveLength(1);
    expect(approvalsStore().isApprovalAnswered(sessionId, 'a1')).toBe(true);
    expect(sessionInfoStore().rows(sessionId)).toHaveLength(1);
    expect(sessionRuntimeStore().peekRuntime(sessionId)).toBeDefined();
    expect(sessionRuntimeStore().lastTurnReasonChangeBySession[sessionId]).toBe(1);
    expect(tasksStore().tasksOf(sessionId, 'main')).toHaveLength(1);
    expect(agentStatesStore().stateOf(sessionId, 'main')).toBeDefined();
    expect(goalStore().goalBySession[sessionId]?.objective).toBe('goal-1');
    expect(goalStore().goalVersionBySession[sessionId]).toBe(1);

    sessionListStore().doneSessions = [{ ...session, archived: true }];
    const admin = useSessionAdmin();
    admin.clearSelection();
    listSessions.mockResolvedValue(page([session]));
    await admin.refresh();
    expect(admin.state.items.map((row) => row.id)).toEqual([sessionId]);
    admin.toggleSelection(sessionId, session.archived);
    expect(admin.state.selectedIds.has(sessionId)).toBe(true);
    expect(admin.selectedIdsByArchived(false)).toEqual([sessionId]);
    listSessions.mockResolvedValue(page([]));
    expect(unsubscribeConversation).not.toHaveBeenCalledWith(sessionId, ['agent-btw-1']);
    handlers.onEvent({ type: 'sessionDeleted', sessionId }, { sessionId });
    expect(sessionListStore().doneSessions).toEqual([]);
    expect(admin.state.items).toEqual([]);
    expect(admin.state.selectedIds.has(sessionId)).toBe(false);
    expect(admin.selectedIdsByArchived(false)).toEqual([]);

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

    expect(sessions.value.some((s) => s.id === sessionId)).toBe(false);
    expect(unsubscribeConversation).toHaveBeenCalledWith(sessionId, ['agent-btw-1']);
    expect(useSideChat().sideChatVisible.value).toBe(false);
    expect(useSideChat().sideChatTurns.value).toEqual([]);
    expect(useConversations().auxiliaryConversations.getEntry(sessionId, 'agent-btw-1')).toBeUndefined();
  });

  it('keeps the other selections and excludes the deleted row from a later batch', async () => {
    const admin = useSessionAdmin();
    const removed = appSession({ id: 'removed', workspaceId: 'workspace-1' });
    const open = appSession({ id: 'open', workspaceId: 'workspace-1' });
    const done = appSession({ id: 'done', workspaceId: 'workspace-1', archived: true });
    const rows = [open, removed, done];
    const visibleIds = () => admin.state.items.map((row) => row.id);
    admin.clearSelection();
    listSessions.mockResolvedValue(page(rows));
    admin.applyFilters({ workspaceIds: [], status: 'all', updatedFrom: '', updatedTo: '' });
    await vi.waitFor(() => expect(visibleIds()).toEqual(['open', 'removed', 'done']));
    for (const row of admin.state.items) admin.toggleSelection(row.id, row.archived);
    expect(admin.selectedIdsByArchived(false)).toEqual(['open', 'removed']);
    expect(admin.selectedIdsByArchived(true)).toEqual(['done']);

    const stale = deferred<SessionsPage>();
    listSessions.mockReturnValueOnce(stale.promise).mockResolvedValue(page([open, done]));
    const pending = admin.refresh();
    expect(admin.state.loading).toBe(true);
    handlers.onEvent({ type: 'sessionDeleted', sessionId: removed.id }, { sessionId: removed.id });
    expect(visibleIds()).toEqual(['open', 'done']);
    expect(admin.selectedIdsByArchived(true)).toEqual(['done']);
    stale.resolve(page(rows));
    await pending;

    expect(visibleIds()).toEqual(['open', 'done']);
    expect(admin.state.selectedIds).toEqual(new Set(['open', 'done']));
    expect(admin.selectedIdsByArchived(true)).toEqual(['done']);
    archiveSessions.mockResolvedValue({ results: [{ id: open.id, ok: true }], succeeded: 1, failed: 0 });
    listSessions.mockResolvedValue(page([{ ...open, archived: true }, done]));
    await admin.archiveSessions(admin.selectedIdsByArchived(false));
    expect(archiveSessions).toHaveBeenCalledExactlyOnceWith(['open']);
    expect(admin.selectedIdsByArchived(true)).toEqual(['done']);
  });
});
