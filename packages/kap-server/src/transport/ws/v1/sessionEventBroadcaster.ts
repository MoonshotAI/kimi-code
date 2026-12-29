import type {
  ApprovalRequest,
  ApprovalResponse,
  ClientKind,
  ConfigDiagnostic,
  Event2,
  IDisposable,
  Interaction,
  ISessionScopeHandle,
  QuestionResponse,
  QuestionResult,
  Scope,
  SessionActivityState,
  Project,
} from '@moonshot-ai/agent-core-v2';
import {
  Error2,
  ErrorCodes,
  IBootstrapService,
  IAgentLifecycleService,
  IConfigRegistry,
  IConfigService,
  IEventService,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  ISessionActivityView,
  ISessionContext,
  ISessionIndex,
  ISessionManager,
  ISessionMessagingService,
  ISessionMetadata,
  ISessionThreadsService,
  ISessionStateService,
  IProjectService,
  IProjectStoreService,
  followSessionLifecycles,
  isProjectChat,
  isVisibleToClient,
  listedVisibility,
  LOCAL_ENVIRONMENT_ID,
  PROJECT_CHAT_CLIENTS,
  visibilityClientKind,
  parseClientKind,
  parseVisibility,
  getLiveSessionById,
  missingConfiguredModelAlias,
  resumeSessionById,
  sessionMetadataDataKey,
  interactions,
  toDisposable,
} from '@moonshot-ai/agent-core-v2';
import type {
  ConfigWarningItem,
  HostChangedEvent,
  ModelCatalogRefreshChange,
  ModelCatalogRefreshFailure,
  ModelCatalogRetiredDefault,
  SessionCreatedEvent,
  SessionMetaUpdatedEvent,
  UiPreferencesGlobalEvent,
  Event,
  PushEvent,
} from './events';
import {
  configChangedEventSchema,
  modelCatalogChangedEventSchema,
} from '../../../protocol/events-zod';
import type { ConversationMessage } from '../../../protocol/conversation';
import type { ConfigResponse } from '../../../protocol/rest-config';
import { sessionSchema, type Session } from '../../../protocol/session';
import type { InteractionEventMessage, InteractionOutcome } from '../../../protocol/interaction';
import {
  approvalExpiresAt,
  interactionAgentId,
  interactionThreadId,
  interactionOutcome,
} from '../../../services/conversation/interactionWire';
import { toWireQuestion } from '../../../services/conversation/questionWire';
import type { AgentFeedMessage } from '../../../protocol/ws-agent';
import type { TaskEventMessage, TaskListMessage } from '../../../protocol/ws-task';
import { toConfigResponse } from '../../../routes/config';
import { CLOSED_SESSION_FACTS, resolveSessionFacts, toWireSession, type SessionFacts, type SessionWireFields } from '../../../routes/sessions';
import type { SessionWorktreeService } from '../../../services/worktrees/sessionWorktreeService';
import { toWireWorkspace } from '../../../routes/workspaces';
import type { ConversationFeed, FeedEvent } from '../../../services/conversation/conversationFeed';
import type { ModelContextMessage } from '../../../services/conversation/modelContext';
import type {
  ConversationFeedCreated,
  ConversationService,
} from '../../../services/conversation/conversationService';
import { workspaceRootOf } from '../../../services/workspaceVisibility';
import { mapError } from '../../errors';
import { ensureMainAgent, MAIN_AGENT_ID } from '../../mainAgent';
import { SessionAgentFeed } from './sessionAgentFeed';
import { SessionTaskFeed } from './sessionTaskFeed';
import { toTaskMessage } from './taskState';
import { toWireLockHolder } from '../../sessionLockWire';
import type { SessionAccessChangedPayload } from '@moonshot-ai/agent-core-v2/project/sessionLifecycle/sessionLifecycleEvents';

export type EventEnvelope = PushEvent & { readonly event_created_at: string };

export interface BroadcastLogger {
  warn(obj: unknown, msg: string): void;
  error?(obj: unknown, msg: string): void;
}

export type BroadcastDelivery = 'subscription' | 'immediate';

export type BroadcastFrame =
  | EventEnvelope
  | InteractionEventMessage
  | TaskEventMessage
  | TaskListMessage
  | AgentFeedMessage
  | ConversationMessage
  | ModelContextMessage;

export interface BroadcastTarget {
  readonly viaHostBridge?: boolean;
  readonly clientKind?: ClientKind;
  send(frame: BroadcastFrame, delivery?: BroadcastDelivery): void;
}

interface SessionState {
  readonly sessionId: string;
  detached?: true;
  readonly targets: Map<BroadcastTarget, Map<string, AgentSubscription>>;
  readonly lifecycleDisposables: IDisposable[];
  readonly knownInteractions: Map<string, Interaction>;
  tasks?: SessionTaskFeed;
  agents?: SessionAgentFeed;
}

interface AgentSubscription {
  generation: number;
  debugContext: boolean;
  conversation?: ConversationAttachment;
}

interface ConversationAttachment {
  readonly feed: ConversationFeed;
  readonly listener: IDisposable;
  readonly debugContext: boolean;
  pending?: FeedEvent[];
}

export interface SessionSubscribeOptions {
  readonly debugContext?: boolean;
}

interface WorkTracker {
  readonly subscription: IDisposable;
  deferred?: SessionActivityState;
}

const CONVERSATION_PAGE_TURNS = 10;

function disposeSessionState(state: SessionState): void {
  for (const d of state.lifecycleDisposables) d.dispose();
  state.lifecycleDisposables.length = 0;
  for (const agents of state.targets.values()) {
    for (const subscription of agents.values()) releaseConversation(subscription);
  }
}

function releaseConversation(subscription: AgentSubscription): void {
  subscription.generation += 1;
  subscription.conversation?.listener.dispose();
  subscription.conversation = undefined;
}

function isAgentRegistered(session: ISessionScopeHandle, agentId: string): boolean {
  try {
    const states: ISessionStateService | undefined = session.accessor.get(ISessionStateService);
    if (!states?.has(sessionMetadataDataKey)) return false;
    return states.get(sessionMetadataDataKey)?.agents?.[agentId] !== undefined;
  } catch {
    return false;
  }
}

const AGENT_STATE_CONFIG_DOMAINS = new Set(['models', 'providers']);

export class SessionEventBroadcaster {
  private readonly sessions = new Map<string, SessionState>();
  private readonly workTrackers = new Map<string, WorkTracker>();
  private readonly globalTargets = new Set<BroadcastTarget>();
  private readonly projectSessionIds = new Set<string>();
  private readonly nonLocalProjectIds = new Set<string>();
  private readonly deletedSessionTargets = new Map<string, Set<BroadcastTarget>>();
  private globalQueue: Promise<void> = Promise.resolve();
  private readonly coreEventSubscription: IDisposable;
  private readonly deletionSubscription: IDisposable | undefined;
  private readonly createSubscription: IDisposable | undefined;
  private readonly lifecycleSubscription: IDisposable;
  private readonly feedSubscription: IDisposable;
  private readonly projectStoreSubscription: IDisposable | undefined;
  private readonly threadSubscriptions = new Map<string, IDisposable>();
  private closed = false;

  constructor(
    private readonly opts: {
      readonly core: Scope;
      readonly logger?: BroadcastLogger;
      readonly conversations: ConversationService;
      readonly worktrees?: Pick<SessionWorktreeService, 'refreshFacts'>;
    },
  ) {
    const sessionManager = opts.core.accessor.get(ISessionManager);
    this.deletionSubscription = sessionManager.onWillDeleteSession?.((event) => {
      const targets = this.sessions.get(event.sessionId)?.targets;
      if (targets !== undefined && targets.size > 0) {
        this.deletedSessionTargets.set(event.sessionId, new Set(targets.keys()));
      }
      this.evictSession(event.sessionId);
    });
    this.lifecycleSubscription = followSessionLifecycles(opts.core.accessor, (service) => {
      const closeSubscription = service.onDidCloseSession((event) => {
        this.untrackWork(event.sessionId);
        this.detachSession(event.sessionId);
      });
      const archiveSubscription = service.onDidArchiveSession((event) => {
        this.untrackWork(event.sessionId);
        this.evictSession(event.sessionId);
      });
      return {
        dispose: () => {
          closeSubscription.dispose();
          archiveSubscription.dispose();
        },
      };
    });
    this.createSubscription = sessionManager.onDidCreateSession?.((event) => {
      this.trackWork(event.sessionId, event.handle);
      try {
        this.reattachSession(event.sessionId);
      } catch (error) {
        this.opts.logger?.warn({ sessionId: event.sessionId, err: error }, 'session event reattach failed');
      }
    });
    for (const session of sessionManager.list()) this.trackWork(session.id, session);
    this.coreEventSubscription = opts.core.accessor
      .get(IEventService)
      .subscribe((event) => this.onCoreEvent(event));
    this.feedSubscription = opts.conversations.onDidCreateFeed((created) => {
      this.onFeedCreated(created);
    });
    try {
      const projectStore = opts.core.accessor.get(IProjectStoreService);
      this.projectStoreSubscription = projectStore.onDidChangeProject((event) => {
        this.enqueueGlobal('project.updated', () => ({
          type: 'project.updated',
          project_id: event.projectId,
          areas: [...event.areas],
        }));
      });
    } catch {
      this.projectStoreSubscription = undefined;
    }
  }

  publishHostChanged(hosts: HostChangedEvent['hosts']): void {
    this.enqueueGlobal('event.host.changed', () => ({
      type: 'event.host.changed',
      hosts,
    }));
  }

  publishUiPreferencesChanged(event: Omit<UiPreferencesGlobalEvent, 'type'>): void {
    this.enqueueGlobal('ui_preferences', () => ({ type: 'ui_preferences', ...event }));
  }

  addGlobalTarget(target: BroadcastTarget): void {
    this.globalTargets.add(target);
    this.replayConfigWarnings(target);
  }

  removeGlobalTarget(target: BroadcastTarget): void {
    this.globalTargets.delete(target);
    for (const [sessionId, targets] of this.deletedSessionTargets) {
      targets.delete(target);
      if (targets.size === 0) this.deletedSessionTargets.delete(sessionId);
    }
  }

  async subscribe(
    sessionId: string,
    target: BroadcastTarget,
    agentIds: readonly string[],
    accepted?: () => void,
    options: SessionSubscribeOptions = {},
  ): Promise<void> {
    let session: ISessionScopeHandle | undefined;
    try {
      session = await resumeSessionById(this.opts.core.accessor, sessionId);
      if (session !== undefined) await ensureMainAgent(session);
    } catch (error) {
      this.opts.logger?.warn(
        { sessionId, err: error instanceof Error ? error.message : String(error) },
        'session subscribe failed',
      );
      throw error;
    }
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session not found: ${sessionId}`);
    }
    const state = this.ensureState(sessionId);
    if (state === undefined) {
      throw new Error(`session ${sessionId} closed while subscribing`);
    }
    let agents = state.targets.get(target);
    if (agents === undefined) {
      agents = new Map();
      state.targets.set(target, agents);
    }
    const added: string[] = [];
    const debugContext = options.debugContext === true;
    for (const agentId of agentIds) {
      const existing = agents.get(agentId);
      if (existing !== undefined) {
        if (existing.debugContext !== debugContext) {
          releaseConversation(existing);
          existing.debugContext = debugContext;
        }
        continue;
      }
      agents.set(agentId, { generation: 0, debugContext });
      added.push(agentId);
    }
    accepted?.();
    this.sendAgentLists(state, target, added);
    for (const agentId of new Set(agentIds)) void this.sync(state, target, agentId);
  }

  unsubscribe(sessionId: string, target: BroadcastTarget, agentIds?: readonly string[]): void {
    const state = this.sessions.get(sessionId);
    const agents = state?.targets.get(target);
    if (state === undefined || agents === undefined) return;
    for (const agentId of agentIds ?? [...agents.keys()]) {
      const subscription = agents.get(agentId);
      if (subscription === undefined) continue;
      releaseConversation(subscription);
      agents.delete(agentId);
    }
    if (agents.size > 0) return;
    state.targets.delete(target);
    this.evictDetachedSession(sessionId);
  }

  sessionsOf(target: BroadcastTarget): string[] {
    return [...this.sessions.values()]
      .filter((state) => state.targets.has(target))
      .map((state) => state.sessionId)
      .toSorted();
  }

  removeTarget(target: BroadcastTarget): void {
    this.removeGlobalTarget(target);
    for (const sessionId of this.sessionsOf(target)) this.unsubscribe(sessionId, target);
  }

  private async sync(state: SessionState, target: BroadcastTarget, agentId: string): Promise<void> {
    const subscription = state.targets.get(target)?.get(agentId);
    if (subscription === undefined) return;
    const generation = ++subscription.generation;
    const current = (): boolean =>
      state.targets.get(target)?.get(agentId) === subscription && subscription.generation === generation;
    let feed: ConversationFeed;
    try {
      feed = await this.opts.conversations.feed(state.sessionId, agentId);
    } catch (error) {
      if (!current()) return;
      this.opts.logger?.warn(
        { sessionId: state.sessionId, agentId, err: error instanceof Error ? error.message : String(error) },
        'session subscribe conversation failed',
      );
      releaseConversation(subscription);
      const failure = mapError(error, '');
      try {
        target.send({
          type: 'turns.failed',
          session_id: state.sessionId,
          agent_id: agentId,
          event_created_at: new Date().toISOString(),
          code: failure.code,
          msg: failure.msg,
        });
      } catch {
      }
      return;
    }
    if (!current() || subscription.conversation?.feed === feed) return;
    subscription.conversation?.listener.dispose();
    const forward = (event: FeedEvent): void => {
      this.forwardConversation(state, target, agentId, attachment, event);
    };
    const attachment: ConversationAttachment = {
      feed,
      debugContext: subscription.debugContext,
      listener: subscription.debugContext ? feed.subscribeWithModelContext(forward) : feed.subscribe(forward),
    };
    subscription.conversation = attachment;
    await this.sendPage(state, target, agentId, attachment);
    if (!current() || agentId !== MAIN_AGENT_ID) return;
    const session = getLiveSessionById(this.opts.core.accessor, state.sessionId);
    const main = session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main === undefined) return;
    const previous = missingConfiguredModelAlias(main);
    if (previous !== undefined) {
      this.sendConversation(target, state.sessionId, agentId, {
        type: 'notice',
        level: 'warning',
        title: previous,
        code: 'model.not_configured',
      });
    }
  }

  private onFeedCreated({ sessionId, agentId }: ConversationFeedCreated): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    for (const [target, agents] of state.targets) {
      if (agents.has(agentId)) void this.sync(state, target, agentId);
    }
  }

  private forwardConversation(
    state: SessionState,
    target: BroadcastTarget,
    agentId: string,
    attachment: ConversationAttachment,
    event: FeedEvent,
  ): void {
    if (state.targets.get(target)?.get(agentId)?.conversation !== attachment) return;
    if (attachment.pending !== undefined) attachment.pending.push(event);
    else this.sendConversation(target, state.sessionId, agentId, event);
  }

  private async sendPage(
    state: SessionState,
    target: BroadcastTarget,
    agentId: string,
    attachment: ConversationAttachment,
  ): Promise<void> {
    const pending: FeedEvent[] = [];
    attachment.pending = pending;
    const page = attachment.debugContext
      ? await attachment.feed.page(undefined, CONVERSATION_PAGE_TURNS, { debugContext: true })
      : await attachment.feed.page(undefined, CONVERSATION_PAGE_TURNS);
    if (state.targets.get(target)?.get(agentId)?.conversation !== attachment) return;
    attachment.pending = undefined;
    try {
      target.send({
        type: 'turns',
        session_id: state.sessionId,
        agent_id: agentId,
        event_created_at: new Date().toISOString(),
        ...page,
      });
    } catch {
    }
    if (attachment.debugContext) {
      const snapshot = attachment.feed.modelContextSnapshot();
      if (snapshot.system_prompt !== undefined || snapshot.tools !== undefined) {
        this.sendConversation(target, state.sessionId, agentId, { type: 'model_context.snapshot', ...snapshot });
      }
    }
    for (const event of pending) this.sendConversation(target, state.sessionId, agentId, event);
  }

  private sendConversation(
    target: BroadcastTarget,
    sessionId: string,
    agentId: string,
    event: FeedEvent,
  ): void {
    try {
      target.send({
        ...event,
        session_id: sessionId,
        agent_id: agentId,
        event_created_at: new Date().toISOString(),
      } as BroadcastFrame);
    } catch {
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.coreEventSubscription.dispose();
    this.deletionSubscription?.dispose();
    this.createSubscription?.dispose();
    this.lifecycleSubscription.dispose();
    this.feedSubscription.dispose();
    this.projectStoreSubscription?.dispose();
    for (const sub of this.threadSubscriptions.values()) sub.dispose();
    this.threadSubscriptions.clear();
    for (const sessionId of this.workTrackers.keys()) this.untrackWork(sessionId);
    for (const state of this.sessions.values()) disposeSessionState(state);
    this.sessions.clear();
    this.deletedSessionTargets.clear();
    await this.globalQueue;
  }

  private evictSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    this.sessions.delete(sessionId);
    disposeSessionState(state);
    state.targets.clear();
  }

  private detachSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached === true) return;
    state.detached = true;
    disposeSessionState(state);
    state.knownInteractions.clear();
    this.evictDetachedSession(sessionId);
  }

  private evictDetachedSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached !== true || state.targets.size > 0) return;
    this.evictSession(sessionId);
  }

  private reattachSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached !== true) return;
    if (getLiveSessionById(this.opts.core.accessor, sessionId) === undefined) return;
    state.detached = undefined;
    this.attachInteractions(sessionId, state);
    this.attachAgentFeeds(sessionId, state);
    for (const [target, agents] of state.targets) {
      this.sendAgentLists(state, target, [...agents.keys()]);
      for (const agentId of agents.keys()) void this.sync(state, target, agentId);
    }
  }

  private ensureState(sessionId: string): SessionState | undefined {
    if (this.closed) return undefined;
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) {
      if (existing.detached === true) this.reattachSession(sessionId);
      return existing.detached === true ? undefined : existing;
    }
    if (getLiveSessionById(this.opts.core.accessor, sessionId) === undefined) return undefined;
    const state: SessionState = {
      sessionId,
      targets: new Map(),
      lifecycleDisposables: [],
      knownInteractions: new Map(),
    };
    this.sessions.set(sessionId, state);
    this.attachInteractions(sessionId, state);
    this.attachAgentFeeds(sessionId, state);
    return state;
  }

  private attachAgentFeeds(sessionId: string, state: SessionState): void {
    const session = getLiveSessionById(this.opts.core.accessor, sessionId);
    if (session === undefined) return;
    const agents = session.accessor.get(IAgentLifecycleService);
    const tasks = new SessionTaskFeed(agents, (agentId, info) => {
      this.sendAgentFrame(state, agentId, toTaskMessage(state.sessionId, agentId, info));
    });
    const config = this.opts.core.accessor.get(IConfigService) as IConfigService | undefined;
    const agentStates = new SessionAgentFeed(
      sessionId,
      agents,
      (agentId, message) => {
        this.sendAgentFrame(state, agentId, message);
      },
      (listener) => {
        const subscription = config?.onDidSectionChange?.((event) => {
          if (AGENT_STATE_CONFIG_DOMAINS.has(event.domain)) listener();
        });
        return toDisposable(() => subscription?.dispose());
      },
      undefined,
      this.opts.logger,
      (agentId) => isAgentRegistered(session, agentId),
    );
    state.tasks = tasks;
    state.agents = agentStates;
    state.lifecycleDisposables.push(tasks, agentStates);
  }

  private sendAgentLists(
    state: SessionState,
    target: BroadcastTarget,
    agentIds: readonly string[],
  ): void {
    const tasks = state.tasks;
    if (tasks === undefined) return;
    for (const agentId of agentIds) {
      const frames: BroadcastFrame[] = [
        {
          type: 'task.list',
          session_id: state.sessionId,
          agent_id: agentId,
          tasks: tasks.running(agentId),
        },
        ...(state.agents?.snapshot(agentId) ?? []),
      ];
      for (const frame of frames) {
        try {
          target.send(frame);
        } catch {
        }
      }
    }
  }

  private sendAgentFrame(
    state: SessionState,
    agentId: string,
    frame: TaskEventMessage | AgentFeedMessage,
  ): void {
    const ended = frame.type === 'agent' && frame.status === 'ended';
    let checkEvict = false;
    for (const [target, agents] of state.targets) {
      const subscription = agents.get(agentId);
      if (subscription === undefined) continue;
      if (ended) {
        subscription.conversation?.feed.flushPending();
        releaseConversation(subscription);
        if (agentId !== MAIN_AGENT_ID) {
          agents.delete(agentId);
          if (agents.size === 0) {
            state.targets.delete(target);
            checkEvict = true;
          }
        }
      }
      try {
        target.send(frame);
      } catch {
      }
    }
    if (checkEvict) this.evictDetachedSession(state.sessionId);
  }

  private trackWork(sessionId: string, session: ISessionScopeHandle): void {
    if (this.closed) return;
    this.untrackWork(sessionId);
    let workView: ISessionActivityView;
    try {
      workView = session.accessor.get(ISessionActivityView);
      workView.state();
    } catch (error) {
      this.opts.logger?.warn({ sessionId, err: error }, 'session work tracking failed');
      return;
    }
    const tracker: WorkTracker = {
      subscription: workView.onDidChange(({ state: work, cause }) => {
        if (cause === 'turn_ended') {
          tracker.deferred = work;
          queueMicrotask(() => {
            if (this.workTrackers.get(sessionId) !== tracker) return;
            this.flushDeferredWork(sessionId, tracker);
          });
          return;
        }
        this.flushDeferredWork(sessionId, tracker);
        this.enqueueWorkChanged(sessionId, work);
      }),
    };
    this.workTrackers.set(sessionId, tracker);
    try {
      const subs: IDisposable[] = [];
      const threads = session.accessor.get(ISessionThreadsService);
      subs.push(
        threads.onDidChangeThreads((event) => {
          this.enqueueGlobal('session.threads.updated', () => ({
            type: 'session.threads.updated',
            session_id: event.sessionId,
            ...(event.threadId === undefined ? {} : { thread_id: event.threadId }),
          }));
        }),
      );
      if (threads.onDidChangePullRequests !== undefined) {
        subs.push(
          threads.onDidChangePullRequests((event) => {
            this.enqueueGlobal('session.threads.updated', () => ({
              type: 'session.threads.updated',
              session_id: event.sessionId,
            }));
          }),
        );
      }
      try {
        const messaging = session.accessor.get(ISessionMessagingService);
        subs.push(
          messaging.onDidChangePendingMessages(() => {
            this.enqueueGlobal('session.threads.updated', () => ({
              type: 'session.threads.updated',
              session_id: sessionId,
            }));
          }),
        );
      } catch {
      }
      this.threadSubscriptions.set(
        sessionId,
        toDisposable(() => {
          for (const sub of subs) sub.dispose();
        }),
      );
    } catch {
    }
  }

  private untrackWork(sessionId: string): void {
    const threadSub = this.threadSubscriptions.get(sessionId);
    if (threadSub !== undefined) {
      this.threadSubscriptions.delete(sessionId);
      threadSub.dispose();
    }
    const tracker = this.workTrackers.get(sessionId);
    if (tracker === undefined) return;
    this.workTrackers.delete(sessionId);
    tracker.subscription.dispose();
  }

  private flushDeferredWork(sessionId: string, tracker: WorkTracker): void {
    const deferred = tracker.deferred;
    if (deferred === undefined) return;
    tracker.deferred = undefined;
    this.enqueueWorkChanged(sessionId, deferred);
  }

  private async sessionEvent(
    change: 'created' | 'updated' | 'archived' | 'restored' | 'deleted',
    sessionId: string,
    candidate?: unknown,
    patch?: { title?: string; lastPrompt?: string; kimiProjectId?: string },
    factsOverride?: SessionFacts,
    eventTime?: number,
  ): Promise<Event | undefined> {
    const parsed = sessionSchema.safeParse(candidate);
    let session: Session | undefined = parsed.success ? parsed.data : undefined;
    let summaryEnvironmentId: string | undefined;
    if (session === undefined) {
      let summary = candidate as (SessionWireFields & { cwd?: string }) | undefined;
      if (summary === undefined) {
        const live = getLiveSessionById(this.opts.core.accessor, sessionId);
        if (live !== undefined) {
          try {
            const metadata = live.accessor.get(ISessionMetadata);
            const meta = await metadata.read();
            const ctx = live.accessor.get(ISessionContext);
            summary = {
              id: meta.id,
              projectId: ctx.workspaceId,
              cwd: metadata.effectiveCwd,
              environmentId: meta.environmentId,
              environmentCwd: meta.environmentCwd,
              title: meta.title,
              lastPrompt: meta.lastPrompt,
              createdAt: meta.createdAt,
              updatedAt: meta.updatedAt,
              archived: meta.archived,
              archivedAt: meta.archivedAt,
              custom: meta.custom,
              lastTurnReason: meta.lastTurnReason,
              clientKind: meta.clientKind,
              visibility: meta.visibility,
              kimiProjectId: meta.kimiProjectId,
            };
          } catch {
            summary = undefined;
          }
        }
      }
      summary ??= (await this.opts.core.accessor.get(ISessionIndex).get(sessionId)) as
        | (SessionWireFields & { cwd?: string })
        | undefined;
      if (summary === undefined) return undefined;
      summaryEnvironmentId = summary.environmentId;
      const cwd = summary.cwd ?? (await this.opts.core.accessor.get(IProjectService).get(summary.projectId))?.root;
      if (cwd === undefined) return undefined;
      await this.opts.worktrees?.refreshFacts([summary]);
      const workspaceRoot = await workspaceRootOf(this.opts.core, summary.projectId);
      session = toWireSession(
        { ...summary, workspaceRoot },
        cwd,
        factsOverride ?? (change === 'archived' ? CLOSED_SESSION_FACTS : resolveSessionFacts(this.opts.core, sessionId)),
      );
    }
    if (change === 'archived') {
      session = {
        ...session,
        archived: true,
        archived_at:
          session.archived_at ?? new Date(eventTime ?? Date.now()).toISOString(),
        activity: 'idle',
        pending_interaction: undefined,
      };
    } else if (change === 'restored') {
      const { archived_at: _archivedAt, ...rest } = session;
      session = { ...rest, archived: false };
    }
    if (patch?.title !== undefined) session = { ...session, title: patch.title };
    if (patch?.lastPrompt !== undefined) session = { ...session, last_prompt: patch.lastPrompt };
    const indexed = await this.opts.core.accessor
      .get(ISessionIndex)
      .get(sessionId)
      .catch(() => undefined);
    const projectChat =
      session.project_id !== undefined ||
      patch?.kimiProjectId !== undefined ||
      (indexed !== undefined && isProjectChat(indexed)) ||
      isProjectChat({ clientKind: session.client_kind, visibility: session.visibility });
    if (projectChat) {
      const environmentId = summaryEnvironmentId ?? indexed?.environmentId;
      this.projectSessionIds.add(sessionId);
      if (environmentId !== undefined && environmentId !== LOCAL_ENVIRONMENT_ID) {
        this.nonLocalProjectIds.add(sessionId);
      } else {
        this.nonLocalProjectIds.delete(sessionId);
      }
      session = { ...session, visibility: [...PROJECT_CHAT_CLIENTS] };
    } else if (change !== 'deleted' && session.host_id === undefined && indexed !== undefined) {
      const visibility = listedVisibility(indexed);
      if (visibility !== undefined) {
        session = {
          ...session,
          client_kind: session.client_kind ?? indexed.clientKind,
          visibility: [...visibility],
        };
      }
    }
    return { type: 'session', change, session };
  }

  private async currentConfig(): Promise<ConfigResponse> {
    const config = this.opts.core.accessor.get(IConfigService);
    await config.ready;
    return toConfigResponse(config.getAll(), this.opts.core.accessor.get(IConfigRegistry));
  }

  private enqueueWorkChanged(sessionId: string, work: SessionActivityState): void {
    const snapshotFacts: SessionFacts = { ...work, live: true };
    this.enqueueGlobal('session', () => this.sessionEvent('updated', sessionId, undefined, undefined, snapshotFacts));
  }

  private onCoreEvent(event: Event2<any>): void {
    const corePayload = (event as { readonly payload?: unknown }).payload;
    if (event.type === 'event.session.access_changed') {
      const payload = sessionAccessChangedPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, () => {
        const holder = toWireLockHolder(payload.holder);
        return {
          type: 'event.session.access_changed',
          session_id: payload.sessionId,
          writable: payload.writable,
          ...(payload.reason === undefined ? {} : { reason: payload.reason }),
          ...(holder === undefined ? {} : { holder }),
        };
      });
      return;
    }
    if (event.type === 'event.session.created') {
      const payload = sessionCreatedPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, () => this.sessionEvent('created', payload.sessionId, payload.session));
      return;
    }
    if (event.type === 'event.session.archived' || event.type === 'event.session.restored') {
      const payload = sessionLifecyclePayload(corePayload);
      if (payload === undefined) return;
      const change = event.type === 'event.session.archived' ? 'archived' : 'restored';
      const eventTime = typeof (event as { readonly time?: unknown }).time === 'number'
        ? ((event as { readonly time: number }).time)
        : undefined;
      this.enqueueGlobal(event.type, () =>
        this.sessionEvent(change, payload.sessionId, payload.session, undefined, undefined, eventTime),
      );
      return;
    }
    if (event.type === 'event.session.deleted') {
      const payload = sessionLifecyclePayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, async () => {
        const deleted = await this.sessionEvent('deleted', payload.sessionId, payload.session);
        if (deleted === undefined) this.deletedSessionTargets.delete(payload.sessionId);
        return deleted;
      });
      return;
    }
    if (event.type === 'event.workspace.created' || event.type === 'event.workspace.updated') {
      const workspace = workspaceLifecyclePayload(corePayload);
      if (workspace === undefined) return;
      const change = event.type === 'event.workspace.created' ? 'created' : 'updated';
      this.enqueueGlobal(event.type, async () => ({
        type: 'workspace',
        change,
        workspace: await toWireWorkspace(this.opts.core, workspace),
      }));
      return;
    }
    if (event.type === 'event.workspace.deleted') {
      const payload = workspaceDeletedPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, async () => ({
        type: 'workspace',
        change: 'deleted',
        workspace: await toWireWorkspace(this.opts.core, payload.workspace ?? {
          id: payload.workspaceId,
          root: payload.root,
          name: payload.root,
          kind: 'implicit',
          additionalDirs: [],
          createdAt: 0,
          lastOpenedAt: 0,
        }),
      }));
      return;
    }
    if (event.type === 'session.meta.updated') {
      const payload = sessionMetaUpdatedPayload(corePayload);
      if (payload === undefined) return;
      const sessionId = sessionMetaUpdatedSessionId(corePayload);
      if (sessionId === undefined) return;
      this.enqueueGlobal(event.type, () => this.sessionEvent('updated', sessionId, undefined, {
        title: payload.title ?? (typeof payload.patch?.['title'] === 'string' ? payload.patch['title'] : undefined),
        lastPrompt: typeof payload.patch?.['lastPrompt'] === 'string' ? payload.patch['lastPrompt'] : undefined,
        kimiProjectId: typeof payload.patch?.['kimiProjectId'] === 'string' ? payload.patch['kimiProjectId'] : undefined,
      }));
      return;
    }
    if (event.type === 'event.plugin.changed') {
      this.enqueueGlobal(event.type, () => ({ type: 'invalidated', kind: 'plugins' }));
      return;
    }
    if (event.type === 'event.capability.changed') {
      const payload = capabilityChangedPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, () => ({
        type: 'event.capability.changed',
        ...payload,
      }));
      return;
    }
    if (event.type === 'event.config.warning') {
      const payload = configWarningPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, async () => ({
        type: 'config',
        config: await this.currentConfig(),
        warnings: payload.warnings,
      }));
      return;
    }
    if (event.type === 'event.config.changed') {
      const payload = configChangedPayload(corePayload);
      if (payload === undefined) return;
      this.enqueueGlobal(event.type, () => ({
        type: 'config',
        config: payload.config,
      }));
      return;
    }
    if (event.type === 'event.model_catalog.changed') {
      const payload = modelCatalogChangedPayload(corePayload);
      if (payload === undefined) return;
      for (const state of this.sessions.values()) state.agents?.refresh();
      this.enqueueGlobal(event.type, () => ({ type: 'invalidated', kind: 'models' }));
      return;
    }
  }

  private replayConfigWarnings(target: BroadcastTarget): void {
    this.enqueueGlobal(
      'event.config.warning',
      async () => {
        const config = this.opts.core.accessor.get(IConfigService);
        await config.ready;
        const warnings = toConfigWarningItems(config.diagnostics());
        if (warnings.length === 0) return undefined;
        return { type: 'config', config: await this.currentConfig(), warnings };
      },
      target,
    );
  }

  private enqueueGlobal(
    eventType: string,
    build: () => Event | undefined | Promise<Event | undefined>,
    onlyTarget?: BroadcastTarget,
  ): void {
    if (this.closed) return;
    this.globalQueue = this.globalQueue
      .then(async () => {
        const event = await build();
        if (event === undefined) return;
        this.sendGlobal(event, onlyTarget);
      })
      .catch((error: unknown) => this.logDispatchError(eventType, error));
  }

  private sendGlobal(event: Event, onlyTarget?: BroadcastTarget): void {
    const bootstrapKind = this.opts.core.accessor.get(IBootstrapService).clientKind;
    const clientKind = visibilityClientKind(bootstrapKind);
    const deletedTargets =
      event.type === 'session' && event.change === 'deleted'
        ? this.deletedSessionTargets.get(event.session.id)
        : undefined;
    if (event.type === 'session' && event.change === 'deleted') {
      this.deletedSessionTargets.delete(event.session.id);
    }
    const hiddenSession = event.type === 'session' && !isVisibleToClient(event.session.visibility, clientKind);
    const hiddenWorkspace = event.type === 'workspace' && !isVisibleToClient(event.workspace.visibility, clientKind);
    const projectSession =
      event.type === 'session' &&
      (this.projectSessionIds.has(event.session.id) ||
        event.session.project_id !== undefined ||
        isProjectChat({ clientKind: event.session.client_kind, visibility: event.session.visibility }));
    const { agentId: _agentId, sessionId: _sessionId, time, ...fields } = this.withCurrentPendingInteraction(event);
    const envelope = {
      ...fields,
      event_created_at: time !== undefined ? new Date(time).toISOString() : new Date().toISOString(),
    } as EventEnvelope;
    for (const target of this.globalTargets) {
      if (onlyTarget !== undefined && target !== onlyTarget) continue;
      if (projectSession && event.type === 'session') {
        const targetKind = target.clientKind ?? bootstrapKind;
        if (this.nonLocalProjectIds.has(event.session.id)) continue;
        if (target.viaHostBridge === true || event.session.host_id !== undefined) continue;
        if (targetKind !== 'desktop' && targetKind !== 'desktop/rc') continue;
      } else if (target.viaHostBridge !== true) {
        if (hiddenWorkspace) continue;
        if (hiddenSession && deletedTargets?.has(target) !== true) continue;
      }
      try {
        target.send(envelope, 'immediate');
      } catch {
      }
    }
  }

  private withCurrentPendingInteraction(event: Event): Event {
    if (event.type !== 'session' || event.change !== 'updated') return event;
    try {
      const { pendingInteraction } = resolveSessionFacts(this.opts.core, event.session.id);
      return { ...event, session: { ...event.session, pending_interaction: pendingInteraction } };
    } catch {
      return event;
    }
  }

  sendPendingInteractions(sessionId: string, target: BroadcastTarget): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached === true) return;
    for (const interaction of pendingInteractionsOf(sessionId)) {
      const message = this.interactionMessage(interaction, sessionId);
      if (message !== undefined) target.send(message, 'immediate');
    }
  }

  private attachInteractions(sessionId: string, state: SessionState): void {
    for (const i of pendingInteractionsOf(sessionId)) {
      state.knownInteractions.set(i.id, i);
    }
    state.lifecycleDisposables.push(
      toDisposable(
        interactions.onDidChangePending(() => {
          for (const i of pendingInteractionsOf(sessionId)) {
            if (state.knownInteractions.has(i.id)) continue;
            state.knownInteractions.set(i.id, i);
            this.sendInteraction(state, this.interactionMessage(i, sessionId));
          }
        }),
      ),
      toDisposable(
        interactions.onDidResolve(({ id, response }) => {
          const known = state.knownInteractions.get(id);
          if (known === undefined) return;
          state.knownInteractions.delete(id);
          this.sendInteraction(state, this.interactionMessage(known, sessionId, { response }));
        }),
      ),
    );
  }

  private interactionMessage(
    interaction: Interaction,
    sessionId: string,
    resolution?: { readonly response: unknown },
  ): InteractionEventMessage | undefined {
    return interactionMessage(interaction, sessionId, interactionThreadId(interaction, getLiveSessionById(this.opts.core.accessor, sessionId)), resolution);
  }

  private sendInteraction(state: SessionState, message: InteractionEventMessage | undefined): void {
    if (message === undefined) return;
    for (const target of state.targets.keys()) {
      try {
        target.send(message);
      } catch {
      }
    }
  }

  private logDispatchError(eventType: string, error: unknown): void {
    const logger = this.opts.logger;
    if (logger === undefined) return;
    if (logger.error !== undefined) {
      logger.error({ eventType, err: error }, 'session event dispatch failed');
    } else {
      logger.warn({ eventType, err: error }, 'session event dispatch failed');
    }
  }
}

function pendingInteractionsOf(sessionId: string): readonly Interaction[] {
  return interactions.findAll({
    resolved: false,
    tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
  });
}

function interactionMessage(
  interaction: Interaction,
  sessionId: string,
  threadId: string | undefined,
  resolution?: { readonly response: unknown },
): InteractionEventMessage | undefined {
  const kind = interaction.kind;
  if (kind !== 'approval' && kind !== 'question') return undefined;
  const now = new Date().toISOString();
  const outcome =
    resolution === undefined ? undefined : interactionOutcome(kind, resolution.response);
  const common = {
    type: 'interaction' as const,
    session_id: sessionId,
    agent_id: interactionAgentId(interaction),
    thread_id: threadId,
    event_created_at: now,
    interaction_id: interaction.id,
    status: outcome === undefined ? ('pending' as const) : ('ended' as const),
    outcome,
    ended_at: outcome === undefined ? undefined : now,
    tool_call_id: interactionToolCallId(interaction),
  };
  if (kind === 'approval') {
    const request = interaction.payload as ApprovalRequest;
    return {
      ...common,
      kind,
      request: {
        tool_name: request.toolName,
        action: request.action,
        tool_input_display: request.display,
        approval_detail: request.approvalDetail,
        expires_at: approvalExpiresAt(interaction),
      },
      response:
        outcome === undefined ? undefined : approvalResponseOf(outcome, resolution?.response),
    };
  }
  return {
    ...common,
    kind,
    request: { questions: toWireQuestion(interaction, sessionId).questions },
    response: outcome === 'answered' ? questionResponseOf(resolution?.response) : undefined,
  };
}

function interactionToolCallId(interaction: Interaction): string | undefined {
  const tag = interaction.tags[INTERACTION_TAG_TOOL_CALL_ID];
  if (typeof tag === 'string') return tag;
  const fromPayload = (interaction.payload as { toolCallId?: unknown } | null | undefined)
    ?.toolCallId;
  return typeof fromPayload === 'string' ? fromPayload : undefined;
}

function approvalResponseOf(
  outcome: InteractionOutcome,
  response: unknown,
): Extract<InteractionEventMessage, { kind: 'approval' }>['response'] {
  const r = (response ?? {}) as Partial<ApprovalResponse>;
  return {
    decision: outcome === 'approved' || outcome === 'rejected' ? outcome : 'cancelled',
    scope: r.scope,
    feedback: r.feedback,
    selected_label: r.selectedLabel,
  };
}

function questionResponseOf(
  response: unknown,
): Extract<InteractionEventMessage, { kind: 'question' }>['response'] {
  const result = response as Exclude<QuestionResult, null>;
  if (isQuestionResponse(result)) return { answers: { ...result.answers }, method: result.method };
  return { answers: { ...result } };
}

function isQuestionResponse(result: Exclude<QuestionResult, null>): result is QuestionResponse {
  return typeof result.answers === 'object';
}

function sessionMetaUpdatedPayload(
  payload: unknown,
): Pick<SessionMetaUpdatedEvent, 'title' | 'patch'> | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as Partial<SessionMetaUpdatedEvent>;
  const title = typeof candidate.title === 'string' ? candidate.title : undefined;
  const patch =
    typeof candidate.patch === 'object' &&
      candidate.patch !== null &&
      !Array.isArray(candidate.patch)
      ? candidate.patch
      : undefined;
  if (title === undefined && patch === undefined) return undefined;
  return { title, patch };
}

function sessionMetaUpdatedSessionId(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const sessionId = (payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined;
}

function sessionCreatedPayload(
  payload: unknown,
): { sessionId: string; session: SessionCreatedEvent['session'] } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as { sessionId?: unknown; session?: unknown };
  const sessionId =
    typeof candidate.sessionId === 'string' && candidate.sessionId.length > 0
      ? candidate.sessionId
      : undefined;
  const session =
    typeof candidate.session === 'object' &&
      candidate.session !== null &&
      !Array.isArray(candidate.session)
      ? (candidate.session as SessionCreatedEvent['session'])
      : undefined;
  if (sessionId === undefined || session === undefined) return undefined;
  return { sessionId, session };
}

function sessionLifecyclePayload(
  payload: unknown,
): { sessionId: string; workspaceId: string; session?: unknown } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as { sessionId?: unknown; workspaceId?: unknown; session?: unknown };
  if (typeof candidate.sessionId !== 'string' || candidate.sessionId.length === 0) {
    return undefined;
  }
  if (typeof candidate.workspaceId !== 'string' || candidate.workspaceId.length === 0) {
    return undefined;
  }
  return { sessionId: candidate.sessionId, workspaceId: candidate.workspaceId, session: candidate.session };
}

function workspaceLifecyclePayload(payload: unknown): Project | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = (payload as { workspace?: unknown }).workspace;
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    return undefined;
  }
  const ws = candidate as Partial<Project>;
  if (typeof ws.id !== 'string' || ws.id.length === 0) return undefined;
  if (typeof ws.root !== 'string' || ws.root.length === 0) return undefined;
  if (typeof ws.name !== 'string') return undefined;
  if (typeof ws.createdAt !== 'number' || typeof ws.lastOpenedAt !== 'number') return undefined;
  const additionalDirs = Array.isArray(ws.additionalDirs)
    ? ws.additionalDirs.filter((dir): dir is string => typeof dir === 'string')
    : [];
  return {
    id: ws.id,
    root: ws.root,
    name: ws.name,
    kind: ws.kind === 'managed' ? 'managed' : 'implicit',
    additionalDirs,
    createdAt: ws.createdAt,
    lastOpenedAt: ws.lastOpenedAt,
    clientKind: parseClientKind(ws.clientKind),
    visibility: parseVisibility(ws.visibility),
  };
}

function workspaceDeletedPayload(
  payload: unknown,
): { workspaceId: string; root: string; workspace?: Project } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as { workspaceId?: unknown; root?: unknown; workspace?: unknown };
  if (typeof candidate.workspaceId !== 'string' || candidate.workspaceId.length === 0) {
    return undefined;
  }
  if (typeof candidate.root !== 'string' || candidate.root.length === 0) return undefined;
  return {
    workspaceId: candidate.workspaceId,
    root: candidate.root,
    workspace: candidate.workspace as Project | undefined,
  };
}

interface CapabilityChangedPayload {
  capability_id: string;
  install: {
    running: boolean;
    step?: string;
    percent?: number;
    error?: string;
    note?: string;
    confirmation_required?: 'stop-processes';
  };
}

function capabilityChangedPayload(payload: unknown): CapabilityChangedPayload | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const id = (payload as { capability_id?: unknown }).capability_id;
  if (typeof id !== 'string' || id.length === 0) return undefined;
  const install = (payload as { install?: unknown }).install;
  if (typeof install !== 'object' || install === null) return undefined;
  const running = (install as { running?: unknown }).running;
  if (typeof running !== 'boolean') return undefined;
  const out: CapabilityChangedPayload['install'] = { running };
  if (
    (install as { confirmationRequired?: unknown }).confirmationRequired === 'stop-processes' ||
    (install as { confirmation_required?: unknown }).confirmation_required === 'stop-processes'
  ) {
    out.confirmation_required = 'stop-processes';
  }
  for (const key of ['step', 'error', 'note'] as const) {
    const value = (install as Record<string, unknown>)[key];
    if (typeof value === 'string') out[key] = value;
  }
  const percent = (install as { percent?: unknown }).percent;
  if (typeof percent === 'number') out.percent = percent;
  return { capability_id: id, install: out };
}

export function toConfigWarningItems(diagnostics: readonly ConfigDiagnostic[]): ConfigWarningItem[] {
  return diagnostics.map((diagnostic) =>
    diagnostic.domain === undefined
      ? { message: diagnostic.message }
      : { domain: diagnostic.domain, message: diagnostic.message },
  );
}

function configWarningPayload(payload: unknown): { warnings: ConfigWarningItem[] } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const warnings = (payload as { warnings?: unknown }).warnings;
  if (!Array.isArray(warnings)) return undefined;
  const items: ConfigWarningItem[] = [];
  for (const warning of warnings) {
    if (typeof warning !== 'object' || warning === null) return undefined;
    const message = (warning as { message?: unknown }).message;
    if (typeof message !== 'string' || message.length === 0) return undefined;
    const domain = (warning as { domain?: unknown }).domain;
    if (domain !== undefined && typeof domain !== 'string') return undefined;
    items.push(typeof domain === 'string' ? { domain, message } : { message });
  }
  return { warnings: items };
}

const configChangedPayloadSchema = configChangedEventSchema.omit({ type: true });
const modelCatalogChangedPayloadSchema = modelCatalogChangedEventSchema.omit({ type: true });

function configChangedPayload(
  payload: unknown,
): { changedFields: string[]; config: ConfigResponse } | undefined {
  const parsed = configChangedPayloadSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  return { changedFields: parsed.data.changedFields, config: parsed.data.config };
}

function modelCatalogChangedPayload(
  payload: unknown,
):
  | {
      changed: ModelCatalogRefreshChange[];
      unchanged: string[];
      failed: ModelCatalogRefreshFailure[];
      retired_default?: ModelCatalogRetiredDefault;
    }
  | undefined {
  const parsed = modelCatalogChangedPayloadSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  return parsed.data;
}

function sessionAccessChangedPayload(value: unknown): SessionAccessChangedPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Partial<SessionAccessChangedPayload>;
  if (typeof raw.sessionId !== 'string' || typeof raw.writable !== 'boolean') return undefined;
  return raw as SessionAccessChangedPayload;
}
