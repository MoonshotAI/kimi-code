import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
} from '../../../src/renderer/core/api';
import { checkOperationFailures } from '../../../src/renderer/client/testing/operationFailures';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalCostUsd: 0,
  contextTokens: 0,
  contextLimit: 0,
  turnCount: 0,
};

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
    usage: { ...usage },
    messageCount: 0,
    workspaceId: 'workspace-1',
  };
}

function listedOf(s: AppSession): AppSession {
  return { ...s, lastPrompt: s.lastPrompt ?? 'prompt' };
}

function makeConnection(): KimiEventConnection {
  return {
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
}

let clientApiMock: Record<string, unknown>;
let expectFailure: ReturnType<typeof checkOperationFailures>;

beforeEach(async () => {
  vi.resetModules();
  const { initClientApi, resetClientApi } = await import('../../../src/renderer/client/client/api');
  const { setKimiClientDeps, resetKimiClientDeps } = await import('../../../src/renderer/client/client/deps');
  const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
  clientApiMock = {};
  initClientApi(createFakeKimiWebApi(clientApiMock));
  setKimiClientDeps({ t: (key) => key });
  onTestFinished(() => {
    resetClientApi();
    resetKimiClientDeps();
  });
  expectFailure = checkOperationFailures(warningsStore());
});

function baseApi(
  initial: AppSession[],
  connection: KimiEventConnection,
  handlersRef: { handlers?: KimiEventHandlers },
): Partial<KimiWebApi> {
  return {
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
      { id: 'workspace-1', root: '/workspace', name: 'Workspace', sessionCount: initial.length },
    ]),
    getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
    listSessions: vi.fn(async () => ({ items: [], hasMore: false, nextPageToken: null, total: 0 })),
    listSessionGroups: vi.fn(async () => ({
      groups: [
        {
          workspaceId: 'workspace-1',
          sessions: initial.map(listedOf),
          total: initial.length,
        },
      ],
      hasMore: false,
      nextPageToken: null,
      total: initial.length,
    })),
    getSession: vi.fn(async (id: string) => session(id)),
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
    getFileUrl: (fileId) => `file:${fileId}`,
    connectEvents: vi.fn((nextHandlers: KimiEventHandlers) => {
      handlersRef.handlers = nextHandlers;
      return connection;
    }),
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
}

describe('agent state frames', () => {
  it('folds the main agent frame into the session settings authoritatively', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    handlersRef.handlers?.onAgentState?.('s_1', 'main', {
      status: 'running',
      model: 'model-2',
      thinking: 'low',
      permissionMode: 'yolo',
      planMode: true,
      swarmMode: false,
      towerMode: false,
    });
    await vi.waitFor(() => expect(hooks.useSessionModes().planMode.value).toBe(true));
    expect(hooks.useConversationStatus().status.value.permission).toBe('yolo');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', {
      status: 'idle',
      model: 'model-2',
      thinking: 'low',
      permissionMode: 'manual',
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });
    await vi.waitFor(() => expect(hooks.useSessionModes().planMode.value).toBe(false));
    expect(hooks.useConversationStatus().status.value.permission).toBe('manual');
  });

  it('applies agent and usage frames that arrived before the session row', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    handlersRef.handlers?.onAgentState?.('s_2', 'main', {
      status: 'idle',
      model: 'model-9',
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });
    handlersRef.handlers?.onAgentUsage?.('s_2', 'main', { contextTokens: 5000, contextLimit: 200000 });
    sessionsStore().upsertSessionSorted(session('s_2'));
    await flush();

    const row = sessionsStore().sessions.find((s) => s.id === 's_2');
    expect(row?.model).toBe('model-9');
    expect(row?.usage.contextTokens).toBe(5000);
    expect(row?.usage.contextLimit).toBe(200000);
  });

  it('shows a model switch while its write is in flight, then follows the agent frames', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    let releaseWrite!: () => void;
    clientApiMock.updateSession = vi.fn(
      () => new Promise((resolve) => { releaseWrite = () => resolve(session('s_1')); }),
    );

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    const frame = (model: string) => ({
      status: 'idle' as const,
      model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });

    const switching = hooks.useModelSwitching().setSessionModel('s_1', 'model-2');
    await flush();
    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame('model-1'));
    await flush();
    expect(modelOf()).toBe('model-2');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame('model-2'));
    releaseWrite();
    await expect(switching).resolves.toBe(true);
    expect(modelOf()).toBe('model-2');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame('model-3'));
    await flush();
    expect(modelOf()).toBe('model-3');
  });

  it('keeps a model switch whose write is answered before its agent frame arrives', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    const state = (model: string, profileRevision: number) => ({
      status: 'idle' as const,
      compacting: false,
      model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });
    clientApiMock.updateSession = vi.fn(async () => ({ session: session('s_1'), agent: state('model-2', 2) }));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-1', 1));
    await flush();
    expect(modelOf()).toBe('model-1');

    await expect(hooks.useModelSwitching().setSessionModel('s_1', 'model-2')).resolves.toBe(true);
    expect(modelOf()).toBe('model-2');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-2', 2));
    await flush();
    expect(modelOf()).toBe('model-2');
  });

  it('keeps newer settings when an agent frame with a lower profile revision arrives later', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const { agentStatesStore } = await import('../../../src/renderer/client/stores/agentStates');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    const state = (status: 'idle' | 'running', model: string, planMode: boolean, profileRevision: number) => ({
      status,
      compacting: false,
      model,
      planMode,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('idle', 'model-3', true, 3));
    await vi.waitFor(() => expect(hooks.useSessionModes().planMode.value).toBe(true));
    expect(modelOf()).toBe('model-3');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('running', 'model-2', false, 2));
    await flush();
    expect(modelOf()).toBe('model-3');
    expect(hooks.useSessionModes().planMode.value).toBe(true);
    expect(agentStatesStore().running('s_1', 'main')).toBe(true);

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('idle', 'model-4', false, 4));
    await vi.waitFor(() => expect(hooks.useSessionModes().planMode.value).toBe(false));
    expect(modelOf()).toBe('model-4');
    expect(agentStatesStore().running('s_1', 'main')).toBe(false);
  });

  it('takes the first agent frame after the connection closes as the new baseline', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    const state = (model: string, profileRevision: number) => ({
      status: 'idle' as const,
      compacting: false,
      model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-3', 50));
    await flush();
    expect(modelOf()).toBe('model-3');

    handlersRef.handlers?.onConnectionChange(false);
    handlersRef.handlers?.onConnectionChange(true);
    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-2', 7));
    await flush();
    expect(modelOf()).toBe('model-2');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-1', 6));
    await flush();
    expect(modelOf()).toBe('model-2');
  });

  it('takes the first agent frame after a remote host reconnects as the new baseline', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([{ ...session('s_1'), hostId: 'host-1' }], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    const state = (model: string, profileRevision: number) => ({
      status: 'idle' as const,
      compacting: false,
      model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-3', 50));
    await flush();
    expect(modelOf()).toBe('model-3');

    handlersRef.handlers?.onConnectionChange(true, 'host-1');
    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-2', 7));
    await flush();
    expect(modelOf()).toBe('model-2');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-1', 6));
    await flush();
    expect(modelOf()).toBe('model-2');
  });

  it('keeps a newer agent frame when another host connects while a profile write is in flight', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    const state = (model: string, profileRevision: number) => ({
      status: 'idle' as const,
      compacting: false,
      model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });
    let answerWrite: () => void = () => {};
    clientApiMock.updateSession = vi.fn(
      () =>
        new Promise((resolve) => {
          answerWrite = () => resolve({ session: session('s_1'), agent: state('model-2', 2) });
        }),
    );

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-1', 1));
    await flush();

    const write = hooks.useModelSwitching().setSessionModel('s_1', 'model-2');
    await flush();
    handlersRef.handlers?.onAgentState?.('s_1', 'main', state('model-3', 3));
    handlersRef.handlers?.onConnectionChange(true, 'host-1');
    answerWrite();
    await write;
    await flush();
    expect(modelOf()).toBe('model-3');
  });

  it('keeps the draft thinking pick when the initial frame arrives during its write', async () => {
    vi.stubGlobal('WebSocket', vi.fn());

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([], connection, handlersRef));
    const created = session('s_1');
    clientApiMock.createSession = vi.fn(async () => created);
    clientApiMock.getSession = vi.fn(async () => created);
    clientApiMock.submitPrompt = vi.fn(async () => ({ promptId: 'prompt-1', userMessageId: 'message-1' }));
    let releaseWrite!: () => void;
    clientApiMock.updateSession = vi.fn(
      () => new Promise((resolve) => { releaseWrite = () => resolve(created); }),
    );

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { modeStore } = await import('../../../src/renderer/client/stores/mode');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await flush();
    await hooks.useModelSwitching().setThinking('max');
    const starting = hooks.usePromptPipeline().startSessionAndSendPrompt(
      'workspace-1',
      hooks.usePromptPipeline().createPromptEnvelope({ text: 'hello' }),
    );
    await vi.waitFor(() => expect(clientApiMock.updateSession).toHaveBeenCalled());
    const frame = (thinking: string) => ({
      status: 'idle' as const,
      model: 'model-1',
      thinking,
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });

    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame('high'));
    await flush();
    expect(modeStore().thinkingBySession['s_1']).toBe('max');

    releaseWrite();
    await expect(starting).resolves.toEqual({ sessionId: 's_1', promptRejected: false });
    expect(modeStore().thinkingBySession['s_1']).toBe('max');

    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame('low'));
    await flush();
    expect(modeStore().thinkingBySession['s_1']).toBe('low');
  });

  it('falls back to the latest agent frame when a model switch fails', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    const writeError = new Error('write failed');
    expectFailure('persistSessionProfile', writeError);
    let failWrite!: () => void;
    clientApiMock.updateSession = vi.fn(
      () => new Promise((_resolve, reject) => { failWrite = () => reject(writeError); }),
    );

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;

    const switching = hooks.useModelSwitching().setSessionModel('s_1', 'model-2');
    await flush();
    handlersRef.handlers?.onAgentState?.('s_1', 'main', {
      status: 'idle',
      model: 'model-1',
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });
    await flush();
    expect(modelOf()).toBe('model-2');

    failWrite();
    await expect(switching).resolves.toBe(false);
    expect(modelOf()).toBe('model-1');
  });

  it('follows a frame without a model or thinking level, also after a failed write', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    const writeError = new Error('write failed');
    expectFailure('persistSessionProfile', writeError);
    clientApiMock.updateSession = vi.fn(async () => {
      throw writeError;
    });

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
    const { modeStore } = await import('../../../src/renderer/client/stores/mode');
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    const frame = { status: 'idle' as const, planMode: false, swarmMode: false, towerMode: false };
    handlersRef.handlers?.onAgentState?.('s_1', 'main', { ...frame, model: 'model-1', thinking: 'high' });
    handlersRef.handlers?.onAgentState?.('s_1', 'main', frame);
    await flush();
    const modelOf = () => sessionsStore().sessions.find((s) => s.id === 's_1')?.model;
    expect(modelOf()).toBe('');
    expect(modeStore().thinkingBySession['s_1']).toBeUndefined();

    await expect(hooks.useModelSwitching().setSessionModel('s_1', 'model-2')).resolves.toBe(false);
    expect(modelOf()).toBe('');
  });

  it('reports an earlier failure in the same settings write chain', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));
    const writeError = new Error('write failed');
    expectFailure('persistSessionProfile', writeError);
    clientApiMock.updateSession = vi.fn()
      .mockRejectedValueOnce(writeError)
      .mockResolvedValue(session('s_1'));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    const first = hooks.useModelSwitching().setSessionModel('s_1', 'model-2');
    const second = hooks.useModelSwitching().setSessionModel('s_1', 'model-3');
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
  });

  it('shows the main agent todo frame in the dock', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    handlersRef.handlers?.onAgentTodos?.('s_1', 'agent-1', [{ title: 'side work', status: 'pending' }]);
    handlersRef.handlers?.onAgentTodos?.('s_1', 'main', [
      { title: 'write tests', status: 'in_progress' },
      { title: 'ship', status: 'pending' },
    ]);
    await vi.waitFor(() =>
      expect(hooks.useConversationViews().todos.value).toEqual([
        { title: 'write tests', status: 'in_progress' },
        { title: 'ship', status: 'pending' },
      ]),
    );

    handlersRef.handlers?.onAgentTodos?.('s_1', 'main', []);
    await vi.waitFor(() => expect(hooks.useConversationViews().todos.value).toEqual([]));
  });

  it('shows the MCP servers of the main agent for the open session only', async () => {
    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1'), session('s_2')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();
    expect(hooks.useConversationViews().mcpServers.value).toEqual([]);

    handlersRef.handlers?.onAgentMcpServers?.('s_1', 'agent-1', [
      { name: 'side', transport: 'stdio', status: 'connected', toolCount: 1 },
    ]);
    handlersRef.handlers?.onAgentMcpServers?.('s_2', 'main', [
      { name: 'other', transport: 'http', status: 'connected', toolCount: 2 },
    ]);
    handlersRef.handlers?.onAgentMcpServers?.('s_1', 'main', [
      { name: 'docs', transport: 'http', status: 'pending', toolCount: 0 },
    ]);
    await vi.waitFor(() =>
      expect(hooks.useConversationViews().mcpServers.value).toEqual([
        { name: 'docs', transport: 'http', status: 'pending', toolCount: 0 },
      ]),
    );

    handlersRef.handlers?.onAgentMcpServers?.('s_1', 'main', [
      { name: 'docs', transport: 'http', status: 'failed', toolCount: 0, error: 'connection refused' },
    ]);
    await vi.waitFor(() =>
      expect(hooks.useConversationViews().mcpServers.value).toEqual([
        { name: 'docs', transport: 'http', status: 'failed', toolCount: 0, error: 'connection refused' },
      ]),
    );

    await hooks.useSessionSelection().selectSession('s_2');
    await vi.waitFor(() =>
      expect(hooks.useConversationViews().mcpServers.value).toEqual([
        { name: 'other', transport: 'http', status: 'connected', toolCount: 2 },
      ]),
    );
  });

  it('folds context usage into the status bar, including post-compaction drops', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(0);

    handlersRef.handlers?.onAgentUsage?.('s_1', 'main', { contextTokens: 784000, contextLimit: 1000000 });
    await vi.waitFor(() => expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(784000));
    expect(hooks.useConversationStatus().status.value.ctxMax).toBe(1000000);

    handlersRef.handlers?.onAgentUsage?.('s_1', 'main', { contextTokens: 48800, contextLimit: 1000000 });
    await vi.waitFor(() => expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(48800));
    expect(hooks.useConversationStatus().status.value.ctxMax).toBe(1000000);

    handlersRef.handlers?.onAgentUsage?.('s_1', 'main', { contextTokens: 1200 });
    await vi.waitFor(() => expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(1200));
    expect(hooks.useConversationStatus().status.value.ctxMax).toBe(0);
  });

  it('leaves the usage untouched when only the agent state changes', async () => {
    vi.stubGlobal('WebSocket', class {});

    const connection = makeConnection();
    const handlersRef: { handlers?: KimiEventHandlers } = {};
    Object.assign(clientApiMock, baseApi([session('s_1')], connection, handlersRef));

    const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
    startKimiClient();
    const hooks = await import('../../../src/renderer/client/composables');
    await hooks.useWorkspaceBoot().load();
    await hooks.useSessionSelection().selectSession('s_1');
    await flush();

    handlersRef.handlers?.onAgentUsage?.('s_1', 'main', { contextTokens: 48000, contextLimit: 1000000 });
    await vi.waitFor(() => expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(48000));

    handlersRef.handlers?.onAgentState?.('s_1', 'main', {
      status: 'idle',
      thinking: 'high',
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });
    await flush();
    expect(hooks.useConversationStatus().status.value.ctxUsed).toBe(48000);
  });
});
