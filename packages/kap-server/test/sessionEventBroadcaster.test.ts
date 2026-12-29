import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  AgentContext,
  ClientKind,
  IScopeHandle,
  Scope,
  SessionActivityCause,
  SessionActivityChangedEvent,
  SessionActivityState,
} from '@moonshot-ai/agent-core-v2';
import {
  CoreLoopEvent,
  Error2,
  ErrorCodes,
  IBootstrapService,
  INTERACTION_TAG_SESSION_ID,
  LifecycleScope,
  ManagedPolicyErrors,
  IAgentLifecycleService,
  IAgentConversationUndoParticipantRegistry,
  IAgentGoalService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentScopeContext,
  IAgentTaskService,
  IAgentTodoService,
  IEventBus,
  IEventService,
  IConfigService,
  ISessionActivityView,
  ISessionContext,
  ISessionMetadata,
  ISessionThreadsService,
  ISessionLifecycleService,
  ISessionIndex,
  ISessionManager,
  ISessionTokenCountingService,
  ISessionUsageService,
  IProjectInstanceManager,
  IProjectAliases,
  IProjectService,
  IProjectSessions,
  MAIN_AGENT_ID,
  interactions,
  makeAgentScopeContext,
} from '@moonshot-ai/agent-core-v2';
import type { Event2Class } from '@moonshot-ai/agent-core-v2/app/event/event2';
import {
  AgentEventBusView,
  EventBusService,
} from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import type { AgentActivitySnapshot } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { TaskStarted, TaskTerminatedNotice } from '@moonshot-ai/agent-core-v2/features/task/agent/taskOps';
import type { AgentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationTurn } from '../src/protocol/conversation';
import {
  interactionEventMessageSchema,
  type InteractionEventMessage,
} from '../src/protocol/interaction';
import { sessionEventMessageSchema } from '../src/protocol/ws-control';
import type { ConversationEvent, ConversationFeed, ConversationPageOptions, FeedEvent } from '../src/services/conversation/conversationFeed';
import type { ModelContextSnapshot } from '../src/services/conversation/modelContext';
import type {
  ConversationFeedCreated,
  ConversationService,
} from '../src/services/conversation/conversationService';
import { mapError } from '../src/transport/errors';
import {
  type BroadcastDelivery,
  type BroadcastFrame,
  type BroadcastLogger,
  type BroadcastTarget,
  SessionEventBroadcaster,
} from '../src/transport/ws/v1/sessionEventBroadcaster';
import { CONTEXT_FRAME_INTERVAL_MS } from '../src/transport/ws/v1/sessionAgentFeed';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

type FakeBusEvent = { type: string };

class FakeAgentBus {
  private allHandlers: Array<(e: FakeBusEvent) => void> = [];
  private perType = new Map<string, Array<(e: FakeBusEvent) => void>>();
  subscribe(handler: (e: FakeBusEvent) => void): { dispose(): void };
  subscribe(type: string | Event2Class, handler: (e: FakeBusEvent) => void): { dispose(): void };
  subscribe(typeOrHandler: string | Event2Class | ((e: FakeBusEvent) => void), handler?: (e: FakeBusEvent) => void) {
    if (typeof typeOrHandler === 'function' && !('type' in typeOrHandler)) {
      this.allHandlers.push(typeOrHandler);
      return {
        dispose: () => {
          const i = this.allHandlers.indexOf(typeOrHandler);
          if (i >= 0) this.allHandlers.splice(i, 1);
        },
      };
    }
    const type = typeof typeOrHandler === 'string' ? typeOrHandler : typeOrHandler.type;
    const list = this.perType.get(type) ?? [];
    list.push(handler!);
    this.perType.set(type, list);
    return {
      dispose: () => {
        const i = list.indexOf(handler!);
        if (i >= 0) list.splice(i, 1);
      },
    };
  }
  emit(e: FakeBusEvent): void {
    for (const h of [...this.allHandlers]) h(e);
    for (const h of [...(this.perType.get(e.type) ?? [])]) h(e);
  }
}

interface FakeCoreEvent {
  type: string;
  payload: unknown;
  time?: number;
}

class FakeEventBus {
  private handlers: Array<(e: FakeCoreEvent) => void> = [];
  subscribe(handler: (e: FakeCoreEvent) => void) {
    this.handlers.push(handler);
    return {
      dispose: () => {
        const i = this.handlers.indexOf(handler);
        if (i >= 0) this.handlers.splice(i, 1);
      },
    };
  }
  emit(e: FakeCoreEvent): void {
    for (const h of [...this.handlers]) h(e);
  }
}

class FakeManagerEvents {
  private readonly willDeleteHandlers = new Set<
    (event: {
      sessionId: string;
      signal: AbortSignal;
      waitUntil(cleanup: Promise<unknown>): void;
    }) => void
  >();
  private readonly didCreateHandlers = new Set<
    (event: { sessionId: string; handle: IScopeHandle }) => void
  >();
  private readonly didCloseHandlers = new Set<(event: { sessionId: string }) => void>();
  private readonly didArchiveHandlers = new Set<(event: { sessionId: string }) => void>();

  readonly onWillDeleteSession = (
    handler: (event: {
      sessionId: string;
      signal: AbortSignal;
      waitUntil(cleanup: Promise<unknown>): void;
    }) => void,
  ) => {
    this.willDeleteHandlers.add(handler);
    return { dispose: () => this.willDeleteHandlers.delete(handler) };
  };

  readonly onDidCreateSession = (
    handler: (event: { sessionId: string; handle: IScopeHandle }) => void,
  ) => {
    this.didCreateHandlers.add(handler);
    return { dispose: () => this.didCreateHandlers.delete(handler) };
  };

  readonly onDidCloseSession = (handler: (event: { sessionId: string }) => void) => {
    this.didCloseHandlers.add(handler);
    return { dispose: () => this.didCloseHandlers.delete(handler) };
  };

  readonly onDidArchiveSession = (handler: (event: { sessionId: string }) => void) => {
    this.didArchiveHandlers.add(handler);
    return { dispose: () => this.didArchiveHandlers.delete(handler) };
  };

  fireDidCreate(sessionId: string, handle: IScopeHandle): void {
    for (const handler of [...this.didCreateHandlers]) handler({ sessionId, handle });
  }

  fireWillDelete(sessionId: string): void {
    for (const handler of [...this.willDeleteHandlers]) {
      handler({ sessionId, signal: new AbortController().signal, waitUntil: () => {} });
    }
  }

  fireDidClose(sessionId: string): void {
    for (const handler of [...this.didCloseHandlers]) handler({ sessionId });
  }

  fireDidArchive(sessionId: string): void {
    for (const handler of [...this.didArchiveHandlers]) handler({ sessionId });
  }

}

class FakeAgentTasks implements Pick<IAgentTaskService, 'getTask' | 'list' | 'onDidChangeTask'> {
  private readonly tasks = new Map<string, AgentTaskInfo>();
  private readonly listeners = new Set<(info: AgentTaskInfo) => void>();

  readonly onDidChangeTask = (listener: (info: AgentTaskInfo) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };

  getTask(taskId: string): AgentTaskInfo | undefined {
    return this.tasks.get(taskId);
  }

  list(activeOnly = true, limit?: number): AgentTaskInfo[] {
    const infos = [...this.tasks.values()].filter((info) => !activeOnly || info.status === 'running');
    return limit === undefined ? infos : infos.slice(0, limit);
  }

  change(info: AgentTaskInfo): void {
    this.tasks.set(info.taskId, info);
    for (const listener of [...this.listeners]) listener(info);
  }
}

class FakeAgentHandle {
  readonly kind = LifecycleScope.Agent;
  readonly bus = new FakeAgentBus();
  readonly tasks: FakeAgentTasks;
  readonly accessor;
  readonly context: AgentContext;
  activity: AgentActivitySnapshot = {};
  private readonly services = new Map<unknown, unknown>();
  constructor(readonly id: string) {
    this.tasks = new FakeAgentTasks();
    const scope = makeAgentScopeContext({
      agentId: id,
      agentScope: `agents/${id}`,
      generation: 1,
    });
    this.context = scope.agentContext;
    this.services.set(IAgentScopeContext, scope);
    this.services.set(IEventBus, this.bus);
    this.services.set(IAgentTaskService, this.tasks);
    this.services.set(IAgentConversationUndoParticipantRegistry, {
      register: () => ({ dispose: () => {} }),
    });
    this.services.set(IAgentLoopService, {
      getModel: () => 'k2',
      getEffectiveThinkingLevel: () => 'off',
      snapshot: () => ({
        state: this.activity.turn === undefined ? 'idle' : 'running',
        turn: this.activity.turn,
      }),
    });
    this.accessor = {
      get: (token: unknown) => this.services.get(token),
    };
  }
  set(token: unknown, service: unknown): void {
    this.services.set(token, service);
  }
  dispose(): void {}
}

interface FakeLiveSessionMeta {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly fields: Record<string, unknown>;
}

function makeEventSource<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    event: (handler: (event: T) => void) => {
      listeners.add(handler);
      return { dispose: () => { listeners.delete(handler); } };
    },
    fire: (payload: T) => {
      for (const handler of [...listeners]) handler(payload);
    },
    count: () => listeners.size,
  };
}

class FakeLifecycle {
  readonly threadIds = new Map<string, string>();
  readonly threadsUpdated = makeEventSource<{ sessionId: string; threadId?: string }>();
  readonly pullRequestsUpdated = makeEventSource<{ sessionId: string; threadId?: string }>();
  readonly handles: FakeAgentHandle[] = [];
  readonly workView: FakeSessionActivityView;
  visibility?: readonly ClientKind[];
  meta?: FakeLiveSessionMeta;

  constructor(readonly sessionId = 's1') {
    this.workView = new FakeSessionActivityView(this);
  }

  private readonly turnCounters = new Map<string, { dispose(): void }>();
  private createHandlers: Array<(context: AgentContext) => void> = [];
  private disposeHandlers: Array<(context: AgentContext) => void> = [];
  list(): readonly AgentContext[] {
    return this.handles.map((handle) => handle.context);
  }
  get(context: AgentContext): FakeAgentHandle | undefined {
    return this.handles.find((h) => h.id === context.agentId);
  }
  getHandle(id: string): FakeAgentHandle | undefined {
    return this.handles.find((h) => h.id === id);
  }
  handleOf(agentId: string): FakeAgentHandle | undefined {
    return this.handles.find((h) => h.id === agentId);
  }
  onDidCreate(h: (context: AgentContext) => void) {
    this.createHandlers.push(h);
    return { dispose: () => {} };
  }
  onWillClose(h: (context: AgentContext) => void) {
    this.disposeHandlers.push(h);
    return { dispose: () => {} };
  }
  onDidClose(h: (context: AgentContext) => void) {
    this.disposeHandlers.push(h);
    return { dispose: () => {} };
  }
  addAgent(id: string): FakeAgentHandle {
    const handle = new FakeAgentHandle(id);
    const onTurnStarted = handle.bus.subscribe((e) => {
      if (e.type !== 'core.loop.event') return;
      const inner = (e as unknown as CoreLoopEvent).event;
      if (inner.type !== 'step.started' && inner.type !== 'turn.resumed' && !(inner.type === 'turn.started' && inner.promptOnly === true)) return;
      handle.activity = {
        turn: {
          turnId: inner.turnId,
          phase: 'running',
          step: 1,
          ending: false,
          activeToolCalls: [],
          since: 0,
        },
      };
    });
    const onTurnEnded = handle.bus.subscribe((e) => {
      if (e.type !== 'core.loop.event') return;
      const inner = (e as unknown as CoreLoopEvent).event;
      if (inner.type !== 'turn.ended') return;
      handle.activity = {};
    });
    this.turnCounters.set(id, {
      dispose: () => {
        onTurnStarted.dispose();
        onTurnEnded.dispose();
      },
    });
    this.handles.push(handle);
    for (const cb of this.createHandlers) cb(handle.context);
    return handle;
  }
  async create(options: { agentId: string }): Promise<AgentContext> {
    return (this.handleOf(options.agentId) ?? this.addAgent(options.agentId)).context;
  }
  removeAgent(id: string): void {
    const idx = this.handles.findIndex((h) => h.id === id);
    const [removed] = idx >= 0 ? this.handles.splice(idx, 1) : [];
    this.turnCounters.get(id)?.dispose();
    this.turnCounters.delete(id);
    if (removed !== undefined) {
      for (const cb of this.disposeHandlers) cb(removed.context);
    }
  }
}

function mapReason(reason: string | undefined): 'completed' | 'cancelled' | 'failed' | undefined {
  if (reason === undefined) return undefined;
  return reason === 'completed' ? 'completed' : reason === 'cancelled' ? 'cancelled' : 'failed';
}

class FakeSessionActivityView {
  private readonly listeners = new Set<(change: SessionActivityChangedEvent) => void>();
  private readonly folds = new Map<
    string,
    { turnActive: boolean; background: number; lastTurnReason?: 'completed' | 'cancelled' | 'failed' }
  >();
  private readonly busSubscriptions = new Map<string, { dispose(): void }>();
  private readonly lifecycle: FakeLifecycle;
  private current: SessionActivityState;

  constructor(lifecycle: FakeLifecycle) {
    this.lifecycle = lifecycle;
    for (const handle of lifecycle.list()) this.attach(handle as unknown as FakeAgentHandle);
    lifecycle.onDidCreate((context) => {
      const handle = lifecycle.get(context);
      if (handle !== undefined) this.attach(handle as unknown as FakeAgentHandle);
      this.recompute('agent_lifecycle');
    });
    lifecycle.onDidClose((context) => {
      const agentId = context.agentId;
      this.busSubscriptions.get(agentId)?.dispose();
      this.busSubscriptions.delete(agentId);
      if (this.folds.delete(agentId)) this.recompute('agent_lifecycle');
    });
    interactions.onDidChangePending(() => this.recompute('interaction'));
    this.current = this.aggregate();
  }

  state(): SessionActivityState {
    return this.current;
  }

  onDidChange(listener: (change: SessionActivityChangedEvent) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private attach(handle: FakeAgentHandle): void {
    if (this.folds.has(handle.id)) return;
    this.folds.set(handle.id, {
      turnActive: handle.activity.turn !== undefined,
      background: 0,
    });
    const subscriptions = [
      handle.bus.subscribe('turn.started', () =>
        this.patchFold(handle.id, (f) => ({
          ...f,
          turnActive: true,
          lastTurnReason: handle.id === MAIN_AGENT_ID ? undefined : f.lastTurnReason,
        })),
      ),
      handle.bus.subscribe('turn.ended', (e) =>
        this.patchFold(handle.id, (f) => ({
          ...f,
          turnActive: false,
          lastTurnReason:
            handle.id === MAIN_AGENT_ID
              ? mapReason((e as { reason?: string }).reason)
              : f.lastTurnReason,
        })),
      ),
      handle.bus.subscribe('task.started', () =>
        this.patchFold(handle.id, (f) => ({ ...f, background: f.background + 1 })),
      ),
      handle.bus.subscribe('task.terminated', () =>
        this.patchFold(handle.id, (f) => ({ ...f, background: f.background - 1 })),
      ),
      handle.bus.subscribe('compaction.started', () =>
        this.patchFold(handle.id, (f) => ({ ...f, background: f.background + 1 })),
      ),
      handle.bus.subscribe('compaction.completed', () =>
        this.patchFold(handle.id, (f) => ({ ...f, background: f.background - 1 })),
      ),
      handle.bus.subscribe('compaction.cancelled', () =>
        this.patchFold(handle.id, (f) => ({ ...f, background: f.background - 1 })),
      ),
    ];
    this.busSubscriptions.set(handle.id, {
      dispose: () => subscriptions.forEach((s) => s.dispose()),
    });
  }

  private patchFold(
    agentId: string,
    patch: (fold: {
      turnActive: boolean;
      background: number;
      lastTurnReason?: 'completed' | 'cancelled' | 'failed';
    }) => {
      turnActive: boolean;
      background: number;
      lastTurnReason?: 'completed' | 'cancelled' | 'failed';
    },
  ): void {
    const previous = this.folds.get(agentId);
    if (previous === undefined) return;
    const next = patch(previous);
    this.folds.set(agentId, next);
    let cause: SessionActivityCause | undefined;
    if (!previous.turnActive && next.turnActive) cause = 'turn_started';
    else if (previous.turnActive && !next.turnActive) cause = 'turn_ended';
    else if (previous.background !== next.background) cause = 'background';
    else if (agentId === MAIN_AGENT_ID && previous.lastTurnReason !== next.lastTurnReason) {
      cause = 'turn_ended';
    }
    if (cause !== undefined) this.recompute(cause);
  }

  private recompute(cause: SessionActivityCause): void {
    const next = this.aggregate();
    if (
      next.busy === this.current.busy &&
      next.mainTurnActive === this.current.mainTurnActive &&
      next.pendingInteraction === this.current.pendingInteraction &&
      next.lastTurnReason === this.current.lastTurnReason
    ) {
      return;
    }
    this.current = next;
    for (const listener of [...this.listeners]) listener({ state: next, cause });
  }

  private aggregate(): SessionActivityState {
    let busy = false;
    for (const fold of this.folds.values()) {
      if (fold.turnActive || fold.background > 0) {
        busy = true;
        break;
      }
    }
    const pending = interactions.findAll({
      resolved: false,
      tags: { [INTERACTION_TAG_SESSION_ID]: this.lifecycle.sessionId },
    });
    return {
      busy,
      mainTurnActive: this.folds.get(MAIN_AGENT_ID)?.turnActive ?? false,
      pendingInteraction: pending.some((i) => i.kind === 'approval')
        ? 'approval'
        : pending.some((i) => i.kind === 'question')
          ? 'question'
          : 'none',
      lastTurnReason: this.folds.get(MAIN_AGENT_ID)?.lastTurnReason,
    };
  }
}

function makeCore(
  sessions: Map<string, FakeLifecycle>,
  eventBus = new FakeEventBus(),
  metaAgents: Record<string, { type?: string; parentAgentId?: string }> = {},
  managerEvents?: FakeManagerEvents,
  clientKind?: ClientKind,
): Scope {
  const handles = new WeakMap<FakeLifecycle, IScopeHandle>();
  const sessionFor = (sid: string) => {
    const lifecycle = sessions.get(sid);
    if (lifecycle === undefined) return undefined;
    const existing = handles.get(lifecycle);
    if (existing !== undefined) return existing;
    const sessionAccessor = {
      get: (t: unknown) => {
        if (t === IAgentLifecycleService) return lifecycle;
        if (t === ISessionActivityView) return lifecycle.workView;
        if (t === ISessionThreadsService) return {
          threadIdOf: (agentId: string) => lifecycle.threadIds.get(agentId),
          onDidChangeThreads: lifecycle.threadsUpdated.event,
          onDidChangePullRequests: lifecycle.pullRequestsUpdated.event,
        };
        if (t === ISessionMetadata) {
          return {
            read: async () => ({ agents: metaAgents, ...lifecycle.meta?.fields }),
            effectiveCwd: lifecycle.meta?.cwd,
          };
        }
        if (t === ISessionContext && lifecycle.meta !== undefined) {
          return { workspaceId: lifecycle.meta.workspaceId };
        }
        return undefined;
      },
    };
    const handle = { id: sid, kind: LifecycleScope.Session, accessor: sessionAccessor, dispose: () => {} } as unknown as IScopeHandle;
    handles.set(lifecycle, handle);
    return handle;
  };
  const sessionLifecycle = {
    onDidCloseSession: () => ({ dispose: () => {} }),
    onDidArchiveSession: () => ({ dispose: () => {} }),
    get: sessionFor,
  };
  const handler = {
    id: 'wd',
    kind: 'program',
    accessor: {
      get: (t: unknown) => (t === ISessionLifecycleService ? sessionLifecycle : undefined),
    },
    dispose: () => {},
  };
  const accessor = {
    get(token: unknown): unknown {
      if (token === IEventService) return eventBus;
      if (token === ISessionManager) {
        return {
          get: sessionFor,
          resume: async (sessionId: string) => sessionFor(sessionId),
          list: () => [...sessions.keys()].map((sessionId) => sessionFor(sessionId)),
          onWillDeleteSession: managerEvents?.onWillDeleteSession,
          onDidCreateSession: managerEvents?.onDidCreateSession,
          onDidCloseSession: managerEvents?.onDidCloseSession,
          onDidArchiveSession: managerEvents?.onDidArchiveSession,
        };
      }
      if (token === IProjectInstanceManager) {
        return {
          list: () => [{ program: { accessor: handler.accessor } }],
          onDidChange: () => ({ dispose: () => {} }),
        };
      }
      if (token === IBootstrapService) {
        return { clientKind };
      }
      if (token === ISessionIndex) {
        return {
          get: async (sessionId: string) => ({
            id: sessionId,
            projectId: 'wd_aaa_000000000000',
            cwd: '/repo/a',
            createdAt: 1,
            updatedAt: 2,
            archived: false,
            visibility: sessions.get(sessionId)?.visibility,
          }),
          listRecent: async () => ({ items: [] }),
          count: async () => 3,
        };
      }
      if (token === IProjectAliases) {
        return { resolveAliasIds: async (id: string) => [id] };
      }
      if (token === IProjectService) {
        return { get: async () => ({ root: '/repo/a' }) };
      }
      if (token === IConfigService) {
        return { ready: Promise.resolve(), getAll: () => ({}), diagnostics: () => [] };
      }
      if (token === IProjectSessions) {
        return { listRecent: async () => [], count: async () => 3 };
      }
      return undefined;
    },
  };
  return { accessor } as unknown as Scope;
}

function agentEvent(type: string, extra: Record<string, unknown> = {}): FakeBusEvent {
  return { type, ...extra };
}

function turnBoundaryEvent(agentId: string, kind: 'started' | 'ended', turnId: number): FakeBusEvent {
  return agentEvent('core.loop.event', {
    agentId,
    event: kind === 'started'
      ? { type: 'step.started', turnId, step: 1, stepId: `step-${turnId}` }
      : { type: 'turn.ended', promptIds: [], turnId, outcome: { type: 'done' } },
  });
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function sessionHandle(core: Scope, sessionId: string): IScopeHandle {
  return core.accessor.get(ISessionManager).get(sessionId) as IScopeHandle;
}

function sessionInfo(id: string, workspaceId = 'wd_aaa_000000000000') {
  return {
    id,
    workspace_id: workspaceId,
    cwd: '/repo/a',
    title: id,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    activity: 'idle' as const,
    archived: false,
  };
}

function workChanges(envelopes: readonly BroadcastFrame[]) {
  return envelopes.filter(
    (frame): frame is Extract<BroadcastFrame, { type: 'session' }> =>
      frame.type === 'session' && frame.change === 'updated',
  );
}

function collectingTarget(): {
  target: BroadcastTarget;
  envelopes: BroadcastFrame[];
  interactionMessages: InteractionEventMessage[];
  deliveries: BroadcastDelivery[];
} {
  const envelopes: BroadcastFrame[] = [];
  const interactionMessages: InteractionEventMessage[] = [];
  const deliveries: BroadcastDelivery[] = [];
  return {
    target: {
      send: (frame, delivery = 'subscription') => {
        if (frame.type === 'interaction' && !('payload' in frame)) {
          interactionMessages.push(frame);
        } else {
          envelopes.push(frame);
        }
        deliveries.push(delivery);
      },
    },
    envelopes,
    interactionMessages,
    deliveries,
  };
}

class FakeFeed {
  readonly listeners = new Set<(event: ConversationEvent) => void>();
  readonly debugListeners = new Set<(event: FeedEvent) => void>();
  turns: ConversationTurn[] = [];
  snapshot: ModelContextSnapshot = {};
  pages = 0;
  limits: number[] = [];
  pageOptions: (ConversationPageOptions | undefined)[] = [];
  private gate: Promise<void> = Promise.resolve();

  holdPages(): () => void {
    let release!: () => void;
    this.gate = new Promise((resolve) => {
      release = resolve;
    });
    return release;
  }

  subscribe(listener: (event: ConversationEvent) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  subscribeWithModelContext(listener: (event: FeedEvent) => void): { dispose(): void } {
    this.debugListeners.add(listener);
    return { dispose: () => this.debugListeners.delete(listener) };
  }

  modelContextSnapshot(): ModelContextSnapshot {
    return this.snapshot;
  }

  async page(
    _before: number | undefined,
    limit: number,
    options?: ConversationPageOptions,
  ): Promise<{ turns: ConversationTurn[]; has_more: boolean }> {
    this.pages += 1;
    this.limits.push(limit);
    this.pageOptions.push(options);
    const turns = this.turns.slice(-limit);
    await this.gate;
    return { turns, has_more: false };
  }

  emit(event: ConversationEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

class FakeConversations {
  private readonly outcomes = new Map<string, FakeFeed | Error | Promise<FakeFeed>>();
  private readonly listeners = new Set<(created: ConversationFeedCreated) => void>();

  serve(sessionId: string, agentId: string, outcome: FakeFeed | Error | Promise<FakeFeed>): void {
    this.outcomes.set(`${sessionId}/${agentId}`, outcome);
  }

  async feed(sessionId: string, agentId: string): Promise<ConversationFeed> {
    const outcome = this.outcomes.get(`${sessionId}/${agentId}`);
    if (outcome === undefined) return new Promise<never>(() => {});
    if (outcome instanceof Error) throw outcome;
    return (await outcome) as unknown as ConversationFeed;
  }

  onDidCreateFeed(listener: (created: ConversationFeedCreated) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  announce(sessionId: string, agentId: string): void {
    for (const listener of [...this.listeners]) listener({ sessionId, agentId });
  }
}

function conversationService(conversations = new FakeConversations()): ConversationService {
  return conversations as unknown as ConversationService;
}

function endedTurn(turnId: string, ordinal: number): ConversationTurn {
  return {
    turn_id: turnId,
    ordinal,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: '2026-01-01T00:00:00.000Z',
    steps: [],
    items: [],
  };
}

type RecordedFrame = { readonly type: string } & Record<string, unknown>;

function recordingTarget(): { target: BroadcastTarget; frames: RecordedFrame[] } {
  const frames: RecordedFrame[] = [];
  return { target: { send: (frame) => frames.push(frame as unknown as RecordedFrame) }, frames };
}

describe('SessionEventBroadcaster', () => {
  let dir: string;
  let sessions: Map<string, FakeLifecycle>;
  let eventBus: FakeEventBus;
  let managerEvents: FakeManagerEvents;
  let core: Scope;
  let conversations: FakeConversations;
  let bc: SessionEventBroadcaster;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kimi-broadcaster-test-'));
    sessions = new Map();
    eventBus = new FakeEventBus();
    managerEvents = new FakeManagerEvents();
    core = makeCore(sessions, eventBus, {}, managerEvents);
    conversations = new FakeConversations();
    bc = new SessionEventBroadcaster({ core, conversations: conversationService(conversations) });
  });

  afterEach(async () => {
    await bc.close();
    for (const sessionId of sessions.keys()) interactions.purgeSession(sessionId);
    await rm(dir, { recursive: true, force: true });
  });

  function openSession(sessionId = 's1'): FakeLifecycle {
    const lifecycle = new FakeLifecycle(sessionId);
    sessions.set(sessionId, lifecycle);
    managerEvents.fireDidCreate(sessionId, sessionHandle(core, sessionId));
    return lifecycle;
  }

  it('subscribe rejects an unknown session as not found', async () => {
    const { target } = collectingTarget();
    await expect(bc.subscribe('nope', target, ['main'])).rejects.toMatchObject({ code: ErrorCodes.SESSION_NOT_FOUND });
  });

  it('subscribe does not reject or emit an unhandled error when the session model is blocked by managed policy', async () => {
    const lc = openSession('s1');
    const main = lc.addAgent('main');
    Object.assign(main.accessor.get(IAgentLoopService) as Record<string, unknown>, {
      getModel: () => 'blocked-model',
      resolveModelContext: () => {
        throw new Error2(
          ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
          'Blocked by managed policy: model is pinned to "k2"',
        );
      },
    });
    conversations.serve('s1', 'main', new FakeFeed());

    const view = collectingTarget();
    await bc.subscribe('s1', view.target, ['main']);
    await settle();

    expect(view.envelopes.filter((frame) => frame.type === 'notice')).toHaveLength(0);
    expect(view.envelopes.some((frame) => frame.type === 'turns.failed')).toBe(false);
  });

  it('broadcasts a full session on session.meta.updated and fans out to every connection', async () => {

    const s1View = collectingTarget();
    const s2View = collectingTarget();
    bc.addGlobalTarget(s1View.target);
    bc.addGlobalTarget(s2View.target);

    eventBus.emit({
      type: 'session.meta.updated',
      payload: {
        agentId: 'main',
        sessionId: 's1',
        title: '测试',
        patch: { title: '测试', isCustomTitle: false, lastPrompt: '测试' },
      },
    });

    await vi.waitFor(() => expect(s1View.envelopes).toHaveLength(1));
    await vi.waitFor(() => expect(s2View.envelopes).toHaveLength(1));

    expect(s1View.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'updated',
      session: { id: 's1', title: '测试', last_prompt: '测试' },
    });
    expect(s2View.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'updated',
      session: { id: 's1', title: '测试', last_prompt: '测试' },
    });
  });

  it('broadcasts a full session on creation and fans out to every connection', async () => {

    const s1View = collectingTarget();
    const s2View = collectingTarget();
    bc.addGlobalTarget(s1View.target);
    bc.addGlobalTarget(s2View.target);

    const session = sessionInfo('s1');
    eventBus.emit({
      type: 'event.session.created',
      payload: { agentId: 'main', sessionId: 's1', session },
    });

    await vi.waitFor(() => expect(s1View.envelopes).toHaveLength(1));
    await vi.waitFor(() => expect(s2View.envelopes).toHaveLength(1));

    expect(s1View.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'created',
      session,
    });
    expect(s2View.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'created',
      session,
    });
  });

  it('fans out event.session.archived to every connection, including for cold sessions', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);

    eventBus.emit({
      type: 'event.session.archived',
      payload: { sessionId: 'cold-1', workspaceId: 'wd_cold_000000000000', session: sessionInfo('cold-1', 'wd_cold_000000000000') },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'archived',
      session: { id: 'cold-1', workspace_id: 'wd_cold_000000000000' },
    });
    expect(globalView.deliveries).toEqual(['immediate']);
  });

  it('fans out event.session.access_changed as a global frame for all connections and matches push schema without token', async () => {
    const firstGlobal = collectingTarget();
    const secondGlobal = collectingTarget();
    bc.addGlobalTarget(firstGlobal.target);
    bc.addGlobalTarget(secondGlobal.target);

    eventBus.emit({
      type: 'event.session.access_changed',
      payload: {
        sessionId: 'cold-takeover',
        workspaceId: 'wd_cold_000000000000',
        writable: false,
        reason: 'takeover',
        holder: {
          pid: 4242,
          hostname: 'host-a',
          startedAt: 1_700_000_000_000,
          clientIdentity: 'kimi_code_cli',
          clientDisplayName: 'Kimi Code CLI',
          token: 'must-never-leak',
        },
      },
    } as never);

    await vi.waitFor(() => expect(firstGlobal.envelopes).toHaveLength(1));
    expect(secondGlobal.envelopes).toHaveLength(1);
    const frame = firstGlobal.envelopes[0];
    expect(frame).toMatchObject({
      type: 'event.session.access_changed',
      session_id: 'cold-takeover',
      writable: false,
      reason: 'takeover',
      holder: {
        pid: 4242,
        client_identity: 'kimi_code_cli',
        client_display_name: 'Kimi Code CLI',
      },
    });
    expect(JSON.stringify(frame)).not.toContain('must-never-leak');
    expect(JSON.stringify(frame)).not.toContain('liveness');
    expect(sessionEventMessageSchema.safeParse(frame).success).toBe(true);
  });

  it('reports the archive in its frame when the session summary predates it', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);
    const archivedAt = Date.parse('2026-02-01T00:00:00.000Z');

    eventBus.emit({
      type: 'event.session.archived',
      time: archivedAt,
      payload: {
        sessionId: 'cold-1',
        workspaceId: 'wd_cold_000000000000',
        session: { ...sessionInfo('cold-1', 'wd_cold_000000000000'), activity: 'turn', pending_interaction: 'approval' },
      },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'archived',
      session: { id: 'cold-1', archived: true, archived_at: '2026-02-01T00:00:00.000Z', activity: 'idle', pending_interaction: undefined },
    });
  });

  it('reports the outcome of the last turn when a session is archived while still live', async () => {
    const lifecycle = openSession('s1');
    lifecycle.addAgent('main');
    lifecycle.meta = {
      workspaceId: 'wd_aaa_000000000000',
      cwd: '/repo/a',
      fields: {
        id: 's1',
        lastPrompt: 'Hello.',
        createdAt: 1,
        updatedAt: 2,
        archived: true,
        archivedAt: 3,
        lastTurnReason: 'completed',
      },
    };
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);
    await settle();
    globalView.envelopes.length = 0;

    eventBus.emit({
      type: 'event.session.archived',
      payload: { sessionId: 's1', workspaceId: 'wd_aaa_000000000000' },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'archived',
      session: { id: 's1', archived: true, last_prompt: 'Hello.', last_turn_outcome: 'completed' },
    });
  });

  it('fans out event.session.restored to every connection, including for cold sessions', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);

    eventBus.emit({
      type: 'event.session.restored',
      payload: { sessionId: 'cold-1', workspaceId: 'wd_cold_000000000000', session: sessionInfo('cold-1', 'wd_cold_000000000000') },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'restored',
      session: { id: 'cold-1', workspace_id: 'wd_cold_000000000000' },
    });
  });

  it('fans out event.session.deleted to every connection, including for cold sessions', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);

    eventBus.emit({
      type: 'event.session.deleted',
      payload: { sessionId: 'cold-1', workspaceId: 'wd_cold_000000000000', session: sessionInfo('cold-1', 'wd_cold_000000000000') },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'session',
      change: 'deleted',
      session: { id: 'cold-1', workspace_id: 'wd_cold_000000000000' },
    });
    expect(globalView.deliveries).toEqual(['immediate']);
  });

  it('fans out event.workspace.created/updated with the wire workspace shape', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);

    const workspace = {
      id: 'wd_a',
      root: '/repo/a',
      name: 'repo-a',
      createdAt: 1_000,
      lastOpenedAt: 2_000,
    };
    eventBus.emit({ type: 'event.workspace.created', payload: { workspace } });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'workspace',
      change: 'created',
      workspace: {
        id: 'wd_a',
        root: '/repo/a',
        name: 'repo-a',
        created_at: new Date(1_000).toISOString(),
        last_opened_at: new Date(2_000).toISOString(),
        session_count: 3,
      },
    });

    eventBus.emit({
      type: 'event.workspace.updated',
      payload: { workspace: { ...workspace, name: 'renamed' } },
    });
    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(2));
    expect(globalView.envelopes[1]).toMatchObject({
      type: 'workspace',
      change: 'updated',
      workspace: { id: 'wd_a', name: 'renamed', session_count: 3 },
    });
    expect(globalView.deliveries).toEqual(['immediate', 'immediate']);
  });

  it('fans out event.workspace.deleted with the workspace id and root', async () => {
    const globalView = collectingTarget();
    bc.addGlobalTarget(globalView.target);

    eventBus.emit({
      type: 'event.workspace.deleted',
      payload: { workspaceId: 'wd_a', root: '/repo/a' },
    });

    await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
    expect(globalView.envelopes[0]).toMatchObject({
      type: 'workspace',
      change: 'deleted',
      workspace: { id: 'wd_a', root: '/repo/a' },
    });
  });

  describe('global fan-out to unsubscribed connections', () => {
    it('turns thread pull request status changes into session.threads.updated without changing the event type', async () => {
      const lc = openSession('s1');
      const view = collectingTarget();
      bc.addGlobalTarget(view.target);
      expect(lc.pullRequestsUpdated.count()).toBe(1);

      lc.pullRequestsUpdated.fire({ sessionId: 's1' });
      await vi.waitFor(() => expect(view.envelopes.some((frame) => frame.type === 'session.threads.updated')).toBe(true));
      const frame = view.envelopes.find((item) => item.type === 'session.threads.updated')!;
      expect(frame).toMatchObject({ type: 'session.threads.updated', session_id: 's1' });
    });


    it('delivers event.session.created to a global-only target that never subscribed', async () => {
      sessions.set('s1', new FakeLifecycle());

      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const session = sessionInfo('s1');
      eventBus.emit({
        type: 'event.session.created',
        payload: { agentId: 'main', sessionId: 's1', session },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'session',
        change: 'created',
        session,
      });
      expect(globalView.deliveries).toEqual(['immediate']);
    });

    it('suppresses hidden session and workspace events for unrelated global targets and delivers deletion only to subscribers', async () => {
      const hidden = new FakeLifecycle('s-hidden');
      hidden.visibility = ['cli'];
      sessions.set('s-hidden', hidden);
      const desktopBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'desktop'),
        conversations: conversationService(conversations),
      });
      const globalOnly = collectingTarget();
      const subscribed = collectingTarget();
      desktopBc.addGlobalTarget(globalOnly.target);
      desktopBc.addGlobalTarget(subscribed.target);
      await desktopBc.subscribe('s-hidden', subscribed.target, ['main']);
      subscribed.envelopes.length = 0;
      const hiddenWorkspace = {
        id: 'wd_aaa_000000000000',
        root: '/repo/a',
        name: 'a',
        kind: 'implicit' as const,
        additionalDirs: [],
        createdAt: 1,
        lastOpenedAt: 1,
        clientKind: 'cli' as const,
        visibility: ['cli'] as const,
      };

      try {
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-hidden',
            session: { ...sessionInfo('s-hidden'), client_kind: 'cli', visibility: ['cli'] },
          },
        });
        eventBus.emit({
          type: 'session.meta.updated',
          payload: { agentId: 'main', sessionId: 's-hidden', patch: { title: 'renamed' } },
        });
        eventBus.emit({ type: 'event.workspace.created', payload: { workspace: hiddenWorkspace } });
        eventBus.emit({ type: 'event.workspace.updated', payload: { workspace: hiddenWorkspace } });
        eventBus.emit({
          type: 'event.workspace.deleted',
          payload: { workspaceId: hiddenWorkspace.id, root: hiddenWorkspace.root, workspace: hiddenWorkspace },
        });
        await settle();
        expect(globalOnly.envelopes).toEqual([]);
        expect(subscribed.envelopes.filter((e) => e['type'] === 'session' || e['type'] === 'workspace')).toEqual([]);

        managerEvents.fireWillDelete('s-hidden');
        eventBus.emit({
          type: 'event.session.deleted',
          payload: {
            sessionId: 's-hidden',
            workspaceId: 'wd_aaa_000000000000',
            session: { ...sessionInfo('s-hidden'), visibility: ['cli'] },
          },
        });
        await vi.waitFor(() =>
          expect(subscribed.envelopes.some((e) => e['type'] === 'session' && e['change'] === 'deleted')).toBe(true),
        );
        expect(globalOnly.envelopes).toEqual([]);
      } finally {
        await desktopBc.close();
      }
    });

    it('delivers the events of a project chat and its folder, which are stored as hidden', async () => {
      const chat = new FakeLifecycle('s-chat');
      chat.meta = {
        workspaceId: 'wd_aaa_000000000000',
        cwd: '/repo/a',
        fields: {
          id: 's-chat',
          createdAt: 1,
          updatedAt: 2,
          archived: false,
          clientKind: 'desktop',
          visibility: ['acp'],
          kimiProjectId: 'atlas-00000000',
        },
      };
      sessions.set('s-chat', chat);
      const desktopBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'desktop'),
        conversations: conversationService(conversations),
      });
      const globalView = collectingTarget();
      desktopBc.addGlobalTarget(globalView.target);
      try {
        eventBus.emit({
          type: 'session.meta.updated',
          payload: { agentId: 'main', sessionId: 's-chat', patch: { title: 'renamed' } },
        });
        eventBus.emit({
          type: 'event.workspace.updated',
          payload: {
            workspace: {
              id: 'wd_aaa_000000000000',
              root: '/repo/a',
              name: 'a',
              kind: 'implicit' as const,
              additionalDirs: [],
              createdAt: 1,
              lastOpenedAt: 1,
              clientKind: 'desktop' as const,
              visibility: ['acp'] as const,
            },
          },
        });
        await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(2));
        expect(globalView.envelopes).toMatchObject([
          { type: 'session', session: { project_id: 'atlas-00000000', visibility: ['desktop'] } },
          { type: 'workspace', workspace: { visibility: ['desktop'] } },
        ]);
      } finally {
        await desktopBc.close();
      }
    });

    it('normalizes a stored acp visibility carried by an already-wire session event candidate', async () => {
      const chat = new FakeLifecycle('s-stored-mask');
      chat.visibility = ['acp'];
      sessions.set('s-stored-mask', chat);
      const desktopBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'desktop'),
        conversations: conversationService(conversations),
      });
      const globalView = collectingTarget();
      desktopBc.addGlobalTarget(globalView.target);
      try {
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-stored-mask',
            session: {
              ...sessionInfo('s-stored-mask'),
              project_id: 'atlas-00000002',
              client_kind: 'desktop',
              visibility: ['acp'],
            },
          },
        });
        await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
        expect(globalView.envelopes[0]).toMatchObject({
          type: 'session',
          change: 'created',
          session: { id: 's-stored-mask', project_id: 'atlas-00000002', visibility: ['desktop'] },
        });
      } finally {
        await desktopBc.close();
      }
    });

    it('sends project chat events only to local desktop and RC desktop targets and normalizes their visibility', async () => {
      const desktopBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'desktop'),
        conversations: conversationService(conversations),
      });
      const makeTarget = (clientKind?: ClientKind, viaHostBridge?: boolean) => {
        const base = collectingTarget();
        return {
          envelopes: base.envelopes,
          target: {
            ...base.target,
            ...(clientKind === undefined ? {} : { clientKind }),
            ...(viaHostBridge === undefined ? {} : { viaHostBridge }),
          },
        };
      };
      const localDesktop = makeTarget('desktop');
      const rcDesktop = makeTarget('desktop/rc');
      const cli = makeTarget('cli');
      const vscode = makeTarget('vscode');
      const acp = makeTarget('acp');
      const bridge = makeTarget(undefined, true);
      for (const view of [localDesktop, rcDesktop, cli, vscode, acp, bridge]) {
        desktopBc.addGlobalTarget(view.target);
      }
      try {
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-proj-wire',
            session: {
              ...sessionInfo('s-proj-wire'),
              project_id: 'atlas-10000000',
              client_kind: 'desktop',
              visibility: ['acp'],
            },
          },
        });
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-mask-only-wire',
            session: {
              ...sessionInfo('s-mask-only-wire'),
              client_kind: 'desktop',
              visibility: ['acp'],
            },
          },
        });
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-remote-proj',
            session: {
              ...sessionInfo('s-remote-proj'),
              host_id: 'other-host',
              project_id: 'atlas-99999999',
              client_kind: 'desktop',
            },
          },
        });
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-env-proj',
            session: {
              id: 's-env-proj',
              projectId: 'wd_aaa_000000000000',
              cwd: '/repo/a',
              createdAt: 1,
              updatedAt: 2,
              archived: false,
              clientKind: 'desktop',
              visibility: ['acp'],
              kimiProjectId: 'atlas-env-0001',
              environmentId: 'ssh:other-env',
            },
          },
        });
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-ordinary',
            session: {
              ...sessionInfo('s-ordinary'),
              client_kind: 'cli',
              visibility: ['desktop', 'cli'],
            },
          },
        });
        const sessionFrames = (frames: BroadcastFrame[]) =>
          frames.filter((frame): frame is Extract<BroadcastFrame, { type: 'session' }> => frame.type === 'session');
        await vi.waitFor(() => expect(sessionFrames(localDesktop.envelopes)).toHaveLength(3));
        await vi.waitFor(() => expect(sessionFrames(rcDesktop.envelopes)).toHaveLength(3));

        for (const view of [localDesktop, rcDesktop]) {
          expect(sessionFrames(view.envelopes).map((frame) => [frame.session.id, frame.session.visibility])).toEqual([
            ['s-proj-wire', ['desktop']],
            ['s-mask-only-wire', ['desktop']],
            ['s-ordinary', ['desktop', 'cli']],
          ]);
        }
        for (const view of [cli, vscode, acp, bridge]) {
          expect(sessionFrames(view.envelopes).map((frame) => frame.session.id)).toEqual(['s-ordinary']);
        }
      } finally {
        await desktopBc.close();
      }
    });

    it('delivers the deletion of a visible subscribed session to every global target', async () => {
      const visible = new FakeLifecycle('s-visible');
      visible.visibility = ['desktop', 'cli'];
      sessions.set('s-visible', visible);
      const desktopBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'desktop'),
        conversations: conversationService(conversations),
      });
      const globalOnly = collectingTarget();
      const subscribed = collectingTarget();
      desktopBc.addGlobalTarget(globalOnly.target);
      desktopBc.addGlobalTarget(subscribed.target);
      await desktopBc.subscribe('s-visible', subscribed.target, ['main']);

      try {
        managerEvents.fireWillDelete('s-visible');
        eventBus.emit({
          type: 'event.session.deleted',
          payload: {
            sessionId: 's-visible',
            workspaceId: 'wd_aaa_000000000000',
            session: { ...sessionInfo('s-visible'), visibility: ['desktop', 'cli'] },
          },
        });
        await vi.waitFor(() =>
          expect(subscribed.envelopes.some((e) => e['type'] === 'session' && e['change'] === 'deleted')).toBe(true),
        );
        await vi.waitFor(() =>
          expect(globalOnly.envelopes.some((e) => e['type'] === 'session' && e['change'] === 'deleted')).toBe(true),
        );
      } finally {
        await desktopBc.close();
      }
    });

    it('delivers hidden-to-desktop sessions to a cli web host global target', async () => {
      sessions.set('s1', new FakeLifecycle('s1'));
      const cliBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'cli'),
        conversations: conversationService(conversations),
      });
      const globalView = collectingTarget();
      cliBc.addGlobalTarget(globalView.target);
      try {
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's1',
            session: { ...sessionInfo('s1'), client_kind: 'cli', visibility: ['cli', 'vscode', 'acp'] },
          },
        });
        await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
        expect(globalView.envelopes[0]).toMatchObject({ type: 'session', change: 'created' });
      } finally {
        await cliBc.close();
      }
    });

    it('leaves visibility filtering of host-bridged connections to the proxying host', async () => {
      const widened = new FakeLifecycle('s-widened');
      widened.visibility = ['vscode', 'desktop'];
      sessions.set('s-widened', widened);
      const cliBc = new SessionEventBroadcaster({
        core: makeCore(sessions, eventBus, {}, managerEvents, 'cli'),
        conversations: conversationService(conversations),
      });
      const local = collectingTarget();
      const bridged = collectingTarget();
      cliBc.addGlobalTarget(local.target);
      cliBc.addGlobalTarget({ ...bridged.target, viaHostBridge: true });
      const hiddenWorkspace = {
        id: 'wd_aaa_000000000000',
        root: '/repo/a',
        name: 'a',
        kind: 'implicit' as const,
        additionalDirs: [],
        createdAt: 1,
        lastOpenedAt: 1,
        clientKind: 'vscode' as const,
        visibility: ['vscode', 'desktop'] as const,
      };
      try {
        eventBus.emit({
          type: 'event.session.created',
          payload: {
            agentId: 'main',
            sessionId: 's-widened',
            session: { ...sessionInfo('s-widened'), client_kind: 'vscode', visibility: ['vscode', 'desktop'] },
          },
        });
        eventBus.emit({ type: 'event.workspace.updated', payload: { workspace: hiddenWorkspace } });
        await vi.waitFor(() =>
          expect(bridged.envelopes.map((e) => e['type']).toSorted()).toEqual(['session', 'workspace']),
        );
        expect(local.envelopes).toEqual([]);
      } finally {
        await cliBc.close();
      }
    });

    it('stops delivering after removeGlobalTarget', async () => {
      sessions.set('s1', new FakeLifecycle());

      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);
      bc.removeGlobalTarget(globalView.target);

      eventBus.emit({
        type: 'event.session.created',
        payload: { agentId: 'main', sessionId: 's1', session: sessionInfo('s1') },
      });
      await settle();

      expect(globalView.envelopes).toHaveLength(0);
    });

    it('delivers exactly one copy to a target that is both global and subscribed', async () => {
      sessions.set('s1', new FakeLifecycle());

      const both = collectingTarget();
      bc.addGlobalTarget(both.target);
      await bc.subscribe('s1', both.target, ['main']);

      eventBus.emit({
        type: 'event.session.created',
        payload: { agentId: 'main', sessionId: 's1', session: sessionInfo('s1') },
      });

      const sessionEvents = () => both.envelopes.filter((e) => e.type === 'session');
      await vi.waitFor(() => expect(sessionEvents()).toHaveLength(1));
      await settle();
      expect(sessionEvents()).toHaveLength(1);
    });

    it('delivers event.config.warning to a global-only target that never subscribed', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const warnings = [
        {
          domain: 'loopControl',
          message:
            "[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'.",
        },
        { message: 'Environment variable OLD_VAR is deprecated; use NEW_VAR instead.' },
      ];
      eventBus.emit({ type: 'event.config.warning', payload: { warnings } });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'config',
        config: { providers: {} },
        warnings,
      });
      expect(globalView.deliveries).toEqual(['immediate']);
    });

    it('replays the current config warnings only to the target that just connected', async () => {
      const brokenConfigCore = {
        accessor: {
          get: (token: unknown) =>
            token === IConfigService
              ? {
                  ready: Promise.resolve(),
                  getAll: () => ({}),
                  diagnostics: () => [
                    { domain: 'permission', severity: 'warning', message: 'Ignored invalid config section [permission]: rules[0]: bad rule' },
                    { severity: 'warning', message: 'Environment variable OLD_VAR is deprecated; use NEW_VAR instead.' },
                  ],
                }
              : core.accessor.get(token as Parameters<Scope['accessor']['get']>[0]),
        },
      } as unknown as Scope;
      const broadcaster = new SessionEventBroadcaster({ core: brokenConfigCore, conversations: conversationService() });
      const first = collectingTarget();
      broadcaster.addGlobalTarget(first.target);
      await vi.waitFor(() => expect(first.envelopes).toHaveLength(1));

      const second = collectingTarget();
      broadcaster.addGlobalTarget(second.target);
      await vi.waitFor(() => expect(second.envelopes).toHaveLength(1));
      await settle();

      expect(first.envelopes).toHaveLength(1);
      expect(second.envelopes[0]).toMatchObject({
        type: 'config',
        config: { providers: {} },
        warnings: [
          { domain: 'permission', message: 'Ignored invalid config section [permission]: rules[0]: bad rule' },
          { message: 'Environment variable OLD_VAR is deprecated; use NEW_VAR instead.' },
        ],
      });
      expect(second.deliveries).toEqual(['immediate']);
      await broadcaster.close();
    });

    it('replays nothing to a connecting target while the config has no warnings', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.plugin.changed', payload: {} });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({ type: 'invalidated', kind: 'plugins' });
    });

    it('fans out event.plugin.changed and event.capability.changed to global targets', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.plugin.changed', payload: {} });
      eventBus.emit({
        type: 'event.capability.changed',
        payload: {
          capability_id: 'kimi-webbridge',
          install: { running: true, step: 'download', percent: 42 },
        },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(2));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'invalidated',
        kind: 'plugins',
      });
      expect(globalView.envelopes[1]).toMatchObject({
        type: 'event.capability.changed',
        capability_id: 'kimi-webbridge',
        install: { running: true, step: 'download', percent: 42 },
      });
    });

    it('preserves process termination confirmation in capability events', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);
      eventBus.emit({
        type: 'event.capability.changed',
        payload: {
          capability_id: 'kimi-cu',
          install: { running: false, confirmationRequired: 'stop-processes' },
        },
      });
      await vi.waitFor(() => {
        expect(globalView.envelopes).toHaveLength(1);
      });
      expect(globalView.envelopes[0]).toMatchObject({
        install: { running: false, confirmation_required: 'stop-processes' },
      });
    });

    it('drops malformed event.capability.changed payloads', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.capability.changed', payload: null });
      eventBus.emit({
        type: 'event.capability.changed',
        payload: { capability_id: 7, install: { running: true } },
      });
      eventBus.emit({
        type: 'event.capability.changed',
        payload: { capability_id: 'kimi-cu' },
      });

      eventBus.emit({
        type: 'event.capability.changed',
        payload: { capability_id: 'kimi-cu', install: { running: false } },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'event.capability.changed',
        capability_id: 'kimi-cu',
        install: { running: false },
      });
    });

    it('drops malformed event.config.warning payloads', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.config.warning', payload: { warnings: [{ message: 42 }] } });
      eventBus.emit({ type: 'event.config.warning', payload: { warnings: 'nope' } });
      eventBus.emit({ type: 'event.config.warning', payload: null });

      const warnings = [{ message: 'something deprecated' }];
      eventBus.emit({ type: 'event.config.warning', payload: { warnings } });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'config',
        config: { providers: {} },
        warnings,
      });
    });

    it('delivers event.config.changed to a global-only target that never subscribed', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const config = { default_model: 'k2', providers: {} };
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['defaultModel'], config },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'config',
        config,
      });
      expect(globalView.deliveries).toEqual(['immediate']);
    });

    it('preserves unlisted config domains through event validation', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const config = { default_model: 'k2', providers: {}, mcp: { servers: { fs: { command: 'npx' } } } };
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['mcp'], config },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'config',
        config,
      });
    });

    it('drops malformed event.config.changed payloads', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.config.changed', payload: null });
      eventBus.emit({ type: 'event.config.changed', payload: { changedFields: 'defaultModel' } });
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['defaultModel', 7], config: {} },
      });
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['defaultModel'], config: null },
      });
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['defaultModel'], config: [] },
      });
      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: [''], config: {} },
      });

      eventBus.emit({
        type: 'event.config.changed',
        payload: { changedFields: ['models'], config: { models: {} } },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'config',
        config: { models: {} },
      });
    });

    it('delivers event.model_catalog.changed to a global-only target that never subscribed', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const changed = [
        { provider_id: 'managed:kimi-code', provider_name: 'Kimi Code', added: 2, removed: 1 },
      ];
      const failed = [{ provider: 'managed:kimi-code', reason: 'network disabled' }];
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed, unchanged: ['openai-main'], failed },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'invalidated',
        kind: 'models',
      });
      expect(globalView.deliveries).toEqual(['immediate']);
    });

    it('collapses model catalog changes into invalidated', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      const changed = [{ provider_id: 'acme', provider_name: 'Acme', added: 0, removed: 1 }];
      const retiredDefault = {
        from: 'acme/current',
        to: 'acme/next',
        from_display_name: 'Current',
      };
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed, unchanged: [], failed: [], retired_default: retiredDefault },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'invalidated',
        kind: 'models',
      });
      expect(globalView.deliveries).toEqual(['immediate']);
    });

    it('drops malformed event.model_catalog.changed payloads', async () => {
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      eventBus.emit({ type: 'event.model_catalog.changed', payload: null });
      eventBus.emit({ type: 'event.model_catalog.changed', payload: { changed: [] } });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: {
          changed: [{ provider_id: 'p', provider_name: 'P', added: '1', removed: 0 }],
          unchanged: [],
          failed: [],
        },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: {
          changed: [{ provider_id: 'p', provider_name: 'P', added: -1, removed: 0 }],
          unchanged: [],
          failed: [],
        },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: {
          changed: [{ provider_id: 'p', provider_name: 'P', added: 0.5, removed: 0 }],
          unchanged: [],
          failed: [],
        },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: {
          changed: [{ provider_id: '', provider_name: 'P', added: 1, removed: 0 }],
          unchanged: [],
          failed: [],
        },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: ['ok', 7], failed: [] },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: ['ok', ''], failed: [] },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: [], failed: [{ provider: 'p' }] },
      });
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed: [], unchanged: [], failed: [{ provider: 'p', reason: '' }] },
      });

      const changed = [
        { provider_id: 'managed:kimi-code', provider_name: 'Kimi Code', added: 1, removed: 0 },
      ];
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed, unchanged: [], failed: [] },
      });

      await vi.waitFor(() => expect(globalView.envelopes).toHaveLength(1));
      expect(globalView.envelopes[0]).toMatchObject({
        type: 'invalidated',
        kind: 'models',
      });
    });
  });

  describe('App-level work_changed', () => {
    it('delivers work_changed for a live session nobody subscribed to', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      await settle();

      expect(globalView.envelopes.map((e) => e.type)).toEqual(['session', 'session']);
      expect(globalView.envelopes[0]).toMatchObject({
        change: 'updated',
        session: { id: 's1', activity: 'turn', last_turn_outcome: undefined },
      });
      expect(globalView.envelopes[1]).toMatchObject({
        change: 'updated',
        session: { id: 's1', activity: 'idle', last_turn_outcome: 'completed' },
      });
      expect(globalView.deliveries).toEqual(['immediate', 'immediate']);
    });

    it('fans work_changed out to every connection, whichever session they subscribed to', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      openSession('s2');
      const s1View = collectingTarget();
      const s2View = collectingTarget();
      bc.addGlobalTarget(s1View.target);
      bc.addGlobalTarget(s2View.target);
      await bc.subscribe('s2', s2View.target, ['main']);

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();

      for (const view of [s1View, s2View]) {
        expect(workChanges(view.envelopes)).toHaveLength(1);
        expect(workChanges(view.envelopes)[0]).toMatchObject({ session: { id: 's1' } });
      }
    });

    it('tracks sessions that were already live when the broadcaster started', async () => {
      const lc = new FakeLifecycle('s1');
      const main = lc.addAgent('main');
      sessions.set('s1', lc);
      await bc.close();
      bc = new SessionEventBroadcaster({ core, conversations: conversationService() });
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();

      expect(workChanges(globalView.envelopes)).toHaveLength(1);
    });

    it('stops tracking a closed session and resumes once it is created again', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      managerEvents.fireDidClose('s1');
      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();
      expect(workChanges(globalView.envelopes)).toHaveLength(0);

      managerEvents.fireDidCreate('s1', sessionHandle(core, 's1'));
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      await settle();
      expect(workChanges(globalView.envelopes)).toHaveLength(1);
      expect(workChanges(globalView.envelopes)[0]!.session).toMatchObject({ activity: 'idle' });
    });

    it('stops tracking an archived session', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      managerEvents.fireDidArchive('s1');
      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();

      expect(workChanges(globalView.envelopes)).toHaveLength(0);
    });

    it('maps the main turn outcome into last_turn_outcome on the post-turn work_changed', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      for (const [turnId, reason] of [
        [1, 'cancelled'],
        [2, 'failed'],
        [3, 'blocked'],
      ] as const) {
        main.bus.emit(agentEvent('turn.started', { turnId }));
        await settle();
        main.bus.emit(agentEvent('turn.ended', { turnId, reason }));
        await settle();
      }

      expect(workChanges(globalView.envelopes).map((e) => e.session)).toMatchObject([
        { activity: 'turn', last_turn_outcome: undefined },
        { activity: 'idle', last_turn_outcome: 'interrupted' },
        { activity: 'turn', last_turn_outcome: undefined },
        { activity: 'idle', last_turn_outcome: 'failed' },
        { activity: 'turn', last_turn_outcome: undefined },
        { activity: 'idle', last_turn_outcome: 'failed' },
      ]);
    });

    it('flips busy from background tasks alone (no turn involved)', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      main.bus.emit(agentEvent('task.started', { agentId: 'main' }));
      await settle();
      main.bus.emit(agentEvent('task.terminated', { agentId: 'main' }));
      await settle();

      expect(workChanges(globalView.envelopes).map((e) => e.session)).toMatchObject([
        { activity: 'background', last_turn_outcome: undefined },
        { activity: 'idle', last_turn_outcome: undefined },
      ]);
    });

    it('reports the main turn ending while sub-agent background work keeps busy true', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const sub = lc.addAgent('agent-0');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      sub.bus.emit(agentEvent('task.started', { agentId: 'agent-0' }));
      await settle();
      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      await settle();

      expect(workChanges(globalView.envelopes).map((e) => e.session)).toMatchObject([
        { activity: 'background' },
        { activity: 'turn' },
        { activity: 'background', last_turn_outcome: 'completed' },
      ]);
    });

    it('flips busy but never touches last_turn_outcome from sub-agent turn boundaries', async () => {
      const lc = openSession('s1');
      const main = lc.addAgent('main');
      const sub = lc.addAgent('agent-0');
      const globalView = collectingTarget();
      bc.addGlobalTarget(globalView.target);

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();
      sub.bus.emit(agentEvent('turn.started', { turnId: 10 }));
      await settle();
      sub.bus.emit(agentEvent('turn.ended', { turnId: 10, reason: 'completed' }));
      await settle();
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      await settle();
      sub.bus.emit(agentEvent('turn.started', { turnId: 11 }));
      await settle();
      sub.bus.emit(agentEvent('turn.ended', { turnId: 11, reason: 'cancelled' }));
      await settle();

      expect(workChanges(globalView.envelopes).map((e) => e.session)).toMatchObject([
        { activity: 'turn', last_turn_outcome: undefined },
        { activity: 'idle', last_turn_outcome: 'completed' },
        { activity: 'background', last_turn_outcome: 'completed' },
        { activity: 'idle', last_turn_outcome: 'completed' },
      ]);
    });
  });

  it('broadcasts a question as interaction frames from pending to answered', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    sessions.set('s1', lc);
    const { target, interactionMessages } = collectingTarget();
    await bc.subscribe('s1', target, ['main']);

    interactions.enqueue({
      id: 'q1',
      kind: 'question',
      payload: {
        toolCallId: 'call_1',
        questions: [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }],
      },
      tags: { sessionId: 's1' },
    });
    interactions.respond('q1', { answers: { q_0: 'opt_0_0' }, method: 'enter' });

    for (const message of interactionMessages) {
      expect(interactionEventMessageSchema.parse(message)).toEqual(
        JSON.parse(JSON.stringify(message)),
      );
    }
    expect(interactionMessages).toMatchObject([
      {
        type: 'interaction',
        session_id: 's1',
        agent_id: 'main',
        interaction_id: 'q1',
        kind: 'question',
        status: 'pending',
        tool_call_id: 'call_1',
        request: {
          questions: [
            {
              id: 'q_0',
              question: 'Pick one',
              options: [
                { id: 'opt_0_0', label: 'A' },
                { id: 'opt_0_1', label: 'B' },
              ],
            },
          ],
        },
      },
      {
        interaction_id: 'q1',
        status: 'ended',
        outcome: 'answered',
        response: { answers: { q_0: 'opt_0_0' }, method: 'enter' },
      },
    ]);
    expect(interactionMessages[0]!.event_created_at).toBeTypeOf('string');
    expect(interactionMessages[1]!.ended_at).toBe(interactionMessages[1]!.event_created_at);
  });

  it('ends dismissed and cancelled questions without a response', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    sessions.set('s1', lc);
    const { target, interactionMessages } = collectingTarget();
    await bc.subscribe('s1', target, ['main']);

    const question = { questions: [{ question: 'Pick', options: [{ label: 'A' }] }] };
    interactions.enqueue({ id: 'q1', kind: 'question', payload: question, tags: { sessionId: 's1' } });
    interactions.respond('q1', null);
    interactions.enqueue({ id: 'q2', kind: 'question', payload: question, tags: { sessionId: 's1' } });
    interactions.respond('q2', { cancelled: true, reason: 'turn_ended' });

    const ended = interactionMessages.filter((m) => m.status === 'ended');
    expect(ended).toMatchObject([
      { interaction_id: 'q1', outcome: 'dismissed' },
      { interaction_id: 'q2', outcome: 'cancelled' },
    ]);
    expect(ended.map((m) => m.response)).toEqual([undefined, undefined]);
  });

  it('carries the approval decision, including cancellation, on ended approvals', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    sessions.set('s1', lc);
    const { target, interactionMessages } = collectingTarget();
    await bc.subscribe('s1', target, ['main']);

    const request = {
      toolCallId: 'call_9',
      toolName: 'Bash',
      action: 'run',
      display: { kind: 'command', command: 'ls' },
    };
    interactions.enqueue({ id: 'a1', kind: 'approval', payload: request, tags: { sessionId: 's1' } });
    interactions.respond('a1', { decision: 'approved', scope: 'session' });
    interactions.enqueue({ id: 'a2', kind: 'approval', payload: request, tags: { sessionId: 's1' } });
    interactions.respond('a2', { cancelled: true, reason: 'agent_closed' });

    expect(interactionMessages).toMatchObject([
      {
        interaction_id: 'a1',
        kind: 'approval',
        status: 'pending',
        tool_call_id: 'call_9',
        request: {
          tool_name: 'Bash',
          action: 'run',
          tool_input_display: { kind: 'command', command: 'ls' },
          expires_at: expect.any(String),
        },
      },
      {
        interaction_id: 'a1',
        status: 'ended',
        outcome: 'approved',
        response: { decision: 'approved', scope: 'session' },
      },
      { interaction_id: 'a2', status: 'pending' },
      {
        interaction_id: 'a2',
        status: 'ended',
        outcome: 'cancelled',
        response: { decision: 'cancelled' },
      },
    ]);
  });

  it('delivers sub-agent interactions to a session subscriber whatever agents it receives', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    lc.addAgent('agent-0');
    lc.threadIds.set('agent-0', 'thread-1');
    sessions.set('s1', lc);
    const { target, interactionMessages } = collectingTarget();
    await bc.subscribe('s1', target, ['main']);

    interactions.enqueue({
      id: 'a-sub',
      kind: 'approval',
      payload: { toolCallId: 'call_sub', toolName: 'Bash', action: 'run' },
      tags: { agentId: 'agent-0', sessionId: 's1' },
    });
    interactions.respond('a-sub', { decision: 'rejected' });

    expect(interactionMessages).toMatchObject([
      { agent_id: 'agent-0', thread_id: 'thread-1', interaction_id: 'a-sub', status: 'pending' },
      { agent_id: 'agent-0', thread_id: 'thread-1', interaction_id: 'a-sub', status: 'ended', outcome: 'rejected' },
    ]);
  });

  it('sends pending interactions only to the requesting target and immediately', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    sessions.set('s1', lc);
    interactions.enqueue({
      id: 'q0',
      kind: 'question',
      payload: { questions: [{ question: 'Early', options: [{ label: 'A' }] }] },
      tags: { sessionId: 's1' },
    });

    const asking = collectingTarget();
    const other = collectingTarget();
    await bc.subscribe('s1', asking.target, ['main']);
    await bc.subscribe('s1', other.target, ['main']);
    expect(asking.interactionMessages).toHaveLength(0);

    bc.sendPendingInteractions('s1', asking.target);
    expect(asking.interactionMessages).toMatchObject([
      { interaction_id: 'q0', status: 'pending' },
    ]);
    expect(asking.deliveries.at(-1)).toBe('immediate');
    expect(other.interactionMessages).toHaveLength(0);

    interactions.respond('q0', { answers: { q_0: 'opt_0_0' } });
    for (const view of [asking, other]) {
      expect(view.interactionMessages.at(-1)).toMatchObject({
        interaction_id: 'q0',
        status: 'ended',
      });
    }

    const before = asking.interactionMessages.length;
    bc.sendPendingInteractions('s1', asking.target);
    expect(asking.interactionMessages).toHaveLength(before);
  });

  it('stops sending interactions once the subscriber unsubscribes', async () => {
    const lc = new FakeLifecycle();
    lc.addAgent('main');
    sessions.set('s1', lc);
    const { target, interactionMessages } = collectingTarget();
    await bc.subscribe('s1', target, ['main']);
    bc.unsubscribe('s1', target);

    interactions.enqueue({
      id: 'q1',
      kind: 'question',
      payload: { questions: [{ question: 'Pick', options: [{ label: 'A' }] }] },
      tags: { sessionId: 's1' },
    });

    expect(interactionMessages).toHaveLength(0);
  });

  describe('the pending interaction a session frame reports', () => {
    const approval = {
      toolCallId: 'call_1',
      toolName: 'Bash',
      action: 'run',
      display: { kind: 'command', command: 'ls' },
    };
    const question = { questions: [{ question: 'Pick', options: [{ label: 'A' }] }] };

    function framesAbout(sessionId: string): { target: BroadcastTarget; sent: string[] } {
      const sent: string[] = [];
      return {
        sent,
        target: {
          send: (frame) => {
            if (frame.type === 'session' && frame.change === 'updated' && frame.session.id === sessionId) {
              sent.push(`session ${frame.session.activity} ${String(frame.session.pending_interaction)}`);
            } else if (frame.type === 'interaction' && !('payload' in frame) && frame.session_id === sessionId) {
              sent.push(`${frame.interaction_id} ${frame.status}`);
            }
          },
        },
      };
    }

    async function subscribedTo(sessionId: string): Promise<{ target: BroadcastTarget; sent: string[] }> {
      const view = framesAbout(sessionId);
      bc.addGlobalTarget(view.target);
      await bc.subscribe(sessionId, view.target, ['main']);
      await settle();
      view.sent.length = 0;
      return view;
    }

    function sessionStatesAfter(sent: readonly string[], frame: string): string[] {
      const at = sent.lastIndexOf(frame);
      if (at < 0) return [`${frame} was never sent`];
      return [...new Set(sent.slice(at + 1).filter((later) => later.startsWith('session ')))];
    }

    function titleChanged(sessionId: string): void {
      eventBus.emit({
        type: 'session.meta.updated',
        payload: { agentId: 'main', sessionId, title: 'Title', patch: { title: 'Title', lastPrompt: 'Prompt' } },
      });
    }

    async function statesAfterARequestAtEveryPointOf(change: (sessionId: string, main: FakeAgentHandle) => void): Promise<string[][]> {
      const states: string[][] = [];
      let sentBeforeTheRequest = 0;
      for (let ticks = 0; sentBeforeTheRequest < 3; ticks += 1) {
        expect(ticks).toBeLessThan(200);
        const sessionId = `s${ticks}`;
        const main = openSession(sessionId).addAgent('main');
        const view = await subscribedTo(sessionId);

        change(sessionId, main);
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        interactions.enqueue({ id: `a${ticks}`, kind: 'approval', payload: approval, tags: { sessionId } });
        await settle();

        if (view.sent.indexOf(`a${ticks} pending`) > 0) sentBeforeTheRequest += 1;
        states.push(sessionStatesAfter(view.sent, `a${ticks} pending`));
      }
      return states;
    }

    it('reports an approval requested right after a turn started in the session frames sent after the request', async () => {
      const main = openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      await settle();

      expect(sessionStatesAfter(view.sent, 'a1 pending')).toEqual(['session turn approval']);
    });

    it('reports the next approval when the previous one was answered just before it', async () => {
      openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');
      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      await settle();
      view.sent.length = 0;

      interactions.respond('a1', { decision: 'approved' });
      interactions.enqueue({ id: 'a2', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      await settle();

      expect(sessionStatesAfter(view.sent, 'a2 pending')).toEqual(['session idle approval']);
    });

    it('reports a question asked right after a turn started in the session frames sent after it', async () => {
      const main = openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      interactions.enqueue({ id: 'q1', kind: 'question', payload: question, tags: { sessionId: 's1' } });
      await settle();

      expect(sessionStatesAfter(view.sent, 'q1 pending')).toEqual(['session turn question']);
    });

    it('reports an approval requested right after a turn ended in the session frames sent after the request', async () => {
      const main = openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');
      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      await settle();
      view.sent.length = 0;

      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      await settle();

      expect(sessionStatesAfter(view.sent, 'a1 pending')).toEqual(['session idle approval']);
    });

    it('reports the pending approval in the session frames sent after an accepted subscription got it again', async () => {
      const main = openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      bc.sendPendingInteractions('s1', view.target);
      await settle();

      expect(view.sent.filter((frame) => frame === 'a1 pending')).toHaveLength(2);
      expect(sessionStatesAfter(view.sent, 'a1 pending')).toEqual(['session turn approval']);
    });

    it('no longer reports an approval that was answered before the session frame was sent', async () => {
      openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');

      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      interactions.respond('a1', { decision: 'approved' });
      await settle();

      expect(sessionStatesAfter(view.sent, 'a1 ended')).toEqual(['session idle none']);
    });

    it('reports an approval in the frames of a started turn, at whichever point of preparing them the request arrives', async () => {
      const states = await statesAfterARequestAtEveryPointOf((_sessionId, main) => {
        main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      });

      expect(states).toEqual(states.map(() => ['session turn approval']));
    });

    it('reports an approval in the frame of a title change, at whichever point of preparing it the request arrives', async () => {
      const states = await statesAfterARequestAtEveryPointOf((sessionId) => {
        titleChanged(sessionId);
      });

      expect(states).toEqual(states.map(() => ['session idle approval']));
    });

    it('still reports every other part of the session state as it was when it changed', async () => {
      const main = openSession('s1').addAgent('main');
      const view = await subscribedTo('s1');

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'completed' }));
      await settle();

      expect(view.sent).toEqual(['session turn none', 'session idle none']);
    });

    it('still sends the session frames of a session whose current state can no longer be read', async () => {
      const lifecycle = openSession('s1');
      const main = lifecycle.addAgent('main');
      const view = await subscribedTo('s1');

      main.bus.emit(agentEvent('turn.started', { turnId: 1 }));
      main.bus.emit(agentEvent('turn.ended', { turnId: 1, reason: 'cancelled' }));
      Object.defineProperty(lifecycle, 'workView', {
        get: () => {
          throw new Error('the session scope was disposed');
        },
      });
      await settle();

      expect(view.sent).toEqual(['session turn none', 'session idle none']);
    });

    it('leaves the frame of an archived session without a pending interaction', async () => {
      openSession('s1').addAgent('main');
      const archived = collectingTarget();
      bc.addGlobalTarget(archived.target);
      interactions.enqueue({ id: 'a1', kind: 'approval', payload: approval, tags: { sessionId: 's1' } });
      await settle();
      archived.envelopes.length = 0;

      eventBus.emit({
        type: 'event.session.archived',
        payload: { sessionId: 's1', workspaceId: 'wd_aaa_000000000000', session: sessionInfo('s1') },
      });
      await settle();

      expect(archived.envelopes).toMatchObject([{ type: 'session', change: 'archived' }]);
      expect(archived.envelopes[0]).not.toHaveProperty('session.pending_interaction', 'approval');
    });
  });

  describe('conversation subscriptions', () => {
    function openMainAgent(): void {
      const lc = new FakeLifecycle();
      lc.addAgent('main');
      sessions.set('s1', lc);
    }

    const types = (frames: readonly RecordedFrame[]): string[] => frames.map((frame) => frame.type);
    const pagesOf = (frames: readonly RecordedFrame[]): RecordedFrame[] => frames.filter((frame) => frame.type === 'turns');

    it('acks a subscription before its content and resolves before its conversations load', async () => {
      openMainAgent();
      const feed = new FakeFeed();
      feed.turns = [endedTurn('t0', 0)];
      const release = feed.holdPages();
      conversations.serve('s1', 'main', feed);
      const { target, frames } = recordingTarget();

      await bc.subscribe('s1', target, ['main'], () => frames.push({ type: 'ack' }));

      expect(types(frames)[0]).toBe('ack');
      expect(types(frames)).toContain('task.list');
      expect(pagesOf(frames)).toEqual([]);
      release();
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(1));
      expect(pagesOf(frames)[0]).toMatchObject({ session_id: 's1', agent_id: 'main', turns: [{ turn_id: 't0' }], has_more: false });
      expect(feed.limits).toEqual([10]);
    });

    it('sends one page per attached feed however often the agent is subscribed again', async () => {
      openMainAgent();
      const feed = new FakeFeed();
      conversations.serve('s1', 'main', feed);
      const { target, frames } = recordingTarget();

      await bc.subscribe('s1', target, ['main']);
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(1));
      await bc.subscribe('s1', target, ['main', 'main']);
      await settle();

      expect(pagesOf(frames)).toHaveLength(1);
      expect(feed.listeners.size).toBe(1);
    });

    it('moves a subscription between the chat view and the debug view when debug_context changes', async () => {
      openMainAgent();
      const feed = new FakeFeed();
      feed.turns = [endedTurn('t0', 0)];
      feed.snapshot = { system_prompt: 'You are helpful.' };
      conversations.serve('s1', 'main', feed);
      const { target, frames } = recordingTarget();

      await bc.subscribe('s1', target, ['main']);
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(1));
      expect(types(frames)).not.toContain('model_context.snapshot');

      await bc.subscribe('s1', target, ['main'], undefined, { debugContext: true });
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(2));
      expect(feed.pageOptions).toEqual([undefined, { debugContext: true }]);
      expect(types(frames).slice(-2)).toEqual(['turns', 'model_context.snapshot']);
      expect(frames.at(-1)).toMatchObject({ session_id: 's1', agent_id: 'main', system_prompt: 'You are helpful.' });
      expect([feed.listeners.size, feed.debugListeners.size]).toEqual([0, 1]);

      await bc.subscribe('s1', target, ['main'], undefined, { debugContext: true });
      await settle();
      expect(pagesOf(frames)).toHaveLength(2);

      await bc.subscribe('s1', target, ['main']);
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(3));
      expect(types(frames).at(-1)).toBe('turns');
      expect([feed.listeners.size, feed.debugListeners.size]).toEqual([1, 0]);
    });

    it('follows the replacement feed of a recreated agent and reports one that fails to load', async () => {
      openMainAgent();
      const first = new FakeFeed();
      conversations.serve('s1', 'main', first);
      const { target, frames } = recordingTarget();
      await bc.subscribe('s1', target, ['main']);
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(1));

      const second = new FakeFeed();
      second.turns = [endedTurn('t0', 0)];
      conversations.serve('s1', 'main', second);
      conversations.announce('s1', 'main');
      await vi.waitFor(() => expect(pagesOf(frames)).toHaveLength(2));
      expect(first.listeners.size).toBe(0);
      expect(second.listeners.size).toBe(1);

      const failure = new Error('conversation restore failed');
      conversations.serve('s1', 'main', failure);
      conversations.announce('s1', 'main');
      await vi.waitFor(() => expect(types(frames)).toContain('turns.failed'));
      expect(frames.at(-1)).toMatchObject({
        type: 'turns.failed',
        session_id: 's1',
        agent_id: 'main',
        code: mapError(failure, '').code,
        msg: mapError(failure, '').msg,
      });
      expect(second.listeners.size).toBe(0);
    });
  });

  describe('agent frames', () => {
    function makeBroadcasterForAgents(
      metaAgents?: Record<string, { type?: string; parentAgentId?: string }>,
      logger?: BroadcastLogger,
    ): SessionEventBroadcaster {
      return new SessionEventBroadcaster({ core: makeCore(sessions, eventBus, metaAgents), conversations: conversationService(), logger });
    }

    function shellTask(taskId: string, status: AgentTaskInfo['status'], detached = true): AgentTaskInfo {
      return {
        taskId,
        kind: 'process',
        description: 'dev server',
        status,
        detached,
        startedAt: 1_700_000_000_000,
        endedAt: status === 'running' ? null : 1_700_000_005_000,
        command: 'npm run dev',
        pid: 1,
        exitCode: null,
        parentToolCallId: 'call_bash',
      };
    }

    function swarmMemberTask(
      agentId: string,
      swarmIndex: number,
      status: AgentTaskInfo['status'],
    ): Extract<AgentTaskInfo, { kind: 'agent' }> {
      return {
        taskId: agentId,
        kind: 'agent',
        description: `3-way explore #${swarmIndex} (explore)`,
        status,
        detached: false,
        startedAt: 1_700_000_001_000,
        endedAt: status === 'running' ? null : 1_700_000_006_000,
        agentId,
        subagentType: 'explore',
        parentToolCallId: 'call_swarm',
        swarmIndex,
        resultSummary: status === 'completed' ? 'explored docs' : undefined,
      };
    }

    type TaskFrame = { type: string; agent_id: string; task_id?: string; status?: string };
    const taskFramesOf = (view: ReturnType<typeof collectingTarget>): TaskFrame[] =>
      view.envelopes.filter(
        (frame) => frame.type === 'task' || frame.type === 'task.list',
      ) as unknown as TaskFrame[];
    const summarize = (frames: TaskFrame[]): string[] =>
      frames.map((frame) =>
        frame.type === 'task.list'
          ? `list:${frame.agent_id}`
          : `task:${frame.agent_id}:${frame.task_id}:${frame.status}`,
      );

    it('lists the running tasks of every subscribed agent, then streams each change as a task frame', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      main.tasks.change(shellTask('bash-1', 'running', false));
      main.tasks.change(shellTask('bash-0', 'completed'));
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      const offView = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      await bc.subscribe('s1', offView.target, ['agent-9']);
      main.tasks.change(shellTask('bash-2', 'running', false));
      main.tasks.change({ ...shellTask('bash-2', 'running', false), detached: true });
      main.bus.emit(new TaskStarted({ agentId: 'main', info: shellTask('bash-2', 'running', true) }));
      main.tasks.change(shellTask('bash-2', 'killed'));
      main.bus.emit(new TaskTerminatedNotice({ agentId: 'main', info: shellTask('bash-2', 'killed', true) }));
      main.bus.emit(
        new TaskStarted({
          agentId: 'main',
          info: { ...swarmMemberTask('agent-plain', 1, 'running'), swarmIndex: undefined },
        }),
      );
      main.bus.emit(new TaskStarted({ agentId: 'other', info: swarmMemberTask('agent-foreign', 1, 'running') }));
      main.bus.emit(new TaskStarted({ agentId: 'main', info: swarmMemberTask('agent-0', 1, 'running') }));
      main.bus.emit(new TaskTerminatedNotice({ agentId: 'main', info: swarmMemberTask('agent-0', 1, 'completed') }));

      expect(taskFramesOf(view)).toEqual([
        {
          type: 'task.list',
          session_id: 's1',
          agent_id: 'main',
          tasks: [
            {
              task_id: 'bash-1',
              kind: 'shell',
              status: 'running',
              detached: false,
              description: 'dev server',
              parent_tool_call_id: 'call_bash',
              command: 'npm run dev',
              started_at: new Date(1_700_000_000_000).toISOString(),
            },
          ],
        },
        expect.objectContaining({
          type: 'task',
          agent_id: 'main',
          task_id: 'bash-2',
          status: 'running',
          detached: false,
          parent_tool_call_id: 'call_bash',
        }),
        expect.objectContaining({
          type: 'task',
          agent_id: 'main',
          task_id: 'bash-2',
          status: 'running',
          detached: true,
          parent_tool_call_id: 'call_bash',
        }),
        expect.objectContaining({
          type: 'task',
          agent_id: 'main',
          task_id: 'bash-2',
          status: 'ended',
          outcome: 'killed',
          ended_at: new Date(1_700_000_005_000).toISOString(),
        }),
        expect.objectContaining({
          type: 'task',
          agent_id: 'main',
          task_id: 'agent-0',
          kind: 'subagent',
          status: 'running',
          phase: 'working',
          detached: false,
          description: '3-way explore #1 (explore)',
          child_agent_id: 'agent-0',
          parent_tool_call_id: 'call_swarm',
          swarm_index: 1,
        }),
        expect.objectContaining({
          type: 'task',
          agent_id: 'main',
          task_id: 'agent-0',
          kind: 'subagent',
          status: 'ended',
          outcome: 'completed',
          detached: false,
          child_agent_id: 'agent-0',
          parent_tool_call_id: 'call_swarm',
          swarm_index: 1,
          result_summary: 'explored docs',
          ended_at: new Date(1_700_000_006_000).toISOString(),
        }),
      ]);
      expect(summarize(taskFramesOf(offView))).toEqual(['list:agent-9']);
    });

    it('lists only newly subscribed agents on a re-subscribe and keeps streaming changes meanwhile', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const sub = lc.addAgent('agent-0');
      main.tasks.change(shellTask('bash-1', 'running'));
      sub.tasks.change(shellTask('bash-2', 'running'));
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      let ended = false;
      const target: BroadcastTarget = {
        send: (frame, delivery) => {
          view.target.send(frame, delivery);
          if (ended || frame.type !== 'task.list') return;
          if ((frame as { agent_id?: string }).agent_id !== 'agent-0') return;
          ended = true;
          main.tasks.change(shellTask('bash-1', 'completed'));
        },
      };
      await bc.subscribe('s1', target, ['main']);
      await bc.subscribe('s1', target, ['main', 'agent-0']);

      expect(ended).toBe(true);
      expect(summarize(taskFramesOf(view))).toEqual([
        'list:main',
        'list:agent-0',
        'task:main:bash-1:ended',
      ]);
    });

    it('streams the task changes of an agent created after the subscription', async () => {
      const lc = new FakeLifecycle();
      lc.addAgent('main');
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main', 'agent-1']);
      const late = lc.addAgent('agent-1');
      late.tasks.change(shellTask('bash-3', 'running'));

      expect(summarize(taskFramesOf(view))).toEqual(['list:main', 'list:agent-1', 'task:agent-1:bash-3:running']);
    });

    it('creates the main agent when a client subscribes before any agent exists', async () => {
      const lc = new FakeLifecycle();
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);

      expect(lc.handleOf('main')).toBeDefined();
      expect(view.envelopes.map((e) => e.type)).toEqual(expect.arrayContaining(['agent', 'todo', 'goal']));
    });

    type StateFrame = { type: string; agent_id: string } & Record<string, unknown>;
    const STATE_FRAME_TYPES = new Set(['agent', 'context', 'goal', 'todo']);
    const stateFramesOf = (view: ReturnType<typeof collectingTarget>): StateFrame[] =>
      view.envelopes.filter((frame) => STATE_FRAME_TYPES.has(frame.type)) as unknown as StateFrame[];
    const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

    function withAgentState(handle: FakeAgentHandle) {
      let permission = 'manual';
      let todos: { title: string; status: string }[] = [];
      let goal: unknown = null;
      let contextTokens = 0;
      let statusReads = 0;
      const todoListeners = new Set<() => void>();
      handle.set(IAgentPermissionModeService, { get mode() { return permission; } });
      handle.set(IAgentTodoService, {
        get: () => todos,
        onDidChange: (listener: () => void) => {
          todoListeners.add(listener);
          return { dispose: () => todoListeners.delete(listener) };
        },
      });
      handle.set(IAgentGoalService, { getGoal: () => ({ goal }) });
      Object.assign(handle.accessor.get(IAgentLoopService) as Record<string, unknown>, {
        getModel: () => 'k2',
        getEffectiveThinkingLevel: () => 'high',
        resolveModelContext: () => ({ model: { maxContextSize: 1000 } }),
      });
      handle.set(ISessionUsageService, { status: () => undefined });
      handle.set(ISessionTokenCountingService, {
        statusSize: () => {
          statusReads += 1;
          return contextTokens;
        },
      });
      return {
        statusReads: (): number => statusReads,
        setPermission(mode: string): void {
          permission = mode;
          handle.bus.emit(agentEvent('agent.status.updated', { permission: mode }));
        },
        setTodos(next: { title: string; status: string }[]): void {
          todos = next;
          for (const listener of todoListeners) listener();
        },
        setGoal(next: unknown): void {
          goal = next;
          handle.bus.emit(agentEvent('goal.updated', {}));
        },
        setContextTokens(tokens: number): void {
          contextTokens = tokens;
          handle.bus.emit(agentEvent('agent.status.updated', { contextTokens: tokens }));
        },
      };
    }

    it('sends the agent, usage, goal and todo state of each subscribed agent on subscribe', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const state = withAgentState(main);
      state.setPermission('yolo');
      state.setTodos([{ title: 'write tests', status: 'in_progress' }]);
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      const offView = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      await bc.subscribe('s1', offView.target, ['agent-9']);

      const frames = stateFramesOf(view);
      expect(frames).toEqual([
        expect.objectContaining({
          type: 'agent',
          session_id: 's1',
          agent_id: 'main',
          status: 'idle',
          model: 'k2',
          thinking: 'high',
          permission_mode: 'yolo',
          plan_mode: false,
          swarm_mode: false,
          tower_mode: false,
        }),
        expect.objectContaining({ type: 'context', agent_id: 'main', context_tokens: 0, max_context_tokens: 1000 }),
        expect.objectContaining({ type: 'goal', agent_id: 'main' }),
        expect.objectContaining({
          type: 'todo',
          agent_id: 'main',
          items: [{ title: 'write tests', status: 'in_progress' }],
        }),
      ]);
      expect(JSON.parse(JSON.stringify(frames[2]))).not.toHaveProperty('goal');
      expect(stateFramesOf(offView)).toEqual([]);
    });

    it('pushes updated agent state when the model catalog changes', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      let model = 'k2';
      Object.assign(main.accessor.get(IAgentLoopService) as Record<string, unknown>, {
        getModel: () => model,
      });
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      expect(stateFramesOf(view)).toContainEqual(expect.objectContaining({ type: 'agent', model: 'k2' }));

      model = 'k3';
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: { changed: [{ provider_id: 'openai-main', provider_name: 'OpenAI', added: 0, removed: 1 }], unchanged: [], failed: [] },
      });
      await settle();

      const agentFrames = stateFramesOf(view).filter((frame) => frame.type === 'agent');
      expect(agentFrames).toHaveLength(2);
      expect(agentFrames[1]).toMatchObject({ model: 'k3' });
    });

    it('pushes fallback context state when a subagent or side-chat model is retired by a catalog refresh', async () => {
      const lc = new FakeLifecycle();
      lc.addAgent('main');
      const sub = lc.addAgent('agent-1');
      const btw = lc.addAgent('btw-1');
      let retired = false;
      for (const handle of [sub, btw]) {
        withAgentState(handle);
        Object.assign(handle.accessor.get(IAgentLoopService) as Record<string, unknown>, {
          getModel: () => 'legacy-provider/retired-model',
          resolveModelContext: () => {
            if (retired) {
              throw new Error2(
                ErrorCodes.CONFIG_INVALID,
                'Model "legacy-provider/retired-model" is not configured in config.toml.',
                { details: { model: 'legacy-provider/retired-model' } },
              );
            }
            return { model: { maxContextSize: 65_536 } };
          },
        });
        handle.set(IProviderCatalogService, {
          getDefaultModelId: () => 'k2',
          get: () => ({ spec: { maxContextSize: 1000 } }),
        });
      }
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main', 'agent-1', 'btw-1']);
      expect(stateFramesOf(view)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'context', agent_id: 'agent-1', max_context_tokens: 65_536 }),
          expect.objectContaining({ type: 'context', agent_id: 'btw-1', max_context_tokens: 65_536 }),
        ]),
      );
      const subscribed = stateFramesOf(view).length;

      retired = true;
      eventBus.emit({
        type: 'event.model_catalog.changed',
        payload: {
          changed: [{ provider_id: 'legacy-provider', provider_name: 'Legacy Provider', added: 0, removed: 1 }],
          unchanged: [],
          failed: [],
        },
      });

      await vi.waitFor(() => {
        expect(stateFramesOf(view).slice(subscribed)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ type: 'context', agent_id: 'agent-1', max_context_tokens: 1000 }),
            expect.objectContaining({ type: 'context', agent_id: 'btw-1', max_context_tokens: 1000 }),
          ]),
        );
      });
    });

    it('logs and skips unexpected agent state read failures instead of throwing from background pushes', async () => {
      const lc = new FakeLifecycle();
      const sub = lc.addAgent('agent-1');
      let failure: Error2 | undefined = new Error2(ErrorCodes.CONFIG_INVALID, 'provider settings are invalid', {
        details: { model: 'broken' },
      });
      sub.set(ISessionUsageService, { status: () => undefined });
      sub.set(ISessionTokenCountingService, { statusSize: () => 10 });
      Object.assign(sub.accessor.get(IAgentLoopService) as Record<string, unknown>, {
        getModel: () => 'broken',
        resolveModelContext: () => {
          if (failure !== undefined) throw failure;
          return { model: { maxContextSize: 1000 } };
        },
      });
      sessions.set('s1', lc);
      const logger = { warn: vi.fn() };
      bc = makeBroadcasterForAgents(undefined, logger);

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['agent-1']);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(stateFramesOf(view)).toEqual([
        expect.objectContaining({ type: 'agent', agent_id: 'agent-1', model: 'broken', status: 'idle' }),
        expect.objectContaining({ type: 'todo', agent_id: 'agent-1', items: [] }),
      ]);

      sub.bus.emit(agentEvent('agent.status.updated', { contextTokens: 10 }));
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(3));
      expect(logger.warn).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: 's1', agentId: 'agent-1', err: failure }),
        expect.stringContaining('agent state'),
      );

      failure = undefined;
      sub.bus.emit(agentEvent('agent.status.updated', { contextTokens: 10 }));
      await vi.waitFor(() => {
        expect(stateFramesOf(view)).toContainEqual(
          expect.objectContaining({ type: 'context', agent_id: 'agent-1', context_tokens: 10, max_context_tokens: 1000 }),
        );
      });
      expect(stateFramesOf(view).map((frame) => frame.type)).toEqual(['agent', 'todo', 'context']);
      expect(logger.warn).toHaveBeenCalledTimes(3);
    });

    it('delivers the agent and todo baseline to a subscriber that joins during a context read failure', async () => {
      const lc = new FakeLifecycle();
      const sub = lc.addAgent('agent-1');
      const state = withAgentState(sub);
      state.setTodos([{ title: 'inspect logs', status: 'pending' }]);
      let failure: Error2 | undefined;
      Object.assign(sub.accessor.get(IAgentLoopService) as Record<string, unknown>, {
        getModel: () => 'legacy-provider/retired-model',
        resolveModelContext: () => {
          if (failure !== undefined) throw failure;
          return { model: { maxContextSize: 1000 } };
        },
      });
      sessions.set('s1', lc);
      const logger = { warn: vi.fn() };
      bc = makeBroadcasterForAgents(undefined, logger);

      const firstView = collectingTarget();
      await bc.subscribe('s1', firstView.target, ['agent-1']);
      expect(stateFramesOf(firstView).map((frame) => frame.type)).toEqual(['agent', 'context', 'todo']);

      failure = new Error2(ErrorCodes.CONFIG_INVALID, 'provider settings are invalid', {
        details: { model: 'legacy-provider/retired-model' },
      });
      const lateView = collectingTarget();
      await bc.subscribe('s1', lateView.target, ['agent-1']);
      expect(stateFramesOf(lateView)).toEqual([
        expect.objectContaining({
          type: 'agent',
          agent_id: 'agent-1',
          model: 'legacy-provider/retired-model',
          status: 'idle',
        }),
        expect.objectContaining({
          type: 'todo',
          agent_id: 'agent-1',
          items: [{ title: 'inspect logs', status: 'pending' }],
        }),
      ]);

      failure = undefined;
      state.setContextTokens(0);
      await vi.waitFor(() => {
        expect(stateFramesOf(lateView).map((frame) => frame.type)).toEqual(['agent', 'todo', 'context']);
      });
      expect(stateFramesOf(lateView)[2]).toMatchObject({ context_tokens: 0, max_context_tokens: 1000 });
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('pushes todo, goal and permission changes and stays quiet when nothing changed', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const state = withAgentState(main);
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      const subscribed = stateFramesOf(view).length;

      state.setTodos([{ title: 'ship', status: 'pending' }]);
      await settle();
      state.setTodos([]);
      await settle();
      state.setPermission('auto');
      await settle();
      state.setGoal({
        objective: 'ship it',
        status: 'active',
        turnsUsed: 1,
        tokensUsed: 10,
        wallClockMs: 5,
        budget: {},
      });
      await settle();
      main.bus.emit(agentEvent('agent.status.updated', { permission: 'auto' }));
      await settle();

      expect(stateFramesOf(view).slice(subscribed)).toEqual([
        expect.objectContaining({ type: 'todo', items: [{ title: 'ship', status: 'pending' }] }),
        expect.objectContaining({ type: 'todo', items: [] }),
        expect.objectContaining({ type: 'agent', permission_mode: 'auto' }),
        expect.objectContaining({
          type: 'goal',
          goal: { objective: 'ship it', status: 'active', turns_used: 1, tokens_used: 10, wall_clock_ms: 5 },
        }),
      ]);
    });

    it.each([
      {
        name: 'falls back to the default model limit when no model is bound',
        model: '',
        capabilities: { max_context_tokens: 0 },
        expected: 800,
      },
      {
        name: 'prefers the input cap over the context window',
        model: 'k2',
        capabilities: { max_input_tokens: 600, max_context_tokens: 1000 },
        expected: 600,
      },
    ])('$name in the usage frame', async ({ model, capabilities, expected }) => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      withAgentState(main);
      Object.assign(main.accessor.get(IAgentLoopService) as Record<string, unknown>, {
        getModel: () => model,
        getEffectiveThinkingLevel: () => 'high',
        resolveModelContext: () => ({
          model: {
            maxInputSize: capabilities.max_input_tokens,
            maxContextSize: capabilities.max_context_tokens,
          },
        }),
      });
      main.set(IProviderCatalogService, {
        getDefaultModelId: () => 'k3',
        get: () => ({ spec: { maxInputSize: 800 } }),
      });
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);

      expect(stateFramesOf(view).find((frame) => frame.type === 'context')).toMatchObject({
        max_context_tokens: expected,
      });
    });

    it('coalesces context usage changes into the latest value', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const state = withAgentState(main);
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      const subscribed = stateFramesOf(view).length;

      state.setContextTokens(100);
      await settle();
      state.setContextTokens(200);
      await settle();
      state.setContextTokens(300);
      await settle(CONTEXT_FRAME_INTERVAL_MS + 50);

      expect(stateFramesOf(view).slice(subscribed)).toEqual([
        expect.objectContaining({ type: 'context', context_tokens: 300, max_context_tokens: 1000 }),
      ]);
    });

    it('announces the state of an agent created after the subscription', async () => {
      const lc = new FakeLifecycle();
      lc.addAgent('main');
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main', 'agent-1']);
      const subscribed = stateFramesOf(view).length;
      lc.addAgent('agent-1');
      await settle();

      expect(
        stateFramesOf(view)
          .slice(subscribed)
          .map((frame) => `${frame.type}:${frame.agent_id}`),
      ).toEqual(['agent:agent-1', 'todo:agent-1']);
    });

    it('narrows the frames per agent on unsubscribe and stops them when the last agent goes', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const sub = lc.addAgent('agent-0');
      sessions.set('s1', lc);
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main', 'agent-0']);
      const agentFrames = (): string[] =>
        stateFramesOf(view).filter((frame) => frame.type === 'agent').map((frame) => frame.agent_id);
      expect(agentFrames()).toEqual(['main', 'agent-0']);

      bc.unsubscribe('s1', view.target, ['main']);
      expect(bc.sessionsOf(view.target)).toEqual(['s1']);
      main.bus.emit(turnBoundaryEvent('main', 'started', 2));
      sub.bus.emit(turnBoundaryEvent('agent-0', 'started', 2));
      await settle();
      expect(agentFrames()).toEqual(['main', 'agent-0', 'agent-0']);

      bc.unsubscribe('s1', view.target, ['agent-0']);
      expect(bc.sessionsOf(view.target)).toEqual([]);
      sub.bus.emit(turnBoundaryEvent('agent-0', 'ended', 2));
      await settle();
      expect(agentFrames()).toEqual(['main', 'agent-0', 'agent-0']);

      await bc.subscribe('s1', view.target, ['main']);
      expect(agentFrames()).toEqual(['main', 'agent-0', 'agent-0', 'main']);
    });

    it('preserves main subscription across session close and reopen while dropping closed side agents', async () => {
      const lc = openSession('s1');
      lc.addAgent('main');
      lc.addAgent('btw-1');
      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main', 'btw-1']);

      lc.removeAgent('btw-1');
      lc.removeAgent('main');
      managerEvents.fireDidClose('s1');

      const reopened = openSession('s1');
      const reopenedMain = reopened.addAgent('main');
      managerEvents.fireDidCreate('s1', sessionHandle(core, 's1'));
      await settle();

      reopenedMain.bus.emit(turnBoundaryEvent('main', 'started', 5));
      await settle();

      const afterEnded = stateFramesOf(view).filter(
        (frame) => frame.type === 'agent' && frame.agent_id === 'main' && frame['status'] === 'running',
      );
      expect(afterEnded.length).toBeGreaterThan(0);
    });

    it('pushes idle when subscribing mid-turn and the in-flight turn ends', async () => {
      const lc = new FakeLifecycle();
      const main = lc.addAgent('main');
      const state = withAgentState(main);
      sessions.set('s1', lc);
      main.bus.emit(turnBoundaryEvent('main', 'started', 1));
      bc = makeBroadcasterForAgents();

      const view = collectingTarget();
      await bc.subscribe('s1', view.target, ['main']);
      const statuses = (): unknown[] =>
        stateFramesOf(view)
          .filter((frame) => frame.type === 'agent' && frame.agent_id === 'main')
          .map((frame) => frame['status']);
      expect(statuses()).toEqual(['running']);
      const attached = statuses().length;

      main.bus.emit(turnBoundaryEvent('main', 'ended', 1));
      await settle();
      state.setPermission('auto');
      await settle();

      expect(statuses().slice(attached)).toEqual(['idle', 'idle']);
    });
  });
});

describe('sessionEventMessageSchema', () => {
  const timestamp = '2026-08-27T00:00:00.000Z';

  function frame(fields: Record<string, unknown>): Record<string, unknown> {
    return { event_created_at: timestamp, ...fields };
  }

  it('accepts flat config, session, and invalidated frames', () => {
    expect(
      sessionEventMessageSchema.safeParse(
        frame({
          type: 'config',
          config: { default_model: 'k2', providers: {} },
          warnings: [{ domain: 'loopControl', message: 'deprecated key' }, { message: 'other' }],
        }),
      ).success,
    ).toBe(true);

    expect(
      sessionEventMessageSchema.safeParse(
        frame({ type: 'session', change: 'created', session: sessionInfo('s1') }),
      ).success,
    ).toBe(true);

    expect(
      sessionEventMessageSchema.safeParse(frame({ type: 'invalidated', kind: 'models' })).success,
    ).toBe(true);
    expect(
      sessionEventMessageSchema.safeParse(frame({ type: 'invalidated', kind: 'plugins' })).success,
    ).toBe(true);
  });

  it('rejects raw agent events, which are no longer pushed', () => {
    expect(
      sessionEventMessageSchema.safeParse(frame({ type: 'turn.started', turnId: 1 })).success,
    ).toBe(false);
  });

  it('rejects malformed config and invalidated frames', () => {
    expect(
      sessionEventMessageSchema.safeParse(frame({ type: 'config', config: [] })).success,
    ).toBe(false);
    expect(
      sessionEventMessageSchema.safeParse(
        frame({ type: 'config', config: {}, warnings: [{ domain: 'loopControl' }] }),
      ).success,
    ).toBe(false);
    expect(
      sessionEventMessageSchema.safeParse(frame({ type: 'invalidated', kind: 'capabilities' })).success,
    ).toBe(false);
  });
});
