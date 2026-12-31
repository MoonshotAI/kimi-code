// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppPluginPermissionScope, AppSession, KimiWebApi } from '../../../src/renderer/core/api';
import type { ConversationFrame, ConversationItem } from '../../../src/renderer/core/conversation';
import {
  configureUiPluginHostDelegates,
  notifyPluginConversationFrame,
  openPluginPage,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainConversation } from '../../../src/renderer/client/composables/useMainConversation';
import { useSessionViews } from '../../../src/renderer/client/composables/useSessionViews';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { goalStore } from '../../../src/renderer/client/stores/goal';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionInfoStore } from '../../../src/renderer/client/stores/sessionInfo';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { agentState } from './agentFrames';
import {
  closePluginBench,
  connectPlugin,
  diagnosticsOf,
  eventually,
  resetPluginBench,
  sessionRow,
  type PluginConnection,
} from './uiPluginBench';

let connection: PluginConnection;

function bench(scripted: Record<string, unknown> = {}): void {
  connection = resetPluginBench(scripted as Partial<KimiWebApi>);
}

async function plugin(...scopes: AppPluginPermissionScope[]) {
  return (await connectPlugin({ id: 'board', permissions: { scopes } })).ctx;
}

beforeEach(() => {
  bench();
});

afterEach(() => {
  closePluginBench();
});

const pullRequest = { number: 42, state: 'open' as const, url: 'https://git.example.com/pull/42' };
const goal = {
  goalId: 'goal-1',
  objective: 'Ship the board',
  status: 'active' as const,
  turnsUsed: 2,
  tokensUsed: 900,
  wallClockMs: 1000,
  budget: {
    tokenBudget: null,
    remainingTokens: null,
    turnBudget: null,
    remainingTurns: null,
    wallClockBudgetMs: null,
    remainingWallClockMs: null,
    overBudget: false,
  },
};

describe('a plugin reads sessions', () => {
  it('sees the open session with its live model, goal and token use', async () => {
    sessionsStore().sessions = [
      sessionRow('other', { model: 'model-b' }),
      sessionRow('here', { title: 'Fix login', busy: true, mainTurnActive: true, pendingInteraction: 'approval' }),
    ];
    modelsStore().models = [
      { id: 'model-b', provider: 'p', model: 'b', displayName: 'Model B', maxContextSize: 256000, capabilities: ['image_in'] },
    ];
    agentStatesStore().setState('here', 'main', { status: 'running', model: 'model-b' } as never);
    agentStatesStore().setUsage('here', 'main', { contextTokens: 5200, contextLimit: 200_000 });
    goalStore().applyGoalFrame('here', goal);
    const ctx = await plugin('session:read');

    const expected = {
      id: 'here',
      title: 'Fix login',
      workspaceId: 'ws-alpha',
      cwd: '/work/alpha',
      activity: 'turn',
      pendingInteraction: 'approval',
      pendingInteractions: [],
      modes: {
        planMode: false,
        permissionMode: 'manual',
        thinking: 'off',
        swarmMode: false,
        towerMode: false,
      },
      worktree: null,
      todos: [],
      model: { id: 'model-b', displayName: 'Model B', maxContextSize: 256000, capabilities: ['image_in'] },
      goal,
      tokens: { used: 5200, max: 200_000 },
    };
    await expect(ctx.session.getCurrent()).resolves.toEqual(expected);
    await expect(ctx.session.get('here')).resolves.toEqual(expected);
    await expect(ctx.session.get('other')).resolves.toMatchObject({
      id: 'other',
      activity: 'idle',
      goal: null,
      tokens: { used: 1200, max: 256000 },
    });
  });

  it('falls back to the stored model and limits when nothing live is known', async () => {
    sessionsStore().sessions = [sessionRow('here', { busy: true })];
    const ctx = await plugin('session:read');
    await expect(ctx.session.getCurrent()).resolves.toMatchObject({
      activity: 'background',
      pendingInteraction: 'none',
      model: { id: 'model-a', displayName: 'model-a', maxContextSize: 64000, capabilities: [] },
      goal: null,
      tokens: { used: 1200, max: 64000 },
    });
  });

  it('loads a session that is not in the sidebar and answers null for one that is gone', async () => {
    const stored: Record<string, AppSession> = {
      away: sessionRow('away', { title: 'Elsewhere', workspaceId: undefined, busy: true }),
      asking: sessionRow('asking', { workspaceId: 'ws-beta', mainTurnActive: true, busy: true, pendingInteraction: 'question' }),
      quiet: sessionRow('quiet'),
    };
    const getSession = vi.fn(async (id: string) => {
      if (stored[id] === undefined) throw new Error('Session not found');
      return stored[id];
    });
    bench({ getSession });
    const ctx = await plugin('session:read');

    await expect(ctx.session.get('away')).resolves.toEqual({
      id: 'away',
      title: 'Elsewhere',
      workspaceId: '',
      cwd: '/work/alpha',
      activity: 'background',
      pendingInteraction: 'none',
      pendingInteractions: [],
      modes: {
        planMode: false,
        permissionMode: 'manual',
        thinking: 'off',
        swarmMode: false,
        towerMode: false,
      },
      worktree: null,
      todos: [],
      model: { id: 'model-a', displayName: 'model-a', maxContextSize: 64000, capabilities: [] },
      goal: null,
      tokens: { used: 1200, max: 64000 },
    });
    expect(getSession.mock.calls).toEqual([['away', { background: true }]]);
    await expect(ctx.session.get('missing')).resolves.toBeNull();
    await expect(ctx.session.get('')).resolves.toBeNull();
    expect(getSession).toHaveBeenCalledTimes(2);
    await expect(ctx.session.get('asking')).resolves.toMatchObject({
      workspaceId: 'ws-beta',
      activity: 'turn',
      pendingInteraction: 'question',
    });
    await expect(ctx.session.get('quiet')).resolves.toMatchObject({ activity: 'idle', pendingInteraction: 'none' });

    sessionsStore().activeSessionId = '';
    await expect(ctx.session.getCurrent()).resolves.toBeNull();
    await expect(ctx.session.listTurns()).resolves.toEqual([]);
  });

  it('tells a plugin without session access nothing', async () => {
    const getSession = vi.fn();
    bench({ getSession });
    const ctx = await plugin('session:write');
    await expect(ctx.session.getCurrent()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(ctx.session.get('away')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(getSession).not.toHaveBeenCalled();
    expect(diagnosticsOf('board').map(({ kind, method }) => [kind, method])).toEqual([
      ['permission-denied', 'session.get'],
      ['permission-denied', 'session.getCurrent'],
    ]);
  });
});

describe('a plugin follows sessions', () => {
  it('hears about activity in every session until it stops listening', async () => {
    const ctx = await plugin('session:read');
    const blind = (await connectPlugin({ id: 'blind' })).ctx;
    const events: Array<{ type: string; sessionId: string; data?: unknown }> = [];
    const unseen: unknown[] = [];
    const subscription = ctx.session.onEvent((event: never) => events.push(event));
    blind.session.onEvent((event: unknown) => unseen.push(event));
    await ctx.permissions.contains({});
    await blind.permissions.contains({});

    goalStore().applyGoalFrame('other', goal);
    await eventually(() =>
      expect(events).toContainEqual({ type: 'goal.updated', sessionId: 'other', data: goal }),
    );

    sessionsStore().updateSession('other', (session) => ({ ...session, pendingInteraction: 'question' }));
    await eventually(() =>
      expect(events).toContainEqual({ type: 'interaction.pending', sessionId: 'other', data: { kind: 'question' } }),
    );

    approvalsStore().setSessionApprovals('here', [
      { approvalId: 'a1', sessionId: 'here', toolCallId: 't1', toolName: 'Bash', action: 'run', display: null },
    ]);
    await eventually(() =>
      expect(events).toContainEqual({
        type: 'interaction.pending',
        sessionId: 'here',
        data: { approvals: 1, questions: 0 },
      }),
    );

    goalStore().applyGoalFrame('here', { ...goal, objective: 'Write the notes' });
    await eventually(() => expect(events.at(-1)).toMatchObject({ type: 'goal.updated', sessionId: 'here' }));

    sessionsStore().activeSessionId = 'other';
    await eventually(() => expect(events).toContainEqual({ type: 'session.activated', sessionId: 'other' }));
    expect(events.map(({ type, sessionId }) => `${type} ${sessionId}`)).toEqual([
      'goal.updated other',
      'interaction.pending other',
      'interaction.pending here',
      'goal.updated here',
      'session.activated other',
    ]);

    subscription.dispose();
    await ctx.permissions.contains({});
    const heard = events.length;
    sessionsStore().activeSessionId = 'here';
    goalStore().applyGoalFrame('other', { ...goal, objective: 'Later' });
    await ctx.permissions.contains({});
    await ctx.permissions.contains({});
    expect(events).toHaveLength(heard);
    expect(unseen).toEqual([]);
  });

  it('returns the sidebar to idle when background compaction finishes after a plugin stops watching', async ({ onTestFinished }) => {
    const subscribed = new Set<string>();
    connection.subscribeConversation.mockImplementation((sid: string) => subscribed.add(sid));
    connection.unsubscribeConversation.mockImplementation((sid: string) => subscribed.delete(sid));
    setConversationHooks({ connection: () => connection });
    const stop = useMainConversation().observeActiveMainConversation();
    onTestFinished(() => {
      stop();
      const { mainConversations } = useConversations();
      mainConversations.forget('here');
      mainConversations.forget('other');
      setConversationHooks(null);
    });
    const ctx = await plugin('session:read');
    const watch = ctx.session.onEvent('here', () => {});
    await ctx.permissions.contains({});
    const { sessionStatusFor } = useSessionViews();
    const deliver = (compacting: boolean) => {
      if (subscribed.has('here')) agentStatesStore().setState('here', 'main', agentState('idle', { compacting }));
    };
    deliver(true);
    sessionsStore().activeSessionId = 'other';
    watch.dispose();
    await ctx.permissions.contains({});
    expect(sessionStatusFor('here').status).toBe('running');
    deliver(false);
    expect(sessionStatusFor('here').status).toBe('idle');
  });

  it('hears about a question in a watched session that is not in the sidebar', async () => {
    const ctx = await plugin('session:read');
    const events: unknown[] = [];
    ctx.session.onEvent('away', (event: unknown) => events.push(event));
    await eventually(() => expect(connection.subscribeConversation).toHaveBeenCalledWith('away', 'main'));

    approvalsStore().setSessionApprovals('away', [
      { approvalId: 'a1', sessionId: 'away', toolCallId: 't1', toolName: 'Bash', action: 'run', display: null },
    ]);
    await eventually(() =>
      expect(events).toEqual([
        { type: 'interaction.pending', sessionId: 'away', data: { approvals: 1, questions: 0 } },
      ]),
    );
  });

  it('streams tool progress once per step and starts afresh with each turn', async () => {
    const ctx = await plugin('session:read');
    const seen: Array<Record<string, unknown>> = [];
    ctx.session.onEvent('here', (event: Record<string, unknown>) => {
      const { type, agentId, toolCallId, toolName, status, fullText } = event;
      seen.push({ type, agentId, call: toolCallId, tool: toolName, status, text: fullText });
    });
    await eventually(() => expect(connection.subscribeConversation).toHaveBeenCalledWith('here', 'main'));
    const frame = (value: ConversationFrame) => notifyPluginConversationFrame('here', 'main', value);
    const tool = (id: string, over: Record<string, unknown> = {}) =>
      ({ type: 'tool_call', item_id: id, name: 'Bash', status: 'running', created_at: '', ...over }) as unknown as ConversationItem;
    const message = (id: string, text: string) =>
      ({ type: 'assistant_message', item_id: id, text, status: 'running', created_at: '' }) as unknown as ConversationItem;
    const turn = (id: string, status: string, items: ConversationItem[]) =>
      ({ turn_id: id, ordinal: 1, kind: 'agent', status, started_at: '', steps: [], items }) as never;

    frame({ type: 'turns', has_more: false, turns: [turn('t1', 'running', [tool('call-1', { stage: 'executing' })])] });
    frame({ type: 'item.updated', turn_id: 't1', item_id: 'call-1', set: { stage: 'executing' } } as never);
    frame({ type: 'item.updated', turn_id: 't1', item_id: 'call-1', set: { stage: 'awaiting_approval' } } as never);
    frame({ type: 'item.updated', turn_id: 't1', item_id: 'call-1', set: { name: 'Bash' } } as never);
    frame({ type: 'item.updated', turn_id: 't1', item_id: 'unknown', set: { stage: 'executing' } } as never);
    frame({ type: 'item.ended', turn_id: 't1', item: tool('call-1', { error: { message: 'exit 1' } }) } as never);
    frame({ type: 'item.started', turn_id: 't1', item: message('m1', 'Old words') } as never);
    frame({ type: 'turn.ended', turn: turn('t1', 'ended', []) } as never);
    frame({ type: 'turn.started', turn: turn('t2', 'running', []) } as never);
    frame({ type: 'item.started', turn_id: 't2', item: message('m2', '') } as never);
    frame({ type: 'item.delta', turn_id: 't2', item_id: 'm2', field: 'text', delta: 'New words' });

    await eventually(() => expect(seen.at(-1)).toMatchObject({ type: 'message.delta', text: 'New words' }));
    expect(seen).toEqual([
      { type: 'tool.call', agentId: 'main', call: 'call-1', tool: 'Bash', status: 'awaiting_approval' },
      { type: 'tool.call', agentId: 'main', call: 'call-1', tool: 'Bash', status: 'failed' },
      { type: 'message.delta', agentId: 'main', text: 'Old words' },
      { type: 'message.delta', agentId: 'main', text: 'New words' },
    ]);
  });
});

describe('a plugin sends a prompt while no session is open', () => {
  const sendPrompt = vi.fn(async () => ({ status: 'sent' }));
  const selectSession = vi.fn(async (id: string) => {
    sessionsStore().activeSessionId = id;
  });

  beforeEach(() => {
    sendPrompt.mockClear();
    selectSession.mockClear();
  });

  async function send(rows: AppSession[], scripted: Record<string, unknown> = {}, prompt: unknown = 'Plan the sprint') {
    bench(scripted);
    configureUiPluginHostDelegates({ sendPrompt, selectSession });
    sessionsStore().sessions = rows;
    sessionsStore().activeSessionId = '';
    sessionShellStore().mainView = 'sessionAdmin';
    const ctx = await plugin('session:write');
    return ctx.session.sendPrompt(prompt);
  }

  it('continues the latest session of the current project', async () => {
    const rows = [
      sessionRow('older', { updatedAt: '2026-12-02T00:00:00.000Z' }),
      sessionRow('latest', { updatedAt: '2026-12-03T00:00:00.000Z' }),
      sessionRow('archived', { updatedAt: '2026-12-09T00:00:00.000Z', archived: true }),
      sessionRow('elsewhere', { updatedAt: '2026-12-08T00:00:00.000Z', workspaceId: 'ws-beta', cwd: '/work/beta' }),
    ];
    await expect(send(rows)).resolves.toEqual({ status: 'sent' });
    expect(selectSession.mock.calls).toEqual([['latest']]);
    expect(sendPrompt.mock.calls).toEqual([[{ text: 'Plan the sprint', sessionId: 'latest' }]]);
    expect(sessionShellStore().mainView).toBe('chat');
  });

  it('keeps the user on the current page when it sends in the background', async () => {
    const submitPrompt = vi.fn(async (_id: string, _prompt: { content: unknown }) => ({ status: 'queued' }));
    const rows = [sessionRow('latest'), sessionRow('elsewhere', { workspaceId: 'ws-beta', cwd: '/work/beta' })];
    const quietly = { text: 'Plan the sprint', background: true };
    await expect(send(rows, { submitPrompt }, quietly)).resolves.toMatchObject({ status: 'queued', sessionId: 'latest' });
    expect(submitPrompt.mock.calls.map(([id, { content }]) => [id, content])).toEqual([
      ['latest', [{ type: 'text', text: 'Plan the sprint' }]],
    ]);
    expect(sessionShellStore().mainView).toBe('sessionAdmin');
    expect(sessionsStore().activeSessionId).toBe('latest');
    expect(selectSession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('looks on the server when none is loaded', async () => {
    const listSessions = vi.fn(async () => ({ items: [sessionRow('old', { archived: true }), sessionRow('away')] }));
    await expect(send([], { listSessions })).resolves.toEqual({ status: 'sent' });
    expect(listSessions.mock.calls).toEqual([[{ workspaceId: 'ws-alpha', pageSize: 10, archived: false }]]);
    expect(sendPrompt.mock.calls).toEqual([[{ text: 'Plan the sprint', sessionId: 'away' }]]);
    expect(sessionsStore().sessions.map((session) => session.id)).toEqual(['away']);
  });

  it('starts a session in the current project when there is none, even if the list cannot be read', async () => {
    const createSession = vi.fn(async () => sessionRow('fresh'));
    const listSessions = vi.fn(async () => {
      throw new Error('offline');
    });
    await expect(send([], { listSessions, createSession })).resolves.toEqual({ status: 'sent' });
    expect(createSession.mock.calls).toEqual([[{ workspaceId: 'ws-alpha', cwd: '/work/alpha' }]]);
    expect(sendPrompt.mock.calls).toEqual([[{ text: 'Plan the sprint', sessionId: 'fresh' }]]);
    expect(sessionsStore().sessions.map((session) => session.id)).toEqual(['fresh']);
  });

  it('tells the plugin when no session can be started', async () => {
    const createSession = vi.fn(async () => {
      throw new Error('disk full');
    });
    await expect(send([], { createSession })).rejects.toThrow('No active session');
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});

describe('a plugin steers the agent', () => {
  it('uses the composer for the open session and the server for any other', async () => {
    const submitPrompt = vi.fn(async (_id: string, _prompt: { promptId: string }) => ({ status: 'steered' }));
    bench({ submitPrompt });
    const steerPrompt = vi.fn(async () => {});
    configureUiPluginHostDelegates({ steerPrompt });
    const ctx = await plugin('session:write');

    await ctx.session.steer('Skip the flaky test');
    expect(steerPrompt.mock.calls).toEqual([[{ text: 'Skip the flaky test', sessionId: 'here' }]]);
    expect(submitPrompt).not.toHaveBeenCalled();

    await ctx.session.steer('other', 'Keep going');
    expect(steerPrompt).toHaveBeenCalledOnce();
    expect(submitPrompt.mock.calls).toEqual([
      ['other', { promptId: expect.any(String), delivery: 'steer', content: [{ type: 'text', text: 'Keep going' }] }],
    ]);

    sessionsStore().activeSessionId = '';
    await expect(ctx.session.steer('Anyone there?')).rejects.toThrow('No active session');
    expect(submitPrompt).toHaveBeenCalledOnce();
  });

  it('needs write access to steer', async () => {
    const steerPrompt = vi.fn(async () => {});
    configureUiPluginHostDelegates({ steerPrompt });
    const ctx = await plugin('session:read');
    await expect(ctx.session.steer('Stop')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(steerPrompt).not.toHaveBeenCalled();
    expect(diagnosticsOf('board').map(({ method }) => method)).toEqual(['session.steer']);
  });

  it('switches to the named session first when it asks to show the chat', async () => {
    const order: string[] = [];
    configureUiPluginHostDelegates({
      selectSession: async (id) => {
        order.push(`open ${id}`);
        sessionsStore().activeSessionId = id;
      },
      sendPrompt: async ({ text, sessionId }) => {
        order.push(`send "${text}" to ${sessionId}`);
        return { status: 'sent' };
      },
    });
    const ctx = await plugin('session:write');
    await ctx.session.sendPrompt({ sessionId: 'other', text: 'Look here', navigateToChat: true });
    expect(order).toEqual(['open other', 'send "Look here" to other']);
  });
});

describe('a plugin answers a question for the user', () => {
  it('accepts every documented answer form and drops malformed ones', async () => {
    const respondQuestion = vi.fn(async () => ({ outcome: 'answered', endedAt: 'now' }));
    bench({ respondQuestion });
    const ctx = await plugin('session:interactions');

    await ctx.session.respondQuestion({
      interactionId: 'q-1',
      note: 'from the desk',
      answers: {
        one: { kind: 'single', optionId: 'a' },
        many: { kind: 'multi', optionIds: ['a', 7, 'b'] },
        mixed: { kind: 'multiWithOther', optionIds: ['c'], otherText: 'and this' },
        skip: { kind: 'skipped' },
        plain: { text: 'just words' },
        noOption: { kind: 'single' },
        noText: { kind: 'multiWithOther', optionIds: ['c'] },
        empty: '',
        number: 3,
      },
    });
    expect(respondQuestion.mock.calls).toEqual([
      [
        'here',
        'q-1',
        {
          answers: {
            one: { kind: 'single', optionId: 'a' },
            many: { kind: 'multi', optionIds: ['a', 'b'] },
            mixed: { kind: 'multiWithOther', optionIds: ['c'], otherText: 'and this' },
            skip: { kind: 'skipped' },
            plain: { kind: 'other', text: 'just words' },
          },
          method: 'click',
          note: 'from the desk',
        },
      ],
    ]);

    await expect(ctx.session.respondQuestion({ interactionId: 'q-1', answers: { one: '' } })).rejects.toThrow(
      'session.respondQuestion requires answers or dismissed: true',
    );
    await expect(ctx.session.respondQuestion({ answers: { one: 'a' } })).rejects.toThrow(
      'session.respondQuestion requires interactionId',
    );
    expect(respondQuestion).toHaveBeenCalledOnce();
  });
});

const worktreeAt = (path: string, branch: string): AppSession['worktree'] => ({
  path,
  branch,
  setup: {
    status: 'ready',
    purpose: 'create',
    request: { sourceBranch: 'main' },
    steps: [],
    commandsRan: 0,
    startedAt: '2026-12-01T00:00:00.000Z',
  },
});

describe('a plugin reads the current project', () => {
  const current = { id: 'ws-alpha', name: 'Alpha', root: '/work/alpha' };
  const status = (branch: string, over: Record<string, unknown> = {}) =>
    ({ branch, ahead: 0, behind: 0, entries: {}, ...over }) as never;

  it.each<[string, () => void]>([
    ['the project folder', () => filesStore().setSessionRootGitStatus('here', '/work/alpha', status('main', { pullRequest }))],
    [
      'the session folder',
      () => sessionInfoStore().setFolderState('here', '/work/alpha/app', { status: 'ready', value: status('main', { pullRequest }) }),
    ],
    ['the session', () => filesStore().setSessionGitStatus('here', status('main', { pullRequest }))],
  ])('uses the branch the app already knows for %s', async (_source, know) => {
    const getSession = vi.fn();
    bench({ getSession });
    sessionsStore().sessions = [sessionRow('here', { cwd: '/work/alpha/app' })];
    know();
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'main', pullRequest } });
    expect(getSession).not.toHaveBeenCalled();
  });

  it('leaves out a pull request that does not exist and answers null without a project', async () => {
    bench({ getSession: async () => sessionRow('here'), getGitStatus: async () => status('main', { pullRequest: null }) });
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'main' } });

    sessionsStore().sessions = [];
    workspacesStore().workspaces = [];
    await expect(ctx.workspace.getCurrent()).resolves.toBeNull();
  });

  it('uses the branch of the session worktree', async () => {
    sessionsStore().sessions = [
      sessionRow('here', { worktree: worktreeAt('/work/wt', 'feat/board'), pullRequest }),
    ];
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({
      ...current,
      git: { branch: 'feat/board', pullRequest },
    });
  });

  it('asks the server for the session and then for the branch, once', async () => {
    const getSession = vi.fn(async () => sessionRow('here', { cwd: '/work/alpha/app', pullRequest }));
    const getGitStatus = vi.fn(async () => status('release'));
    bench({ getSession, getGitStatus });
    const ctx = await plugin('workspace:read');
    const expected = { ...current, git: { branch: 'release', pullRequest } };
    await expect(ctx.workspace.getCurrent()).resolves.toEqual(expected);
    expect(getGitStatus.mock.calls).toEqual([
      ['here', { root: '/work/alpha/app', includeUntracked: false }, { background: true }],
    ]);
    await expect(ctx.workspace.getCurrent()).resolves.toEqual(expected);
    expect(getGitStatus).toHaveBeenCalledOnce();
    expect(getSession).toHaveBeenLastCalledWith('here', { background: true });

    getSession.mockResolvedValue(sessionRow('other', { worktree: worktreeAt('/work/wt', 'feat/board') }));
    sessionsStore().updateSession('other', (session) => ({ ...session, pullRequest }));
    sessionsStore().activeSessionId = 'other';
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'feat/board', pullRequest } });
    expect(getGitStatus).toHaveBeenCalledOnce();
  });

  it('reads the branch of the session folder when the server cannot return the session', async () => {
    const getSession = vi.fn(async () => {
      throw new Error('gone');
    });
    const getGitStatus = vi.fn(async () => status('release', { pullRequest }));
    bench({ getSession, getGitStatus });
    sessionsStore().sessions = [sessionRow('away', { cwd: '/work/alpha/app' })];
    sessionsStore().activeSessionId = 'away';
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'release', pullRequest } });
    expect(getGitStatus.mock.calls).toEqual([
      ['away', { root: '/work/alpha/app', includeUntracked: false }, { background: true }],
    ]);
  });

  it('reads the branch of an open session that is not in the sidebar', async () => {
    const getSession = vi.fn(async () => sessionRow('away', { worktree: worktreeAt('/work/wt', 'feat/board') }));
    const getGitStatus = vi.fn(async () => status('release'));
    bench({ getSession, getGitStatus });
    sessionsStore().activeSessionId = 'away';
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'feat/board' } });
    expect(getGitStatus).not.toHaveBeenCalled();
    getSession.mockRejectedValue(new Error('gone'));
    await expect(ctx.workspace.getCurrent()).resolves.toEqual({ ...current, git: { branch: 'release' } });
    expect(getGitStatus.mock.calls).toEqual([
      ['away', { root: '/work/alpha', includeUntracked: false }, { background: true }],
    ]);
  });

  it.each([
    [
      'the folder is not a repository',
      {
        getSession: async () => {
          throw new Error('gone');
        },
        getGitStatus: async () => {
          throw new Error('not a git repository');
        },
      },
      'here',
    ],
    ['no session is open', {}, ''],
  ])('leaves the branch out when %s', async (_reason, scripted, activeSessionId) => {
    bench(scripted);
    sessionsStore().activeSessionId = activeSessionId;
    const ctx = await plugin('workspace:read');
    await expect(ctx.workspace.getCurrent()).resolves.toEqual(current);
    expect(filesStore().gitStatusForRoot('here', '/work/alpha')).toBeUndefined();
  });

  it('keeps other projects behind their own approval', async () => {
    const listSessions = vi.fn(async (_options: unknown) => ({
      items: [
        sessionRow('here', { mainTurnActive: true, pullRequest, worktree: worktreeAt('/wt', 'feat/a') }),
        sessionRow('other', { busy: true, workspaceId: undefined }),
        sessionRow('review', { pullRequest }),
        sessionRow('idle', { worktree: worktreeAt('/wt-b', 'feat/b') }),
      ],
    }));
    bench({ listSessions });
    filesStore().setSessionRootGitStatus('here', '/work/alpha', status('main'));
    const reader = await plugin('workspace:read');

    await expect(reader.workspace.listSessions({ limit: 5 })).resolves.toEqual([
      {
        id: 'here',
        title: 'Title of here',
        workspaceId: 'ws-alpha',
        cwd: '/work/alpha',
        activity: 'turn',
        updatedAt: '2026-12-01T00:00:00.000Z',
        git: { branch: 'feat/a', pullRequest },
        worktree: worktreeAt('/wt', 'feat/a'),
      },
      {
        id: 'other',
        title: 'Title of other',
        workspaceId: '',
        cwd: '/work/alpha',
        activity: 'background',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      expect.objectContaining({ id: 'review', git: { pullRequest } }),
      expect.objectContaining({ id: 'idle', activity: 'idle', git: { branch: 'feat/b' } }),
    ]);
    expect(listSessions.mock.calls).toEqual([
      [{ workspaceId: 'ws-alpha', pageSize: 5, archived: false, include: 'git' }],
    ]);
    await expect(reader.workspace.listSessions({ workspaceId: 'ws-beta' })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'Plugin "board" lacks permission scope "workspace:all"',
    });
    await expect(reader.workspace.listWorkspaces()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(diagnosticsOf('board').map(({ method }) => method)).toEqual([
      'workspace.listWorkspaces',
      'workspace.listSessions',
    ]);
    const outsider = (await connectPlugin({ id: 'outsider', permissions: { scopes: ['session:read'] } })).ctx;
    await expect(outsider.workspace.getCurrent()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(outsider.workspace.listSessions()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(diagnosticsOf('outsider').map(({ method }) => method)).toEqual([
      'workspace.listSessions',
      'workspace.getCurrent',
    ]);
    expect(listSessions).toHaveBeenCalledOnce();

    const runner = (await connectPlugin({ id: 'runner', permissions: { scopes: ['workspace:sessions'] } })).ctx;
    await expect(runner.workspace.getCurrent()).resolves.toMatchObject(current);
    await expect(runner.workspace.listSessions()).resolves.toHaveLength(4);

    const manager = (await connectPlugin({ id: 'manager', permissions: { scopes: ['workspace:all'] } })).ctx;
    await expect(manager.workspace.listWorkspaces()).resolves.toEqual([
      { id: 'ws-alpha', name: 'Alpha', root: '/work/alpha' },
      { id: 'ws-beta', name: 'Beta', root: '/work/beta' },
    ]);
    await expect(manager.workspace.getCurrent()).resolves.toMatchObject(current);
    await manager.workspace.listSessions({ workspaceId: 'ws-beta', includeArchived: true });
    expect(listSessions).toHaveBeenLastCalledWith({
      workspaceId: 'ws-beta',
      pageSize: 50,
      archived: 'all',
      include: 'git',
    });
  });
});

describe('a plugin starts and opens sessions', () => {
  it('creates a worktree session with its mode and first prompt', async () => {
    const createSession = vi.fn(async () => sessionRow('made', { cwd: '/wt/made' }));
    const updateSession = vi.fn(async () => ({}));
    const submitPrompt = vi.fn(async () => ({}));
    bench({ createSession, updateSession, submitPrompt });
    const ctx = await plugin('workspace:sessions');

    await expect(
      ctx.workspace.createSession({
        title: 'Try plan B',
        worktree: { sourceBranch: 'main' },
        permissionMode: 'auto',
        initialPrompt: 'Start with the tests',
        agentProfileId: ' reviewer ',
        tools: 'default',
      }),
    ).resolves.toEqual({ id: 'made', workspaceId: 'ws-alpha', cwd: '/wt/made' });
    expect(createSession.mock.calls).toEqual([
      [
        {
          title: 'Try plan B',
          workspaceId: 'ws-alpha',
          cwd: '/work/alpha',
          tools: 'default',
          agentProfileId: 'reviewer',
          worktree: { sourceBranch: 'main' },
        },
      ],
    ]);
    expect(updateSession.mock.calls).toEqual([['made', { permissionMode: 'auto' }]]);
    expect(submitPrompt.mock.calls).toEqual([
      [
        'made',
        {
          promptId: expect.any(String),
          delivery: 'queue',
          content: [{ type: 'text', text: 'Start with the tests' }],
        },
      ],
    ]);
  });

  it('ignores a permission mode a plugin may not choose and an empty first prompt', async () => {
    const createSession = vi.fn(async () => sessionRow('made'));
    bench({ createSession });
    const ctx = await plugin('workspace:sessions');
    await ctx.workspace.createSession({ worktree: {}, permissionMode: 'yolo', initialPrompt: '  ' });
    expect(createSession.mock.calls).toEqual([
      [{ workspaceId: 'ws-alpha', cwd: '/work/alpha', worktree: { sourceBranch: 'HEAD' } }],
    ]);
  });

  it('opens the session it names and leaves its own page', async () => {
    const opened: string[] = [];
    configureUiPluginHostDelegates({
      selectSession: async (id) => {
        opened.push(id);
      },
    });
    const { ctx } = await connectPlugin({
      id: 'board',
      permissions: { scopes: ['workspace:read'] },
      manifest: { main: './dist/index.js', pages: [{ id: 'home', title: 'Home' }] },
    });
    openPluginPage('board:home');
    await expect(ctx.workspace.openSession(' ')).rejects.toThrow('workspace.activateSession requires sessionId');
    expect(useUiPlugins().activePluginPageKey.value).toBe('board:home');
    await ctx.workspace.openSession({ sessionId: 'other' });
    expect(opened).toEqual(['other']);
    expect(useUiPlugins().activePluginPageKey.value).toBeNull();
  });
});

describe('a plugin cleans up a merged worktree', () => {
  const worktree = worktreeAt('/wt/done', 'feat/done');
  const clean = { inspectWorktrees: async () => ({ items: [{ path: '/wt/done', uncommittedFiles: 0, unpushedCommits: 0 }] }) };

  it.each([
    [
      'a session that no longer exists',
      {
        getSession: async () => {
          throw new Error('gone');
        },
      },
      'session_not_found',
    ],
    ['a session without a worktree', { getSession: async () => sessionRow('away') }, 'not_a_worktree'],
    [
      'uncommitted files',
      {
        getSession: async () => sessionRow('away', { worktree }),
        inspectWorktrees: async () => ({ items: [{ path: '/wt/done', uncommittedFiles: 2, unpushedCommits: 0 }] }),
      },
      'dirty_worktree',
    ],
    [
      'commits that are not merged',
      {
        ...clean,
        getSession: async () => sessionRow('away', { worktree }),
        pluginWorktreeCheckMerged: async () => ({ merged: false, dirty: false }),
      },
      'unmerged_commits',
    ],
  ])('keeps it for %s', async (_reason, scripted, reason) => {
    const removeWorktree = vi.fn();
    bench({ ...scripted, removeWorktree });
    const ctx = await plugin('workspace:sessions');
    await expect(ctx.workspace.removeMergedWorktree('away')).resolves.toEqual({ removed: false, reason });
    expect(removeWorktree).not.toHaveBeenCalled();
  });

  it('removes it when the pull request is merged and reports a failed removal', async () => {
    const removeWorktree = vi.fn(async () => ({ removed: true }));
    bench({
      ...clean,
      removeWorktree,
      getSession: async () => sessionRow('away', { worktree, pullRequest: { ...pullRequest, state: 'merged' } }),
      pluginWorktreeCheckMerged: async () => ({ merged: false, dirty: false }),
    });
    const ctx = await plugin('workspace:sessions');
    await expect(ctx.workspace.removeMergedWorktree({ sessionId: 'away' })).resolves.toEqual({ removed: true });
    expect(removeWorktree.mock.calls).toEqual([[{ path: '/wt/done', deleteBranch: false }]]);

    removeWorktree.mockRejectedValueOnce(new Error('The folder is in use'));
    await expect(ctx.workspace.removeMergedWorktree('away')).resolves.toEqual({
      removed: false,
      reason: 'The folder is in use',
    });
    await expect(ctx.workspace.removeMergedWorktree('')).resolves.toEqual({
      removed: false,
      reason: 'missing_session_id',
    });
    expect(diagnosticsOf('board')).toEqual([]);
  });

  it('creates visibility: [] hidden sessions, lists hidden sessions, and opens them without sidebar leakage', async () => {
    const hiddenSession = sessionRow('sess-bg-1', {
      title: 'Background child task',
      visibility: [],
    });
    const visibleSession = sessionRow('sess-main', {
      title: 'Main session',
      visibility: ['desktop', 'cli'],
    });
    const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => ({
      items:
        input?.visibility === 'hidden'
          ? [hiddenSession]
          : input?.visibility === 'all'
            ? [visibleSession, hiddenSession]
            : [visibleSession],
      hasMore: false,
      nextPageToken: null,
      total: input?.visibility === 'all' ? 2 : 1,
    }));
    const createSession = vi.fn<KimiWebApi['createSession']>(async () => hiddenSession);

    bench({ listSessions, createSession });
    sessionsStore().setSessions([visibleSession]);
    sessionsStore().setActiveSessionId(visibleSession.id);
    configureUiPluginHostDelegates({
      selectSession: async (id) => {
        if (!sessionsStore().sessions.some((s) => s.id === id)) {
          sessionsStore().setSessions([...sessionsStore().sessions, hiddenSession]);
        }
        sessionsStore().setActiveSessionId(id);
      },
    });

    const ctx = await plugin('workspace:read', 'workspace:sessions');
    const created = await ctx.workspace.createSession({
      title: 'Background child task',
      visibility: [],
    });
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Background child task', visibility: [] }),
    );
    expect(created).toMatchObject({ id: 'sess-bg-1', visibility: [] });

    const hiddenItems = await ctx.workspace.listSessions({ visibility: 'hidden' });
    expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: 'hidden' }),
    );
    expect(hiddenItems).toEqual([
      expect.objectContaining({ id: 'sess-bg-1', visibility: [] }),
    ]);

    await ctx.workspace.openSession('sess-bg-1');
    expect(sessionsStore().activeSessionId).toBe('sess-bg-1');
    const { sessionsForView } = useSessionViews();
    expect(sessionsForView.value.map((s) => s.id)).toEqual(['sess-main']);
  });
});
