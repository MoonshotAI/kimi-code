import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { nextTick } from 'vue';
import {
  DaemonApiError,
  type AppGoal,
  type AppSession,
  type KimiEventHandlers,
  type ManagedQuotaResult,
} from '../../../src/renderer/core/api';
import type { ConversationFrame } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../../src/renderer/client/client';
import { setSessionLifecycleHandlers } from '../../../src/renderer/client/client/sessionLifecycle';
import { useActiveSession, useActiveSkills, useApprovalActions, useConversationViews, useMainConversation, useManagedAccount, usePendingInteractions, usePromptPipeline, useQueuedPrompts, useSessionSelection, useSessionViews, useSidebarSessionLists, useWorkspaceBoot, useWorkspaceNavigation } from '../../../src/renderer/client/composables';
import { useSessionMutations } from '../../../src/renderer/client/composables/useSessionMutations';
import { authStore, modelsStore, sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { appSession, appWorkspace, sessionWorktree } from '../../../src/renderer/client/testing/worktreeFixtures';
import { createKimiI18n } from '../../../src/renderer/i18n';

const i18n = createKimiI18n({ locale: 'en' });
const AT = '2026-12-01T00:00:00.000Z';
const ALREADY_ANSWERED = 40902;
const rows: AppSession[] = ['asks', 'waits', 'queue', 'goal', 'moves', 'work', 'tree', 'late', 'flaky', 'away', 'kept', 'reread', 'burst', 'cleans', 'reads', 'stays', 'down'].map((id) => appSession({
  id, title: id, workspaceId: 'ws', cwd: '/ws', model: 'kimi-k3', lastPrompt: 'hello',
}));
const MODEL = { id: 'kimi-k3', model: 'kimi-k3', provider: 'managed:kimi-code', maxContextSize: 1000 };

const subscribe = vi.fn();
const unsubscribe = vi.fn();
const dismissQuestion = vi.fn();
const respondApproval = vi.fn();
const getSession = vi.fn();
const listModels = vi.fn();
const listProviders = vi.fn();
const getAuth = vi.fn();
const sessionWorktreeAction = vi.fn();
const switchManagedWorkspace = vi.fn();
const getUsage = vi.fn();
const logout = vi.fn();
let signedIn = false;
let events: KimiEventHandlers;
let stop = () => {};

function show(sessionId: string, frame: ConversationFrame): void {
  events.onConversation!(sessionId, 'main', frame);
}

function goal(over: Partial<AppGoal> = {}): AppGoal {
  return {
    goalId: 'g1', objective: 'Ship it', status: 'active', turnsUsed: 2, tokensUsed: 10, wallClockMs: 65_000,
    budget: {
      tokenBudget: null, remainingTokens: null, turnBudget: null, remainingTurns: null,
      wallClockBudgetMs: null, remainingWallClockMs: null, overBudget: false,
    },
    ...over,
  };
}

function refusal(code: number, msg: string): DaemonApiError {
  return new DaemonApiError({ code, msg, requestId: 'req-1' });
}

beforeAll(async () => {
  vi.stubGlobal('WebSocket', vi.fn());
  setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
  getSession.mockImplementation(async (id: string) => rows.find((row) => row.id === id)!);
  listModels.mockResolvedValue([MODEL]);
  listProviders.mockResolvedValue([]);
  getAuth.mockImplementation(async () => ({
    modelsReady: true, providersCount: 1, managedProvider: signedIn ? { status: 'authenticated' } : null,
  }));
  initClientApi(createFakeKimiWebApi({
    getAuth,
    listModels,
    listProviders,
    getSession,
    getConfig: async () => ({ providers: {}, defaultModel: 'kimi-k3' }) as never,
    getUserInfo: async () => ({ kind: 'error', message: 'offline' }),
    listManagedWorkspaces: async () => ({ kind: 'ok', workspaces: [] }),
    listWorkspaces: async () => [appWorkspace('ws', { root: '/ws', sessionCount: rows.length })],
    listSessionGroups: async () => ({
      groups: [{ workspaceId: 'ws', sessions: rows, total: rows.length }] as never,
      hasMore: false, nextPageToken: null, total: rows.length,
    }),
    listSkillsForWorkspace: async () => [{ name: 'review', description: 'Review a change', source: 'user', path: '/skills/review' }] as never,
    getFileUrl: (id) => `https://kimi.test/files/${id}`,
    getSessionMediaUrl: (sessionId, id) => `https://kimi.test/sessions/${sessionId}/media/${id}`,
    connectEvents: (handlers) => {
      events = handlers;
      return {
        subscribeConversation: subscribe,
        unsubscribeConversation: unsubscribe,
        setDebugContext: () => {},
        watchTaskOutput: () => {},
        unwatchTaskOutput: () => {},
        health: () => ({ connected: true, open: true, stale: false }),
        reconnect: () => {},
        close: () => {},
      } as never;
    },
    dismissQuestion,
    respondApproval,
    sessionWorktreeAction,
    switchManagedWorkspace,
    getUsage,
    logout,
  }));
  stop = startKimiClient();
  await useWorkspaceBoot().load();
});

beforeEach(() => {
  warningsStore().setWarnings([]);
  subscribe.mockClear();
  unsubscribe.mockClear();
});

afterAll(() => {
  stop();
  resetClientApi();
  resetKimiClientDeps();
  vi.unstubAllGlobals();
});

describe('what the open session is waiting for', () => {
  it('shows its questions and approvals, and which subagent asks, but not those of another session', async () => {
    await useSessionSelection().selectSession('asks');
    events.onTask!('asks', 'main', {
      taskId: 't1', kind: 'subagent', state: 'running', detached: false, agentId: 'agent-1', description: 'Check Windows',
    });
    events.onEvent({
      type: 'questionRequested',
      sessionId: 'asks',
      question: {
        questionId: 'q1', sessionId: 'asks', agentId: 'main', toolCallId: 'call-q',
        questions: [{
          id: 'db', question: 'Which database?', header: 'Database', body: 'Pick one', multiSelect: true, allowOther: true,
          otherLabel: 'Another', otherDescription: 'Type its name',
          options: [{ id: 'pg', label: 'Postgres', description: 'Known' }, { id: 'lite', label: 'SQLite' }],
        }],
      },
    }, { sessionId: 'asks' } as never);
    for (const [approvalId, agentId] of [['a1', 'agent-1'], ['a2', 'main']] as const) {
      events.onEvent({
        type: 'approvalRequested',
        sessionId: 'asks',
        approval: {
          approvalId, sessionId: 'asks', agentId, toolCallId: `call-${approvalId}`, toolName: 'Bash', action: 'run',
          display: { kind: 'command', command: `echo ${approvalId}` },
        },
      }, { sessionId: 'asks' } as never);
    }

    expect(usePendingInteractions().questions.value).toEqual([{
      questionId: 'q1', sessionId: 'asks', agentId: 'main', toolCallId: 'call-q',
      questions: [{
        id: 'db', question: 'Which database?', header: 'Database', body: 'Pick one', multiSelect: true, allowOther: true,
        otherLabel: 'Another', otherDescription: 'Type its name',
        options: [{ id: 'pg', label: 'Postgres', description: 'Known' }, { id: 'lite', label: 'SQLite', description: undefined }],
      }],
    }]);
    expect(usePendingInteractions().pendingApprovals.value).toMatchObject([
      { approvalId: 'a1', agentName: 'Check Windows', toolCallId: 'call-a1', block: { kind: 'shell', command: 'echo a1' } },
      { approvalId: 'a2', agentName: undefined, toolCallId: 'call-a2', block: { kind: 'shell', command: 'echo a2' } },
    ]);

    await useSessionSelection().selectSession('waits');
    expect(usePendingInteractions().questions.value).toEqual([]);
    expect(usePendingInteractions().pendingApprovals.value).toEqual([]);
  });

  it('keeps a question or an approval on screen when the server refuses, unless it was already answered elsewhere', async () => {
    const { dismissQuestion: skip, respondApproval: answer } = useApprovalActions();
    const ask = (questionId: string) => events.onEvent({
      type: 'questionRequested',
      sessionId: 'waits',
      question: { questionId, sessionId: 'waits', agentId: 'main', questions: [{ id: 'x', question: 'Go on?', options: [] }] },
    }, { sessionId: 'waits' } as never);
    const open = () => usePendingInteractions().questions.value.map((question) => question.questionId);
    await useSessionSelection().selectSession('waits');
    ask('q-refused');
    ask('q-gone');
    ask('q-fine');

    dismissQuestion.mockRejectedValueOnce(refusal(50001, 'disk full'));
    await skip('q-refused');
    expect(open()).toEqual(['q-refused', 'q-gone', 'q-fine']);
    expect(warningsStore().warnings).toHaveLength(1);

    dismissQuestion.mockRejectedValueOnce(refusal(ALREADY_ANSWERED, 'resolved'));
    await skip('q-gone');
    dismissQuestion.mockResolvedValueOnce({ outcome: 'dismissed', endedAt: AT });
    await Promise.all([skip('q-fine'), skip('q-fine')]);
    expect(open()).toEqual(['q-refused']);
    expect(warningsStore().warnings).toHaveLength(1);

    dismissQuestion.mockResolvedValueOnce({ outcome: 'dismissed', endedAt: AT });
    await skip('q-refused');
    expect(open()).toEqual([]);
    expect(dismissQuestion.mock.calls).toEqual([
      ['waits', 'q-refused'], ['waits', 'q-gone'], ['waits', 'q-fine'], ['waits', 'q-refused'],
    ]);

    events.onEvent({
      type: 'approvalRequested',
      sessionId: 'waits',
      approval: { approvalId: 'a9', sessionId: 'waits', agentId: 'main', toolCallId: 'c9', toolName: 'Bash', action: 'run', display: null },
    }, { sessionId: 'waits' } as never);
    show('waits', {
      type: 'turns', has_more: false,
      turns: [{
        turn_id: 't9', ordinal: 0, turn_number: 1, kind: 'agent', status: 'running', started_at: AT, steps: [],
        items: [{ type: 'tool_call', item_id: 'c9', status: 'running', stage: 'awaiting_approval', interaction_id: 'a9', name: 'Bash', created_at: AT, started_at: AT }],
      }],
    });
    respondApproval.mockRejectedValueOnce(refusal(50001, 'disk full'));
    await answer('a9', { decision: 'approved', scope: 'session' });
    expect(usePendingInteractions().pendingApprovals.value.map((approval) => approval.approvalId)).toEqual(['a9']);
    expect(warningsStore().warnings).toHaveLength(2);
    events.onConnectionChange(true);
    expect(useMainConversation().sessionExecutionState('waits')).toEqual({ turnId: 't9', status: 'paused' });
    respondApproval.mockResolvedValueOnce({ outcome: 'rejected', endedAt: AT });
    await answer('a9', { decision: 'rejected', feedback: 'use pnpm' });
    expect(useMainConversation().sessionExecutionState('waits')).toEqual({ turnId: 't9', status: 'paused', resolving: true });
    expect(usePendingInteractions().pendingApprovals.value).toEqual([]);
    expect(respondApproval).toHaveBeenLastCalledWith('waits', 'a9', {
      decision: 'rejected', scope: undefined, feedback: 'use pnpm', selectedLabel: undefined,
    });

    await useSessionSelection().selectSession('asks');
    useWorkspaceNavigation().openNewSessionDraft();
    await skip('q1');
    expect(dismissQuestion).toHaveBeenCalledTimes(4);
  });
});

describe('messages waiting in line', () => {
  it('shows every waiting message with its files, and lets only what can be rebuilt go back to the composer', async () => {
    await useSessionSelection().selectSession('queue');
    events.onAgentQueue!('queue', 'main', [
      {
        promptId: 'p1', createdAt: AT,
        content: [
          { type: 'text', text: 'Compare these' },
          { type: 'text', text: 'and report' },
          { type: 'file', fileId: 'f1', name: 'notes.pdf', mediaType: 'application/pdf', size: 9 },
          { type: 'image', source: { kind: 'file', fileId: 'f2' }, name: 'shot.png' },
          { type: 'video', source: { kind: 'sessionMedia', fileId: 'f3' }, name: 'clip.mp4' },
        ],
      },
      { promptId: 'p2', createdAt: AT, content: [{ type: 'image', source: { kind: 'url', url: 'https://example.com/a.png' } }] },
      {
        promptId: 'p3', createdAt: AT,
        content: [{ type: 'text', text: 'raw' }, { type: 'image', source: { kind: 'base64', mediaType: 'image/png', data: 'AAAA' } }],
        clientMetadata: { display_text: 'Look at this', edit_text: 'Look at [this]', kimi_code_composer: { version: 1 } },
      },
      { promptId: 'p4', createdAt: AT, content: [{ type: 'text', text: '/review' }], skills: [{ name: 'review' }] as never },
    ], []);

    expect(useQueuedPrompts().queued.value).toEqual([
      {
        id: 'p1', text: 'Compare these\nand report', attachmentCount: 3, editText: undefined, snapshot: undefined, editable: true,
        attachments: [
          { kind: 'file', url: 'https://kimi.test/files/f1', fileId: 'f1', name: 'notes.pdf', mediaType: 'application/pdf', size: 9 },
          { kind: 'image', url: 'https://kimi.test/files/f2', fileId: 'f2', name: 'shot.png' },
          { kind: 'video', url: 'https://kimi.test/sessions/queue/media/f3', fileId: 'f3', sessionId: 'queue', name: 'clip.mp4' },
        ],
      },
      {
        id: 'p2', text: '', attachmentCount: 1, editText: undefined, snapshot: undefined, editable: false,
        attachments: [{ kind: 'image', url: 'https://example.com/a.png', name: undefined }],
      },
      {
        id: 'p3', text: 'Look at this', attachmentCount: 1, editText: 'Look at [this]', snapshot: { version: 1 }, editable: true,
        attachments: [{ kind: 'image', url: 'data:image/png;base64,AAAA', name: undefined }],
      },
      { id: 'p4', text: '/review', attachmentCount: 0, editText: undefined, snapshot: undefined, editable: false, attachments: [] },
    ]);

    await useSessionSelection().selectSession('waits');
    expect(useQueuedPrompts().queued.value).toEqual([]);
  });
});

describe('goal, plan and subagents of the open session', () => {
  it('counts them in the header until the goal is reached', async () => {
    await useSessionSelection().selectSession('goal');
    events.onAgentGoal!('goal', 'main', goal());
    for (const [index, state] of (['completed', 'running'] as const).entries()) {
      events.onTask!('goal', 'main', {
        taskId: `m${index}`, kind: 'subagent', state, detached: false, agentId: `agent-m${index}`, description: `part ${index}`,
        parentToolCallId: 'call-swarm', swarmIndex: index,
      });
    }
    expect(useConversationViews().goal.value?.objective).toBe('Ship it');
    expect(useConversationViews().activationBadges.value).toEqual({
      plan: false, goal: { status: 'active', turnsUsed: 2, elapsedMs: 65_000 }, swarm: { done: 1, total: 2 },
    });

    show('goal', {
      type: 'turns',
      has_more: false,
      turns: [{
        turn_id: 't0', ordinal: 0, turn_number: 1, kind: 'agent', status: 'ended', outcome: 'completed', started_at: AT, steps: [],
        items: [{
          type: 'tool_call', item_id: 'call-plan', status: 'ended', created_at: AT, name: 'ExitPlanMode', input: {}, started_at: AT,
          display: { kind: 'plan_review', plan: '# Steps', path: '/ws/plan.md', review: { state: 'approved', selected_option: 'Fast' } },
        }],
      }],
    } as never);
    expect(useConversationViews().sessionPlans.value).toEqual({
      'call-plan': {
        toolCallId: 'call-plan', plan: '# Steps', path: '/ws/plan.md',
        review: { state: 'approved', selectedOption: 'Fast', feedback: undefined },
      },
    });

    events.onAgentGoal!('goal', 'main', goal({ status: 'complete' }));
    expect(useConversationViews().activationBadges.value.goal).toBeNull();
    await useSessionSelection().selectSession('waits');
    expect(useConversationViews().goal.value).toBeNull();
    expect(useConversationViews().sessionPlans.value).toEqual({});
    expect(useConversationViews().activationBadges.value.swarm).toBeNull();
  });

  it('offers the skills of the project for a new chat', async () => {
    useWorkspaceNavigation().openWorkspaceDraft('ws');
    await vi.waitFor(() => expect(useActiveSkills().skillsLoaded.value).toBe(true));
    expect(useActiveSession().activeSessionId.value).toBe('');
    expect(useActiveSkills().skills.value.map((skill) => skill.name)).toEqual(['review']);
    expect(useConversationViews().goal.value).toBeNull();
    expect(useQueuedPrompts().queued.value).toEqual([]);
    expect(useSessionViews().activeSessionArchived.value).toBe(false);
    expect(usePendingInteractions().pendingApprovals.value).toEqual([]);
  });
});

describe('changes made somewhere else', () => {
  it('moves a session to Done and back when another window archives and reopens it', async () => {
    await useSessionSelection().selectSession('moves');
    expect(useSessionViews().activeSessionArchived.value).toBe(false);
    events.onEvent({ type: 'sessionArchived', sessionId: 'moves', workspaceId: 'ws' }, { sessionId: 'moves' } as never);
    await vi.waitFor(() => expect(useSidebarSessionLists().doneSessions.value.map((row) => row.id)).toContain('moves'));
    expect(useSidebarSessionLists().flatSessions.value.map((row) => row.id)).not.toContain('moves');

    events.onEvent({ type: 'sessionRestored', sessionId: 'moves' }, { sessionId: 'moves' } as never);
    await vi.waitFor(() => expect(useSidebarSessionLists().flatSessions.value.map((row) => row.id)).toContain('moves'));
    expect(useSidebarSessionLists().doneSessions.value.map((row) => row.id)).not.toContain('moves');
  });

  it('closes the terminals of an archived session, but not when word of it arrives after the session was reopened', async () => {
    const onSessionDestroyed = vi.fn();
    setSessionLifecycleHandlers({ onSessionDestroyed });
    onTestFinished(() => setSessionLifecycleHandlers(null));
    const archive = () => events.onEvent({ type: 'sessionArchived', sessionId: 'moves', workspaceId: 'ws' }, { sessionId: 'moves' } as never);
    getSession.mockResolvedValueOnce({ ...rows.find((row) => row.id === 'moves')!, archived: true });
    archive();
    await vi.waitFor(() => expect(onSessionDestroyed.mock.calls).toEqual([['moves']]));

    events.onEvent({ type: 'sessionRestored', sessionId: 'moves' }, { sessionId: 'moves' } as never);
    await vi.waitFor(() => expect(useSidebarSessionLists().flatSessions.value.map((row) => row.id)).toContain('moves'));
    getSession.mockClear();
    archive();
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(1));
    await nextTick();
    await getSession.mock.results[0]!.value;
    await new Promise<void>((resolve) => { queueMicrotask(resolve); });
    expect(onSessionDestroyed).toHaveBeenCalledTimes(1);
    expect(useSidebarSessionLists().flatSessions.value.map((row) => row.id)).toContain('moves');
  });

  const listed = (): string[] => useSidebarSessionLists().flatSessions.value.map((row) => row.id);
  const row = (id: string): AppSession => rows.find((entry) => entry.id === id)!;
  const update = (id: string, archived: boolean): void =>
    events.onEvent(
      {
        type: 'sessionWorkChanged',
        sessionId: id,
        busy: false,
        mainTurnActive: false,
        session: { ...row(id), archived, title: `${id} renamed` },
      },
      { sessionId: id } as never,
    );
  const archiveThenReopen = async (id: string): Promise<void> => {
    events.onEvent({ type: 'sessionArchived', sessionId: id, workspaceId: 'ws' }, {
      sessionId: id,
    } as never);
    await vi.waitFor(() => expect(listed()).not.toContain(id));
    events.onEvent({ type: 'sessionRestored', sessionId: id }, { sessionId: id } as never);
    await vi.waitFor(() => expect(listed()).toContain(id));
    getSession.mockClear();
  };
  const settledExceptHeld = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    await nextTick();
  };
  const settled = async (): Promise<void> => {
    for (const asked of getSession.mock.results) await Promise.resolve(asked.value).catch(() => undefined);
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    await nextTick();
  };

  it('keeps a reopened session in the list when an update from before the reopening says it is archived', async () => {
    await archiveThenReopen('late');
    update('late', true);
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(1));
    await settled();
    expect(listed()).toContain('late');
    expect(sessionsStore().sessions.find((entry) => entry.id === 'late')).toMatchObject({
      archived: false,
      title: 'late renamed',
    });
  });

  it('takes a reopened session out of the list when an update says it was archived again, even if asking the server fails once', async () => {
    await archiveThenReopen('flaky');
    getSession.mockRejectedValueOnce(new Error('offline'));
    getSession.mockResolvedValueOnce({ ...row('flaky'), archived: true });
    update('flaky', true);
    await vi.waitFor(() => expect(listed()).not.toContain('flaky'), { timeout: 3000 });
    expect(useSidebarSessionLists().doneSessions.value.map((entry) => entry.id)).toContain('flaky');
  });

  it('takes a session out of the list when the first word that it was archived elsewhere is an update', async () => {
    getSession.mockClear();
    update('away', true);
    await vi.waitFor(() => expect(listed()).not.toContain('away'));
    expect(getSession).not.toHaveBeenCalled();
  });

  it('puts a session that is listed as archived back when it was reopened elsewhere, and asks the server only while the two disagree', async () => {
    sessionsStore().updateSession('kept', (entry) => ({ ...entry, archived: true }));
    expect(listed()).not.toContain('kept');
    getSession.mockClear();
    update('kept', true);
    await settled();
    expect(getSession).not.toHaveBeenCalled();

    getSession.mockResolvedValueOnce({ ...row('kept'), archived: true });
    update('kept', false);
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(1));
    await settled();
    expect(listed()).not.toContain('kept');

    events.onEvent({ type: 'sessionRestored', sessionId: 'kept' }, { sessionId: 'kept' } as never);
    await vi.waitFor(() => expect(listed()).toContain('kept'));
    getSession.mockClear();
    update('kept', false);
    await settled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it('keeps a reopened session in the list when a reading of its row from before the reopening arrives late', async () => {
    await archiveThenReopen('reread');
    let answer: ((session: AppSession) => void) | undefined;
    getSession.mockImplementationOnce(
      () =>
        new Promise<AppSession>((resolve) => {
          answer = resolve;
        }),
    );
    useSessionMutations().scheduleSessionRowRefresh('reread');
    await vi.waitFor(() => expect(answer).toBeDefined());
    answer!({ ...row('reread'), archived: true, archivedAt: AT });
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
    await settled();
    expect(listed()).toContain('reread');
  });

  it('asks the server once at a time for a session, once more for updates that came meanwhile, and cleans up when that one archives it', async () => {
    await archiveThenReopen('burst');
    const onSessionDestroyed = vi.fn();
    setSessionLifecycleHandlers({ onSessionDestroyed });
    onTestFinished(() => setSessionLifecycleHandlers(null));
    let answer: ((session: AppSession) => void) | undefined;
    getSession.mockImplementationOnce(() => new Promise<AppSession>((resolve) => { answer = resolve; }));
    getSession.mockResolvedValueOnce({ ...row('burst'), archived: true });
    update('burst', true);
    update('burst', true);
    update('burst', true);
    await vi.waitFor(() => expect(answer).toBeDefined());
    await settledExceptHeld();
    expect(getSession).toHaveBeenCalledTimes(1);
    answer!({ ...row('burst'), archived: false });
    await vi.waitFor(() => expect(listed()).not.toContain('burst'));
    await settled();
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(onSessionDestroyed.mock.calls).toEqual([['burst']]);
  });

  it('cleans up after a session once when an update is the first word that it was archived elsewhere', async () => {
    const onSessionDestroyed = vi.fn();
    setSessionLifecycleHandlers({ onSessionDestroyed });
    onTestFinished(() => setSessionLifecycleHandlers(null));
    update('cleans', true);
    await vi.waitFor(() => expect(listed()).not.toContain('cleans'));
    await settled();
    expect(onSessionDestroyed.mock.calls).toEqual([['cleans']]);
  });

  it('takes a session out of the list and cleans up when a reading of its row says it was archived elsewhere', async () => {
    const onSessionDestroyed = vi.fn();
    setSessionLifecycleHandlers({ onSessionDestroyed });
    onTestFinished(() => setSessionLifecycleHandlers(null));
    getSession.mockResolvedValueOnce({ ...row('reads'), archived: true, archivedAt: AT });
    useSessionMutations().scheduleSessionRowRefresh('reads');
    await vi.waitFor(() => expect(listed()).not.toContain('reads'));
    await settled();
    expect(onSessionDestroyed.mock.calls).toEqual([['reads']]);
  });

  it('puts a session that is listed as archived back when it was reopened elsewhere, even if asking the server fails once', async () => {
    sessionsStore().updateSession('stays', (entry) => ({ ...entry, archived: true }));
    getSession.mockRejectedValueOnce(new Error('offline'));
    getSession.mockResolvedValueOnce({ ...row('stays'), archived: false });
    update('stays', false);
    await vi.waitFor(() => expect(listed()).toContain('stays'), { timeout: 3000 });
  });

  it('leaves a session that is listed as archived as it was when the server cannot be asked whether it was reopened', async () => {
    sessionsStore().updateSession('down', (entry) => ({ ...entry, archived: true }));
    getSession.mockClear();
    getSession.mockRejectedValueOnce(new Error('offline'));
    getSession.mockRejectedValueOnce(new Error('offline'));
    getSession.mockRejectedValueOnce(new Error('offline'));
    update('down', false);
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(3), { timeout: 4000 });
    await settled();
    expect(sessionsStore().sessions.find((entry) => entry.id === 'down')).toMatchObject({ archived: true });
    expect(listed()).not.toContain('down');
  });

  it('reads models, providers and sign-in again when the model list changes on the server', async () => {
    listModels.mockClear();
    listProviders.mockClear();
    getAuth.mockClear();
    listModels.mockResolvedValue([MODEL, { ...MODEL, id: 'kimi-k4', model: 'kimi-k4' }]);
    events.onEvent({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '' } as never);
    await vi.waitFor(() => expect(modelsStore().models.map((model) => model.id)).toEqual(['kimi-k3', 'kimi-k4']));
    expect(listProviders).toHaveBeenCalledTimes(1);
    expect(getAuth).toHaveBeenCalledTimes(1);
  });

  it('keeps following a session in the background while anyone still holds it, however many others are opened', async () => {
    const openOthers = async () => {
      for (const id of ['asks', 'waits', 'goal', 'moves', 'tree']) await useSessionSelection().selectSession(id);
    };
    const followed = () => !unsubscribe.mock.calls.some(([sessionId]) => sessionId === 'work');
    const first = useMainConversation().retainSessionExecution('work');
    expect(subscribe.mock.calls.map((call) => call.slice(0, 2))).toEqual([['work', 'main']]);
    show('work', { type: 'turns', turns: [], has_more: false });
    await first.ready;
    const second = useMainConversation().retainSessionExecution('work');
    first();
    first();
    await openOthers();
    expect(followed()).toBe(true);
    second();
    await openOthers();
    expect(followed()).toBe(false);
  });
});

describe('worktree of a session', () => {
  it('asks the server for each way to finish a failed setup and shows the answer', async () => {
    await useSessionSelection().selectSession('tree');
    const { runSessionWorktreeAction } = usePromptPipeline();
    const { activeSessionWorktree } = useActiveSession();
    const setup = (status: 'running' | 'failed' | 'ready') => ({ ...rows.find((row) => row.id === 'tree')!, worktree: sessionWorktree(status) });
    sessionWorktreeAction.mockResolvedValueOnce(setup('failed'));
    await expect(runSessionWorktreeAction('tree', 'retry', { sourceBranch: 'topic' } as never)).resolves.toBe(true);
    expect(activeSessionWorktree.value?.setup?.status).toBe('failed');
    sessionWorktreeAction.mockResolvedValue(setup('ready'));
    await runSessionWorktreeAction('tree', 'cancel');
    await runSessionWorktreeAction('tree', 'recreate');
    expect(activeSessionWorktree.value?.setup?.status).toBe('ready');
    sessionWorktreeAction.mockRejectedValueOnce(refusal(50001, 'disk full'));
    await expect(runSessionWorktreeAction('tree', 'useLocal')).resolves.toBe(false);
    expect(sessionWorktreeAction.mock.calls).toEqual([
      ['tree', 'retry', { sourceBranch: 'topic' }],
      ['tree', 'cancel', undefined],
      ['tree', 'recreate', undefined],
      ['tree', 'useLocal', undefined],
    ]);
    expect(warningsStore().warnings).toHaveLength(1);
    expect(activeSessionWorktree.value?.setup?.status).toBe('ready');
  });
});

describe('signed-in Kimi account', () => {
  it('refuses to switch the account workspace while a Kimi session is working, and signs out when the seat is gone', async () => {
    signedIn = true;
    await authStore().checkAuth();
    events.onEvent({ type: 'sessionWorkChanged', sessionId: 'work', busy: true, mainTurnActive: true }, { sessionId: 'work' } as never);
    await expect(useManagedAccount().switchManagedWorkspace({ kind: 'personal' })).resolves.toEqual({
      ok: false, message: 'Finish or stop the active response before switching workspaces.',
    });
    events.onEvent({ type: 'sessionWorkChanged', sessionId: 'work', busy: false, mainTurnActive: false }, { sessionId: 'work' } as never);
    const waiting = { promptId: 'p9', createdAt: AT, content: [{ type: 'text' as const, text: 'next' }] };
    events.onAgentQueue!('queue', 'main', [waiting], []);
    await expect(useManagedAccount().switchManagedWorkspace({ kind: 'personal' })).resolves.toMatchObject({ ok: false });
    expect(switchManagedWorkspace).not.toHaveBeenCalled();

    events.onAgentQueue!('queue', 'main', [], []);
    switchManagedWorkspace.mockResolvedValueOnce({ kind: 'error', message: 'Not now', errorCode: 'upstream' });
    await expect(useManagedAccount().switchManagedWorkspace({ kind: 'personal' }, 'Me')).resolves.toEqual({ ok: false, errorCode: 'upstream', message: 'Not now' });
    expect(switchManagedWorkspace).toHaveBeenCalledExactlyOnceWith({ kind: 'personal' });

    const failed: ManagedQuotaResult = { kind: 'error', message: 'later', errorCode: 'upstream' };
    getUsage.mockResolvedValueOnce(failed);
    await expect(useManagedAccount().getUsage()).resolves.toEqual(failed);
    expect(authStore().businessMembershipRevokedOpen).toBe(false);

    logout.mockImplementation(async () => { signedIn = false; return { loggedOut: true }; });
    getUsage.mockResolvedValueOnce({ ...failed, errorCode: 'REASON_BUSINESS_MEMBER_REMOVED' });
    await useManagedAccount().getUsage();
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    await vi.waitFor(() => expect(logout).toHaveBeenCalledExactlyOnceWith({ reason: 'revoked' }));
    await expect(authStore().acknowledgeBusinessMembershipRevoked()).resolves.toBe(true);
    await nextTick();
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
    expect(authStore().signedIn).toBe(false);

    getUsage.mockResolvedValueOnce({ ...failed, errorCode: 'REASON_BUSINESS_MEMBER_REMOVED' });
    await useManagedAccount().getUsage();
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
  });
});
