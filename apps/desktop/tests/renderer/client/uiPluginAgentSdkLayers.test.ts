import { MessageChannel } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppAgentState,
  AppPluginUiPermissions,
  AppPluginPermissionScope,
  KimiEventConnection,
} from '../../../src/renderer/core/api';
import type { ConversationFrame, ConversationTurn } from '../../../src/renderer/core/conversation';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { __resetPluginsForTests } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  configureUiPluginHostDelegates,
  notifyPluginConversationFrame,
  openPluginPage,
  startUiPluginHost,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { connectionStore, setEventConn } from '../../../src/renderer/client/stores/connection';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

type BridgeCtx = Record<string, any>;

let cachedBridgeModule: Promise<{
  createKimiBridge: (port: unknown, initialEnv?: Record<string, unknown>) => BridgeCtx;
}> | null = null;

function loadBridge() {
  if (!cachedBridgeModule) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    cachedBridgeModule = import(dataUrl);
  }
  return cachedBridgeModule;
}

function adaptPort(nodePort: InstanceType<typeof MessageChannel>['port1']): PluginMessagePortLike & {
  addEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
  removeEventListener: (type: 'message', fn: (ev: { data: unknown }) => void) => void;
} {
  const wrappers = new Map<(ev: { data: unknown }) => void, (data: unknown) => void>();
  return {
    postMessage(msg: unknown) {
      nodePort.postMessage(msg);
    },
    addEventListener(_type, listener) {
      const wrapped = (data: unknown) => listener({ data });
      wrappers.set(listener, wrapped);
      nodePort.on('message', wrapped);
    },
    removeEventListener(_type, listener) {
      const wrapped = wrappers.get(listener);
      if (wrapped) {
        wrappers.delete(listener);
        nodePort.off('message', wrapped);
      }
    },
    start() {
      nodePort.start();
    },
    close() {
      nodePort.close();
    },
  };
}

function agentState(status: 'running' | 'idle'): AppAgentState {
  return {
    status,
    model: 'model-a',
    thinking: 'off',
    permissionMode: 'auto',
    planMode: false,
    swarmMode: false,
    towerMode: false,
    compacting: false,
  } as AppAgentState;
}

const SESSION_ROW = {
  id: 'sess-1',
  title: 'Build feature',
  cwd: '/work/project-alpha',
  workspaceId: 'ws-1',
  busy: false,
  mainTurnActive: false,
  updatedAt: '2026-12-17T00:00:00.000Z',
  createdAt: '2026-12-17T00:00:00.000Z',
  archived: false,
};

const CREATED_SESSION = {
  id: 'sess-hidden-auto',
  title: 'Hidden',
  cwd: '/work/project-alpha',
  workspaceId: 'ws-1',
  busy: false,
  archived: false,
  createdAt: '2026-12-17T01:00:00.000Z',
  updatedAt: '2026-12-17T01:00:00.000Z',
  model: 'model-a',
  messageCount: 0,
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalCostUsd: 0,
    contextTokens: 0,
    contextLimit: 128000,
    turnCount: 0,
  },
};

describe('UI plugin 4-layer Session & Agent SDK', () => {
  const callOrder: string[] = [];
  const channels: Array<InstanceType<typeof MessageChannel>> = [];
  let turnsBySession: Record<string, ConversationTurn[]>;
  let spies: Record<string, ReturnType<typeof vi.fn>>;
  let fakeWsConn: KimiEventConnection & {
    subscribeConversation: ReturnType<typeof vi.fn>;
    unsubscribeConversation: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    callOrder.length = 0;
    turnsBySession = {};
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    agentStatesStore().resetAgentStates();
    approvalsStore().$resetSession('sess-1');

    spies = {
      createSession: vi.fn(async () => CREATED_SESSION),
      submitPrompt: vi.fn(async (sid: string) => {
        callOrder.push(`submit:${sid}`);
        return { status: 'queued', acceptedAs: 'queued' };
      }),
      getAgentTurns: vi.fn(async (sid: string) => ({
        turns: turnsBySession[sid] ?? [],
        has_more: false,
      })),
      updateSession: vi.fn(async () => ({})),
      generateSessionTitle: vi.fn(async () => 'Generated title'),
      compactSession: vi.fn(async () => ({ acceptedAs: 'compact', promptId: 'p-compact' })),
      undoSession: vi.fn(async () => ['turn-9']),
      forkSession: vi.fn(async () => ({ ...CREATED_SESSION, id: 'sess-fork', title: 'Fork of build' })),
      archiveSession: vi.fn(async () => ({ archived: true })),
      restoreSession: vi.fn(async () => ({ ...CREATED_SESSION, id: 'sess-old', title: 'Old' })),
      deleteSession: vi.fn(async () => ({ deleted: true })),
      listInteractions: vi.fn(async () => ({
        approvals: [
          {
            approvalId: 'appr-1',
            sessionId: 'sess-1',
            agentId: 'main',
            toolCallId: 'tc-1',
            toolName: 'Bash',
            action: 'run command',
            display: { command: 'ls' },
          },
        ],
        questions: [
          {
            questionId: 'q-1',
            sessionId: 'sess-1',
            agentId: 'main',
            questions: [{ id: 'pick', question: 'Pick one', options: [{ id: 'a', label: 'A' }] }],
          },
        ],
      })),
      respondApproval: vi.fn(async () => ({ outcome: 'approved', endedAt: '2026-12-17T02:00:00.000Z' })),
      respondQuestion: vi.fn(async () => ({ outcome: 'answered', endedAt: '2026-12-17T02:00:00.000Z' })),
      dismissQuestion: vi.fn(async () => ({ outcome: 'dismissed', endedAt: '2026-12-17T02:00:00.000Z' })),
      reportPluginDiagnostic: vi.fn(async () => ({ ok: true as const })),
    };

    initClientApi(
      createFakeKimiWebApi({
        listPluginsState: vi.fn(async () => ({ plugins: [], uiPluginsEnabled: true, hostVersion: '1.5.0' })),
        listSessions: vi.fn(async () => ({ items: [] })) as never,
        getSession: vi.fn(async () => {
          throw new Error('not found');
        }) as never,
        ...(spies as Record<string, never>),
      }),
    );
    setKimiClientDeps({ t: (key) => key });

    fakeWsConn = {
      subscribeConversation: vi.fn((sid: string) => {
        callOrder.push(`subscribe:${sid}`);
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
    setEventConn(fakeWsConn);
    connectionStore().markConnected();

    workspacesStore().workspaces = [
      {
        id: 'ws-1',
        name: 'Project Alpha',
        root: '/work/project-alpha',
        kind: 'managed',
        additionalDirs: [],
        sessionCount: 1,
      },
    ];
    workspacesStore().storedActiveWorkspaceId = 'ws-1';
    sessionsStore().sessions = [{ ...SESSION_ROW }];
    sessionsStore().activeSessionId = 'sess-1';
    sessionShellStore().mainView = 'chat';
  });

  afterEach(() => {
    for (const ch of channels.splice(0)) {
      ch.port1.close();
      ch.port2.close();
    }
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    setEventConn(null);
  });

  async function bootPlugin(
    scopes: AppPluginPermissionScope[],
    declared: AppPluginPermissionScope[] = scopes,
    pluginId = 'agent-lab',
  ): Promise<BridgeCtx> {
    const { createKimiBridge } = await loadBridge();
    const channel = new MessageChannel();
    channels.push(channel);
    startUiPluginHost({ theme: () => 'dark', locale: () => 'en' });
    const effectivePermissions: AppPluginUiPermissions = { scopes };
    attachUiPluginPort(
      {
        pluginId,
        displayName: 'Agent Lab',
        version: '1.0.0',
        declaredPermissions: { scopes: declared },
        effectivePermissions,
      },
      adaptPort(channel.port1),
    );
    return createKimiBridge(adaptPort(channel.port2), {
      pluginId,
      version: '1.0.0',
      hostVersion: '1.5.0',
      effectiveScopes: scopes,
    });
  }

  function frame(sid: string, f: ConversationFrame): void {
    notifyPluginConversationFrame(sid, 'main', f);
  }

  it('runPrompt creates a hidden tool-free session, subscribes before sending, streams deltas, and returns the extracted turn text without closing the plugin page', async () => {
    const ctx = await bootPlugin(['session:read', 'session:write', 'workspace:sessions']);
    const uiPlugins = useUiPlugins();
    ctx.ui.registerPage({ id: 'lab', title: 'Lab', html: '<div>Lab</div>' });
    await vi.waitFor(() => expect(uiPlugins.pages.value.some((p) => p.key === 'agent-lab:lab')).toBe(true));
    openPluginPage('agent-lab:lab');

    const chunks: Array<Record<string, unknown>> = [];
    const run = ctx.session.runPrompt({
      prompt: 'Summarize the diff',
      onStream: (chunk: Record<string, unknown>) => chunks.push(chunk),
    });

    await vi.waitFor(() => expect(spies.submitPrompt).toHaveBeenCalledTimes(1));
    expect(spies.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ hidden: true, tools: 'none', workspaceId: 'ws-1' }),
    );
    expect(callOrder.filter((entry) => entry.endsWith(':sess-hidden-auto'))).toEqual([
      'subscribe:sess-hidden-auto',
      'submit:sess-hidden-auto',
    ]);
    const submitted = spies.submitPrompt.mock.calls[0]?.[1] as { promptId: string; content: unknown };
    expect(submitted.content).toEqual([{ type: 'text', text: 'Summarize the diff' }]);
    expect(uiPlugins.activePluginPageKey.value).toBe('agent-lab:lab');
    expect(sessionsStore().activeSessionId).toBe('sess-1');

    const sid = 'sess-hidden-auto';
    const header = {
      turn_id: 'turn-1',
      ordinal: 1,
      kind: 'agent' as const,
      status: 'running' as const,
      started_at: '2026-12-17T01:00:00.000Z',
      steps: [],
    };
    frame(sid, { type: 'turn.started', turn: header });
    frame(sid, {
      type: 'item.started',
      turn_id: 'turn-1',
      item: { type: 'reasoning', item_id: 'r1', text: '', status: 'running', created_at: '', started_at: '' },
    });
    frame(sid, { type: 'item.delta', turn_id: 'turn-1', item_id: 'r1', field: 'text', delta: 'Let me think' });
    frame(sid, {
      type: 'item.started',
      turn_id: 'turn-1',
      item: { type: 'assistant_message', item_id: 'm1', text: '', status: 'running', created_at: '' },
    });
    frame(sid, { type: 'item.delta', turn_id: 'turn-1', item_id: 'm1', field: 'text', delta: 'Hello' });
    frame(sid, { type: 'item.delta', turn_id: 'turn-1', item_id: 'm1', field: 'text', delta: ' world' });
    frame(sid, {
      type: 'item.started',
      turn_id: 'turn-1',
      item: { type: 'tool_call', item_id: 'tc-9', name: 'Read', status: 'running', created_at: '', started_at: '' },
    });
    frame(sid, {
      type: 'item.ended',
      turn_id: 'turn-1',
      item: {
        type: 'tool_call',
        item_id: 'tc-9',
        name: 'Read',
        status: 'ended',
        outcome: 'completed',
        created_at: '',
        started_at: '',
      },
    });

    await vi.waitFor(() =>
      expect(chunks.filter((c) => c['type'] === 'tool.call').map((c) => c['status'])).toEqual([
        'started',
        'completed',
      ]),
    );
    expect(chunks.filter((c) => c['type'] === 'thinking.delta')).toEqual([
      { type: 'thinking.delta', delta: 'Let me think', fullText: 'Let me think' },
    ]);
    expect(chunks.filter((c) => c['type'] === 'message.delta')).toEqual([
      { type: 'message.delta', delta: 'Hello', fullText: 'Hello' },
      { type: 'message.delta', delta: ' world', fullText: 'Hello world' },
    ]);
    expect(chunks.find((c) => c['type'] === 'tool.call')).toEqual({
      type: 'tool.call',
      toolCallId: 'tc-9',
      toolName: 'Read',
      status: 'started',
    });

    turnsBySession[sid] = [
      {
        ...header,
        status: 'ended',
        outcome: 'completed',
        items: [
          {
            type: 'user_message',
            item_id: 'u1',
            prompt_ids: [submitted.promptId],
            placement: 'opener',
            origin: { kind: 'user' },
            text: 'Summarize the diff',
            attachments: [],
            skills: [],
            status: 'ended',
            created_at: '',
          },
          { type: 'reasoning', item_id: 'r1', text: 'Let me think', status: 'ended', created_at: '', started_at: '' },
          { type: 'assistant_message', item_id: 'm1', text: 'Hello world', status: 'ended', created_at: '' },
          { type: 'assistant_message', item_id: 'm2', text: 'Done.', status: 'ended', created_at: '' },
        ],
      },
    ];
    agentStatesStore().setState(sid, 'main', agentState('running'));
    await Promise.resolve();
    agentStatesStore().setState(sid, 'main', agentState('idle'));

    const result = await run;
    expect(result).toMatchObject({
      sessionId: sid,
      text: 'Hello world\n\nDone.',
      thinking: 'Let me think',
      outcome: 'completed',
      promptId: submitted.promptId,
    });
    expect(result.turn.turn_id).toBe('turn-1');
    expect(spies.getAgentTurns).toHaveBeenCalledWith(sid, 'main', { pageSize: 2 });
    await vi.waitFor(() => expect(fakeWsConn.unsubscribeConversation).toHaveBeenCalledWith(sid, ['main']));
    expect(uiPlugins.activePluginPageKey.value).toBe('agent-lab:lab');
    expect(sessionShellStore().mainView).toBe('chat');
  });

  it('runPrompt on an existing session ignores unrelated turn ends, rejects on timeout, and honors AbortSignal with cleanup', async () => {
    const ctx = await bootPlugin(['session:read', 'session:write']);
    const sid = 'sess-bg';

    const timed = ctx.session.runPrompt({ prompt: 'slow', sessionId: sid, timeoutMs: 60 });
    await expect(timed).rejects.toMatchObject({ name: 'TimeoutError', code: 'TIMEOUT' });
    expect(spies.createSession).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(fakeWsConn.unsubscribeConversation).toHaveBeenCalledWith(sid, ['main']));

    const controller = new AbortController();
    const cancelSpy = vi.fn(async () => ({ cancelled: true }));
    initClientApi(
      createFakeKimiWebApi({
        submitPrompt: spies.submitPrompt as never,
        getAgentTurns: spies.getAgentTurns as never,
        cancelSession: cancelSpy as never,
      }),
    );
    turnsBySession[sid] = [
      {
        turn_id: 'turn-old',
        ordinal: 4,
        kind: 'agent',
        status: 'ended',
        outcome: 'completed',
        started_at: '',
        steps: [],
        items: [{ type: 'assistant_message', item_id: 'x', text: 'old', status: 'ended', created_at: '' }],
      },
    ];
    const aborted = ctx.session.runPrompt({ prompt: 'stop me', sessionId: sid, signal: controller.signal });
    await vi.waitFor(() => expect(spies.submitPrompt).toHaveBeenCalledTimes(2));
    agentStatesStore().setState(sid, 'main', agentState('running'));
    await Promise.resolve();
    agentStatesStore().setState(sid, 'main', agentState('idle'));
    await vi.waitFor(() => expect(spies.getAgentTurns).toHaveBeenCalled());
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledWith(sid));
  });

  it('sendPrompt(sessionId, text) stays in the background while a bare sendPrompt(text) returns to the chat', async () => {
    const ctx = await bootPlugin(['session:read', 'session:write']);
    const uiPlugins = useUiPlugins();
    const sentViaComposer: Array<{ text: string; sessionId?: string }> = [];
    configureUiPluginHostDelegates({
      sendPrompt: async (input) => {
        sentViaComposer.push(input);
        return { status: 'sent' };
      },
    });
    ctx.ui.registerPage({ id: 'lab', title: 'Lab', html: '<div>Lab</div>' });
    await vi.waitFor(() => expect(uiPlugins.pages.value.some((p) => p.key === 'agent-lab:lab')).toBe(true));
    openPluginPage('agent-lab:lab');

    const res = await ctx.session.sendPrompt('sess-1', 'background work');
    expect(res).toMatchObject({ status: 'queued', sessionId: 'sess-1' });
    expect(typeof res.promptId).toBe('string');
    expect(spies.submitPrompt).toHaveBeenCalledWith('sess-1', expect.objectContaining({ delivery: 'queue' }));
    expect(sentViaComposer).toEqual([]);
    expect(uiPlugins.activePluginPageKey.value).toBe('agent-lab:lab');

    await ctx.session.sendPrompt({ sessionId: 'sess-1', text: 'still here', navigateToChat: false });
    expect(uiPlugins.activePluginPageKey.value).toBe('agent-lab:lab');

    expect(sentViaComposer).toEqual([{ text: 'still here', sessionId: 'sess-1' }]);

    await ctx.session.sendPrompt('foreground work');
    expect(sentViaComposer).toEqual([
      { text: 'still here', sessionId: 'sess-1' },
      { text: 'foreground work', sessionId: 'sess-1' },
    ]);
    expect(uiPlugins.activePluginPageKey.value).toBeNull();
  });

  it('forwards session lifecycle operations and enforces session:write / workspace:sessions', async () => {
    const ctx = await bootPlugin(['session:read', 'session:write', 'workspace:sessions']);

    await expect(ctx.session.rename('sess-1', 'Renamed')).resolves.toEqual({ id: 'sess-1', title: 'Renamed' });
    expect(spies.updateSession).toHaveBeenCalledWith('sess-1', { title: 'Renamed' });
    expect(sessionsStore().sessions[0]?.title).toBe('Renamed');
    await ctx.session.rename({ title: 'Active rename' });
    expect(spies.updateSession).toHaveBeenLastCalledWith('sess-1', { title: 'Active rename' });

    await expect(ctx.session.generateTitle('sess-1', { force: true, source: 'digest' })).resolves.toEqual({
      id: 'sess-1',
      title: 'Generated title',
    });
    expect(spies.generateSessionTitle).toHaveBeenCalledWith('sess-1', { force: true, source: 'digest' });

    await expect(ctx.session.compact('sess-1', 'keep the API notes')).resolves.toEqual({
      sessionId: 'sess-1',
      acceptedAs: 'compact',
      promptId: 'p-compact',
    });
    expect(spies.compactSession).toHaveBeenCalledWith('sess-1', 'keep the API notes');
    await ctx.session.compact();
    expect(spies.compactSession).toHaveBeenLastCalledWith('sess-1', undefined);

    await expect(ctx.session.undo('sess-1', 'turn-9')).resolves.toEqual({
      sessionId: 'sess-1',
      removedTurnIds: ['turn-9'],
    });
    expect(spies.undoSession).toHaveBeenCalledWith('sess-1', 'turn-9', undefined);
    await ctx.session.undo({ turnId: 'turn-8', agentId: 'main' });
    expect(spies.undoSession).toHaveBeenLastCalledWith('sess-1', 'turn-8', 'main');

    await expect(ctx.session.fork('sess-1', { title: 'Fork of build', turnIndex: 2 })).resolves.toEqual({
      id: 'sess-fork',
      title: 'Fork of build',
      workspaceId: 'ws-1',
      cwd: '/work/project-alpha',
    });
    expect(spies.forkSession).toHaveBeenCalledWith('sess-1', { title: 'Fork of build', turnIndex: 2 });
    await ctx.workspace.forkSession({ sessionId: 'sess-1' });
    expect(spies.forkSession).toHaveBeenLastCalledWith('sess-1', {});

    await expect(ctx.workspace.archiveSession('sess-old')).resolves.toEqual({ id: 'sess-old', archived: true });
    expect(spies.archiveSession).toHaveBeenCalledWith('sess-old');
    await expect(ctx.workspace.restoreSession({ sessionId: 'sess-old' })).resolves.toMatchObject({
      id: 'sess-old',
      archived: false,
    });
    expect(spies.restoreSession).toHaveBeenCalledWith('sess-old');
    await expect(ctx.workspace.deleteSession('sess-old', { removeWorktree: true })).resolves.toEqual({
      id: 'sess-old',
      deleted: true,
    });
    expect(spies.deleteSession).toHaveBeenCalledWith('sess-old', { removeWorktree: true });

    const readOnly = await bootPlugin(['session:read'], ['session:read'], 'read-only-lab');
    await expect(readOnly.session.rename('sess-1', 'nope')).rejects.toThrow(/session:write/);
    await expect(readOnly.session.generateTitle('sess-1')).rejects.toThrow(/session:write/);
    await expect(readOnly.session.compact('sess-1')).rejects.toThrow(/session:write/);
    await expect(readOnly.session.undo('sess-1', 'turn-1')).rejects.toThrow(/session:write/);

    const writer = await bootPlugin(['session:read', 'session:write'], ['session:read', 'session:write'], 'writer-lab');
    await expect(writer.session.fork('sess-1')).rejects.toThrow(/workspace:sessions/);
    await expect(writer.workspace.archiveSession('sess-1')).rejects.toThrow(/workspace:sessions/);
    await expect(writer.workspace.restoreSession('sess-1')).rejects.toThrow(/workspace:sessions/);
    await expect(writer.workspace.deleteSession('sess-1')).rejects.toThrow(/workspace:sessions/);
    expect(spies.archiveSession).toHaveBeenCalledTimes(1);
    expect(spies.deleteSession).toHaveBeenCalledTimes(1);
  });

  it('guards respondApproval / respondQuestion behind session:interactions and logs a diagnostic for session:write-only plugins', async () => {
    const writer = await bootPlugin(['session:read', 'session:write'], ['session:read', 'session:write'], 'writer-lab');

    const listed = await writer.session.listInteractions('sess-1');
    expect(spies.listInteractions).toHaveBeenCalledWith('sess-1');
    expect(listed.approvals).toEqual([
      expect.objectContaining({ kind: 'approval', interactionId: 'appr-1', toolName: 'Bash' }),
    ]);
    expect(listed.questions).toEqual([expect.objectContaining({ kind: 'question', interactionId: 'q-1' })]);

    spies.reportPluginDiagnostic.mockClear();
    await expect(
      writer.session.respondApproval({ sessionId: 'sess-1', interactionId: 'appr-1', decision: 'approved' }),
    ).rejects.toThrow(/session:interactions/);
    expect(spies.reportPluginDiagnostic).toHaveBeenCalledWith(
      'writer-lab',
      expect.objectContaining({
        kind: 'permission-undeclared',
        message:
          'session.respondApproval: Scope "session:interactions" is missing from kimi.plugin.json permissions.scopes',
      }),
    );
    await expect(
      writer.session.respondQuestion({ sessionId: 'sess-1', questionId: 'q-1', dismissed: true }),
    ).rejects.toThrow(/session:interactions/);
    expect(spies.respondApproval).not.toHaveBeenCalled();
    expect(spies.dismissQuestion).not.toHaveBeenCalled();

    const pendingApproval = await bootPlugin(
      ['session:read'],
      ['session:read', 'session:interactions'],
      'pending-lab',
    );
    spies.reportPluginDiagnostic.mockClear();
    await expect(
      pendingApproval.session.respondApproval({ interactionId: 'appr-1', decision: 'approved' }),
    ).rejects.toThrow(/session:interactions/);
    expect(spies.reportPluginDiagnostic).toHaveBeenCalledWith(
      'pending-lab',
      expect.objectContaining({ kind: 'permission-unapproved' }),
    );

    const moderator = await bootPlugin(['session:interactions'], ['session:interactions'], 'moderator-lab');
    await expect(moderator.session.listInteractions()).resolves.toMatchObject({ sessionId: 'sess-1' });
    await expect(
      moderator.session.respondApproval({
        sessionId: 'sess-1',
        approvalId: 'appr-1',
        decision: 'approved',
        scope: 'session',
        feedback: 'ok for this session',
      }),
    ).resolves.toEqual({
      sessionId: 'sess-1',
      interactionId: 'appr-1',
      outcome: 'approved',
      endedAt: '2026-12-17T02:00:00.000Z',
    });
    expect(spies.respondApproval).toHaveBeenCalledWith('sess-1', 'appr-1', {
      decision: 'approved',
      scope: 'session',
      feedback: 'ok for this session',
    });
    await moderator.session.respondApproval({ interactionId: 'appr-2', decision: 'rejected', scope: 'once' });
    expect(spies.respondApproval).toHaveBeenLastCalledWith('sess-1', 'appr-2', { decision: 'rejected' });
    await expect(
      moderator.session.respondApproval({ interactionId: 'appr-3', decision: 'maybe' }),
    ).rejects.toThrow(/decision/);

    await moderator.session.respondQuestion({
      interactionId: 'q-1',
      answers: { pick: 'a', multi: ['a', 'b'], free: { kind: 'other', text: 'custom' } },
    });
    expect(spies.respondQuestion).toHaveBeenCalledWith('sess-1', 'q-1', {
      answers: {
        pick: { kind: 'single', optionId: 'a' },
        multi: { kind: 'multi', optionIds: ['a', 'b'] },
        free: { kind: 'other', text: 'custom' },
      },
      method: 'click',
    });
    await expect(
      moderator.session.respondQuestion({ sessionId: 'sess-1', questionId: 'q-1', dismissed: true }),
    ).resolves.toMatchObject({ outcome: 'dismissed' });
    expect(spies.dismissQuestion).toHaveBeenCalledWith('sess-1', 'q-1');

    const noRead = await bootPlugin(['session:write'], ['session:write'], 'no-read-lab');
    await expect(noRead.session.listInteractions('sess-1')).rejects.toThrow(/session:interactions/);
  });

  it('falls back to the approvals store when the interactions endpoint is unavailable', async () => {
    spies.listInteractions.mockRejectedValueOnce(new Error('offline'));
    approvalsStore().setSessionApprovals('sess-1', [
      {
        approvalId: 'appr-local',
        sessionId: 'sess-1',
        toolCallId: 'tc-local',
        toolName: 'Edit',
        action: 'edit file',
        display: null,
      },
    ]);
    const ctx = await bootPlugin(['session:interactions'], ['session:interactions'], 'moderator-lab');
    const listed = await ctx.session.listInteractions('sess-1');
    expect(listed).toEqual({
      sessionId: 'sess-1',
      approvals: [
        {
          kind: 'approval',
          interactionId: 'appr-local',
          approvalId: 'appr-local',
          sessionId: 'sess-1',
          toolCallId: 'tc-local',
          toolName: 'Edit',
          action: 'edit file',
          display: null,
        },
      ],
      questions: [],
    });
  });

  it('streams message.delta / thinking.delta to onEvent subscribers with top-level delta + fullText and stops after unsubscribe', async () => {
    const ctx = await bootPlugin(['session:read']);
    const events: Array<Record<string, any>> = [];
    const sub = ctx.session.onEvent('sess-watch', (ev: Record<string, any>) => events.push(ev));
    await vi.waitFor(() => expect(fakeWsConn.subscribeConversation).toHaveBeenCalledWith('sess-watch', 'main'));

    frame('sess-watch', {
      type: 'turns',
      has_more: false,
      turns: [
        {
          turn_id: 't1',
          ordinal: 1,
          kind: 'agent',
          status: 'running',
          started_at: '',
          steps: [],
          items: [{ type: 'assistant_message', item_id: 'm1', text: 'Partial', status: 'running', created_at: '' }],
        },
      ],
    });
    frame('sess-watch', { type: 'item.delta', turn_id: 't1', item_id: 'm1', field: 'text', delta: ' answer' });
    frame('sess-watch', {
      type: 'item.ended',
      turn_id: 't1',
      item: { type: 'assistant_message', item_id: 'm1', text: 'Partial answer!', status: 'ended', created_at: '' },
    });

    await vi.waitFor(() => expect(events.filter((e) => e.type === 'message.delta')).toHaveLength(2));
    const deltas = events.filter((e) => e.type === 'message.delta');
    expect(deltas[0]).toMatchObject({
      sessionId: 'sess-watch',
      agentId: 'main',
      delta: ' answer',
      fullText: 'Partial answer',
      data: { delta: ' answer', fullText: 'Partial answer' },
    });
    expect(deltas[1]).toMatchObject({ delta: '!', fullText: 'Partial answer!' });

    const markers: Array<Record<string, any>> = [];
    ctx.session.onEvent('sess-marker', (ev: Record<string, any>) => markers.push(ev));
    await vi.waitFor(() => expect(fakeWsConn.subscribeConversation).toHaveBeenCalledWith('sess-marker', 'main'));
    frame('sess-marker', {
      type: 'item.started',
      turn_id: 'tm',
      item: { type: 'assistant_message', item_id: 'mk', text: '', status: 'running', created_at: '' },
    });

    sub.dispose();
    await vi.waitFor(() =>
      expect(fakeWsConn.unsubscribeConversation).toHaveBeenCalledWith('sess-watch', ['main']),
    );
    const before = events.length;
    frame('sess-watch', { type: 'item.delta', turn_id: 't1', item_id: 'm1', field: 'text', delta: 'late' });
    frame('sess-marker', { type: 'item.delta', turn_id: 'tm', item_id: 'mk', field: 'text', delta: 'marker' });
    await vi.waitFor(() => expect(markers.some((e) => e.type === 'message.delta')).toBe(true));
    expect(events).toHaveLength(before);
  });
});
