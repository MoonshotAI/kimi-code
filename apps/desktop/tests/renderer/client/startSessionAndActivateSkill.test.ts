// @vitest-environment jsdom
import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { createWorkspaceRig } from '../../../src/renderer/client/testing/workspaceRig';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { ackThinkingPending, foldDaemonThinkingLevel } from '../../../src/renderer/core/lib';


function resetStores(): void {
  const store = workspacesStore();
  store.workspaces = [];
  store.storedActiveWorkspaceId = null;
  store.fsHome = null;
  store.recentRoots = [];
  store.hiddenWorkspaceIds = [];
  store.workspaceOrder = [];
  store.workspaceSortMode = 'manual';
  store.workspaceRecencyFloor = {};
  store.sessionsHasMoreByWorkspace = {};
  store.sessionsLoadingMoreByWorkspace = {};
  store.sessionsCursorByWorkspace = {};
  store.sessionsInitialCountByWorkspace = {};
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionsStore().setPinnedSessionIds([]);
  modeStore().resetMode();
  const prompt = promptStore();
  prompt.queuedBySession = {};
  prompt.inFlightBySession = {};
  prompt.optimisticMessagesBySession = {};
  prompt.setDraftEntry('newChat');
}

const MODEL_DEFAULT_LEVEL = 'high';
const DRAFT_PICK_LEVEL = 'max';

function createdSession(id: string): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    busy: false,
    archived: false,
    cwd: '/workspace',
    model: 'kimi-k3',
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
    workspaceId: 'workspace',
  };
}

function createWorkspaceState() {
  sessionShellStore().sessionLoading = false;
  modeStore().thinking = DRAFT_PICK_LEVEL as never;
  modeStore().draftThinkingExplicit = true;
  let daemonProfileThinking: string | undefined;
  const seedAtSelection: { thinking: string | undefined } = { thinking: undefined };
  const persistControl: { gate?: Promise<void>; fail?: boolean } = {};
  const api = {
    addWorkspace: vi.fn().mockRejectedValue(new Error('older daemon')),
    createSession: vi.fn(async () => createdSession('session-1')),
    getSession: vi.fn(async () => createdSession('session-1')),
    getGitStatus: vi.fn().mockRejectedValue(new Error('not needed')),
    updateSession: vi.fn(async (..._args: unknown[]) => ({})),
    submitPrompt: vi.fn(async (_sid: string, input: { promptId?: string }) => ({ promptId: input.promptId!, userMessageId: input.promptId! })),
  };
  initClientApi(createFakeKimiWebApi(api as never));

  const setActiveSessionId = vi.fn((id: string | undefined) => {
    if (id !== undefined) seedAtSelection.thinking = modeStore().thinkingBySession[id];
    sessionsStore().setActiveSessionId(id);
  });
  const profileWrites: Array<Promise<boolean>> = [];
  const persistSessionProfile = vi.fn((patch: { thinking?: string }, sessionId?: string) => {
    const write = (async () => {
      const sid = sessionId ?? sessionsStore().activeSessionId;
      const token = patch.thinking !== undefined && sid !== undefined
        ? modeStore().pendingThinkingBySession[sid]
        : undefined;
      if (patch.thinking !== undefined) daemonProfileThinking = patch.thinking;
      if (persistControl.gate !== undefined) await persistControl.gate;
      if (persistControl.fail === true) return false;
      if (sid !== undefined) {
        ackThinkingPending(modeStore(), sid, token);
        foldDaemonThinkingLevel(modeStore(), sid, daemonProfileThinking ?? MODEL_DEFAULT_LEVEL);
      }
      return true;
    })();
    profileWrites.push(write);
    return write;
  });
  const whenSessionProfileSettled = vi.fn(
    async () => (await Promise.all(profileWrites)).every(Boolean),
  );
  const modelProvider = {
    skillsBySession: ref({}),
    loadSkillsForSession: vi.fn(),
    draftModel: ref<string | null>('kimi-k3'),
    activateSkill: vi.fn(async () => true),
    setSessionModel: vi.fn(async () => true),
  };

  const deps = {
    sideChat: {},
    modelProvider,
    pushOperationFailure: vi.fn(),
    activity: computed(() => 'idle' as const),
    setSessions: (sessions: AppSession[]) => {
      sessionsStore().setSessions(sessions);
    },
    updateSession: vi.fn(),
    upsertSessionSorted: (next: AppSession) => sessionsStore().sessions.unshift(next),
    appendSession: (next: AppSession) => sessionsStore().sessions.push(next),
    forgetSession: vi.fn(),
    unpinSessions: vi.fn(),
    setActiveSessionId,
    nextOptimisticMsgId: vi.fn(() => 'optimistic'),
    mainUndoTarget: vi.fn(() => null),
    refreshMainTranscript: vi.fn(async () => {}),
    hasLoadedMessages: vi.fn(() => false),
    persistSessionProfile,
    whenSessionProfileSettled,
    markSessionStatusSettled: vi.fn(),
    savePermissionToStorage: vi.fn(),
    goalErrorMessage: vi.fn(),
    initialized: ref(true),
    bootStage: ref('auth'),
    bootRetries: ref(0),
    connectIssue: ref(null),
  };

  const store = workspacesStore();
  store.workspaces = [{ id: 'workspace', root: '/workspace', name: 'workspace', sessionCount: 0 }];
  store.storedActiveWorkspaceId = 'workspace';

  return {
    api,
    modelProvider,
    persistSessionProfile,
    persistControl,
    setActiveSessionId,
    seedAtSelection,
    ws: createWorkspaceRig(deps as never),
  };
}

describe('startSessionAndActivateSkill', () => {
  beforeEach(() => {
    resetStores();
    setKimiClientDeps({ t: (key) => key });
    modelsStore().setModels([
      { id: 'kimi-k3', provider: 'managed:kimi-code', model: 'kimi-k3', maxContextSize: 0 },
    ]);
    modelsStore().setDraftModel(null);
    modelsStore().setDefaultModel(null);
    permissionsStore().$reset();
    permissionsStore().pickInDraft('auto');
  });

  afterEach(() => {
    resetClientApi();
    resetKimiClientDeps();
  });

  it('reuses the selected multi-root project when sending the first prompt', async () => {
    const { api, ws } = createWorkspaceState();
    const store = workspacesStore();
    const singleRoot = { id: 'wm_single', root: '/repo/astro', name: 'astro', additionalDirs: [], sessionCount: 0 };
    const multiRoot = { id: 'wm_multi', root: '/repo/astro', name: 'astro', additionalDirs: ['/repo/starlight'], sessionCount: 0 };
    store.workspaces = [singleRoot, multiRoot];
    store.storedActiveWorkspaceId = multiRoot.id;
    const session = { ...createdSession('session-1'), cwd: multiRoot.root, workspaceId: multiRoot.id };
    api.createSession.mockResolvedValue(session);
    api.getSession.mockResolvedValue(session);
    api.addWorkspace.mockResolvedValue(singleRoot);

    const started = await ws.startSessionAndSendPrompt(
      multiRoot.id,
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: false });
    expect(api.addWorkspace).not.toHaveBeenCalled();
    expect(api.createSession.mock.calls[0]?.[0]).toEqual({ workspaceId: multiRoot.id, cwd: multiRoot.root });
    expect(store.workspaces).toEqual([singleRoot, multiRoot]);
  });

  it('creates in a project known only from its sessions by id, leaving the directory to the server', async () => {
    const { api, ws } = createWorkspaceState();
    const store = workspacesStore();
    const id = 'wd_legacy_123456789abc';
    store.workspaces = [];
    store.storedActiveWorkspaceId = id;
    sessionsStore().setSessions([{ ...createdSession('existing'), cwd: '/repo/legacy', workspaceId: id }]);
    const session = { ...createdSession('session-1'), cwd: '/repo/legacy', workspaceId: id };
    api.createSession.mockResolvedValue(session);
    api.getSession.mockResolvedValue(session);

    const started = await ws.startSessionAndSendPrompt(
      id,
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: false });
    expect(api.addWorkspace).not.toHaveBeenCalled();
    expect(api.createSession.mock.calls[0]?.[0]).toEqual({ workspaceId: id });
  });

  it('passes an immutable composer snapshot through new-session skill activation', async () => {
    const { modelProvider, ws } = createWorkspaceState();
    const snapshot = { version: 1 as const, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'original' }] }] }, attachments: [], attachmentOrder: [] };
    const pending = ws.startSessionAndActivateSkill('workspace', 'example-skill', 'args', [], snapshot);
    snapshot.doc.content[0]!.content[0]!.text = 'changed';
    await pending;
    expect(modelProvider.activateSkill).toHaveBeenCalledWith('example-skill', 'args', [], 'session-1', expect.objectContaining({ snapshot: expect.objectContaining({ doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'original' }] }] } }) }));
  });

  it.each([
    ['the draft page', '/'],
    ['the desktop entry page', '/index.html?kimi_desktop=1'],
  ])('replaces the history entry of %s with the session its draft turns into', async (_name, url) => {
    window.history.pushState(null, '', url);
    const entries = window.history.length;
    const { ws } = createWorkspaceState();
    sessionShellStore().mainView = 'chat';
    onTestFinished(() => ws.sessionRouter().options.history.destroy());

    await ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);

    expect(window.location.pathname).toBe('/sessions/session-1');
    expect(window.history.length).toBe(entries);
  });

  it.each([
    ['another project', (ws: ReturnType<typeof createWorkspaceState>['ws']) => ws.openWorkspaceDraft('other')],
    ['a new chat of the same project', (ws: ReturnType<typeof createWorkspaceState>['ws']) => ws.openWorkspaceDraft('workspace', { entry: 'newChat' })],
  ])('keeps the draft entry of %s opened while the session was being created', async (_name, openDraft) => {
    window.history.pushState(null, '', '/');
    const entries = window.history.length;
    const { api, ws } = createWorkspaceState();
    sessionShellStore().mainView = 'chat';
    onTestFinished(() => ws.sessionRouter().options.history.destroy());
    const store = workspacesStore();
    store.workspaces = [...store.workspaces, { id: 'other', root: '/other', name: 'other', sessionCount: 0 }];
    const created = Promise.withResolvers<AppSession>();
    api.createSession.mockReturnValueOnce(created.promise);

    const activating = ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);
    openDraft(ws);
    created.resolve(createdSession('session-1'));
    await activating;

    expect(window.location.pathname).toBe('/sessions/session-1');
    expect(window.history.length).toBe(entries + 1);
  });

  it('keeps an older keyless draft entry reached while the session was being created', async () => {
    window.history.pushState(null, '', '/');
    window.history.pushState(null, '', '/sessions/existing');
    window.history.pushState(null, '', '/');
    const entries = window.history.length;
    const { api, ws } = createWorkspaceState();
    sessionShellStore().mainView = 'chat';
    onTestFinished(() => ws.sessionRouter().options.history.destroy());
    const created = Promise.withResolvers<AppSession>();
    api.createSession.mockReturnValueOnce(created.promise);

    const activating = ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);
    const landed = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.go(-2);
    await landed;
    created.resolve(createdSession('session-1'));
    await activating;

    expect(window.location.pathname).toBe('/sessions/session-1');
    expect(window.history.length).toBe(entries - 1);
  });

  it('writes the seeded draft settings before activating the skill', async () => {
    const { modelProvider, persistSessionProfile, ws } = createWorkspaceState();

    const result = await ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);

    expect(result).toEqual({ sessionId: 'session-1', activated: true });
    expect(modeStore().thinkingBySession['session-1']).toBe(DRAFT_PICK_LEVEL);
    expect(persistSessionProfile).toHaveBeenCalledWith(
      expect.objectContaining({ thinking: DRAFT_PICK_LEVEL, permissionMode: 'auto' }),
      'session-1',
      true,
    );
    const persistOrder = persistSessionProfile.mock.invocationCallOrder[0]!;
    const activateOrder = modelProvider.activateSkill.mock.invocationCallOrder[0]!;
    expect(persistOrder).toBeLessThan(activateOrder);
    await vi.waitFor(() => expect(modeStore().pendingThinkingBySession['session-1']).toBeUndefined());
  });

  it('arms a draft plan intent for the activation to cash', async () => {
    const { modelProvider, ws } = createWorkspaceState();
    modeStore().draftModes.planMode = true;

    const result = await ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);

    expect(result).toEqual({ sessionId: 'session-1', activated: true });
    expect(modeStore().planArmedBySession['session-1']).toBe(true);
    expect(modelProvider.activateSkill).toHaveBeenCalledWith('agent-browser', undefined, undefined, 'session-1', {
      snapshot: undefined,
    });
  });

  it('forwards composer attachments to the activation', async () => {
    const { modelProvider, ws } = createWorkspaceState();
    const attachments = [
      { fileId: 'f_1', kind: 'image' as const, name: 'shot.png', mediaType: 'image/png', size: 10 },
      { fileId: 'f_2', kind: 'file' as const, name: 'notes.txt', mediaType: 'text/plain', size: 20 },
    ];

    const result = await ws.startSessionAndActivateSkill('workspace', 'agent-browser', 'go', attachments);

    expect(result).toEqual({ sessionId: 'session-1', activated: true });
    expect(modelProvider.activateSkill).toHaveBeenCalledWith('agent-browser', 'go', attachments, 'session-1', {
      snapshot: undefined,
    });
  });

  it('seeds the draft pick before the session is selected', async () => {
    const { seedAtSelection, setActiveSessionId, ws } = createWorkspaceState();

    await ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);

    expect(seedAtSelection.thinking).toBe(DRAFT_PICK_LEVEL);
    expect(setActiveSessionId).toHaveBeenCalledWith('session-1');
  });

  it('shields the pending pick from daemon reports that predate the persist', async () => {
    const { persistControl, ws } = createWorkspaceState();
    let release!: () => void;
    persistControl.gate = new Promise<void>((r) => {
      release = r;
    });

    const pending = ws.startSessionAndActivateSkill('workspace', 'agent-browser', undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(modeStore().pendingThinkingBySession['session-1']).toBeDefined();
    foldDaemonThinkingLevel(modeStore(), 'session-1', MODEL_DEFAULT_LEVEL);
    expect(modeStore().thinkingBySession['session-1']).toBe(DRAFT_PICK_LEVEL);

    release();
    await pending;

    expect(modeStore().thinkingBySession['session-1']).toBe(DRAFT_PICK_LEVEL);
    expect(modeStore().pendingThinkingBySession['session-1']).toBeUndefined();
  });

  it('sends the first prompt after the draft settings write, without settings of its own', async () => {
    const { api, persistSessionProfile, ws } = createWorkspaceState();

    const started = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: false });
    expect(persistSessionProfile).toHaveBeenCalledWith(
      expect.objectContaining({ thinking: DRAFT_PICK_LEVEL, permissionMode: 'auto' }),
      'session-1',
      true,
    );
    const request = (api.submitPrompt.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(Object.keys(request).sort()).toEqual(['content', 'delivery', 'metadata', 'promptId', 'skills']);
    expect(request['promptId']).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(persistSessionProfile.mock.invocationCallOrder[0]!).toBeLessThan(
      api.submitPrompt.mock.invocationCallOrder[0]!,
    );
    expect(modeStore().thinkingBySession['session-1']).toBe(DRAFT_PICK_LEVEL);
    expect(modeStore().pendingThinkingBySession['session-1']).toBeUndefined();
  });

  it('leaves the model the server bound to a new session alone and keeps the draft thinking level', async () => {
    const { api, modelProvider, persistSessionProfile, ws } = createWorkspaceState();
    modelsStore().setDefaultModel('kimi-k3');
    const session = { ...createdSession('session-1'), model: 'legacy-k3' };
    api.createSession.mockResolvedValue(session);
    api.getSession.mockResolvedValue(session);

    const started = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: false });
    expect(api.submitPrompt).toHaveBeenCalledOnce();
    expect(modelProvider.setSessionModel).not.toHaveBeenCalled();
    expect(persistSessionProfile.mock.calls.map(([patch]) => patch)).not.toContainEqual(
      expect.objectContaining({ model: expect.anything() }),
    );
    expect(modeStore().thinkingBySession['session-1']).toBe(DRAFT_PICK_LEVEL);
  });

  it('keeps the config-derived draft thinking level when the created session reports no model yet', async () => {
    const { api, modelProvider, persistSessionProfile, ws } = createWorkspaceState();
    modeStore().draftThinkingExplicit = false;
    modelsStore().setDefaultModel('kimi-k3');
    api.createSession.mockResolvedValue({ ...createdSession('session-1'), model: '' });

    const started = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: false });
    expect(api.createSession.mock.calls[0]?.[0]).toMatchObject({ model: 'kimi-k3' });
    expect(sessionsStore().sessions.find((s) => s.id === 'session-1')?.model).toBe('kimi-k3');
    expect(modelProvider.setSessionModel).not.toHaveBeenCalled();
    expect(persistSessionProfile.mock.calls.map(([patch]) => patch.thinking)).toEqual(
      persistSessionProfile.mock.calls.map(() => undefined),
    );
  });

  it('sends to an existing session on the model the server holds when the visible catalog does not list it', async () => {
    const { api, modelProvider, persistSessionProfile, ws } = createWorkspaceState();
    modelsStore().setDefaultModel('kimi-k3');
    sessionsStore().setSessions([{ ...createdSession('session-1'), model: 'remote-host/model' }]);

    const outcome = await ws.submitPromptInternal('session-1', ws.createPromptEnvelope({ text: 'hello' }));

    expect(outcome).toBe('ok');
    expect(modelProvider.setSessionModel).not.toHaveBeenCalled();
    expect(persistSessionProfile).not.toHaveBeenCalled();
    expect(api.submitPrompt).toHaveBeenCalledOnce();
    expect(sessionsStore().sessions.find((session) => session.id === 'session-1')?.model).toBe('remote-host/model');
  });

  it('rejects the first prompt when the draft settings write fails', async () => {
    const { api, persistControl, ws } = createWorkspaceState();
    persistControl.fail = true;

    const started = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: true });
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('reports a definitive daemon refusal with the created session id', async () => {
    const { api, ws } = createWorkspaceState();
    api.submitPrompt.mockRejectedValueOnce(
      new DaemonApiError({ code: 50000, msg: 'skill.not_found', requestId: 'r' }),
    );

    const started = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: true });
  });

  it('marks a concurrent first-prompt call instead of reporting a failure', async () => {
    const { api, ws } = createWorkspaceState();
    let resolveCreate!: (value: AppSession) => void;
    api.createSession.mockImplementationOnce(
      () => new Promise<AppSession>((resolve) => { resolveCreate = resolve; }),
    );

    const first = ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello' }),
    );
    await vi.waitFor(() => expect(api.createSession).toHaveBeenCalledOnce());
    const second = await ws.startSessionAndSendPrompt(
      'workspace',
      ws.createPromptEnvelope({ text: 'hello again' }),
    );

    expect(second).toEqual({ sessionId: null, promptRejected: false, concurrent: true });

    resolveCreate(createdSession('session-1'));
    await expect(first).resolves.toMatchObject({ sessionId: 'session-1', promptRejected: false });
  });

  it('creates a goal without dropping the initial prompt media or snapshot', async () => {
    const { api, ws } = createWorkspaceState();
    const snapshot = { version: 1 as const, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Inspect image' }] }] }, attachments: [], attachmentOrder: [] };
    const result = await ws.createGoal({ text: 'Inspect image', snapshot, attachments: [{ kind: 'image', fileId: 'image-file', name: 'shot.png' }] });
    expect(result.promptRejected).toBe(false);
    expect(api.submitPrompt).toHaveBeenCalledWith('session-1', expect.objectContaining({
      content: [{ type: 'text', text: 'Inspect image' }, { type: 'image', source: { kind: 'file', fileId: 'image-file' }, name: 'shot.png' }],
      metadata: expect.objectContaining({ kimi_code_composer: snapshot }),
    }));
  });

  it('createGoal reports a rejected objective prompt', async () => {
    const { api, ws } = createWorkspaceState();
    api.submitPrompt.mockRejectedValueOnce(
      new DaemonApiError({ code: 40113, msg: 'model gone', requestId: 'req_1' }),
    );

    const started = await ws.createGoal('ship it');

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: true });
  });

  it('createGoal reports a failed goal write as rejected', async () => {
    const { api, ws } = createWorkspaceState();
    api.updateSession.mockRejectedValueOnce(new Error('daemon down'));

    const started = await ws.createGoal('ship it');

    expect(started).toEqual({ sessionId: 'session-1', promptRejected: true });
  });
});
