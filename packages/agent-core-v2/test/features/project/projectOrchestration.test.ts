import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { LiveRef } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { UserMessage } from '@moonshot-ai/core/llm/message';
import { IAgentLoopService, type LoopSnapshot } from '#/agent/loop/loop';
import { IAgentPermissionModeService, type PermissionModeChangedContext } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ISessionEventBus } from '#/app/event/eventBus';
import type { ModelCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
} from '#/human/interaction/interaction';
import {
  type AgentScopeCreatedEvent,
  type CreateAgentOptions,
  type IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
import type { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';

import { PROJECT_THREAD_PROFILE_DEF } from '#/features/project/projectProfiles';
import type { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import type { ISessionProjectService } from '#/features/project/projectSession';
import { ProjectStoreService } from '#/features/project/projectStoreService';
import {
  PROJECT_EXCLUDED_TOOLS,
  PROJECT_THREAD_LABEL_KEY,
  PROJECT_THREAD_PROFILE,
} from '#/features/project/projectTypes';
import { SessionInteractionBridge } from '#/features/project/sessionInteractionBridge';
import type { ISessionMessagingService } from '#/features/project/sessionMessaging';
import { SessionMessagingService } from '#/features/project/sessionMessagingService';
import { SessionThreadsService } from '#/features/project/sessionThreadsService';
import { ResolveThreadInteractionTool } from '#/features/project/tools/resolveThreadInteractionTool';
import { ForwardMessageTool } from '#/features/project/tools/forwardMessageTool';
import { SendMessageTool } from '#/features/project/tools/sendMessageTool';
import { ThreadListTool } from '#/features/project/tools/threadListTool';
import { TurnProgressTool } from '#/features/project/tools/turnProgressTool';
import { WrapUpTool } from '#/features/project/tools/wrapUpTool';

function createMockLog(): ILogService {
  return {
    _serviceBrand: undefined,
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => createMockLog(),
  } as unknown as ILogService;
}

interface FakeAgent {
  readonly agentId: string;
  readonly createOpts: CreateAgentOptions;
  state: 'idle' | 'running';
  modelAlias: string;
  thinkingLevel: string;
  disallowedTools: readonly string[];
  mode: PermissionMode;
  readonly modeEmitter: Emitter<PermissionModeChangedContext>;
  readonly submitted: UserMessage[];
  readonly steered: UserMessage[];
  readonly cancelled: unknown[];
  historyMessages: Array<{ role: string; content: unknown; origin?: unknown }>;
  readonly handle: IAgentScopeHandle;
}

function createFakeAgent(agentId: string, opts: CreateAgentOptions = {}): FakeAgent {
  const modeEmitter = new Emitter<PermissionModeChangedContext>();
  const agent: FakeAgent = {
    agentId,
    createOpts: opts,
    state: 'idle',
    modelAlias: opts.binding?.model ?? 'kimi-k2.5',
    thinkingLevel: opts.binding?.thinking ?? 'medium',
    disallowedTools: [],
    mode: 'yolo',
    modeEmitter,
    submitted: [],
    steered: [],
    cancelled: [],
    historyMessages: [],
    handle: undefined as unknown as IAgentScopeHandle,
  };
  const loop: Partial<IAgentLoopService> = {
    ready: () => Promise.resolve(),
    canDispatchImmediately: () => agent.state === 'idle',
    data: () => ({
      modelAlias: agent.modelAlias,
      modelCapabilities: {
        max_context_tokens: 256000,
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: true,
        tool_use: true,
        dynamically_loaded_tools: false,
      },
      profileName: opts.binding?.profile ?? 'agent',
      thinkingLevel: agent.thinkingLevel,
      systemPrompt: '',
      disallowedTools: agent.disallowedTools,
    }),
    snapshot: (): LoopSnapshot => ({
      state: agent.state,
      activeTurnId: agent.state === 'running' ? 1 : undefined,
      queue: [],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: false,
    }),
    history: () => agent.historyMessages as never,
    setModel: vi.fn(async (model: string) => {
      agent.modelAlias = model;
      return { model };
    }),
    setThinking: vi.fn((level: string) => {
      agent.thinkingLevel = level;
    }),
    update: vi.fn((patch) => {
      if (patch.disallowedTools !== undefined) {
        agent.disallowedTools = patch.disallowedTools;
      }
    }),
    submit: vi.fn((msg: UserMessage) => {
      agent.submitted.push(msg);
      return { id: 'p-1', acceptedAs: agent.state === 'running' ? 'queue' : 'turn' } as const;
    }),
    sendNow: vi.fn((msg: UserMessage) => {
      agent.steered.push(msg);
      return { id: 'p-2', acceptedAs: 'steer' } as const;
    }) as unknown as IAgentLoopService['sendNow'],
    addLoopHook: vi.fn(() => ({ dispose: () => {} })),
    cancel: vi.fn((_target, reason) => {
      agent.cancelled.push(reason);
      agent.state = 'idle';
      return true;
    }),
  };
  const permMode: Partial<IAgentPermissionModeService> = {
    get mode() {
      return agent.mode;
    },
    onDidChangeMode: modeEmitter.event,
    setMode: (next: PermissionMode) => {
      const previousMode = agent.mode;
      agent.mode = next;
      modeEmitter.fire({ mode: next, previousMode });
    },
  };
  const handle: IAgentScopeHandle = {
    id: agentId,
    kind: 'agent' as never,
    accessor: {
      get: ((id: unknown) => {
        if (id === IAgentLoopService) return loop;
        if (id === IAgentPermissionModeService) return permMode;
        throw new Error(`Unexpected service lookup: ${String(id)}`);
      }) as IAgentScopeHandle['accessor']['get'],
    },
    dispose: async () => {},
  };
  (agent as { handle: IAgentScopeHandle }).handle = handle;
  return agent;
}

describe('Project Beta Stage 2: Threads, Messaging & Interaction Bridge', () => {
  let homeDir: string;
  let sessionDir: string;
  let sessionId: string;
  let store: ProjectStoreService;
  let projectId: string;
  let fakeAgents: Map<string, FakeAgent>;
  let createScopeEmitter: Emitter<AgentScopeCreatedEvent>;
  let threads: SessionThreadsService;
  let messaging: SessionMessagingService;
  let bridge: SessionInteractionBridge;
  let acquire: Mock<IProjectWorktreeService['acquire']>;
  let release: Mock<IProjectWorktreeService['release']>;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-proj2-home-'));
    sessionDir = await mkdtemp(join(tmpdir(), 'kimi-proj2-sess-'));
    sessionId = `sess-${Math.random().toString(36).slice(2, 10)}`;
    store = new ProjectStoreService(
      { _serviceBrand: undefined, homeDir } as unknown as IBootstrapService,
      createMockLog(),
    );
    const createdProject = await store.create({
      name: 'Beta Project',
      workspacePath: sessionDir,
      maxConcurrentThreads: 3,
    });
    projectId = createdProject.id;

    fakeAgents = new Map();
    const mainAgent = createFakeAgent(MAIN_AGENT_ID);
    fakeAgents.set(MAIN_AGENT_ID, mainAgent);
    createScopeEmitter = new Emitter<AgentScopeCreatedEvent>();

    const lifecycle: IAgentLifecycleService = {
      _serviceBrand: undefined,
      onDidCreate: new Emitter<never>().event,
      onDidCreateScope: createScopeEmitter.event,
      onWillClose: new Emitter<never>().event,
      onDidClose: new Emitter<never>().event,
      create: vi.fn(async (opts: CreateAgentOptions = {}) => {
        const id = opts.agentId ?? `agent-${String(fakeAgents.size)}`;
        const created = createFakeAgent(id, opts);
        fakeAgents.set(id, created);
        const context = { agentId: id, generation: 1 } as never;
        createScopeEmitter.fire({ context, handle: created.handle });
        return context;
      }),
      fork: vi.fn(),
      get: (id) => (fakeAgents.has(id) ? ({ agentId: id, generation: 1 } as never) : undefined),
      list: () => [...fakeAgents.keys()].map((id) => ({ agentId: id, generation: 1 }) as never),
      remove: vi.fn(async (agent) => {
        fakeAgents.delete(agent.agentId);
      }),
      handleOf: (id) => fakeAgents.get(id)?.handle,
      adopt: vi.fn(),
    };

    const models: readonly ModelCatalogItem[] = [
      {
        provider: 'moonshot',
        model: 'kimi-k2.5',
        display_name: 'Kimi K2.5',
        max_context_size: 256000,
        capabilities: ['thinking', 'tool_use'],
        support_efforts: ['low', 'medium', 'high'],
        default_effort: 'medium',
      },
      {
        provider: 'moonshot',
        model: 'kimi-fast',
        display_name: 'Kimi Fast',
        max_context_size: 128000,
        capabilities: ['tool_use'],
        support_efforts: ['low'],
        default_effort: 'low',
      },
    ];
    const providerCatalog = {
      _serviceBrand: undefined,
      listModels: async () => models,
      findByName: (name: string) =>
        models.filter((m) => m.model === name || m.display_name === name).map((m) => m.model),
    } as unknown as IProviderCatalogService;

    const profileCatalog = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: () => undefined,
    } as unknown as ISessionAgentProfileCatalog;

    const eventBus = {
      subscribe: () => ({ dispose: () => {} }),
    } as unknown as ISessionEventBus;

    const sessionCtx: ISessionContext = {
      _serviceBrand: undefined,
      sessionId,
      workspaceId: 'ws-1',
      sessionDir,
      metaScope: 'meta',
      cwd: '/tmp',
      scope: (k) => (k ? `s/${k}` : 's'),
    };

    const sessionProject: ISessionProjectService = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      projectId,
      paths: store.pathsOf(projectId),
      onDidChangeProjectBinding: new Emitter<string | undefined>().event,
      bindProject: async () => {},
      sync: () => {},
      seedCoordinatorOpeningMessage: async () => false,
    };

    acquire = vi.fn(async () => ({
      kind: 'ready' as const,
      workspace: { kind: 'main' as const, path: '/tmp' },
      notes: [],
    }));
    release = vi.fn(async () => undefined);
    const worktrees = {
      _serviceBrand: undefined,
      acquire,
      release,
    } as unknown as IProjectWorktreeService;
    const messagingRef: { current: ISessionMessagingService | undefined } = { current: undefined };
    threads = new SessionThreadsService(
      sessionCtx,
      sessionProject,
      store,
      lifecycle,
      providerCatalog,
      profileCatalog,
      eventBus,
      createMockLog(),
      worktrees,
      { read: async () => ({}), registerAgent: async () => {} } as unknown as ISessionMetadata,
      messagingRef as LiveRef<ISessionMessagingService>,
    );
    messaging = new SessionMessagingService(
      sessionCtx,
      lifecycle,
      threads,
      eventBus,
      createMockLog(),
    );
    messagingRef.current = messaging;
    bridge = new SessionInteractionBridge(
      sessionCtx,
      sessionProject,
      threads,
      messaging,
      lifecycle,
      createMockLog(),
    );
  });

  afterEach(async () => {
    interactions.purgeSession(sessionId);
    bridge.dispose();
    messaging.dispose();
    threads.dispose();
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(sessionDir, { recursive: true, force: true });
  });

  it('defines a clean unified project-thread base profile with MCP, 1-level subagents, and no legacy modes', () => {
    expect(PROJECT_THREAD_PROFILE_DEF.name).toBe(PROJECT_THREAD_PROFILE);
    expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain('mcp__*');
    expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain('Agent');
    expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain('SendMessage');
    expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain('TurnProgress');
    expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain('WrapUp');
    expect(PROJECT_THREAD_PROFILE_DEF.tools).not.toContain('ThreadCreate');
    expect(PROJECT_THREAD_PROFILE_DEF.subagents).toEqual(['coder', 'explore']);
    for (const removed of PROJECT_EXCLUDED_TOOLS) {
      expect(PROJECT_THREAD_PROFILE_DEF.tools).not.toContain(removed);
    }
  });

  it('creates independent Thread workers with model/thinking validation and custom project roles', async () => {
    await store.writeRole(projectId, undefined, {
      name: 'sec-auditor',
      description: 'Security auditor',
      model: 'kimi-k2.5',
      thinking: 'high',
      disallowedTools: ['Bash'],
      prompt: 'Audit carefully for injection and auth bugs.',
    });

    await expect(
      threads.create({ title: 'Bad model', brief: 'test', model: 'nonexistent-model' }),
    ).rejects.toThrow(/Unknown model/);

    await expect(
      threads.create({ title: 'Bad effort', brief: 'test', model: 'kimi-fast', thinking: 'high' }),
    ).rejects.toThrow(/not supported/);

    const created = await threads.create({
      title: 'Auth Audit',
      brief: 'Review token refresh flow',
      role: 'sec-auditor',
      readOnly: true,
    });

    expect(created.model).toBe('kimi-k2.5');
    expect(created.thinking).toBe('high');
    expect(created.role).toBe('sec-auditor');
    expect(created.readOnly).toBe(true);

    const agent = fakeAgents.get(created.id)!;
    expect(agent.createOpts.type).toBe('independent');
    expect(agent.createOpts.parentAgentId).toBeNull();
    expect(agent.createOpts.binding?.profile).toBe(PROJECT_THREAD_PROFILE);
    expect(agent.createOpts.labels?.[PROJECT_THREAD_LABEL_KEY]).toBe('true');
    expect(agent.disallowedTools).toEqual(['Bash']);
    expect(agent.submitted.length).toBe(1);

    const configured = await threads.configure(created.id, {
      model: 'kimi-fast',
      thinking: 'low',
      title: 'Auth Audit Fast',
    });
    expect(configured.model).toBe('kimi-fast');
    expect(configured.thinking).toBe('low');
    expect(configured.title).toBe('Auth Audit Fast');
    expect(agent.modelAlias).toBe('kimi-fast');
    expect(agent.thinkingLevel).toBe('low');

    const stopped = await threads.stop(created.id, { markDone: true });
    expect(stopped.status).toBe('done');
    expect(agent.cancelled.length).toBe(1);
  });

  it('asks for a folder when a thread is created and gives it back when it is done or deleted, not when it is stopped', async () => {
    const worktree = {
      kind: 'worktree',
      worktreeId: 'wt-1',
      path: '/worktrees/one',
      branch: 'kimi/one',
      baseRef: 'main',
      baseCommit: 'abc',
      link: 'attached',
    } as const;
    acquire.mockResolvedValue({ kind: 'ready', workspace: worktree, notes: [] });
    const created = await threads.create({ title: 'One', brief: 'Do it', worktree: true, base: 'main' });
    expect(acquire.mock.calls[0]?.[0]).toMatchObject({
      threadId: created.id,
      threadTitle: 'One',
      request: true,
      base: 'main',
      readOnly: false,
    });
    expect(fakeAgents.get(created.id)!.createOpts).toMatchObject({
      environmentId: 'local',
      environmentCwd: '/worktrees/one',
      labels: { project_worktree_id: 'wt-1' },
    });

    await threads.stop(created.id);
    expect(release).not.toHaveBeenCalled();
    await threads.configure(created.id, { status: 'done' });
    expect(release.mock.calls).toEqual([[created.id, { reason: 'done', sessionId }]]);
    expect((await threads.get(created.id))?.workspace).toMatchObject({ link: 'released', branch: 'kimi/one' });

    await threads.delete(created.id);
    expect(release.mock.calls.at(-1)).toEqual([created.id, { reason: 'deleted', sessionId }]);
  });

  it('enforces star-topology messaging, steer delivery, and TurnProgress/WrapUp tools', async () => {
    const t1 = await threads.create({ title: 'Worker One', brief: 'Task 1', autoStart: false });
    const t2 = await threads.create({ title: 'Worker Two', brief: 'Task 2', autoStart: false });
    const workerOne = fakeAgents.get(t1.id)!;
    const coordinator = fakeAgents.get(MAIN_AGENT_ID)!;

    workerOne.state = 'running';
    const sendFromCoord = new SendMessageTool(
      { _serviceBrand: undefined, agentId: MAIN_AGENT_ID } as never,
      messaging,
    );
    const coordRes = await sendFromCoord.execute({
      args: { to: t1.id, summary: 'Focus on OAuth', content: 'Check PKCE verifier first.', delivery: 'steer' },
      context: { turnId: 1 },
    } as never);
    expect(coordRes.outcome).not.toBe('failed');
    expect(workerOne.steered.length).toBe(1);

    const sendFromThread = new SendMessageTool(
      { _serviceBrand: undefined, agentId: t1.id } as never,
      messaging,
    );
    const forbiddenP2P = await sendFromThread.execute({
      args: { to: t2.id, summary: 'Hey peer', content: 'Direct message' },
      context: { turnId: 1 },
    } as never);
    expect(forbiddenP2P.outcome).toBe('failed');

    const toCoord = await sendFromThread.execute({
      args: { to: 'coordinator', summary: 'Found PKCE bug', content: 'Detailed report in outputs/audit.md' },
      context: { turnId: 1 },
    } as never);
    expect(toCoord.outcome).not.toBe('failed');
    expect(coordinator.submitted.length).toBe(1);
    expect(messaging.hasSentToCoordinatorInTurn(t1.id, 1)).toBe(true);

    const progressTool = new TurnProgressTool(
      { _serviceBrand: undefined, agentId: t1.id } as never,
      threads,
    );
    await progressTool.execute({
      args: {
        items: [
          { content: 'Read auth middleware', status: 'completed' },
          { content: 'Write audit report', status: 'in_progress' },
        ],
      },
    } as never);
    expect((await threads.get(t1.id))?.turnProgress?.length).toBe(2);

    const wrapUpTool = new WrapUpTool(
      { _serviceBrand: undefined, agentId: t1.id } as never,
      threads,
    );
    await wrapUpTool.execute({
      args: {
        recap: 'Audited PKCE verifier and wrote outputs/audit.md.',
        ask: 'Should we patch the refresh endpoint next?',
        status: 'done',
      },
    } as never);
    const afterWrap = await threads.get(t1.id);
    expect(afterWrap?.status).toBe('done');
    expect(afterWrap?.lastSummary).toContain('PKCE verifier');
    expect(afterWrap?.wrapUp?.ask).toContain('refresh endpoint');
  });

  it('forwards thread questions/approvals by single interaction_id when Coordinator is auto and hands over on yolo->auto', async () => {
    const t1 = await threads.create({ title: 'UI Polish', brief: 'Polish layout', autoStart: false });
    const coordinator = fakeAgents.get(MAIN_AGENT_ID)!;

    const pendingPromise = interactions.request({
      id: 'question_shared_1',
      kind: 'question',
      payload: {
        questions: [
          {
            question: 'Which palette should we use?',
            options: [
              { label: 'Slate', description: 'Neutral and calm', recommended: true },
              { label: 'Indigo', description: 'Higher contrast' },
            ],
          },
        ],
      },
      tags: {
        [INTERACTION_TAG_SESSION_ID]: sessionId,
        [INTERACTION_TAG_AGENT_ID]: t1.id,
      },
    });

    await vi.waitFor(async () => {
      expect((await threads.get(t1.id))?.status).toBe('waiting_on_you');
    });
    expect(coordinator.submitted.length).toBe(0);

    coordinator.handle.accessor.get(IAgentPermissionModeService).setMode('auto');
    await vi.waitFor(() => {
      expect(coordinator.submitted.length).toBe(1);
    });
    const firstSubmitted = coordinator.submitted[0];
    expect(firstSubmitted).toBeDefined();
    const forwardedText = (firstSubmitted!.content[0] as { text: string }).text;
    expect(forwardedText).toContain('question_shared_1');
    expect(forwardedText).toContain('[Recommended]');

    const resolveTool = new ResolveThreadInteractionTool(bridge, threads);
    const resolved = await resolveTool.execute({
      args: {
        interaction_id: 'question_shared_1',
        answers: { 'Which palette should we use?': 'Slate' },
      },
    } as never);
    expect(resolved.outcome).not.toBe('failed');

    const answer = await pendingPromise;
    expect(answer).toEqual({ answers: { 'Which palette should we use?': 'Slate' } });

    await vi.waitFor(async () => {
      expect((await threads.get(t1.id))?.status).toBe('idle');
    });

    const alreadyRes = await resolveTool.execute({
      args: {
        interaction_id: 'question_shared_1',
        answers: { 'Which palette should we use?': 'Indigo' },
      },
    } as never);
    expect(alreadyRes.outcome).not.toBe('failed');
    const alreadyText = (alreadyRes.content[0] as { text: string }).text;
    expect(JSON.parse(alreadyText).already_resolved).toBe(true);
  });

  it('supports ForwardMessage verbatim turn-ending, pending message queue while busy, and ThreadList anti-polling', async () => {
    const t1 = await threads.create({ title: 'API Builder', brief: 'Build routes', autoStart: false });
    const workerOne = fakeAgents.get(t1.id)!;
    const coordinator = fakeAgents.get(MAIN_AGENT_ID)!;

    coordinator.historyMessages = [
      {
        role: 'user',
        content: [{ type: 'text', text: 'Please add rate limiting to /api/v1/login with 5 req/min.' }],
      },
    ];

    workerOne.state = 'running';
    const pendingUpdates: number[] = [];
    messaging.onDidChangePendingMessages(() => {
      pendingUpdates.push(messaging.listPendingMessages().length);
    });

    const forwardTool = new ForwardMessageTool(
      { _serviceBrand: undefined, agentId: MAIN_AGENT_ID } as never,
      coordinator.handle.accessor.get(IAgentLoopService),
      messaging,
    );
    const forwardRes = await forwardTool.execute({
      args: {
        to: t1.id,
        note: 'Apply to auth routes only',
        delivery: 'queue',
      },
      context: { turnId: 1 },
    } as never);
    expect(forwardRes.outcome).not.toBe('failed');
    expect(forwardRes.stopTurn).toBe(true);

    expect(workerOne.submitted.length).toBe(0);
    const pending = messaging.listPendingMessages();
    expect(pending.length).toBe(1);
    expect(pending[0]?.forwarded).toBe(true);
    expect(pending[0]?.note).toBe('Apply to auth routes only');
    expect(pending[0]?.content).toContain('5 req/min');
    expect(pendingUpdates).toContain(1);

    const threadListTool = new ThreadListTool(threads, bridge);
    await threads.configure(t1.id, { status: 'working' });
    const firstList = await threadListTool.execute({
      args: {},
      context: { turnId: 2 },
    } as never);
    const firstPayload = JSON.parse((firstList.content[0] as { text: string }).text) as {
      warning?: string;
    };
    expect(firstPayload.warning).toBeUndefined();

    const secondList = await threadListTool.execute({
      args: {},
      context: { turnId: 2 },
    } as never);
    const secondPayload = JSON.parse((secondList.content[0] as { text: string }).text) as {
      warning?: string;
    };
    expect(secondPayload.warning).toContain('Do NOT poll ThreadList');

    const thirdList = await threadListTool.execute({
      args: {},
      context: { turnId: 2 },
    } as never);
    expect(thirdList.stopTurn).toBe(true);
  });
});
