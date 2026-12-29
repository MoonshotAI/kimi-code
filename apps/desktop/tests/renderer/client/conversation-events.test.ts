import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
  AppAgentState,
  AppEvent,
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  PromptSubmission,
  PromptSubmitResult,
} from '../../../src/renderer/core/api';
import type {
  ConversationFrame,
  ConversationOutcome,
  ConversationTurn,
  ConversationTurnHeader,
  UserMessageItem,
} from '../../../src/renderer/core/conversation';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { heldPromptFixture, sessionWorktree } from '../../../src/renderer/client/testing/worktreeFixtures';
import { agentState } from './agentFrames';
import { networkError } from './daemonErrors';
import './clientModulesLoaded';

const clientApiMock: Record<string, unknown> = {};

const AT = '2026-01-01T00:00:00.000Z';

function opener(promptId: string, text: string): UserMessageItem {
  return {
    type: 'user_message',
    item_id: promptId,
    status: 'ended',
    outcome: 'completed',
    created_at: AT,
    placement: 'opener',
    prompt_ids: [promptId],
    origin: { kind: 'user' },
    text,
    attachments: [],
    skills: [],
  };
}

function endedTurn(ordinal: number, extra: Partial<ConversationTurn> = {}): ConversationTurn {
  return {
    turn_id: `t${ordinal}`,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [opener(`u${ordinal}`, `turn ${ordinal}`)],
    ...extra,
  };
}

async function compileClientModules(): Promise<void> {
  await Promise.all([
    import('../../../src/renderer/client/client/startKimiClient'),
    import('../../../src/renderer/client/stores/warnings'),
    import('../../../src/renderer/client/stores'),
    import('../../../src/renderer/client/composables'),
  ]);
}

await compileClientModules();

let activeBootGeneration = 0;
let cancelActiveBoot: (() => void) | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(clientApiMock as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  activeBootGeneration += 1;
  cancelActiveBoot?.();
  cancelActiveBoot = undefined;
  vi.useRealTimers();
  resetClientApi();
  resetKimiClientDeps();
});

function session(id: string): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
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
  };
}

async function boot(
  opts: {
    deferPages?: boolean;
    sessionIds?: string[];
    promptPrediction?: boolean;
    loadFailures?: Record<string, { code: string; msg: string }>;
  } = {},
) {
  vi.stubGlobal('WebSocket', class {});
  vi.resetModules();
  const generation = ++activeBootGeneration;
  const assertCurrent = () => {
    if (generation !== activeBootGeneration) throw new Error('test boot was superseded before it finished');
  };
  const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
  assertCurrent();
  initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
  const sessions = (opts.sessionIds ?? ['s1']).map(session);
  let handlers: KimiEventHandlers | undefined;
  const connection: KimiEventConnection = {
    subscribeConversation: vi.fn((sid: string, agentId: string) => {
      queueMicrotask(() => {
        const failure = opts.loadFailures?.[sid];
        if (failure !== undefined) handlers?.onConversation?.(sid, agentId, { type: 'turns.failed', ...failure });
        else if (opts.deferPages !== true) handlers?.onConversation?.(sid, agentId, { type: 'turns', turns: [], has_more: false });
      });
    }),
    unsubscribeConversation: vi.fn(),
    setDebugContext: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(),
    backgroundTask: vi.fn(),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  const submitPrompt = vi.fn<(sid: string, input: PromptSubmission) => Promise<PromptSubmitResult>>(
    async (_sid, input) => ({ promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'turn' }),
  );
  const getGitStatus = vi.fn(async () => ({ branch: '', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null }));
  const getSessionWarnings = vi.fn(async () => []);
  const listSkills = vi.fn(async () => []);
  const generateSessionTitle = vi.fn(async () => null);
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
      experimentalFlags: opts.promptPrediction === true ? { prompt_prediction: true } : {},
      backend: 'v2' as const,
    })),
    getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'model-1' })),
    listModels: vi.fn(async () => []),
    listProviders: vi.fn(async () => []),
    listWorkspaces: vi.fn(async () => [{ id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: sessions.length }]),
    getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
    getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
    listSessions: vi.fn(async () => ({ items: sessions, hasMore: false, nextPageToken: null, total: sessions.length })),
    listSessionGroups: vi.fn(async () => ({
      groups: [{
        workspaceId: 'workspace-1',
        sessions: sessions.map((value) => ({
          ...value,
          lastPrompt: value.lastPrompt ?? 'prompt',
        })),
        total: sessions.length,
      }],
      hasMore: false,
      nextPageToken: null,
      total: sessions.length,
    })),
    getSession: vi.fn(async (id: string) => ({ ...session(id) })),
    submitPrompt,
    getSessionGoal: vi.fn(async () => null),
    getSessionWarnings,
    getGitStatus,
    listSkills,
    listSkillsForWorkspace: vi.fn(async () => []),
    generateSessionTitle,
    predictNextPrompt: vi.fn(async () => null),
    cancelPromptPrediction: vi.fn(async () => true),
    getFileUrl: (fileId: string) => `file:${fileId}`,
    connectEvents: vi.fn((next: KimiEventHandlers) => {
      handlers = next;
      return connection;
    }),
  };
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
  Object.assign(clientApiMock, api);

  const [{ startKimiClient }, { warningsStore }] = await Promise.all([
    import('../../../src/renderer/client/client/startKimiClient'),
    import('../../../src/renderer/client/stores/warnings'),
  ]);
  assertCurrent();
  startKimiClient();
  const stores = {
    ...(await import('../../../src/renderer/client/stores/sessionRuntime')),
    ...(await import('../../../src/renderer/client/stores/sessionShell')),
  };
  const hooks = {
    ...(await import('../../../src/renderer/client/composables/useConversationStatus')),
    ...(await import('../../../src/renderer/client/composables/useConversationViews')),
    ...(await import('../../../src/renderer/client/composables/useMainTranscript')),
    ...(await import('../../../src/renderer/client/composables/useModelSwitching')),
    ...(await import('../../../src/renderer/client/composables/usePromptPipeline')),
    ...(await import('../../../src/renderer/client/composables/usePromptPrediction')),
    ...(await import('../../../src/renderer/client/composables/useQueuedPrompts')),
    ...(await import('../../../src/renderer/client/composables/useSessionActivity')),
    ...(await import('../../../src/renderer/client/composables/useSessionModes')),
    ...(await import('../../../src/renderer/client/composables/useSessionSelection')),
    ...(await import('../../../src/renderer/client/composables/useWorkspaceBoot')),
  };
  assertCurrent();
  const workspaceBoot = hooks.useWorkspaceBoot();
  cancelActiveBoot = () => workspaceBoot.cancel();
  await workspaceBoot.load();
  assertCurrent();
  await hooks.useSessionSelection().selectSession('s1');
  assertCurrent();
  if (opts.deferPages !== true) {
    await vi.waitFor(() => expect(stores.sessionShellStore().sessionLoading).toBe(false));
    assertCurrent();
  }

  const frame = (sid: string, next: ConversationFrame) => handlers!.onConversation?.(sid, 'main', next);
  const agentStatus = (sid: string, status: AppAgentState['status'] | 'compacting', extra: Partial<AppAgentState> = {}) =>
    handlers!.onAgentState?.(sid, 'main', status === 'compacting' ? agentState('idle', { ...extra, compacting: true }) : agentState(status, extra));
  const turnId = (ordinal: number): string => opts.promptPrediction === true ? `t_${ordinal}` : `t${ordinal}`;
  const header = (
    ordinal: number,
    outcome?: ConversationOutcome,
    id = turnId(ordinal),
    extra: Partial<ConversationTurnHeader> = {},
  ): ConversationTurnHeader => ({
    turn_id: id,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent',
    status: outcome === undefined ? 'running' : 'ended',
    outcome,
    started_at: AT,
    ended_at: outcome === undefined ? undefined : new Date().toISOString(),
    steps: [],
    ...extra,
  });
  const startTurn = (sid: string, ordinal: number, promptId: string, text: string, id = turnId(ordinal)) => {
    agentStatus(sid, 'running');
    frame(sid, { type: 'turn.started', turn: header(ordinal, undefined, id) });
    frame(sid, { type: 'item.ended', turn_id: id, item: opener(promptId, text) });
  };
  const endTurn = (
    sid: string,
    ordinal: number,
    outcome: ConversationOutcome = 'completed',
    id = turnId(ordinal),
    continuation?: ConversationTurnHeader['continuation'],
  ) => {
    frame(sid, { type: 'turn.ended', turn: header(ordinal, outcome, id, { continuation }) });
    agentStatus(sid, 'idle');
  };
  const sentPromptId = (index: number) => submitPrompt.mock.calls[index]![1].promptId!;

  const turnEndReads = { getGitStatus, getSessionWarnings, listSkills, generateSessionTitle };
  const event = (sid: string, appEvent: AppEvent) => handlers!.onEvent(appEvent, { sessionId: sid });

  const queue = (
    sid: string,
    inputs: Parameters<NonNullable<KimiEventHandlers['onAgentQueue']>>[2],
    canceledPromptIds?: Parameters<NonNullable<KimiEventHandlers['onAgentQueue']>>[3],
  ) => handlers!.onAgentQueue?.(sid, 'main', inputs, canceledPromptIds);

  const connected = (next: boolean) => handlers!.onConnectionChange(next);

  return { api, hooks, stores, connected, connection, submitPrompt, frame, header, startTurn, endTurn, agentStatus, event, queue, sentPromptId, warningsStore, turnEndReads };
}

describe('conversation events in the client', () => {
  it.each(['before', 'after'] as const)('releases the worktree prompt when its echo arrives %s the local-mode snapshot', async (order) => {
    const h = await boot();
    const heldPrompt = heldPromptFixture();
    const local = { ...session('s1'), worktree: sessionWorktree('local', { heldPrompt }) };
    const snapshot = () => h.event('s1', { type: 'sessionWorkChanged', sessionId: 's1', busy: false, mainTurnActive: false, session: local });
    const users = () => h.hooks.useMainTranscript().turns.value.filter(turn => turn.role === 'user').map(turn => turn.text);
    if (order === 'after') snapshot();
    await Promise.resolve();
    expect(users()).toEqual(order === 'after' ? ['hello'] : []);
    h.startTurn('s1', 0, heldPrompt.promptId, 'hello');
    h.endTurn('s1', 0);
    if (order === 'before') snapshot();
    await Promise.resolve();

    expect(users()).toEqual(['hello']);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'next' }))).resolves.toBe('ok');
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![1].content).toEqual([{ type: 'text', text: 'next' }]);
  });

  it('sends a follow-up queued behind a held first prompt exactly once after the matching turn ends', async () => {
    const h = await boot();
    const heldPrompt = heldPromptFixture();
    const local = { ...session('s1'), worktree: sessionWorktree('local', { heldPrompt }) };
    h.event('s1', { type: 'sessionWorkChanged', sessionId: 's1', busy: false, mainTurnActive: false, session: local });
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'next' }))).resolves.toBe('queued');
    h.startTurn('s1', 0, heldPrompt.promptId, 'hello');
    await Promise.resolve();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    expect(h.submitPrompt.mock.calls[0]![1].content).toEqual([{ type: 'text', text: 'next' }]);
    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);
  });

  it('keeps a distinct worktree prompt held when the same text or a different session echoes', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    const heldPrompt = heldPromptFixture();
    const local = { ...session('s1'), worktree: sessionWorktree('local', { heldPrompt }) };
    h.event('s1', { type: 'sessionWorkChanged', sessionId: 's1', busy: false, mainTurnActive: false, session: local });
    await Promise.resolve();
    h.startTurn('s2', 0, heldPrompt.promptId, 'hello');
    h.endTurn('s2', 0);
    h.startTurn('s1', 0, 'other-id', 'hello');
    h.endTurn('s1', 0);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'next' }))).resolves.toBe('queued');
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('opens a live MCP wait only for the foreground client that sent the prompt, never for a snapshot or a greeting alone', async () => {
    const h = await boot();
    const openExternal = vi.fn(async () => {});
    vi.stubGlobal('window', { kimiDesktop: { openExternal } });
    vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
    await h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hi' }));
    h.startTurn('s1', 0, h.sentPromptId(0), 'hi');
    expect(openExternal).not.toHaveBeenCalled();
    const call = { type: 'tool_call', item_id: 'auth', status: 'running', name: 'mcp__example__authenticate', created_at: AT, started_at: AT, stage: 'executing', display: { kind: 'generic', detail: { kind: 'mcp_oauth', serverName: 'example' } } } as const;
    const request = { serverName: 'example', waitId: 'test-wait', expiresAt: Date.now() + 60_000, authorizationUrl: 'https://auth.example.test/authorize?state=test' };
    const fields = { 'mcp.oauth.authorization_url': request };
    const update = { type: 'item.updated', turn_id: 't0', item_id: 'auth', set: { fields } } as const;
    h.frame('s1', { type: 'item.started', turn_id: 't0', item: call });
    h.frame('s1', update);
    h.frame('s1', update);
    expect(openExternal.mock.calls).toEqual([[request.authorizationUrl]]);
    h.frame('s1', { type: 'turns', has_more: false, turns: [endedTurn(1, { status: 'running', outcome: undefined, items: [opener('another-client', 'use example'), { ...call, fields }] })] });
    h.frame('s1', { ...update, turn_id: 't1' });
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it('settles a local turn whose terminal frames beat the POST response', async () => {
    const h = await boot();
    const { notificationsStore } = await import('../../../src/renderer/client/stores/notifications');
    const { sessionRatingStore } = await import('../../../src/renderer/client/stores/sessionRating');
    const notifyCompletion = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion');
    const noteTurnEnded = vi.spyOn(sessionRatingStore(), 'noteMainTurnEnded');
    let answer!: () => void;
    h.submitPrompt.mockImplementationOnce((_sid, input) => new Promise((resolve) => {
      answer = () => resolve({ promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'turn' });
    }));
    const sent = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'quick work' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));

    const promptId = h.sentPromptId(0);
    expect(promptId).toMatch(/^msg_/);
    for (const read of Object.values(h.turnEndReads)) read.mockClear();
    h.startTurn('s1', 0, promptId, 'quick work');
    h.endTurn('s1', 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.hooks.useSessionActivity().activity.value).toBe('running');
    expect(notifyCompletion).toHaveBeenCalledWith('s1', expect.objectContaining({ promptId }));
    expect(noteTurnEnded).toHaveBeenCalledWith('s1', 't0', expect.any(Function));
    expect(h.turnEndReads.generateSessionTitle).toHaveBeenCalledWith('s1', { source: 'first_turn' });
    expect(h.turnEndReads.getGitStatus).toHaveBeenCalled();
    expect(h.turnEndReads.getSessionWarnings).toHaveBeenCalled();
    expect(h.turnEndReads.listSkills).toHaveBeenCalled();

    answer();
    await expect(sent).resolves.toBe('ok');
  });

  it.each([
    ['blocked', 'before'],
    ['blocked', 'after'],
    ['error', 'before'],
    ['error', 'after'],
  ] as const)('drops the optimistic bubble of a prompt whose turn ended %s before it started when the turn arrives %s the submit response', async (endReason, order) => {
    const h = await boot();
    let answer!: () => void;
    h.submitPrompt.mockImplementationOnce((_sid, input) => new Promise((resolve) => {
      answer = () => resolve({ promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'turn' });
    }));
    const sent = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'blocked work' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    const blockedTurn = () => {
      h.agentStatus('s1', 'running');
      h.agentStatus('s1', 'idle');
      h.frame('s1', {
        type: 'turns',
        has_more: false,
        turns: [endedTurn(0, { outcome: 'failed', end_reason: endReason, prompt_ids: [h.sentPromptId(0)], items: [] })],
      });
    };

    if (order === 'before') blockedTurn();
    answer();
    await expect(sent).resolves.toBe('ok');
    if (order === 'after') blockedTurn();

    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user')).toEqual([]);
    expect(h.hooks.useSessionActivity().inFlight.value).toBe(false);
  });

  it('hands a prompt the server aborted before it entered the queue back as a stopped send', async () => {
    const h = await boot();
    h.warningsStore().resetWarnings();
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      submitted: false,
      aborted: true,
    }));
    const sent = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'aborted while preparing' }));
    expect(await sent).toBe('stopped');
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user')).toEqual([]));
    expect(h.hooks.useSessionActivity().inFlight.value).toBe(false);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
    expect(h.warningsStore().warnings).toEqual([]);
  });

  it('runs the turn-end effects of a local prompt whose turn already ended on the first page', async () => {
    const h = await boot({ deferPages: true });
    const { sessionRatingStore } = await import('../../../src/renderer/client/stores/sessionRating');
    const noteTurnEnded = vi.spyOn(sessionRatingStore(), 'noteMainTurnEnded');
    void h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'quick work' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    const promptId = h.sentPromptId(0);
    for (const read of Object.values(h.turnEndReads)) read.mockClear();

    h.frame('s1', { type: 'turns', turns: [endedTurn(0, { items: [opener(promptId, 'quick work')] })], has_more: false });

    await vi.waitFor(() => expect(noteTurnEnded).toHaveBeenCalledWith('s1', 't0', expect.any(Function)));
    expect(h.turnEndReads.generateSessionTitle).toHaveBeenCalledWith('s1', { source: 'first_turn' });
    expect(h.turnEndReads.getGitStatus).toHaveBeenCalled();
    expect(h.turnEndReads.getSessionWarnings).toHaveBeenCalled();
    expect(h.turnEndReads.listSkills).toHaveBeenCalled();
  });

  it('suppresses completion while another turn follows, notifying on background, none, and legacy frames', async () => {
    const h = await boot();
    const { notificationsStore } = await import('../../../src/renderer/client/stores/notifications');
    const notifyCompletion = vi.spyOn(notificationsStore(), 'maybeNotifyCompletion');

    h.startTurn('s1', 0, 'msg_0', 'first');
    h.endTurn('s1', 0, 'completed', 't0', 'turn');
    expect(notifyCompletion).not.toHaveBeenCalled();
    expect(h.turnEndReads.generateSessionTitle).toHaveBeenCalledTimes(1);

    h.startTurn('s1', 1, 'msg_1', 'second');
    h.endTurn('s1', 1, 'completed', 't1', 'background');
    expect(notifyCompletion).toHaveBeenCalledTimes(1);
    expect(notifyCompletion).toHaveBeenLastCalledWith('s1', expect.objectContaining({ promptId: 'msg_1' }));

    h.startTurn('s1', 2, 'msg_2', 'task notification');
    h.endTurn('s1', 2, 'completed', 't2', 'none');
    expect(notifyCompletion).toHaveBeenCalledTimes(2);
    expect(notifyCompletion).toHaveBeenLastCalledWith('s1', expect.objectContaining({ promptId: 'msg_2' }));

    h.startTurn('s1', 3, 'msg_3', 'legacy server');
    h.endTurn('s1', 3, 'completed', 't3');
    expect(notifyCompletion).toHaveBeenCalledTimes(3);
    expect(notifyCompletion).toHaveBeenLastCalledWith('s1', expect.objectContaining({ promptId: 'msg_3' }));

    h.startTurn('s1', 4, 'msg_4', 'cancelled');
    h.endTurn('s1', 4, 'interrupted', 't4', 'none');
    expect(notifyCompletion).toHaveBeenCalledTimes(3);
  });

  it('rolls back a prompt only after every resend failed on the network', async () => {
    const h = await boot();
    vi.useFakeTimers();
    h.submitPrompt
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError());
    const sent = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'lost' }));
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(sent).resolves.toBe('rejected');
    vi.useRealTimers();
    expect(h.submitPrompt).toHaveBeenCalledTimes(3);
    expect([h.sentPromptId(1), h.sentPromptId(2)]).toEqual([h.sentPromptId(0), h.sentPromptId(0)]);
    expect(h.hooks.useMainTranscript().turns.value).toEqual([]);
    expect(h.hooks.useSessionActivity().inFlight.value).toBe(false);
  });

  it('rolls back a prompt the server failed before it started a turn', async () => {
    const h = await boot();
    h.submitPrompt.mockRejectedValueOnce(new Error('prompt rejected before its turn'));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'gated' }))).resolves.toBe('rejected');
    expect(h.hooks.useMainTranscript().turns.value).toEqual([]);
    expect(h.hooks.useSessionActivity().inFlight.value).toBe(false);
    expect(h.warningsStore().warnings).toContainEqual(expect.objectContaining({
      severity: 'error',
      title: 'warnings.operationFailedTitle',
      message: 'warnings.operationFailedMessage',
    }));

    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'next' }))).resolves.toBe('ok');
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
  });

  it('replaces the optimistic bubble with the echoed user message', async () => {
    const h = await boot();
    await h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello there' }));
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    await vi.waitFor(() => expect(userTexts()).toEqual(['hello there']));

    h.startTurn('s1', 0, h.sentPromptId(0), 'hello there');
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value[0]?.id).toBe(h.sentPromptId(0)));
    expect(userTexts()).toEqual(['hello there']);
  });

  it('keeps working from the echo of a sent prompt until both the conversation and the agent say the turn ended', async () => {
    const h = await boot();
    h.agentStatus('s1', 'idle');
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello there' }))).resolves.toBe('ok');
    expect(h.hooks.useSessionActivity().inFlight.value).toBe(false);
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    const running: ConversationTurnHeader = {
      turn_id: 't0',
      ordinal: 0,
      turn_number: 1,
      kind: 'agent',
      status: 'running',
      started_at: AT,
      steps: [],
    };
    h.frame('s1', { type: 'turn.started', turn: running });
    h.frame('s1', { type: 'item.ended', turn_id: 't0', item: opener(h.sentPromptId(0), 'hello there') });
    expect(h.hooks.useSessionActivity().working.value).toBe(true);
    expect(h.hooks.useSessionActivity().activity.value).toBe('running');

    h.agentStatus('s1', 'running');
    h.agentStatus('s1', 'idle');
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.frame('s1', { type: 'turn.ended', turn: { ...running, status: 'ended', outcome: 'completed' } });
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(h.hooks.useSessionActivity().activity.value).toBe('idle');
  });

  it('keeps working and running while the main agent is compacting without an active turn', async () => {
    const h = await boot();
    h.startTurn('s1', 0, 'msg_stop', 'stop me');
    h.endTurn('s1', 0, 'interrupted');
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));

    h.agentStatus('s1', 'compacting');
    expect(h.hooks.useSessionActivity().working.value).toBe(true);
    expect(h.hooks.useSessionActivity().activity.value).toBe('running');

    h.agentStatus('s1', 'idle');
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(h.hooks.useSessionActivity().activity.value).toBe('idle');
  });

  it('stops counting a running conversation turn once the conversation failed to load and the agent is idle', async () => {
    const h = await boot();
    h.startTurn('s1', 0, 'msg_before_restart', 'work');
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value.some((turn) => turn.role === 'user')).toBe(true));
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.frame('s1', { type: 'turns.failed', code: 'internal', msg: 'conversation unavailable' });
    h.agentStatus('s1', 'idle');
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(h.hooks.useSessionActivity().activity.value).toBe('idle');
  });

  it('loads a session that failed to load again when the user opens it again, and tells the user why again', async () => {
    const problem = 'This session requires a newer version of Kimi Code.';
    const h = await boot({ sessionIds: ['s1', 's2'], loadFailures: { s2: { code: 'wire.version_too_low', msg: problem } } });
    const told = expect.objectContaining({ severity: 'error', message: problem });

    await h.hooks.useSessionSelection().selectSession('s2');
    await vi.waitFor(() => expect(h.warningsStore().warnings).toContainEqual(told));
    h.warningsStore().resetWarnings();

    await h.hooks.useSessionSelection().selectSession('s1');
    await h.hooks.useSessionSelection().selectSession('s2');
    await vi.waitFor(() => expect(h.warningsStore().warnings).toContainEqual(told));
  });

  it('moves and withdraws the selected local prompt even when another prompt has the same text', async () => {
    const { hooks, submitPrompt } = await boot();
    const abort = vi.fn(async () => ({ aborted: true }));
    const move = vi.fn(async () => {});
    clientApiMock['abortQueuedPrompt'] = abort;
    clientApiMock['moveQueuedPrompt'] = move;

    hooks.usePromptPipeline().enqueue(hooks.usePromptPipeline().createPromptEnvelope({ text: 'repeat' }), 'first draft');
    hooks.usePromptPipeline().enqueue(hooks.usePromptPipeline().createPromptEnvelope({ text: 'middle' }), 'middle draft');
    hooks.usePromptPipeline().enqueue(hooks.usePromptPipeline().createPromptEnvelope({ text: 'repeat' }), 'last draft');
    const queue = () => hooks.useQueuedPrompts().queued.value.map(({ id, text, editText }) => ({ id, text, editText }));
    const initial = queue();
    expect(initial).toMatchObject([
      { text: 'repeat', editText: 'first draft' },
      { text: 'middle', editText: 'middle draft' },
      { text: 'repeat', editText: 'last draft' },
    ]);
    const [first, middle, last] = initial;

    await hooks.usePromptPipeline().reorderQueue(last!.id, middle!.id);
    expect(queue()).toEqual([first, last, middle]);
    expect(await hooks.usePromptPipeline().unqueue(last!.id)).toBe(true);
    expect(queue()).toEqual([first, middle]);
    expect(submitPrompt).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });

  it('withdraws only the selected server prompt when a local draft has the same text', async () => {
    const h = await boot();
    const abort = vi.fn(async () => ({ aborted: true }));
    clientApiMock['abortQueuedPrompt'] = abort;
    h.startTurn('s1', 0, 'p_running', 'work');
    h.queue('s1', [{ promptId: 'p_remote', content: [{ type: 'text', text: 'same' }], createdAt: AT }]);
    h.hooks.usePromptPipeline().enqueue(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'same' }), 'local draft');
    expect(h.hooks.useQueuedPrompts().queued.value).toHaveLength(2);
    expect(h.hooks.useQueuedPrompts().queued.value).toContainEqual(expect.objectContaining({ id: 'p_remote', text: 'same' }));
    const draft = h.hooks.useQueuedPrompts().queued.value.find(item => item.editText === 'local draft');
    expect(draft).toMatchObject({ text: 'same', editable: true });

    expect(await h.hooks.usePromptPipeline().unqueue('p_remote')).toBe(true);
    expect(abort).toHaveBeenCalledExactlyOnceWith('s1', 'main', 'p_remote');
    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([draft]);
  });

  it('withdraws either end of a local queue without disturbing identical messages', async () => {
    const { hooks } = await boot();
    const abort = vi.fn(async () => ({ aborted: true }));
    clientApiMock['abortQueuedPrompt'] = abort;
    for (const draft of ['A', 'B', 'C']) hooks.usePromptPipeline().enqueue(hooks.usePromptPipeline().createPromptEnvelope({ text: 'repeat' }), draft);
    const entries = () => hooks.useQueuedPrompts().queued.value.map(({ id, editText }) => ({ id, editText }));
    const [first, middle, last] = entries();
    expect(entries().map(entry => entry.editText)).toEqual(['A', 'B', 'C']);

    expect(await hooks.usePromptPipeline().unqueue(last!.id)).toBe(true);
    expect(entries()).toEqual([first, middle]);
    expect(await hooks.usePromptPipeline().unqueue(first!.id)).toBe(true);
    expect(entries()).toEqual([middle]);
    expect(abort).not.toHaveBeenCalled();
  });

  it.each(['confirmed', 'offline'])('applies a delayed withdrawal to its original session and latest queue (%s)', async (result) => {
    const { hooks, queue, startTurn } = await boot({ sessionIds: ['s1', 's2'] });
    const reply = deferred<{ aborted: boolean }>();
    const abort = vi.fn(() => reply.promise);
    clientApiMock['abortQueuedPrompt'] = abort;
    const entry = (promptId: string) => ({ promptId, content: [{ type: 'text' as const, text: 'same' }], createdAt: AT });
    const ids = () => hooks.useQueuedPrompts().queued.value.map(item => item.id);
    startTurn('s1', 0, 'running', 'work');
    queue('s1', [entry('first'), entry('target')]);
    expect(ids()).toEqual(['first', 'target']);

    const removal = hooks.usePromptPipeline().unqueue('target');
    await vi.waitFor(() => expect(abort).toHaveBeenCalledExactlyOnceWith('s1', 'main', 'target'));
    await hooks.useSessionSelection().selectSession('s2');
    queue('s2', [entry('other')]);
    queue('s1', [entry('first'), entry('target'), entry('arrived')]);
    expect(ids()).toEqual(['other']);

    if (result === 'confirmed') reply.resolve({ aborted: true });
    else reply.reject(networkError());
    expect(await removal).toBe(result === 'confirmed');
    expect(ids()).toEqual(['other']);
    await hooks.useSessionSelection().selectSession('s1');
    expect(ids()).toEqual(result === 'confirmed' ? ['first', 'arrived'] : ['first', 'target', 'arrived']);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('mirrors a prompt queued on the server while the echoed turn runs until the server queue drains', async () => {
    const h = await boot();
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'first' }))).resolves.toBe('ok');
    const running: ConversationTurnHeader = {
      turn_id: 't0',
      ordinal: 0,
      turn_number: 1,
      kind: 'agent',
      status: 'running',
      started_at: AT,
      steps: [],
    };
    h.frame('s1', { type: 'turn.started', turn: running });
    h.frame('s1', { type: 'item.ended', turn_id: 't0', item: opener(h.sentPromptId(0), 'first') });
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value[0]?.id).toBe(h.sentPromptId(0)));

    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
      acceptedAs: 'queue',
    }));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'second' }))).resolves.toBe('queued');
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    const secondId = h.sentPromptId(1);
    h.queue('s1', [{ promptId: secondId, content: [{ type: 'text', text: 'second' }], createdAt: AT }]);
    await vi.waitFor(() => expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.text)).toEqual(['second']));
    h.agentStatus('s1', 'idle');
    expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.text)).toEqual(['second']);

    h.queue('s1', []);
    h.frame('s1', { type: 'turn.ended', turn: { ...running, status: 'ended', outcome: 'completed' } });
    await vi.waitFor(() => expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]));
  });

  it('reads the editable draft from the server queue after submitting the rewritten text', async () => {
    const h = await boot();
    const text = '> 引用';
    const draft = '[引用](kimi-code-composer://quote/%E5%BC%95%E7%94%A8) ';
    h.startTurn('s1', 0, 'p_first', 'first');
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue',
    }));

    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }), draft)).resolves.toBe('queued');
    expect(h.submitPrompt).toHaveBeenCalledOnce();
    const request = h.submitPrompt.mock.calls[0]![1];
    const id = h.sentPromptId(0);
    expect(request.content).toEqual([{ type: 'text', text }]);
    expect(request.metadata).toMatchObject({ edit_text: draft });
    expect(h.hooks.useQueuedPrompts().queued.value).toMatchObject([{ id, text, editText: draft, editable: false, sending: true }]);

    const item = { promptId: id, content: request.content, createdAt: AT, clientMetadata: request.metadata };
    h.queue('s1', [item]);
    expect(h.hooks.useQueuedPrompts().queued.value).toMatchObject([{ id, text, editText: draft, editable: true }]);

    const updated = 'Edited on another client';
    h.queue('s1', [{ ...item, clientMetadata: { ...request.metadata, edit_text: updated } }]);
    expect(h.hooks.useQueuedPrompts().queued.value).toMatchObject([{ id, text, editText: updated, editable: true }]);
  });

  it('keeps a queued prompt out of the transcript from submit until it leaves the server queue to run', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    h.startTurn('s1', 0, 'p_first', 'first');
    await vi.waitFor(() => expect(userTexts()).toEqual(['first']));

    let acceptQueue!: () => void;
    h.submitPrompt.mockImplementationOnce((_sid, input) => new Promise((resolve) => {
      acceptQueue = () => resolve({ promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue' });
    }));
    const sent = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'second' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    expect(userTexts()).toEqual(['first']);
    expect(h.hooks.useQueuedPrompts().queued.value).toMatchObject([{ text: 'second', sending: true }]);

    acceptQueue();
    await expect(sent).resolves.toBe('queued');
    expect(userTexts()).toEqual(['first']);
    expect(h.hooks.useQueuedPrompts().queued.value).toMatchObject([{ text: 'second', sending: true }]);

    const queuedId = h.sentPromptId(0);
    h.queue('s1', [{ promptId: queuedId, content: [{ type: 'text', text: 'second' }], createdAt: AT }]);
    await vi.waitFor(() => expect(h.hooks.useQueuedPrompts().queued.value.map(({ text, sending }) => [text, sending])).toEqual([['second', undefined]]));
    expect(userTexts()).toEqual(['first']);

    h.queue('s1', []);
    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);
    expect(userTexts()).toEqual(['first', 'second']);

    h.startTurn('s1', 1, queuedId, 'second');
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value[1]?.id).toBe(queuedId));
    expect(userTexts()).toEqual(['first', 'second']);
    h.endTurn('s1', 1);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  const LATE_IDLE = {
    'agent state': (h: Awaited<ReturnType<typeof boot>>) => h.agentStatus('s1', 'idle'),
    'session work': (h: Awaited<ReturnType<typeof boot>>) =>
      h.event('s1', { type: 'sessionWorkChanged', sessionId: 's1', busy: false, mainTurnActive: false }),
  };

  it.each(Object.entries(LATE_IDLE))('keeps a sent message on screen when an idle %s from before it arrives after the server accepted it', async (_name, lateIdle) => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    expect(userTexts()).toEqual(['hello']);

    lateIdle(h);
    expect(userTexts()).toEqual(['hello']);
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.startTurn('s1', 0, h.sentPromptId(0), 'hello');
    expect(userTexts()).toEqual(['hello']);
    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(userTexts()).toEqual(['hello']);
  });

  it('drops a sent message once the agent ran and went idle without recording it', async () => {
    const h = await boot();
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    h.agentStatus('s1', 'running');
    expect(h.hooks.useMainTranscript().turns.value).toHaveLength(1);
    h.agentStatus('s1', 'idle');
    expect(h.hooks.useMainTranscript().turns.value).toEqual([]);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
  });

  it('keeps a sent message on screen when the conversation reloads before the agent starts on it', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    const earlier = h.header(0, 'completed', 't0', { items: [opener('from-terminal', 'build')] });
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');

    h.frame('s1', { type: 'turns', turns: [earlier], has_more: false });
    expect(userTexts()).toEqual(['build', 'hello']);
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.startTurn('s1', 1, h.sentPromptId(0), 'hello');
    h.endTurn('s1', 1);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(userTexts()).toEqual(['build', 'hello']);
  });

  it('keeps a message sent just before the connection drops on screen until the conversation comes back', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    h.connected(true);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    h.agentStatus('s1', 'running');
    h.connected(false);
    h.connected(true);
    h.agentStatus('s1', 'idle');
    expect(userTexts()).toEqual(['hello']);

    h.frame('s1', { type: 'turns', turns: [h.header(0, 'completed', 't0', { items: [opener(h.sentPromptId(0), 'hello')] })], has_more: false });
    expect(userTexts()).toEqual(['hello']);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
  });

  it('keeps later messages on screen while notices about the ones before them still arrive', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    for (const text of ['one', 'two', 'three']) {
      await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }))).resolves.toBe('ok');
    }
    expect(userTexts()).toEqual(['one', 'two', 'three']);
    for (const [ordinal, id] of ['one', 'two', 'three'].entries()) {
      h.startTurn('s1', ordinal, h.sentPromptId(ordinal), id);
      h.endTurn('s1', ordinal);
      expect(userTexts()).toEqual(['one', 'two', 'three']);
    }
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  it('keeps the later message on screen when the one before it ends without being recorded', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    for (const text of ['one', 'two']) {
      await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }))).resolves.toBe('ok');
    }
    expect(userTexts()).toEqual(['one', 'two']);
    h.agentStatus('s1', 'running');
    h.agentStatus('s1', 'idle');
    expect(userTexts()).toEqual(['two']);
    h.agentStatus('s1', 'running');
    h.agentStatus('s1', 'idle');
    expect(userTexts()).toEqual([]);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
  });

  it('drops a sent message whose end never arrived once the message after it has been answered', async () => {
    const h = await boot();
    for (const text of ['lost', 'next']) {
      await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }))).resolves.toBe('ok');
    }
    h.startTurn('s1', 0, h.sentPromptId(1), 'next');
    h.endTurn('s1', 0);
    expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text)).toEqual(['next']);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  it('keeps a sent message on screen while a message from another tab runs before it', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'mine' }))).resolves.toBe('ok');
    h.startTurn('s1', 0, 'other-tab', 'theirs');
    h.agentStatus('s1', 'running', { planMode: true });
    h.endTurn('s1', 0);
    expect(userTexts()).toEqual(['theirs', 'mine']);
    h.startTurn('s1', 1, h.sentPromptId(0), 'mine');
    h.endTurn('s1', 1);
    expect(userTexts()).toEqual(['theirs', 'mine']);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  it('drops a sent message still running when the connection came back once it ends without being recorded', async () => {
    const h = await boot();
    h.connected(true);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    h.connected(false);
    h.connected(true);
    h.agentStatus('s1', 'running');
    h.frame('s1', { type: 'turns', turns: [], has_more: false });
    expect(h.hooks.useMainTranscript().turns.value).toHaveLength(1);
    h.agentStatus('s1', 'idle');
    expect(h.hooks.useMainTranscript().turns.value).toEqual([]);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
  });

  it('keeps a message on screen when the connection drops before the server accepts it', async () => {
    const h = await boot();
    const accepted = Promise.withResolvers<void>();
    h.connected(true);
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      await accepted.promise;
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'running', acceptedAs: 'turn' };
    });
    const sending = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    h.connected(false);
    h.connected(true);
    h.frame('s1', { type: 'turns', turns: [], has_more: false });
    accepted.resolve();
    await expect(sending).resolves.toBe('ok');
    h.agentStatus('s1', 'idle');
    expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text)).toEqual(['hello']);
  });

  it('keeps a queued message on screen after it leaves the queue when only an earlier run has ended', async () => {
    const h = await boot();
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue',
    }));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('queued');
    h.queue('s1', [{ promptId: h.sentPromptId(0), content: [{ type: 'text', text: 'hello' }], createdAt: AT }]);
    h.agentStatus('s1', 'running');
    h.agentStatus('s1', 'idle');
    h.queue('s1', []);
    LATE_IDLE['session work'](h);
    expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text)).toEqual(['hello']);
  });

  const userTexts = (h: Awaited<ReturnType<typeof boot>>) => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
  const queuedInput = (promptId: string, text: string) => ({ promptId, content: [{ type: 'text' as const, text }], createdAt: AT });
  const acceptAsQueued = (h: Awaited<ReturnType<typeof boot>>) => {
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue',
    }));
  };
  const reconnect = (h: Awaited<ReturnType<typeof boot>>) => {
    h.connected(false);
    h.connected(true);
  };

  it.each(['before', 'after'])('keeps a queued message on screen after it leaves the queue when an earlier run ended %s the queue listed it', async (listed) => {
    const h = await boot();
    const accepted = deferred();
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      if (listed === 'after') await accepted.promise;
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue' };
    });
    const sending = h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }));
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    if (listed === 'before') await sending;
    const list = () => { h.queue('s1', [queuedInput(h.sentPromptId(0), 'hello')]); };
    if (listed === 'after') list();
    h.agentStatus('s1', 'running');
    h.agentStatus('s1', 'idle');
    if (listed === 'before') list();
    accepted.resolve();
    await expect(sending).resolves.toBe('queued');

    h.queue('s1', []);
    LATE_IDLE['session work'](h);

    expect(userTexts(h)).toEqual(['hello']);
  });

  it('keeps the second queued message on screen when the first one ends without being recorded', async () => {
    const h = await boot();
    h.startTurn('s1', 0, 'first', 'first');
    for (const text of ['blocked', 'kept']) {
      acceptAsQueued(h);
      await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text }))).resolves.toBe('queued');
    }
    const [blocked, kept] = [queuedInput(h.sentPromptId(0), 'blocked'), queuedInput(h.sentPromptId(1), 'kept')];
    h.queue('s1', [blocked, kept]);
    h.queue('s1', [kept]);
    h.endTurn('s1', 0);
    h.queue('s1', []);
    LATE_IDLE['session work'](h);

    expect(userTexts(h)).toEqual(['first', 'kept']);
  });

  it('keeps a queued message on screen after a later one was steered into the turn before it', async () => {
    const h = await boot();
    h.startTurn('s1', 0, 'first', 'first');
    acceptAsQueued(h);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'next' }))).resolves.toBe('queued');
    h.queue('s1', [queuedInput(h.sentPromptId(0), 'next')]);
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({ promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'steer' }));
    await expect(h.hooks.usePromptPipeline().steerPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'steer' }))).resolves.toBe('ok');
    h.frame('s1', { type: 'item.ended', turn_id: 't0', item: { ...opener(h.sentPromptId(1), 'steer'), placement: 'steer' } });
    h.endTurn('s1', 0);
    h.queue('s1', []);
    LATE_IDLE['session work'](h);

    expect(userTexts(h)).toContain('next');
  });

  it('keeps a sent message on screen when the connection comes back while a message from another tab runs', async () => {
    const h = await boot();
    h.connected(true);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'mine' }))).resolves.toBe('ok');
    reconnect(h);
    const theirs = { items: [opener('other-tab', 'theirs')] };
    h.frame('s1', { type: 'turns', turns: [h.header(0, undefined, 't0', theirs)], has_more: false });
    h.agentStatus('s1', 'running');
    h.endTurn('s1', 0);
    expect(userTexts(h)).toEqual(['theirs', 'mine']);

    h.frame('s1', { type: 'turns', turns: [h.header(0, 'completed', 't0', theirs)], has_more: false });

    expect(userTexts(h)).toEqual(['theirs', 'mine']);
  });

  it('keeps a sent message on screen when the connection comes back while the conversation is compacted', async () => {
    const h = await boot();
    h.connected(true);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    reconnect(h);
    h.agentStatus('s1', 'compacting');
    h.frame('s1', { type: 'turns', turns: [], has_more: false });
    h.agentStatus('s1', 'idle');

    expect(userTexts(h)).toEqual(['hello']);
  });

  it('drops a sent message the agent dealt with while the connection was down', async () => {
    const h = await boot();
    h.connected(true);
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('ok');
    h.connected(false);
    h.connected(true);
    h.agentStatus('s1', 'idle');
    h.frame('s1', { type: 'turns', turns: [], has_more: false });
    expect(h.hooks.useMainTranscript().turns.value).toEqual([]);
    expect(h.hooks.useSessionActivity().working.value).toBe(false);
  });

  describe('a steered message whose prompt script runs', () => {
    const steer = (state?: 'checking' | 'refused') => ({ ...queuedInput('q1', 'steer'), ...(state === undefined ? {} : { steer: state }) });
    const lined = (h: Awaited<ReturnType<typeof boot>>) => h.hooks.useQueuedPrompts().queued.value.map(({ id }) => id);
    const checking = async () => {
      const h = await boot();
      h.connected(true);
      h.startTurn('s1', 0, 'first', 'first');
      h.queue('s1', [steer('checking')]);
      expect(userTexts(h)).toEqual(['first', 'steer']);
      return h;
    };
    const page = (h: Awaited<ReturnType<typeof boot>>, outcome?: ConversationOutcome) =>
      h.frame('s1', { type: 'turns', turns: [h.header(0, outcome, 't0', { items: [opener('first', 'first')] })], has_more: false });

    it('stays on screen of a page that did not send it, once, from the moment it is let in until the transcript has it', async () => {
      const h = await checking();
      h.queue('s1', []);
      h.agentStatus('s1', 'running');
      expect(userTexts(h)).toEqual(['first', 'steer']);

      h.frame('s1', { type: 'item.ended', turn_id: 't0', item: { ...opener('q1', 'steer'), placement: 'steer' } });
      expect(userTexts(h)).toEqual(['first', 'steer']);
      h.endTurn('s1', 0);
      expect(userTexts(h)).toEqual(['first', 'steer']);
    });

    it('stays on screen of a page that did not send it when the turn ends before the message starts the next one', async () => {
      const h = await checking();
      h.queue('s1', []);
      h.endTurn('s1', 0, 'cancelled');
      expect(userTexts(h)).toEqual(['first', 'steer']);

      h.startTurn('s1', 1, 'q1', 'steer');
      expect(userTexts(h)).toEqual(['first', 'steer']);
    });

    it('leaves a page that did not send it when somebody takes it back', async () => {
      const h = await checking();
      h.queue('s1', [], ['q1']);
      expect(userTexts(h)).toEqual(['first']);
    });

    const steps = {
      state: (h: Awaited<ReturnType<typeof boot>>) => h.agentStatus('s1', 'idle'),
      queue: (h: Awaited<ReturnType<typeof boot>>) => h.queue('s1', []),
      page: (h: Awaited<ReturnType<typeof boot>>) => page(h, 'cancelled'),
    };
    it.each([
      ['state', 'queue', 'page'],
      ['state', 'page', 'queue'],
      ['page', 'state', 'queue'],
    ] as const)('leaves the screen after a reconnect when the server no longer knows it (%s, %s, %s)', async (...order) => {
      const h = await checking();
      reconnect(h);
      for (const step of order) steps[step](h);

      expect(userTexts(h)).toEqual(['first']);
      expect(lined(h)).toEqual([]);
    });

    it('stays on screen after a reconnect while the turn that takes it still runs', async () => {
      const h = await checking();
      reconnect(h);
      h.agentStatus('s1', 'running');
      h.queue('s1', []);
      page(h);
      expect(userTexts(h)).toEqual(['first', 'steer']);

      h.endTurn('s1', 0);
      h.startTurn('s1', 1, 'q1', 'steer');
      expect(userTexts(h)).toEqual(['first', 'steer']);
    });

    it('is shown once after a reconnect while the script still runs, and in the queue when the server only has it waiting', async () => {
      const h = await checking();
      reconnect(h);
      h.agentStatus('s1', 'running');
      h.queue('s1', [steer('checking')]);
      page(h);
      expect(userTexts(h)).toEqual(['first', 'steer']);
      expect(lined(h)).toEqual([]);

      reconnect(h);
      h.queue('s1', [steer()]);
      expect(userTexts(h)).toEqual(['first']);
      expect(lined(h)).toEqual(['q1']);
    });
  });

  it('drops a queued message the agent took up without a pause and went idle without recording', async () => {
    const h = await boot();
    h.startTurn('s1', 0, 'first', 'first');
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue',
    }));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('queued');
    h.queue('s1', [{ promptId: h.sentPromptId(0), content: [{ type: 'text', text: 'hello' }], createdAt: AT }]);
    h.queue('s1', []);
    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text)).toEqual(['first']);
  });

  it('keeps a message sent to an idle session on screen when the server queues it, until the queue lists it', async () => {
    const h = await boot();
    const userTexts = () => h.hooks.useMainTranscript().turns.value.filter((turn) => turn.role === 'user').map((turn) => turn.text);
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued', acceptedAs: 'queue',
    }));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }))).resolves.toBe('queued');
    expect(userTexts()).toEqual(['hello']);
    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);

    h.queue('s1', [{ promptId: h.sentPromptId(0), content: [{ type: 'text', text: 'hello' }], createdAt: AT }]);
    expect(userTexts()).toEqual([]);
    expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.text)).toEqual(['hello']);

    h.queue('s1', []);
    LATE_IDLE['session work'](h);
    expect(userTexts()).toEqual(['hello']);
    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);

    h.startTurn('s1', 0, h.sentPromptId(0), 'hello');
    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
    expect(userTexts()).toEqual(['hello']);
  });

  it('drops the submitter optimistic bubble when another client withdraws a queued prompt mid-turn', async () => {
    const h = await boot();
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    h.startTurn('s1', 0, 'p_a', 'first');
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
      acceptedAs: 'queue',
    }));
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'queued B' }))).resolves.toBe('queued');
    const queuedId = h.sentPromptId(0);
    h.queue('s1', [{ promptId: queuedId, content: [{ type: 'text', text: 'queued B' }], createdAt: AT }]);
    await vi.waitFor(() => expect(h.hooks.useQueuedPrompts().queued.value.map((entry) => entry.text)).toEqual(['queued B']));
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['p_a']);

    h.queue('s1', [], [queuedId]);

    expect(h.hooks.useQueuedPrompts().queued.value).toEqual([]);
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['p_a']);
    expect(promptStore().optimisticMessagesBySession['s1']).toBeUndefined();

    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  it('reads the main turn state and drives the prompt prediction lifecycle after a normal turn', async () => {
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      hasFocus: () => true,
      addEventListener: vi.fn(),
      title: '',
    });
    const h = await boot({ promptPrediction: true });
    clientApiMock['updateSession'] = vi.fn(async () => ({ id: 's1' }));
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const predict = clientApiMock['predictNextPrompt'] as ReturnType<typeof vi.fn>;
    const cancel = clientApiMock['cancelPromptPrediction'] as ReturnType<typeof vi.fn>;
    h.event('s1', { type: 'sessionWorkChanged', sessionId: 's1', busy: true, mainTurnActive: true });
    expect(h.hooks.useSessionActivity().turnActive.value).toBe(true);
    expect(h.hooks.useSessionActivity().activity.value).toBe('running');

    h.agentStatus('s1', 'idle');
    expect(h.hooks.useSessionActivity().turnActive.value).toBe(false);
    expect(h.hooks.useSessionActivity().activity.value).toBe('idle');

    h.agentStatus('s1', 'running');
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    expect(h.hooks.usePromptPrediction().promptPredictionHasTurn.value).toBe(false);
    predict.mockResolvedValueOnce('next step');
    h.startTurn('s1', 0, 'msg_remote', 'work');
    h.endTurn('s1', 0);
    await vi.waitFor(() => expect(h.hooks.usePromptPrediction().promptPrediction.value?.text).toBe('next step'));
    expect(h.hooks.usePromptPrediction().promptPredictionHasTurn.value).toBe(true);
    expect(predict).toHaveBeenCalledWith('s1', {
      predictionId: expect.any(String),
    });
    h.hooks.useSessionModes().setPlanMode(true);
    expect(h.hooks.usePromptPrediction().promptPrediction.value).toBeNull();
    expect(h.hooks.usePromptPrediction().acceptPromptPrediction('tab')).toBeNull();
    h.hooks.useSessionModes().setPlanMode(false);
    await vi.waitFor(() => expect(h.hooks.usePromptPrediction().promptPrediction.value?.text).toBe('next step'));
    expect(h.hooks.usePromptPrediction().acceptPromptPrediction('tab')).toBe('next step');
    expect(h.hooks.usePromptPrediction().promptPrediction.value).toMatchObject({ accepted: true });
    h.hooks.usePromptPrediction().handlePromptPredictionInput();
    expect(h.hooks.usePromptPrediction().promptPrediction.value).toMatchObject({ accepted: true });
    h.hooks.usePromptPrediction().handlePromptPredictionSubmit('next step edited');
    expect(h.hooks.usePromptPrediction().promptPrediction.value).toBeNull();

    let resolvePrediction!: (value: string) => void;
    const latePrediction = new Promise<string>((resolve) => {
      resolvePrediction = resolve;
    });
    predict.mockReturnValueOnce(latePrediction);
    h.startTurn('s1', 1, 'msg_next', 'next');
    h.endTurn('s1', 1);
    await vi.waitFor(() => expect(predict).toHaveBeenCalledTimes(2));
    h.hooks.usePromptPrediction().handlePromptPredictionInput();
    expect(cancel).not.toHaveBeenCalled();
    resolvePrediction('late result');
    await vi.waitFor(() => expect(h.hooks.usePromptPrediction().promptPrediction.value?.text).toBe('late result'));
    h.endTurn('s1', 1);
    expect(predict).toHaveBeenCalledTimes(2);

    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    promptStore().inFlightBySession['s1'] = true;
    h.startTurn('s1', 2, 'msg_settle', 'settle');
    h.endTurn('s1', 2);
    expect(predict).toHaveBeenCalledTimes(2);
    promptStore().inFlightBySession['s1'] = false;
    await vi.waitFor(() => expect(predict).toHaveBeenCalledTimes(3));

    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    const { draftStorageKey, safeGetString, safeRemove, safeSetString } = await import('../../../src/renderer/core/lib');
    safeSetString(draftStorageKey('s1'), 'draft');
    expect(safeGetString(draftStorageKey('s1'))).toBe('draft');
    h.startTurn('s1', 3, 'msg_draft', 'draft');
    h.endTurn('s1', 3);
    safeRemove(draftStorageKey('s1'));
    expect(predict).toHaveBeenCalledTimes(3);

    const staleEndedAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    h.frame('s1', {
      type: 'turns',
      turns: [{ ...h.header(4, 'completed', 't_stale_snapshot', { ended_at: staleEndedAt }), items: [] }],
      has_more: false,
    });
    h.frame('s1', { type: 'turn.started', turn: h.header(4, undefined, 't_stale_replay') });
    h.frame('s1', { type: 'turn.ended', turn: h.header(4, 'completed', 't_stale_replay', { ended_at: staleEndedAt }) });
    h.agentStatus('s1', 'idle');
    expect(h.hooks.usePromptPrediction().acceptPromptPrediction('tab')).toBeNull();
    await Promise.resolve();
    expect(predict).toHaveBeenCalledTimes(3);
    expect(h.hooks.usePromptPrediction().promptPredictionHasTurn.value).toBe(false);

    const freshSnapshotEndedAt = new Date(Date.now() - 30_000).toISOString();
    predict.mockResolvedValueOnce('from fresh snapshot');
    h.frame('s1', {
      type: 'turns',
      turns: [{ ...h.header(5, 'completed', 't_fresh_snapshot', { ended_at: freshSnapshotEndedAt }), items: [] }],
      has_more: false,
    });
    await vi.waitFor(() => expect(predict).toHaveBeenCalledTimes(4));
    expect(predict).toHaveBeenLastCalledWith('s1', {
      predictionId: expect.any(String),
    });
    h.frame('s1', { type: 'turn.started', turn: h.header(5, undefined, 't_fresh_snapshot') });
    h.frame('s1', { type: 'turn.ended', turn: h.header(5, 'completed', 't_fresh_snapshot', { ended_at: freshSnapshotEndedAt }) });
    h.agentStatus('s1', 'idle');
    expect(predict).toHaveBeenCalledTimes(4);

    const { createPromptPrediction } = await import('../../../src/renderer/client/client/promptPrediction');
    let activeSession = 's1';
    let emptyInput = true;
    let resolveFirstSession!: (value: string) => void;
    const directPredict = vi.fn((sessionId: string) => sessionId === 's1'
      ? new Promise<string>((resolve) => { resolveFirstSession = resolve; })
      : Promise.resolve(`${sessionId} result`));
    const directController = createPromptPrediction({
      api: () => ({
        predictNextPrompt: directPredict,
      }),
      activeSessionId: () => activeSession,
      isActiveSession: (sessionId) => sessionId === activeSession,
      canPredict: (sessionId) => sessionId === activeSession,
      hasEmptyInput: () => emptyInput,
    });
    emptyInput = false;
    directController.handleTurnEnded('s1', 'first', 0, true);
    expect(directPredict).not.toHaveBeenCalled();
    emptyInput = true;
    expect(directController.accept('tab')).toBeNull();
    expect(directController.active.value).toBeDefined();
    resolveFirstSession('first result');
    await Promise.resolve();
    await Promise.resolve();
    directController.handleTurnStarted('s2');
    directController.handleTurnEnded('s2', 'background', 0, true);
    expect(directController.suggestion.value).toMatchObject({ text: 'first result' });
    expect(directPredict).toHaveBeenCalledTimes(1);
    emptyInput = false;
    directController.handleInput();
    expect(directController.suggestion.value).toMatchObject({ text: 'first result', parked: true });
    emptyInput = true;
    const parked = directController.suggestion.value;
    directController.handleInput();
    expect(directController.suggestion.value).not.toBe(parked);
    expect(directController.suggestion.value).toMatchObject({ text: 'first result', parked: true });
    expect(directController.accept('right')).toBe('first result');
    expect(directController.suggestion.value).toMatchObject({ acceptedRevision: 1 });
    expect(directController.accept('tab')).toBe('first result');
    expect(directController.suggestion.value).toMatchObject({ acceptedRevision: 2 });
    expect(directPredict).toHaveBeenCalledTimes(1);
    directController.handleSubmit('first result');
    expect(directController.suggestion.value).toBeNull();

    directController.handleTurnEnded('s1', 'pending', 1, true);
    emptyInput = false;
    directController.handleInput();
    expect(directController.active.value).toMatchObject({ parked: true });
    emptyInput = true;
    directController.handleInput();
    expect(directController.accept('tab')).toBeNull();
    expect(directController.active.value).toMatchObject({ parked: true, acceptKey: 'tab' });
    resolveFirstSession('pending result');
    await vi.waitFor(() => expect(directController.suggestion.value).toMatchObject({ text: 'pending result', accepted: true }));
    expect(directPredict).toHaveBeenCalledTimes(2);
    directController.handleSubmit('pending result');
    expect(directController.suggestion.value).toBeNull();

    activeSession = 's2';
    directController.handleTurnEnded('s2', 'second', 0, true);
    directController.refresh();
    await vi.waitFor(() => expect(directPredict).toHaveBeenCalledTimes(3));
    expect(directPredict).toHaveBeenNthCalledWith(3, 's2', {
      predictionId: expect.any(String),
    });
    directController.handleTurnEnded('s2', 'replacement', 0, true);
    await vi.waitFor(() => expect(directPredict).toHaveBeenCalledTimes(4));
    expect(directPredict).toHaveBeenNthCalledWith(4, 's2', {
      predictionId: expect.any(String),
    });
    directPredict.mockResolvedValueOnce(null);
    directController.handleTurnEnded('s2', 'empty', 1, true);
    await vi.waitFor(() => expect(directPredict).toHaveBeenCalledTimes(5));
    await Promise.resolve();
    await Promise.resolve();
    expect(directController.active.value).toBeUndefined();
    expect(directController.suggestion.value).toBeNull();
    expect(directController.canAttemptPrediction()).toBe(false);
    hasFocus.mockRestore();
  });

  it('stops the running turn by its opener prompt, else falls back to session cancel', async () => {
    const h = await boot();
    const abortPrompt = vi.fn(async () => ({ aborted: true }));
    const cancelSession = vi.fn(async () => ({ cancelled: true }));
    clientApiMock['abortPrompt'] = abortPrompt;
    clientApiMock['cancelSession'] = cancelSession;
    await h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'mine' }));
    h.agentStatus('s1', 'running');
    await h.hooks.usePromptPipeline().abortCurrentPrompt();
    expect(abortPrompt).toHaveBeenLastCalledWith('s1', h.sentPromptId(0));

    h.startTurn('s1', 0, 'msg_opener', 'theirs');
    await h.hooks.usePromptPipeline().abortCurrentPrompt();
    expect(abortPrompt).toHaveBeenLastCalledWith('s1', 'msg_opener');
  });

  it('cancels a running compaction over session cancel instead of aborting a prompt queued behind it', async () => {
    const h = await boot();
    const abortPrompt = vi.fn(async () => ({ aborted: true }));
    const cancelSession = vi.fn(async () => ({ cancelled: true }));
    clientApiMock['abortPrompt'] = abortPrompt;
    clientApiMock['cancelSession'] = cancelSession;

    h.startTurn('s1', 0, 'p_a', 'turn A');
    h.submitPrompt.mockResolvedValueOnce({
      promptId: 'p_b',
      userMessageId: 'p_b',
      status: 'queued',
      acceptedAs: 'queue',
    });
    await expect(h.hooks.usePromptPipeline().sendPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'queued B' }))).resolves.toBe('queued');
    h.endTurn('s1', 0, 'interrupted');
    h.queue('s1', [{ promptId: 'p_b', content: [{ type: 'text', text: 'queued B' }], createdAt: AT }]);
    h.agentStatus('s1', 'compacting');
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    await expect(h.hooks.usePromptPipeline().abortCurrentPrompt()).resolves.toBe(true);

    expect(abortPrompt).not.toHaveBeenCalled();
    expect(cancelSession).toHaveBeenCalledWith('s1');
  });

  it('reads how the last main turn ended from the conversation, so undoing a stopped turn clears it', async () => {
    const h = await boot();
    h.frame('s1', {
      type: 'turns',
      turns: [endedTurn(0), endedTurn(1, { outcome: 'interrupted', end_reason: 'user_cancelled' })],
      has_more: false,
    });
    await vi.waitFor(() =>
      expect(h.hooks.useSessionActivity().activeTurnEnd.value).toMatchObject({ outcome: 'interrupted', end_reason: 'user_cancelled' }),
    );

    h.frame('s1', { type: 'turns.removed', turn_ids: [endedTurn(1).turn_id] });
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().activeTurnEnd.value).toMatchObject({ outcome: 'completed' }));

    h.startTurn('s1', 1, 'msg_next', 'next');
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().activeTurnEnd.value).toBeUndefined());
  });

  it('settles a compaction from its item or the cancel notice, never from the agent frame', async () => {
    const h = await boot();
    const { modelSwitchConfirmStore } = await import('../../../src/renderer/client/stores/modelSwitchConfirm');
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    const compaction = { type: 'system', kind: 'compaction', item_id: 'c0', status: 'ended', outcome: 'completed', created_at: AT, trigger: 'auto' } as const;
    h.agentStatus('s1', 'compacting');
    const completed = modelSwitchConfirmStore().waitCompactionSettled('s1', 60_000);
    h.agentStatus('s1', 'idle');
    expect(promptStore().hasUnsettledCompaction('s1')).toBe(true);
    h.frame('s1', { type: 'turn.started', turn: { turn_id: 't0', ordinal: 0, kind: 'system', status: 'running', started_at: AT, steps: [] } });
    h.frame('s1', { type: 'item.ended', turn_id: 't0', item: compaction });
    await expect(completed).resolves.toBe('completed');
    expect(promptStore().hasUnsettledCompaction('s1')).toBe(false);

    h.agentStatus('s1', 'compacting');
    const cancelled = modelSwitchConfirmStore().waitCompactionSettled('s1', 60_000);
    h.frame('s1', { type: 'notice', level: 'warning', title: 'Context compaction did not finish', code: 'compaction.cancelled' });
    await expect(cancelled).resolves.toBe('cancelled');
    expect(promptStore().hasUnsettledCompaction('s1')).toBe(false);
  });

  it('settles a compaction that ended while disconnected from the page after reconnect', async () => {
    const h = await boot();
    const { modelSwitchConfirmStore } = await import('../../../src/renderer/client/stores/modelSwitchConfirm');
    const system = (turnId: string, ordinal: number, itemId: string) => endedTurn(ordinal, {
      turn_id: turnId,
      kind: 'system',
      items: [{ type: 'system', kind: 'compaction', item_id: itemId, status: 'ended', outcome: 'completed', created_at: AT, trigger: 'auto' }],
    });
    h.frame('s1', { type: 'turns', turns: [system('t0', 0, 'c0')], has_more: false });

    h.agentStatus('s1', 'compacting');
    const completed = modelSwitchConfirmStore().waitCompactionSettled('s1', 60_000);
    h.agentStatus('s1', 'idle');
    h.frame('s1', { type: 'turns', turns: [system('t0', 0, 'c0'), system('t1', 1, 'c1')], has_more: false });
    await expect(completed).resolves.toBe('completed');

    h.agentStatus('s1', 'compacting');
    const cancelled = modelSwitchConfirmStore().waitCompactionSettled('s1', 60_000);
    h.agentStatus('s1', 'idle');
    h.frame('s1', { type: 'turns', turns: [system('t0', 0, 'c0'), system('t1', 1, 'c1')], has_more: false });
    await expect(cancelled).resolves.toBe('cancelled');
  });

  it('commits the first page before clearing sessionLoading so the pane never sees an empty non-loading frame', async () => {
    const { watchEffect } = await import('vue');
    const h = await boot({ deferPages: true, sessionIds: ['s1', 's2'] });
    h.frame('s1', { type: 'turns', turns: [], has_more: false });
    await h.hooks.useSessionSelection().selectSession('s2');
    expect(h.stores.sessionShellStore().sessionLoading).toBe(true);

    const states: Array<{ loading: boolean; count: number }> = [];
    const stop = watchEffect(
      () => {
        states.push({ loading: h.stores.sessionShellStore().sessionLoading, count: h.hooks.useMainTranscript().turns.value.length });
      },
      { flush: 'sync' },
    );

    h.frame('s2', { type: 'turns', turns: [endedTurn(0)], has_more: false });
    await Promise.resolve();
    stop();

    expect(h.stores.sessionShellStore().sessionLoading).toBe(false);
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['u0']);
    expect(states.some((state) => !state.loading && state.count === 0)).toBe(false);
  });

  it('reads each older page once for a 240-turn history despite concurrent requests', async () => {
    const h = await boot({ deferPages: true });
    const turns = Array.from({ length: 240 }, (_, ordinal) => endedTurn(ordinal));
    const size = 20;
    const reads = vi.fn(async (_sid: string, _agent: string, query: { beforeOrdinal: number; pageSize: number }) => {
      const from = Math.max(0, query.beforeOrdinal - query.pageSize);
      return { turns: turns.slice(from, query.beforeOrdinal), has_more: from > 0 };
    });
    clientApiMock['getAgentTurns'] = reads;
    h.frame('s1', { type: 'turns', turns: turns.slice(-size), has_more: true });
    for (let cursor = turns.length - size; cursor > 0; cursor -= size) {
      await Promise.all([h.hooks.useConversationViews().loadOlderMessages('s1'), h.hooks.useConversationViews().loadOlderMessages('s1')]);
    }
    await h.hooks.useConversationViews().loadOlderMessages('s1');
    expect(reads.mock.calls.map(([, , query]) => [query.beforeOrdinal, query.pageSize]), 'history page-read budget').toEqual(
      Array.from({ length: 11 }, (_, i) => [220 - i * size, size]),
    );
    expect(h.hooks.useConversationViews().hasMoreMessages.value).toBe(false);
    expect(h.hooks.useMainTranscript().turns.value.map(turn => turn.id)).toEqual(turns.map(turn => turn.items[0]!.item_id));
  });

  it('swaps the loaded turns for the debug view once hidden context is shown and reads older pages from it', async () => {
    const h = await boot({ deferPages: true });
    const { setDebugModeEnabled } = await import('../../../src/renderer/client/lib/trace');
    const { useDebugContextOverlay } = await import('../../../src/renderer/client/composables/useDebugContextOverlay');
    onTestFinished(() => setDebugModeEnabled(false));
    const reminder = {
      type: 'model_context',
      item_id: 'ctx_0',
      status: 'ended',
      created_at: AT,
      source: 'reminder',
      name: 'session_start',
      text: 'Today is Thursday.',
    } as const;
    const reads = vi.fn(async () => ({ turns: [endedTurn(1)], has_more: true }));
    clientApiMock['getAgentTurns'] = reads;
    h.frame('s1', { type: 'turns', turns: [endedTurn(2)], has_more: true });
    await h.hooks.useConversationViews().loadOlderMessages('s1');
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['u1', 'u2']);
    expect(reads).toHaveBeenLastCalledWith('s1', 'main', expect.objectContaining({ debugContext: false }));

    useDebugContextOverlay().setDebugContextVisible(true);
    setDebugModeEnabled(true);
    await vi.waitFor(() => expect(h.connection.setDebugContext).toHaveBeenLastCalledWith(true));
    h.frame('s1', { type: 'turns', turns: [endedTurn(2, { items: [reminder, opener('u2', 'turn 2')] })], has_more: true });
    h.frame('s1', { type: 'model_context.snapshot', system_prompt: 'You are helpful.' });

    expect(h.hooks.useMainTranscript().turns.value.map((turn) => [turn.id, turn.contextBefore?.map((cue) => cue.id)])).toEqual([['u2', ['ctx_0']]]);
    expect(h.hooks.useMainTranscript().activeModelContext.value).toEqual({ system_prompt: 'You are helpful.' });
    await h.hooks.useConversationViews().loadOlderMessages('s1');
    expect(reads).toHaveBeenLastCalledWith('s1', 'main', expect.objectContaining({ beforeOrdinal: 2, debugContext: true }));

    const abortPrompt = vi.fn(async () => ({ aborted: true }));
    clientApiMock['abortPrompt'] = abortPrompt;
    h.agentStatus('s1', 'running');
    h.frame('s1', {
      type: 'turn.started',
      turn: { turn_id: 't3', ordinal: 3, turn_number: 4, kind: 'agent', status: 'running', started_at: AT, steps: [] },
    });
    h.frame('s1', { type: 'item.ended', turn_id: 't3', item: { ...reminder, item_id: 'ctx_1' } });
    h.frame('s1', { type: 'item.ended', turn_id: 't3', item: opener('u3', 'turn 3') });
    await h.hooks.usePromptPipeline().abortCurrentPrompt();
    expect(abortPrompt).toHaveBeenLastCalledWith('s1', 'u3');

    setDebugModeEnabled(false);
    await vi.waitFor(() => expect(h.connection.setDebugContext).toHaveBeenLastCalledWith(false));
    expect(h.hooks.useMainTranscript().activeModelContext.value).toBeUndefined();
    expect(h.hooks.useMainTranscript().turns.value.flatMap((turn) => turn.contextBefore ?? [])).toEqual([]);
  });

  it('commits prepended older turns before loadOlderMessages resolves and flags a stalled older page', async () => {
    const h = await boot({ deferPages: true });
    h.frame('s1', { type: 'turns', turns: [endedTurn(2)], has_more: true });
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['u2']);

    clientApiMock['getAgentTurns'] = vi
      .fn()
      .mockResolvedValueOnce({ turns: [endedTurn(1)], has_more: true })
      .mockResolvedValueOnce({ turns: [], has_more: true });

    await h.hooks.useConversationViews().loadOlderMessages('s1');
    expect(h.hooks.useConversationViews().loadingMoreMessages.value).toBe(false);
    expect(h.hooks.useConversationViews().loadMoreMessagesError.value).toBe(false);
    expect(h.hooks.useMainTranscript().turns.value.map((turn) => turn.id)).toEqual(['u1', 'u2']);

    await h.hooks.useConversationViews().loadOlderMessages('s1');
    expect(h.hooks.useConversationViews().loadingMoreMessages.value).toBe(false);
    expect(h.hooks.useConversationViews().loadMoreMessagesError.value).toBe(true);
  });
});

describe('model turn error notices', () => {
  it('keeps model errors in their session instead of toasting another session', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    await h.hooks.useSessionSelection().selectSession('s2');
    await h.hooks.useSessionSelection().selectSession('s1');
    h.warningsStore().resetWarnings();

    h.frame('s2', { type: 'notice', level: 'error', title: 'bad request', code: 'provider.api_error' });
    h.frame('s2', { type: 'notice', level: 'error', title: 'too large', code: 'context.overflow' });
    h.frame('s1', { type: 'notice', level: 'error', title: 'bad request', code: 'provider.api_error' });

    expect(h.warningsStore().warnings).toEqual([]);
  });

  it('still toasts background errors that are not model turn errors', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    await h.hooks.useSessionSelection().selectSession('s2');
    await h.hooks.useSessionSelection().selectSession('s1');
    h.warningsStore().resetWarnings();

    h.frame('s2', { type: 'notice', level: 'error', title: 'boom', code: 'internal' });

    expect(h.warningsStore().warnings).toEqual([
      expect.objectContaining({
        severity: 'error',
        title: 'warnings.agentError.title',
        message: 'boom',
      }),
    ]);
  });
});

describe('compaction failures', () => {
  const REFUSED = 'APIStatusError: The example service refused to summarize.';
  const cancelled = { type: 'notice', level: 'warning', title: 'Context compaction did not finish', code: 'compaction.cancelled' } as const;
  const failed = { type: 'notice', level: 'error', title: REFUSED, code: 'compaction.failed' } as const;
  const failure = expect.objectContaining({ severity: 'error', title: 'warnings.agentError.compactionFailed', message: REFUSED });
  const failedItem = {
    type: 'system',
    kind: 'compaction',
    item_id: 'c0',
    status: 'ended',
    outcome: 'failed',
    created_at: AT,
    trigger: 'manual',
    error: { code: 'compaction.failed', message: REFUSED, status_code: 400, request_id: 'req-1' },
  } as const;
  const deliverFailure = (h: Awaited<ReturnType<typeof boot>>, sessionId: string) => {
    h.frame(sessionId, { type: 'turn.started', turn: { turn_id: 'tc', ordinal: 5, kind: 'system', status: 'running', started_at: AT, steps: [] } });
    h.frame(sessionId, { type: 'item.ended', turn_id: 'tc', item: failedItem });
    h.frame(sessionId, cancelled);
    h.frame(sessionId, failed);
  };

  it('shows why a compaction failed in the transcript of the open session, without a toast', async () => {
    const h = await boot();
    const { modelSwitchConfirmStore } = await import('../../../src/renderer/client/stores/modelSwitchConfirm');
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    h.agentStatus('s1', 'compacting');
    const settled = modelSwitchConfirmStore().waitCompactionSettled('s1', 60_000);
    h.agentStatus('s1', 'idle');
    h.warningsStore().resetWarnings();

    deliverFailure(h, 's1');

    await expect(settled).resolves.toBe('cancelled');
    expect(promptStore().hasUnsettledCompaction('s1')).toBe(false);
    await vi.waitFor(() => expect(h.hooks.useMainTranscript().turns.value.at(-1)).toMatchObject({
      role: 'compaction',
      compaction: {
        trigger: 'manual',
        error: { code: 'compaction.failed', message: REFUSED, statusCode: 400, requestId: 'req-1' },
      },
    }));
    expect(h.warningsStore().warnings).toEqual([]);
  });

  it('keeps the did-not-finish note when nothing failed', async () => {
    const h = await boot();
    h.warningsStore().resetWarnings();

    h.frame('s1', cancelled);

    expect(h.warningsStore().warnings).toEqual([
      expect.objectContaining({ severity: 'warning', title: 'warnings.noteLabel', message: 'Context compaction did not finish' }),
    ]);
  });

  it('keeps the did-not-finish note of the next cancelled compaction after a failure', async () => {
    const h = await boot();
    deliverFailure(h, 's1');
    h.agentStatus('s1', 'compacting');
    h.agentStatus('s1', 'idle');
    h.warningsStore().resetWarnings();

    h.frame('s1', cancelled);

    expect(h.warningsStore().warnings).toEqual([
      expect.objectContaining({ severity: 'warning', title: 'warnings.noteLabel', message: 'Context compaction did not finish' }),
    ]);
  });

  it('names a failed compaction in another session as a compaction failure, in one toast', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    await h.hooks.useSessionSelection().selectSession('s2');
    await h.hooks.useSessionSelection().selectSession('s1');
    h.warningsStore().resetWarnings();

    deliverFailure(h, 's2');

    expect(h.warningsStore().warnings).toEqual([failure]);
  });

  it('still raises one toast when a compaction in another session fails on authentication', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    await h.hooks.useSessionSelection().selectSession('s2');
    await h.hooks.useSessionSelection().selectSession('s1');
    h.warningsStore().resetWarnings();
    const DENIED = 'Unauthorized: the example key was rejected.';

    h.frame('s2', { type: 'turn.started', turn: { turn_id: 'tc', ordinal: 5, kind: 'system', status: 'running', started_at: AT, steps: [] } });
    h.frame('s2', { type: 'item.ended', turn_id: 'tc', item: { ...failedItem, error: { code: 'provider.auth_error', message: DENIED, status_code: 401 } } });
    h.frame('s2', cancelled);
    h.frame('s2', { type: 'notice', level: 'error', title: DENIED, code: 'provider.auth_error' });

    expect(h.warningsStore().warnings).toEqual([
      expect.objectContaining({ severity: 'error', title: 'warnings.agentError.compactionFailed', message: DENIED }),
    ]);
  });

  it('keeps hiding an authentication error of another session that no compaction failure announced', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    await h.hooks.useSessionSelection().selectSession('s2');
    await h.hooks.useSessionSelection().selectSession('s1');
    deliverFailure(h, 's2');
    h.warningsStore().resetWarnings();

    h.frame('s2', { type: 'notice', level: 'error', title: 'Unauthorized', code: 'provider.auth_error' });

    expect(h.warningsStore().warnings).toEqual([]);
  });
});

describe('model availability notices', () => {
  it('opens the model picker from the unavailable-model confirmation dialog', async () => {
    const h = await boot();
    const { useConfirmDialog } = await import('../../../src/renderer/client/composables/useConfirmDialog');
    const { registerModelPickerOpener } = await import('../../../src/renderer/client/contracts');
    const open = vi.fn(async () => {});
    registerModelPickerOpener(open);
    const { current, runAction } = useConfirmDialog();

    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });

    expect(current.value).toMatchObject({
      title: 'warnings.modelUnavailable.title',
      message: 'warnings.modelUnavailable.message',
      confirmLabel: 'warnings.modelUnavailable.change',
      variant: 'primary',
    });
    await runAction();
    expect(open).toHaveBeenCalledWith('s1');
    expect(current.value).toBeNull();
    expect(h.warningsStore().warnings).toEqual([]);
  });

  it('keeps unavailable state after a failed profile write', async () => {
    const h = await boot();
    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    expect(h.hooks.useConversationStatus().status.value.model).toBe('—');

    clientApiMock['updateSession'] = vi.fn(async () => {
      throw new Error('offline');
    });
    await h.hooks.useModelSwitching().selectModel('stub');
    expect(h.stores.sessionRuntimeStore().unavailableModelBySession['s1']).toBe('old-model');
  });

  it('only prompts for the active session and prompts for another session when it becomes active', async () => {
    const h = await boot({ sessionIds: ['s1', 's2'] });
    const { useConfirmDialog } = await import('../../../src/renderer/client/composables/useConfirmDialog');
    const { registerModelPickerOpener } = await import('../../../src/renderer/client/contracts');
    const open = vi.fn(async () => {});
    registerModelPickerOpener(open);
    const { current, runAction } = useConfirmDialog();

    await h.hooks.useSessionSelection().selectSession('s2');
    await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));
    await h.hooks.useSessionSelection().selectSession('s1');
    await vi.waitFor(() => expect(h.stores.sessionShellStore().sessionLoading).toBe(false));

    h.frame('s2', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model-s2' });

    expect(current.value).toBeNull();
    expect(h.stores.sessionRuntimeStore().unavailableModelBySession).toEqual({ s2: 'old-model-s2' });

    await h.hooks.useSessionSelection().selectSession('s2');

    await vi.waitFor(() => expect(current.value).toMatchObject({ title: 'warnings.modelUnavailable.title' }));
    await runAction();
    expect(open).toHaveBeenCalledWith('s2');
  });

  it('does not repeat the prompt for the same unavailable model until it recovers', async () => {
    const h = await boot();
    const { useConfirmDialog } = await import('../../../src/renderer/client/composables/useConfirmDialog');
    const { current, settle } = useConfirmDialog();

    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    const firstSeq = current.value?.seq;
    expect(firstSeq).toBeDefined();

    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    expect(current.value?.seq).toBe(firstSeq);

    settle(false);
    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    expect(current.value).toBeNull();

    h.agentStatus('s1', 'idle', { model: 'stub' });
    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    expect(current.value?.title).toBe('warnings.modelUnavailable.title');
  });

  it('clears unavailable state after a successful write or a valid agent state', async () => {
    const h = await boot();
    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    clientApiMock['updateSession'] = vi.fn(async () => ({ id: 's1' }));
    clientApiMock['setConfig'] = vi.fn(async (patch) => patch);
    await h.hooks.useModelSwitching().selectModel('stub');
    expect(h.stores.sessionRuntimeStore().unavailableModelBySession['s1']).toBeUndefined();

    h.frame('s1', { type: 'notice', level: 'warning', code: 'model.not_configured', title: 'old-model' });
    expect(h.hooks.useConversationStatus().status.value.model).toBe('—');
    h.agentStatus('s1', 'idle', { model: 'stub' });
    expect(h.stores.sessionRuntimeStore().unavailableModelBySession['s1']).toBeUndefined();
  });
});

describe('echoed steer prompt pruning', () => {
  it('prunes optimistic steer bubbles immediately when user_message items arrive mid-turn', async () => {
    const h = await boot();
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    h.submitPrompt.mockImplementation(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'running' as const,
      acceptedAs: 'steer' as const,
    }));

    h.agentStatus('s1', 'running');
    h.frame('s1', {
      type: 'turn.started',
      turn: { turn_id: 't0', ordinal: 0, turn_number: 1, kind: 'agent', status: 'running', started_at: AT, steps: [] },
    });
    h.frame('s1', { type: 'item.ended', turn_id: 't0', item: opener('u0', 'initial prompt') });

    await expect(h.hooks.usePromptPipeline().steerPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'first steer' }))).resolves.toBe('ok');
    const firstPromptId = h.sentPromptId(0);
    expect(promptStore().optimisticMessagesBySession['s1']).toHaveLength(1);

    h.frame('s1', {
      type: 'item.ended',
      turn_id: 't0',
      item: { ...opener(firstPromptId, 'first steer'), placement: 'steer' },
    });
    expect(promptStore().optimisticMessagesBySession['s1']).toBeUndefined();

    await expect(h.hooks.usePromptPipeline().steerPrompt(h.hooks.usePromptPipeline().createPromptEnvelope({ text: 'second steer' }))).resolves.toBe('ok');
    const secondPromptId = h.sentPromptId(1);
    expect(promptStore().optimisticMessagesBySession['s1']).toHaveLength(1);

    h.frame('s1', {
      type: 'item.ended',
      turn_id: 't0',
      item: { ...opener(secondPromptId, 'second steer'), placement: 'steer' },
    });
    expect(promptStore().optimisticMessagesBySession['s1']).toBeUndefined();
  });
});

describe('session continuation', () => {
  it('bridges working state across continueSession', async () => {
    const h = await boot();
    const continueSession = vi.fn(async () => ({ continued: true as const }));
    clientApiMock['continueSession'] = continueSession;

    h.frame('s1', {
      type: 'turns',
      turns: [endedTurn(0, { outcome: 'interrupted', end_reason: 'user_cancelled' })],
      has_more: false,
    });
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().activeTurnEnd.value).toMatchObject({ outcome: 'interrupted' }));

    await expect(h.hooks.usePromptPipeline().continueSession('s1')).resolves.toBe('ok');
    expect(continueSession).toHaveBeenCalledWith('s1');
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.agentStatus('s1', 'running');
    h.frame('s1', {
      type: 'turn.started',
      turn: { turn_id: 't_cont', ordinal: 1, turn_number: 1, kind: 'agent', status: 'running', started_at: AT, steps: [] },
    });
    expect(h.hooks.useSessionActivity().working.value).toBe(true);

    h.frame('s1', {
      type: 'turn.ended',
      turn: {
        turn_id: 't_cont',
        ordinal: 1,
        turn_number: 1,
        kind: 'agent',
        status: 'ended',
        outcome: 'completed',
        started_at: AT,
        ended_at: AT,
        steps: [],
      },
    });
    h.agentStatus('s1', 'idle');
    await vi.waitFor(() => expect(h.hooks.useSessionActivity().working.value).toBe(false));
  });

  it('refreshes server experimental metadata on configChanged', async () => {
    const h = await boot();
    const { configStore } = await import('../../../src/renderer/client/stores/config');

    vi.mocked(h.api.getMeta!).mockResolvedValueOnce({
      serverVersion: '0.0.0',
      serverId: 'server-1',
      startedAt: '2026-01-01T00:00:00.000Z',
      capabilities: {},
      openInApps: [],
      dangerousBypassAuth: false,
      experimentalFlags: { notify_user: true },
      experimentalBeta: {
        profile: 'cli',
        enabled: true,
        source: 'config',
        env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
        configValue: true,
      },
      experimentalFeatures: [
        {
          id: 'notify_user',
          title: 'Notify user',
          description: 'Progress notifications',
          stage: 'beta',
          effectTiming: 'next-session',
          env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
          enabled: true,
          active: true,
          source: 'beta-config',
        },
      ],
      backend: 'v2',
    });

    h.event('__global__', {
      type: 'configChanged',
      changedFields: [],
      config: { providers: {}, experimental: { cli: { beta: true } } },
    });

    await vi.waitFor(() => expect(configStore().experimentalBeta?.enabled).toBe(true));
    expect(configStore().experimentalFlags['notify_user']).toBe(true);
  });

  it('preserves config warning dedupe when an ordinary configChanged omits warnings', async () => {
    const h = await boot();
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
    const store = warningsStore();
    const diagnostic = { message: 'Skipping untrusted managed file /etc/kimi/code/policy.toml' };

    h.event('__global__', {
      type: 'configChanged',
      changedFields: ['defaultModel'],
      config: { providers: {}, warnings: [diagnostic] },
    });
    await vi.waitFor(() =>
      expect(store.warnings.filter((item) => item.message === diagnostic.message)).toHaveLength(1),
    );

    h.event('__global__', {
      type: 'configChanged',
      changedFields: ['defaultModel'],
      config: { providers: {} },
    });
    h.event('__global__', {
      type: 'configChanged',
      changedFields: ['defaultModel'],
      config: { providers: {}, warnings: [diagnostic] },
    });
    await vi.waitFor(() => expect(store.warnings.length).toBeGreaterThan(0));
    expect(store.warnings.filter((item) => item.message === diagnostic.message)).toHaveLength(1);
  });
});
