import { IConfigService, isInstantiationServiceDisposedError } from '@moonshot-ai/agent-core-v2';
import type {
  ApprovalRequest,
  ApprovalResponse,
  ConfigDiagnostic,
  Event2,
  IAgentScopeHandle,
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
  IAgentLifecycleService,
  IAgentLoopService,
  IEventBus,
  IEventService,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  ISessionActivityView,
  ISessionManager,
  followSessionLifecycles,
  getLiveSessionById,
  resumeSessionById,
  interactions,
  toDisposable,
} from '@moonshot-ai/agent-core-v2';
import {
  detachGrades,
  filterOpsForGrade,
  gradeFor,
  needsResetOnTransition,
  redactSnapshotForGrade,
  type AgentTranscript,
  type TranscriptGrade,
  type TranscriptGradeSpec,
  type TranscriptOperation,
  type TranscriptOpsEvent,
  type TranscriptResetEvent,
  type TranscriptStore,
} from '@moonshot-ai/transcript';

import type { ConversationMessage } from '../../../protocol/conversation';
import {
  configChangedEventSchema,
  modelCatalogChangedEventSchema,
} from '../../../protocol/events-zod';
import type { InteractionEventMessage, InteractionOutcome } from '../../../protocol/interaction';
import {
  approvalExpiresAt,
  interactionAgentId,
  interactionOutcome,
} from '../../../protocol/interaction-wire';
import { toWireQuestion } from '../../../protocol/question-wire';
import type { AgentFeedMessage } from '../../../protocol/ws-agent';
import type { TaskEventMessage, TaskListMessage } from '../../../protocol/ws-task';
import { toWireWorkspace } from '../../../routes/workspaces';
import {
  type ConversationEvent,
} from '../../../services/conversation/conversationFeed';
import {
  ConversationService,
  type ConversationFeedCreated,
} from '../../../services/conversation/conversationService';
import {
  isSessionOccupiedError2,
  type ConversationFeedLike,
  type ExternalLockFacts,
} from '../../../services/conversation/externalSessionWatcher';
import { projectPromptContentParts } from '../../../services/messages/messageProjection';
import type { TranscriptService } from '../../../services/transcript/transcriptService';
import { mapError } from '../../errors';
import { ensureMainAgent } from '../../mainAgent';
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
} from './events';
import { isVolatileEventType } from './events';
import { SessionAgentFeed } from './sessionAgentFeed';
import { SessionTaskFeed } from './sessionTaskFeed';
import { toTaskMessage } from './taskState';

export interface BroadcastLogger {
  warn(obj: unknown, msg: string): void;
  error?(obj: unknown, msg: string): void;
}

export interface EventEnvelope {
  readonly type: string;
  readonly volatile?: boolean;
  readonly session_id?: string;
  readonly timestamp: string;
  readonly payload: unknown;
}

export type BroadcastDelivery = 'subscription' | 'immediate';

export type BroadcastFrame =
  | EventEnvelope
  | InteractionEventMessage
  | TaskEventMessage
  | TaskListMessage
  | AgentFeedMessage
  | ConversationMessage;

export interface BroadcastTarget {
  send(frame: BroadcastFrame, delivery?: BroadcastDelivery): void;
}

export type AgentFilter = ReadonlySet<string> | undefined;

export interface TargetSubscription {
  readonly agentFilter?: AgentFilter;
  readonly transcriptGrades?: TranscriptGradeSpec;
}

interface TranscriptStream {
  readonly store: TranscriptStore;
  readonly knownAgents: Set<string>;
}

interface SessionState {
  readonly sessionId: string;
  deferredWork?: SessionActivityState;
  detached?: true;
  external?: true;
  promotion?: Promise<void>;
  reattaching?: Promise<void>;
  readonly targets: Map<BroadcastTarget, TargetSubscription>;
  queue: Promise<unknown>;
  readonly agentDisposables: Map<string, IDisposable>;
  readonly lifecycleDisposables: IDisposable[];
  readonly knownInteractions: Map<string, Interaction>;
  tasks?: SessionTaskFeed;
  agents?: SessionAgentFeed;
  readonly listedAgents: Map<BroadcastTarget, Set<string>>;
  transcriptStream?: TranscriptStream;
  readonly transcriptSeeded: Set<BroadcastTarget>;
  readonly conversations: Map<BroadcastTarget, Map<string, AgentSubscription>>;
}

interface AgentSubscription {
  generation: number;
  conversation?: ConversationAttachment;
}

interface ConversationAttachment {
  readonly feed: ConversationFeedLike;
  readonly listener: IDisposable;
  pending?: ConversationEvent[];
}

const GLOBAL_SESSION_ID = '__global__';
const CONVERSATION_PAGE_TURNS = 10;
const AGENT_STATE_CONFIG_DOMAINS = new Set(['tools', 'experimental', 'models', 'providers']);

function releaseConversation(subscription: AgentSubscription): void {
  subscription.generation += 1;
  subscription.conversation?.listener.dispose();
  subscription.conversation = undefined;
}
const TRANSCRIPT_RESET_TAIL_TURNS = 0;

async function disposeSessionState(state: SessionState): Promise<void> {
  for (const agents of state.conversations.values()) {
    for (const subscription of agents.values()) releaseConversation(subscription);
  }
  for (const d of state.lifecycleDisposables) d.dispose();
  for (const d of state.agentDisposables.values()) d.dispose();
}

export class SessionEventBroadcaster {
  private readonly sessions = new Map<string, SessionState>();
  private readonly globalTargets = new Set<BroadcastTarget>();
  private readonly pendingStates = new Map<string, Promise<SessionState | undefined>>();
  private readonly evictions = new Map<string, Promise<void>>();
  private readonly coreEventSubscription: IDisposable;
  private readonly deletionSubscription: IDisposable | undefined;
  private readonly createSubscription: IDisposable | undefined;
  private readonly lifecycleSubscription: IDisposable;
  private closed = false;

  private readonly feedSubscription: IDisposable;

  constructor(
    private readonly opts: {
      readonly core: Scope;
      readonly logger?: BroadcastLogger;
      readonly transcriptService?: TranscriptService;
      readonly conversations: ConversationService;
    },
  ) {
    const sessionManager = opts.core.accessor.get(ISessionManager);
    this.deletionSubscription = sessionManager.onWillDeleteSession?.((event) => {
      event.waitUntil(this.purgeSession(event.sessionId));
    });
    this.feedSubscription = opts.conversations.onDidCreateFeed((created) => {
      this.onFeedCreated(created);
    });
    this.lifecycleSubscription = followSessionLifecycles(opts.core.accessor, (service) => {
      const closeSubscription = service.onDidCloseSession((event) => {
        this.detachSession(event.sessionId);
      });
      const archiveSubscription = service.onDidArchiveSession((event) => {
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
      void this.reattachSession(event.sessionId).catch((error: unknown) =>
        this.opts.logger?.warn(
          { sessionId: event.sessionId, err: error },
          'session event reattach failed',
        ),
      );
    });
    this.coreEventSubscription = opts.core.accessor
      .get(IEventService)
      .subscribe((event) => this.onCoreEvent(event));
  }

  publishUiPreferencesChanged(event: Omit<UiPreferencesGlobalEvent, 'type'>): void {
    void this.dispatchGlobal({
      type: 'ui_preferences',
      ...event,
      agentId: 'main',
      sessionId: GLOBAL_SESSION_ID,
    } as Event).catch((error: unknown) => {
      this.logDispatchError(GLOBAL_SESSION_ID, 'ui_preferences', error);
    });
  }

  addGlobalTarget(target: BroadcastTarget): void {
    this.globalTargets.add(target);
    this.replayConfigWarnings(target);
  }

  removeGlobalTarget(target: BroadcastTarget): void {
    this.globalTargets.delete(target);
  }

  publishHostChanged(hosts: HostChangedEvent['hosts']): void {
    void this.dispatchGlobal({
      type: 'event.host.changed',
      hosts,
      agentId: 'main',
      sessionId: GLOBAL_SESSION_ID,
    } as Event).catch((error: unknown) => {
      this.logDispatchError(GLOBAL_SESSION_ID, 'event.host.changed', error);

    });
  }

  async subscribe(
    sessionId: string,
    target: BroadcastTarget,
    filter?: AgentFilter,
    transcriptGrades?: TranscriptGradeSpec,
    opts?: { transcriptSince?: Record<string, number> },
  ): Promise<boolean> {
    const alreadyLive = getLiveSessionById(this.opts.core.accessor, sessionId);
    const externallyOwned =
      alreadyLive === undefined &&
      (await this.opts.conversations.external.hasExternalSession(sessionId));
    let session: ISessionScopeHandle | undefined = alreadyLive;
    if (!externallyOwned && session === undefined) {
      try {
        session = await resumeSessionById(this.opts.core.accessor, sessionId);
      } catch (error) {
        if (
          !isSessionOccupiedError2(error) ||
          !(await this.opts.conversations.external.hasExternalSession(sessionId))
        ) {
          this.opts.logger?.warn(
            { sessionId, err: error instanceof Error ? error.message : String(error) },
            'session subscribe resume failed',
          );
          throw error;
        }
      }
    }
    if (session !== undefined) {
      try {
        await ensureMainAgent(session);
      } catch (error) {
        this.opts.logger?.warn(
          { sessionId, err: error instanceof Error ? error.message : String(error) },
          'session subscribe main agent failed',
        );
      }
    }
    const state = await this.ensureState(sessionId);
    if (state === undefined || this.sessions.get(sessionId) !== state) return false;
    const prev = state.targets.get(target);
    state.targets.set(target, { agentFilter: filter, transcriptGrades });
    this.sendAgentLists(state, target, transcriptGrades);
    if (transcriptGrades !== undefined) {
      const gated = this.willSendTranscriptReset(state, transcriptGrades, prev);
      if (gated) state.transcriptSeeded.delete(target);
      await this.subscribeTranscript(
        state,
        target,
        transcriptGrades,
        prev?.transcriptGrades,
        opts?.transcriptSince,
      );
      if (state.targets.has(target)) state.transcriptSeeded.add(target);
    }
    return true;
  }

  private willSendTranscriptReset(
    state: SessionState,
    spec: TranscriptGradeSpec,
    prev: TargetSubscription | undefined,
  ): boolean {
    const service = this.opts.transcriptService;
    if (service === undefined) return false;
    const store = service.forSessionLive(state.sessionId);
    if (store === undefined) return false;
    for (const descriptor of store.agents()) {
      const grade = gradeFor(spec, descriptor.agentId);
      if (grade === 'off') continue;
      if (needsResetOnTransition(gradeFor(prev?.transcriptGrades, descriptor.agentId), grade)) {
        return true;
      }
    }
    return false;
  }

  async abortSession(sessionId: string): Promise<boolean> {
    let session: ISessionScopeHandle | undefined;
    try {
      session = await resumeSessionById(this.opts.core.accessor, sessionId);
    } catch (error) {
      this.opts.logger?.warn(
        { sessionId, err: error instanceof Error ? error.message : String(error) },
        'session abort resume failed',
      );
      return false;
    }
    if (session === undefined) return false;
    try {
      const agent = await ensureMainAgent(session);
      agent.accessor.get(IAgentLoopService).cancel();
      return true;
    } catch (error) {
      this.opts.logger?.warn(
        { sessionId, err: error instanceof Error ? error.message : String(error) },
        'session abort failed',
      );
      return false;
    }
  }

  async flushTranscriptSeed(_sessionId: string, _target: BroadcastTarget): Promise<void> {}

  unsubscribe(sessionId: string, target: BroadcastTarget): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    state.targets.delete(target);
    state.transcriptSeeded.delete(target);
    state.listedAgents.delete(target);
    this.evictDetachedSession(sessionId);
  }

  async subscribeAgents(
    sessionId: string,
    target: BroadcastTarget,
    agentIds: readonly string[],
  ): Promise<boolean> {
    let state = this.sessions.get(sessionId);
    if (state === undefined) {
      try {
        await this.reattachSession(sessionId);
      } catch (error) {
        this.opts.logger?.warn(
          { sessionId, err: error instanceof Error ? error.message : String(error) },
          'session subscribe conversation reattach failed',
        );
        throw error;
      }
      state = this.sessions.get(sessionId);
      if (state === undefined) return false;
    }
    let agents = state.conversations.get(target);
    if (agents === undefined) {
      agents = new Map();
      state.conversations.set(target, agents);
    }
    const added: string[] = [];
    for (const agentId of agentIds) {
      if (agents.has(agentId)) continue;
      agents.set(agentId, { generation: 0 });
      added.push(agentId);
    }
    this.sendAgentLists(
      state,
      target,
      Object.fromEntries(agentIds.map((agentId) => [agentId, 'turn' as const])),
    );
    for (const agentId of new Set(agentIds)) void this.sync(state, target, agentId);
    return true;
  }

  unsubscribeAgents(
    sessionId: string,
    target: BroadcastTarget,
    agentIds?: readonly string[],
  ): void {
    const state = this.sessions.get(sessionId);
    const agents = state?.conversations.get(target);
    if (state === undefined || agents === undefined) return;
    for (const agentId of agentIds ?? [...agents.keys()]) {
      const subscription = agents.get(agentId);
      if (subscription === undefined) continue;
      releaseConversation(subscription);
      agents.delete(agentId);
    }
    if (agents.size > 0) return;
    state.conversations.delete(target);
    this.evictDetachedSession(sessionId);
  }

  conversationsOf(target: BroadcastTarget): string[] {
    return [...this.sessions.values()]
      .filter((state) => state.conversations.has(target))
      .map((state) => state.sessionId)
      .toSorted();
  }

  private async sync(state: SessionState, target: BroadcastTarget, agentId: string): Promise<void> {
    const subscription = state.conversations.get(target)?.get(agentId);
    if (subscription === undefined) return;
    const generation = ++subscription.generation;
    const current = (): boolean =>
      state.conversations.get(target)?.get(agentId) === subscription &&
      subscription.generation === generation;
    let feed: ConversationFeedLike;
    try {
      feed = await this.opts.conversations.feed(state.sessionId, agentId);
    } catch (error) {
      if (!current()) return;
      this.opts.logger?.warn(
        {
          sessionId: state.sessionId,
          agentId,
          err: error instanceof Error ? error.message : String(error),
        },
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
      } catch {}
      return;
    }
    if (!current() || subscription.conversation?.feed === feed) return;
    subscription.conversation?.listener.dispose();
    const attachment: ConversationAttachment = {
      feed,
      listener: feed.subscribe((event) => {
        this.forwardConversation(state, target, agentId, attachment, event);
      }),
    };
    subscription.conversation = attachment;
    void this.sendPage(state, target, agentId, attachment).catch((error: unknown) => {
      if (state.conversations.get(target)?.get(agentId)?.conversation !== attachment) return;
      releaseConversation(subscription);
      this.opts.logger?.warn(
        { sessionId: state.sessionId, agentId, err: error },
        'conversation initial page failed',
      );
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
      } catch (sendError) {
        this.opts.logger?.warn(
          { sessionId: state.sessionId, agentId, err: sendError },
          'conversation failure delivery failed',
        );
      }
    });
  }

  private onFeedCreated({ sessionId, agentId }: ConversationFeedCreated): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    for (const [target, agents] of state.conversations) {
      if (agents.has(agentId)) void this.sync(state, target, agentId);
    }
  }

  private forwardConversation(
    state: SessionState,
    target: BroadcastTarget,
    agentId: string,
    attachment: ConversationAttachment,
    event: ConversationEvent,
  ): void {
    if (state.conversations.get(target)?.get(agentId)?.conversation !== attachment) return;
    if (attachment.pending !== undefined) attachment.pending.push(event);
    else this.sendConversation(target, state.sessionId, agentId, event);
  }

  private async sendPage(
    state: SessionState,
    target: BroadcastTarget,
    agentId: string,
    attachment: ConversationAttachment,
  ): Promise<void> {
    const pending: ConversationEvent[] = [];
    attachment.pending = pending;
    const page = await attachment.feed.page(undefined, CONVERSATION_PAGE_TURNS);
    if (state.conversations.get(target)?.get(agentId)?.conversation !== attachment) return;
    attachment.pending = undefined;
    try {
      target.send({
        type: 'turns',
        session_id: state.sessionId,
        agent_id: agentId,
        event_created_at: new Date().toISOString(),
        ...page,
      });
    } catch {}
    for (const event of pending) this.sendConversation(target, state.sessionId, agentId, event);
  }

  private sendConversation(
    target: BroadcastTarget,
    sessionId: string,
    agentId: string,
    event: ConversationEvent,
  ): void {
    try {
      target.send({
        ...event,
        session_id: sessionId,
        agent_id: agentId,
        event_created_at: new Date().toISOString(),
      } as ConversationMessage);
    } catch {}
  }

  unsubscribeTranscript(
    sessionId: string,
    target: BroadcastTarget,
    agentIds?: readonly string[],
  ): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    const sub = state.targets.get(target);
    if (sub === undefined) return;
    const next = agentIds === undefined ? undefined : detachGrades(sub.transcriptGrades, agentIds);
    if (next === undefined) {
      state.targets.set(target, { agentFilter: sub.agentFilter, transcriptGrades: undefined });
      state.transcriptSeeded.delete(target);
    } else {
      state.targets.set(target, { agentFilter: sub.agentFilter, transcriptGrades: next });
      this.sendAgentLists(state, target, next);
    }
  }

  private async subscribeTranscript(
    state: SessionState,
    target: BroadcastTarget,
    spec: TranscriptGradeSpec,
    prev: TranscriptGradeSpec | undefined,
    transcriptSince?: Record<string, number>,
  ): Promise<void> {
    const service = this.opts.transcriptService;
    if (service === undefined) return;
    const store = service.forSessionLive(state.sessionId);
    if (store === undefined) return;
    await service.whenReady(state.sessionId);
    const backfill = new Set(
      Object.keys(spec).filter((agentId) => agentId !== '*' && gradeFor(spec, agentId) !== 'off'),
    );
    for (const descriptor of store.agents()) {
      if (gradeFor(spec, descriptor.agentId) !== 'off') backfill.add(descriptor.agentId);
    }
    await Promise.all(
      [...backfill].map((agentId) => service.ensureAgentHistory(state.sessionId, agentId)),
    );
    const current = state.targets.get(target);
    if (current?.transcriptGrades === undefined) return;
    const currentSpec = current.transcriptGrades;
    this.ensureTranscriptStream(state, store);
    for (const descriptor of store.agents()) {
      const grade = gradeFor(currentSpec, descriptor.agentId);
      if (grade === 'off') continue;
      const transcript = store.getAgent(descriptor.agentId);
      if (transcript === undefined) continue;
      const since = transcriptSince?.[descriptor.agentId] ?? transcriptSince?.['*'];
      if (since !== undefined) {
        const catchup = service.getOpsSince(state.sessionId, descriptor.agentId, since);
        if (catchup !== undefined && catchup.complete) {
          this.replayTranscriptOps(state, target, descriptor.agentId, grade, catchup.batches);
          continue;
        }
      }
      if (!needsResetOnTransition(gradeFor(prev, descriptor.agentId), grade)) {
        continue;
      }
      this.sendTranscriptReset(state, target, transcript, grade);
    }
  }

  private replayTranscriptOps(
    state: SessionState,
    target: BroadcastTarget,
    agentId: string,
    grade: TranscriptGrade,
    batches: readonly { seq: number; ops: readonly TranscriptOperation[] }[],
  ): void {
    for (const batch of batches) {
      const filtered = filterOpsForGrade(grade, batch.ops);
      if (filtered.length === 0) continue;
      try {
        target.send(
          this.buildTranscriptEnvelope(state, 'transcript.ops', {
            agent_id: agentId,
            ops: filtered,
            seq: batch.seq,
          }),
        );
      } catch {}
    }
  }

  private ensureTranscriptStream(state: SessionState, store: TranscriptStore): void {
    if (state.transcriptStream?.store === store) return;
    const service = this.opts.transcriptService;
    if (service === undefined) return;
    const stream: TranscriptStream = {
      store,
      knownAgents: new Set(store.agents().map((d) => d.agentId)),
    };
    state.transcriptStream = stream;

    const opsDisposable = service.onSessionOps(state.sessionId, ({ agentId, ops }, seq) => {
      for (const [target, sub] of state.targets) {
        if (!state.transcriptSeeded.has(target)) continue;
        const grade = gradeFor(sub.transcriptGrades, agentId);
        const filtered = filterOpsForGrade(grade, ops);
        if (filtered.length === 0) continue;
        try {
          target.send(
            this.buildTranscriptEnvelope(state, 'transcript.ops', {
              agent_id: agentId,
              ops: filtered,
              seq,
            }),
          );
        } catch {}
      }
    });
    if (opsDisposable !== undefined) state.lifecycleDisposables.push(opsDisposable);

    state.lifecycleDisposables.push(
      store.onRosterChange((agents) => {
        for (const descriptor of agents) {
          if (stream.knownAgents.has(descriptor.agentId)) continue;
          stream.knownAgents.add(descriptor.agentId);
          const transcript = store.getAgent(descriptor.agentId);
          if (transcript === undefined) continue;
          for (const [target, sub] of state.targets) {
            if (!state.transcriptSeeded.has(target)) continue;
            const grade = gradeFor(sub.transcriptGrades, descriptor.agentId);
            if (grade === 'off') continue;
            try {
              this.sendTranscriptReset(state, target, transcript, grade);
            } catch {}
          }
        }
      }),
    );
  }

  private sendTranscriptReset(
    state: SessionState,
    target: BroadcastTarget,
    transcript: AgentTranscript,
    grade: TranscriptGrade,
  ): void {
    const snapshot = redactSnapshotForGrade(
      grade,
      transcript.snapshot({ tailTurns: TRANSCRIPT_RESET_TAIL_TURNS }),
    );
    target.send(
      this.buildTranscriptEnvelope(state, 'transcript.reset', {
        agent_id: transcript.agentId,
        snapshot,
        has_more_older: snapshot.hasMoreOlder ?? false,
        seq: this.opts.transcriptService?.getSeqWatermark(state.sessionId, transcript.agentId),
      }),
    );
  }

  private buildTranscriptEnvelope(
    state: SessionState,
    type: 'transcript.reset' | 'transcript.ops',
    payload: Omit<TranscriptResetEvent, 'type'> | Omit<TranscriptOpsEvent, 'type'>,
  ): EventEnvelope {
    return {
      type,
      volatile: true,
      session_id: state.sessionId,
      timestamp: new Date().toISOString(),
      payload: { type, ...payload },
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.coreEventSubscription.dispose();
    this.deletionSubscription?.dispose();
    this.createSubscription?.dispose();
    this.lifecycleSubscription.dispose();
    this.feedSubscription.dispose();
    const disposals: Promise<void>[] = [];
    for (const [sessionId, state] of this.sessions) {
      disposals.push(disposeSessionState(state));
      this.opts.transcriptService?.dropSession(sessionId);
    }
    this.sessions.clear();
    await Promise.all(
      [...this.pendingStates.values()].map((pending) => pending.catch(() => undefined)),
    );
    await Promise.all(
      [...this.evictions.values()].map((eviction) => eviction.catch(() => undefined)),
    );
    await Promise.all(disposals);
  }

  private async purgeSession(sessionId: string): Promise<void> {
    this.evictSession(sessionId);
    await this.evictions.get(sessionId);
  }

  private evictSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    const pending = this.pendingStates.get(sessionId);
    if (state === undefined && pending === undefined) {
      this.opts.transcriptService?.dropSession(sessionId);
      return;
    }
    if (state !== undefined) this.sessions.delete(sessionId);
    const eviction = this.disposeLifecycleState(sessionId, state, pending).catch((error: unknown) => {
      this.logDispatchDropped(sessionId, 'session.evict', error);

    });
    this.evictions.set(sessionId, eviction);
    void eviction.finally(() => {
      if (this.evictions.get(sessionId) === eviction) this.evictions.delete(sessionId);
    });
  }

  private async disposeLifecycleState(
    sessionId: string,
    state: SessionState | undefined,
    pending: Promise<SessionState | undefined> | undefined,
  ): Promise<void> {
    if (pending !== undefined) {
      await pending.catch(() => undefined);
      const late = this.sessions.get(sessionId);
      if (late !== undefined) this.sessions.delete(sessionId);
      await this.disposeEvicted(sessionId, state ?? late);
      return;
    }
    await this.disposeEvicted(sessionId, state);
  }

  private async disposeEvicted(sessionId: string, state: SessionState | undefined): Promise<void> {
    if (state !== undefined) {
      state.targets.clear();
      await state.queue.catch(() => undefined);
      await state.promotion?.catch(() => {});
      await state.reattaching?.catch(() => {});
      await disposeSessionState(state);
    }
    this.opts.conversations.external.dropSession(sessionId);
    this.opts.transcriptService?.dropSession(sessionId);
  }

  private detachSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached === true) return;
    state.detached = true;
    for (const disposable of state.lifecycleDisposables) disposable.dispose();
    state.lifecycleDisposables.length = 0;
    for (const disposable of state.agentDisposables.values()) disposable.dispose();
    state.agentDisposables.clear();
    state.knownInteractions.clear();
    state.deferredWork = undefined;
    state.transcriptSeeded.clear();
    state.transcriptStream = undefined;
    this.opts.transcriptService?.dropSession(sessionId);
    this.evictDetachedSession(sessionId);
  }

  private evictDetachedSession(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || (state.detached !== true && state.external !== true) || state.targets.size > 0) {
      return;
    }
    this.evictSession(sessionId);
  }

  private reattachSession(sessionId: string): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return Promise.resolve();
    if (state.reattaching !== undefined) return state.reattaching;
    const run = this.runReattach(sessionId).finally(() => {
      if (state.reattaching === run) state.reattaching = undefined;
    });
    state.reattaching = run;
    return run;
  }

  private async runReattach(sessionId: string): Promise<void> {
    await this.pendingStates.get(sessionId);
    const state = this.sessions.get(sessionId);
    if (state === undefined || (state.detached !== true && state.external !== true)) return;
    const session = getLiveSessionById(this.opts.core.accessor, sessionId);
    if (session === undefined) return;
    state.detached = undefined;
    if (state.external === true) {
      for (const disposable of state.lifecycleDisposables.splice(0)) disposable.dispose();
      state.external = undefined;
      this.opts.conversations.external.dropSession(sessionId);
    }
    this.attachWorkView(session, state);
    this.attachAgents(sessionId, session, state);
    this.attachInteractions(sessionId, state);
    this.attachAgentFeeds(sessionId, state);
    state.listedAgents.clear();
    for (const [target, subscription] of state.targets) {
      this.sendAgentLists(state, target, subscription.transcriptGrades);
    }
    for (const [target, subscription] of state.targets) {
      if (subscription.transcriptGrades === undefined) continue;
      await this.subscribeTranscript(state, target, subscription.transcriptGrades, undefined);
      if (state.targets.has(target)) state.transcriptSeeded.add(target);
    }
    for (const [target, agents] of state.conversations) {
      for (const agentId of agents.keys()) {
        void this.sync(state, target, agentId);
      }
    }
  }

  private async ensureState(sessionId: string): Promise<SessionState | undefined> {
    if (this.closed) return undefined;
    await this.evictions.get(sessionId);
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) {
      if (existing.detached !== true) return existing;
      await this.reattachSession(sessionId);
      return existing.detached === true ? undefined : existing;
    }
    let pending = this.pendingStates.get(sessionId);
    if (pending === undefined) {
      pending = this.createSessionState(sessionId).finally(() => {
        if (this.pendingStates.get(sessionId) === pending) {
          this.pendingStates.delete(sessionId);
        }
      });
      this.pendingStates.set(sessionId, pending);
    }
    return pending;
  }

  private async createSessionState(sessionId: string): Promise<SessionState | undefined> {
    if (this.closed) return undefined;

    const session = getLiveSessionById(this.opts.core.accessor, sessionId);
    if (session === undefined) {
      if (!(await this.opts.conversations.external.hasExternalSession(sessionId))) {
        return undefined;
      }
      return this.createExternalSessionState(sessionId);
    }

    const state: SessionState = {
      sessionId,
      targets: new Map(),
      queue: Promise.resolve(),
      agentDisposables: new Map(),
      lifecycleDisposables: [],
      knownInteractions: new Map(),
      transcriptSeeded: new Set(),
      listedAgents: new Map(),
      conversations: new Map(),
    };
    this.sessions.set(sessionId, state);
    try {
      this.attachWorkView(session, state);
      this.attachAgents(sessionId, session, state);
      this.attachInteractions(sessionId, state);
      this.attachAgentFeeds(sessionId, state);
    } catch (error) {
      this.sessions.delete(sessionId);
      await disposeSessionState(state);
      if (isInstantiationServiceDisposedError(error)) return undefined;
      throw error;
    }
    return state;
  }

  private createExternalSessionState(sessionId: string): SessionState {
    const state: SessionState = {
      sessionId,
      external: true,
      targets: new Map(),
      queue: Promise.resolve(),
      agentDisposables: new Map(),
      lifecycleDisposables: [],
      knownInteractions: new Map(),
      transcriptSeeded: new Set(),
      listedAgents: new Map(),
      conversations: new Map(),
    };
    this.sessions.set(sessionId, state);
    state.lifecycleDisposables.push(
      this.opts.conversations.external.onDidChangeState((event) => {
        if (event.sessionId !== sessionId || this.sessions.get(sessionId) !== state) return;
        if (event.facts === undefined) return;
        this.enqueueWorkChanged(
          state,
          {
            busy: event.facts.busy,
            mainTurnActive: event.facts.mainTurnActive,
            pendingInteraction: event.facts.pendingInteraction,
            lastTurnReason: event.facts.lastTurnReason,
          },
          event.facts.externalHolder,
        );
      }),
      this.opts.conversations.external.onDidReleaseLock((releasedId) => {
        if (releasedId !== sessionId || this.sessions.get(sessionId) !== state) return;
        void this.promoteExternalSession(sessionId);
      }),
    );
    void this.seedExternalWork(state, sessionId);
    return state;
  }

  private async seedExternalWork(state: SessionState, sessionId: string): Promise<void> {
    try {
      const facts = await this.opts.conversations.external.resolveFacts(sessionId);
      if (this.sessions.get(sessionId) !== state) return;
      if (facts === undefined) {
        void this.promoteExternalSession(sessionId);
        return;
      }
      if (state.external !== true) return;
      this.enqueueWorkChanged(
        state,
        {
          busy: facts.busy,
          mainTurnActive: facts.mainTurnActive,
          pendingInteraction: facts.pendingInteraction,
          lastTurnReason: facts.lastTurnReason,
        },
        facts.externalHolder,
      );
    } catch (error) {
      this.opts.logger?.warn(
        { sessionId, err: error },
        'external session work snapshot failed',
      );
    }
  }

  private promoteExternalSession(sessionId: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.external !== true) return Promise.resolve();
    if (state.promotion !== undefined) return state.promotion;
    const run = this.runPromotion(sessionId, state).finally(() => {
      if (state.promotion === run) state.promotion = undefined;
    });
    state.promotion = run;
    return run;
  }

  private async runPromotion(sessionId: string, state: SessionState): Promise<void> {
    if (state.targets.size === 0 && state.conversations.size === 0) {
      this.evictSession(sessionId);
      return;
    }
    try {
      const session = await this.resumeForPromotion(sessionId);
      if (session === undefined || this.closed || this.sessions.get(sessionId) !== state) {
        return;
      }
      await ensureMainAgent(session);
      if (this.sessions.get(sessionId) !== state) return;
      if (state.external === true) await this.reattachSession(sessionId);
      if (this.sessions.get(sessionId) !== state) return;
      const work = session.accessor.get(ISessionActivityView).state();
      this.enqueueWorkChanged(state, work, null);
    } catch (error) {
      if (
        isSessionOccupiedError2(error) &&
        (await this.opts.conversations.external.hasExternalSession(sessionId))
      ) {
        await this.refreshExternalWork(state, sessionId);
        return;
      }
      this.enqueueWorkChanged(state, {
        busy: false,
        mainTurnActive: false,
        pendingInteraction: 'none',
      });
    }
  }

  private async resumeForPromotion(sessionId: string): Promise<ISessionScopeHandle | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await resumeSessionById(this.opts.core.accessor, sessionId);
      } catch (error) {
        if (!isSessionOccupiedError2(error)) throw error;
        if (attempt >= 2 || (await this.opts.conversations.external.hasExternalSession(sessionId))) {
          throw error;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 50);
        });
      }
    }
  }

  private async refreshExternalWork(state: SessionState, sessionId: string): Promise<void> {
    const refreshed = await this.opts.conversations.external.resolveFacts(sessionId);
    if (refreshed !== undefined) {
      this.enqueueWorkChanged(
        state,
        {
          busy: refreshed.busy,
          mainTurnActive: refreshed.mainTurnActive,
          pendingInteraction: refreshed.pendingInteraction,
          lastTurnReason: refreshed.lastTurnReason,
        },
        refreshed.externalHolder,
      );
    }
    if (this.sessions.get(sessionId) !== state || state.external !== true) return;
    for (const [target, agents] of state.conversations) {
      for (const agentId of agents.keys()) void this.sync(state, target, agentId);
    }
  }

  private ensureGlobalState(): Promise<SessionState | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    const existing = this.sessions.get(GLOBAL_SESSION_ID);
    if (existing !== undefined) return Promise.resolve(existing);
    let pending = this.pendingStates.get(GLOBAL_SESSION_ID);
    if (pending === undefined) {
      pending = this.createGlobalState().finally(() => {
        if (this.pendingStates.get(GLOBAL_SESSION_ID) === pending) {
          this.pendingStates.delete(GLOBAL_SESSION_ID);
        }
      });
      this.pendingStates.set(GLOBAL_SESSION_ID, pending);
    }
    return pending;
  }

  private async createGlobalState(): Promise<SessionState | undefined> {
    if (this.closed) return undefined;
    const state: SessionState = {
      sessionId: GLOBAL_SESSION_ID,
      targets: new Map(),
      queue: Promise.resolve(),
      agentDisposables: new Map(),
      lifecycleDisposables: [],
      knownInteractions: new Map(),
      transcriptSeeded: new Set(),
      listedAgents: new Map(),
      conversations: new Map(),
    };
    this.sessions.set(GLOBAL_SESSION_ID, state);
    return state;
  }

  private onCoreEvent(event: Event2<any>): void {
    const corePayload = (event as { readonly payload?: unknown }).payload;
    if (event.type === 'event.session.created') {
      const payload = sessionCreatedPayload(corePayload);
      if (payload === undefined) return;
      void this.dispatchSessionEvent(payload.sessionId, {
        type: 'event.session.created',
        session: payload.session,
        agentId: 'main',
        sessionId: payload.sessionId,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(payload.sessionId, 'event.session.created', error);

      });
      return;
    }
    if (event.type === 'event.session.archived' || event.type === 'event.session.restored') {
      const payload = sessionLifecyclePayload(corePayload);
      if (payload === undefined) return;
      const type = event.type;
      void this.dispatchGlobal({
        type,
        workspace_id: payload.workspaceId,
        agentId: 'main',
        sessionId: payload.sessionId,
      } as Event).catch((error: unknown) => { this.logDispatchError(GLOBAL_SESSION_ID, type, error); });
      return;
    }
    if (event.type === 'event.session.deleted') {
      const payload = sessionLifecyclePayload(corePayload);
      if (payload === undefined) return;
      void this.dispatchGlobal({
        type: 'event.session.deleted',
        workspace_id: payload.workspaceId,
        agentId: 'main',
        sessionId: payload.sessionId,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.session.deleted', error);

      });
      return;
    }
    if (event.type === 'event.workspace.created' || event.type === 'event.workspace.updated') {
      const workspace = workspaceLifecyclePayload(corePayload);
      if (workspace === undefined) return;
      const type = event.type;
      void (async () => {
        const wire = await toWireWorkspace(this.opts.core, workspace);
        await this.dispatchGlobal({
          type,
          workspace: wire,
          agentId: 'main',
          sessionId: GLOBAL_SESSION_ID,
        } as Event);
      })().catch((error: unknown) => { this.logDispatchError(GLOBAL_SESSION_ID, type, error); });
      return;
    }
    if (event.type === 'event.workspace.deleted') {
      const payload = workspaceDeletedPayload(corePayload);
      if (payload === undefined) return;
      void this.dispatchGlobal({
        type: 'event.workspace.deleted',
        workspace_id: payload.workspaceId,
        root: payload.root,
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.workspace.deleted', error);

      });
      return;
    }
    if (event.type === 'session.meta.updated') {
      const payload = sessionMetaUpdatedPayload(corePayload);
      if (payload === undefined) return;
      const sessionId = sessionMetaUpdatedSessionId(corePayload);
      if (sessionId === undefined) return;
      void this.dispatchSessionEvent(sessionId, {
        type: 'session.meta.updated',
        ...payload,
        agentId: 'main',
        sessionId,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(sessionId, 'session.meta.updated', error);

      });
      return;
    }
    if (event.type === 'event.plugin.changed') {
      void this.dispatchGlobal({
        type: 'event.plugin.changed',
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.plugin.changed', error);

      });
      return;
    }
    if (event.type === 'event.capability.changed') {
      const payload = capabilityChangedPayload(corePayload);
      if (payload === undefined) return;
      void this.dispatchGlobal({
        type: 'event.capability.changed',
        ...payload,
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.capability.changed', error);

      });
      return;
    }
    if (event.type === 'event.config.warning') {
      const payload = configWarningPayload(corePayload);
      if (payload === undefined) return;
      void this.dispatchGlobal({
        type: 'event.config.warning',
        warnings: payload.warnings,
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.config.warning', error);

      });
      return;
    }
    if (event.type === 'event.config.changed') {
      const payload = configChangedPayload(corePayload);
      if (payload === undefined) return;
      if (payload.changedFields.some((field) => AGENT_STATE_CONFIG_DOMAINS.has(field))) {
        this.refreshAgentStates();
      }
      void this.dispatchGlobal({
        type: 'event.config.changed',
        changedFields: payload.changedFields,
        changed_fields: payload.changedFields,
        config: payload.config,
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.config.changed', error);

      });
      return;
    }
    if (event.type === 'event.model_catalog.changed') {
      const payload = modelCatalogChangedPayload(corePayload);
      if (payload === undefined) return;
      this.refreshAgentStates();
      void this.dispatchGlobal({
        type: 'event.model_catalog.changed',
        changed: payload.changed,
        unchanged: payload.unchanged,
        failed: payload.failed,
        retired_default: payload.retired_default,
        agentId: 'main',
        sessionId: GLOBAL_SESSION_ID,
      } as Event).catch((error: unknown) => {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.model_catalog.changed', error);

      });
      return;
    }
  }

  private replayConfigWarnings(target: BroadcastTarget): void {
    const config = this.opts.core.accessor.get(IConfigService);
    void (async () => {
      try {
        await config.ready;
        const warnings = toConfigWarningItems(config.diagnostics());
        if (warnings.length === 0) return;
        await this.dispatchGlobal(
          {
            type: 'event.config.warning',
            warnings,
            agentId: 'main',
            sessionId: GLOBAL_SESSION_ID,
          } as Event,
          target,
        );
      } catch (error) {
        this.logDispatchError(GLOBAL_SESSION_ID, 'event.config.warning', error);
      }
    })();
  }

  private async dispatchGlobal(event: Event, onlyTarget?: BroadcastTarget): Promise<void> {
    const state = await this.ensureGlobalState();
    if (state === undefined) return;
    state.queue = state.queue
      .then(() => {
        this.dispatch(state, event, isVolatileEventType(event.type), onlyTarget);
        return true;
      })
      .catch((error: unknown) => { this.logDispatchDropped(state.sessionId, event.type, error); });
  }

  private async dispatchSessionEvent(sessionId: string, event: Event): Promise<void> {
    let state: SessionState | undefined;
    try {
      state = await this.ensureState(sessionId);
    } catch (error) {
      if (isInstantiationServiceDisposedError(error)) {
        return;
      }
      throw error;
    }
    if (state === undefined) return;
    state.queue = state.queue
      .then(() => {
        this.dispatch(state, event, isVolatileEventType(event.type));
        return true;
      })
      .catch((error: unknown) => { this.logDispatchDropped(state.sessionId, event.type, error); });
  }

  private attachWorkView(session: ISessionScopeHandle, state: SessionState): void {
    const workView = session.accessor.get(ISessionActivityView);
    workView.state();
    state.lifecycleDisposables.push(
      workView.onDidChange(({ state: work, cause }) => {
        if (cause === 'turn_ended') {
          state.deferredWork = work;
          queueMicrotask(() => {
            if (this.sessions.get(state.sessionId) !== state) return;
            this.flushDeferredWork(state);
          });
          return;
        }
        this.flushDeferredWork(state);
        this.enqueueWorkChanged(state, work);
      }),
    );
  }

  private flushDeferredWork(state: SessionState): void {
    const deferred = state.deferredWork;
    if (deferred === undefined) return;
    state.deferredWork = undefined;
    this.enqueueWorkChanged(state, deferred);
  }

  private attachAgents(sessionId: string, session: ISessionScopeHandle, state: SessionState): void {
    const agents = session.accessor.get(IAgentLifecycleService);
    const subscribeAgent = (handle: IAgentScopeHandle): void => {
      if (state.agentDisposables.has(handle.id)) return;
      state.agentDisposables.set(handle.id, this.attachAgent(sessionId, handle));
    };
    for (const agent of agents.list()) {
      const handle = agents.handleOf(agent.agentId);
      if (handle !== undefined) subscribeAgent(handle);
    }
    state.lifecycleDisposables.push(
      agents.onDidCreate((context) => {
        const handle = agents.handleOf(context.agentId);
        if (handle !== undefined) subscribeAgent(handle);
        this.enqueueDurable(state, {
          type: 'agent.created',
          agentId: context.agentId,
          sessionId,
        });
      }),
      agents.onDidClose((context) => {
        const agentId = context.agentId;
        const d = state.agentDisposables.get(agentId);
        if (d !== undefined) {
          d.dispose();
          state.agentDisposables.delete(agentId);
          this.enqueueDurable(state, {
            type: 'agent.disposed',
            agentId,
            sessionId,
          });
        }
      }),
    );
  }

  private attachAgent(sessionId: string, handle: IAgentScopeHandle): IDisposable {
    const eventBus = handle.accessor.get(IEventBus);
    const disposables: IDisposable[] = [
      eventBus.subscribe((event) => {
        this.onAgentEvent(sessionId, handle.id, event);
      }),
    ];

    return { dispose: () => disposables.forEach((disposable) => disposable.dispose()) };
  }

  private onAgentEvent(sessionId: string, agentId: string, event: Event2<any>): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;

    let wireEvent: Event;
    if (event.type === 'turn.started') {
      const { promptAttachments: _internal, ...wireFields } = event as typeof event & {
        promptAttachments?: unknown;
      };
      wireEvent = Object.assign({}, wireFields, { agentId, sessionId }) as unknown as Event;
    } else if (
      event.type === 'prompt.steered' ||
      event.type === 'prompt.queued' ||
      event.type === 'prompt.submitted'
    ) {
      const content = (
        event as unknown as { content: Parameters<typeof projectPromptContentParts>[0] }
      ).content;
      wireEvent = Object.assign({}, event, {
        content: projectPromptContentParts(content),
        agentId,
        sessionId,
      }) as unknown as Event;
    } else {
      const wireType = V1_EVENT_TYPE_ALIASES[event.type] ?? event.type;
      wireEvent = Object.assign({}, event, {
        type: wireType,
        agentId,
        sessionId,
      }) as unknown as Event;
    }
    const volatile = isVolatileSignal(wireEvent.type);
    state.queue = state.queue
      .then(() => {
        this.dispatch(state, wireEvent, volatile);
        return true;
      })
      .catch((error: unknown) => {
        this.logDispatchDropped(state.sessionId, wireEvent.type, error);
      });
    const legacy = legacyTaskEvent(event, agentId, sessionId);
    if (legacy !== undefined) {
      state.queue = state.queue
        .then(() => {
          this.dispatch(state, legacy, volatile);
          return true;
        })
        .catch((error: unknown) => {
          this.logDispatchDropped(state.sessionId, legacy.type, error);
        });
    }
  }

  sendPendingInteractions(sessionId: string, target: BroadcastTarget): void {
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.detached === true) return;
    for (const interaction of pendingInteractionsOf(sessionId)) {
      const message = interactionMessage(interaction, sessionId);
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
            this.enqueueInteraction(state, interactionMessage(i, sessionId));
          }
        }),
      ),
      toDisposable(
        interactions.onDidResolve(({ id, response }) => {
          const known = state.knownInteractions.get(id);
          if (known === undefined) return;
          state.knownInteractions.delete(id);
          this.enqueueInteraction(state, interactionMessage(known, sessionId, { response }));
        }),
      ),
    );
  }

  private enqueueInteraction(
    state: SessionState,
    message: InteractionEventMessage | undefined,
  ): void {
    if (message === undefined) return;
    state.queue = state.queue.then(() => {
      for (const target of state.targets.keys()) {
        try {
          target.send(message);
        } catch (error) {
          this.logDispatchDropped(state.sessionId, 'interaction', error);
        }
      }
      return true;
    });
  }

  private attachAgentFeeds(sessionId: string, state: SessionState): void {
    if (state.tasks !== undefined) return;
    const agents = getLiveSessionById(this.opts.core.accessor, sessionId)?.accessor.get(
      IAgentLifecycleService,
    );
    if (agents === undefined) return;
    const tasks = new SessionTaskFeed(agents, (agentId, info) => {
      this.sendAgentFrame(state, agentId, toTaskMessage(state.sessionId, agentId, info));
    });
    const agentStates = new SessionAgentFeed(sessionId, agents, (agentId, message) => {
      this.sendAgentFrame(state, agentId, message);
    });
    state.tasks = tasks;
    state.agents = agentStates;
    state.lifecycleDisposables.push(tasks, agentStates);
  }

  private sendAgentLists(
    state: SessionState,
    target: BroadcastTarget,
    spec: TranscriptGradeSpec | undefined,
  ): void {
    const feed = state.tasks;
    if (feed === undefined) return;
    let listed = state.listedAgents.get(target);
    if (listed === undefined) {
      listed = new Set();
      state.listedAgents.set(target, listed);
    }
    const agentIds = new Set([
      ...feed.agentIds(),
      ...Object.keys(spec ?? {}).filter((id) => id !== '*'),
    ]);
    for (const agentId of agentIds) {
      if (gradeFor(spec, agentId) === 'off') {
        listed.delete(agentId);
        continue;
      }
      if (listed.has(agentId)) continue;
      listed.add(agentId);
      const frames: BroadcastFrame[] = [
        {
          type: 'task.list',
          session_id: state.sessionId,
          agent_id: agentId,
          tasks: feed.running(agentId),
        },
        ...(state.agents?.snapshot(agentId) ?? []),
      ];
      for (const frame of frames) {
        try {
          target.send(frame);
        } catch (error) {
          this.logDispatchDropped(state.sessionId, frame.type, error);
        }
      }
    }
  }

  private refreshAgentStates(): void {
    for (const state of this.sessions.values()) state.agents?.refresh();
  }

  private sendAgentFrame(
    state: SessionState,
    agentId: string,
    frame: TaskEventMessage | AgentFeedMessage,
  ): void {
    for (const [target, spec] of state.targets) {
      const conversationSubscribed = state.conversations.get(target)?.has(agentId) === true;
      if (!conversationSubscribed && gradeFor(spec.transcriptGrades, agentId) === 'off') continue;
      try {
        target.send(frame);
      } catch (error) {
        this.logDispatchDropped(state.sessionId, frame.type, error);
      }
    }
  }

  private enqueueDurable(state: SessionState, event: Event): void {
    state.queue = state.queue
      .then(() => {
        this.dispatch(state, event, false);
        return true;
      })
      .catch((error: unknown) => { this.logDispatchDropped(state.sessionId, event.type, error); });
  }

  private enqueueWorkChanged(
    state: SessionState,
    work: SessionActivityState,
    externalOwner?: ExternalLockFacts | null,
  ): void {
    state.queue = state.queue
      .then(() =>
        this.dispatch(
          state,
          {
            type: 'event.session.work_changed',
            busy: work.busy,
            main_turn_active: work.mainTurnActive,
            pending_interaction: work.pendingInteraction,
            last_turn_reason: work.lastTurnReason,
            ...(externalOwner === undefined
              ? {}
              : {
                  external_owner:
                    externalOwner === null
                      ? null
                      : {
                          client_identity: externalOwner.clientIdentity,
                          client_display_name: externalOwner.clientDisplayName,
                          pid: externalOwner.pid,
                        },
                }),
            agentId: 'main',
            sessionId: state.sessionId,
          } as Event,
          false,
        ),
      )
      .catch((error: unknown) => {
        this.logDispatchDropped(state.sessionId, 'event.session.work_changed', error);

      });
  }

  private logDispatchError(sessionId: string, eventType: string, error: unknown): void {
    const logger = this.opts.logger;
    if (logger === undefined) return;
    if (logger.error !== undefined) {
      logger.error({ sessionId, eventType, err: error }, 'session event dispatch failed');
    } else {
      logger.warn({ sessionId, eventType, err: error }, 'session event dispatch failed');
    }
  }

  private logDispatchDropped(sessionId: string, eventType: string, error: unknown): void {
    this.opts.logger?.warn(
      { sessionId, eventType, err: error },
      'session event dispatch failed; event dropped',
    );
  }

  private dispatch(
    state: SessionState,
    event: Event,
    volatile: boolean,
    onlyTarget?: BroadcastTarget,
  ): void {
    const { targets, sessionId } = state;

    const envelope = this.buildEnvelope(sessionId, event, volatile ? { volatile: true } : {});

    if (isGlobalEvent(event.type)) {
      const recipients = new Set<BroadcastTarget>(this.globalTargets);
      for (const target of this.allTargets()) recipients.add(target);
      if (onlyTarget !== undefined) {
        for (const target of Array.from(recipients)) {
          if (target !== onlyTarget) recipients.delete(target);
        }
      }
      for (const target of recipients) {
        try {
          target.send(envelope, 'immediate');
        } catch {}
      }
    } else {
      for (const [target, sub] of targets) {
        if (!matchesAgentFilter(envelope, sub.agentFilter)) continue;
        if (suppressedByTranscript(envelope, sub.transcriptGrades)) continue;
        if (
          (envelope.type === 'turn.started' || envelope.type === 'turn.ended') &&
          (state.conversations.get(target)?.size ?? 0) > 0
        ) {
          continue;
        }
        try {
          target.send(envelope);
        } catch {}
      }
    }
  }

  private buildEnvelope(
    sessionId: string,
    event: Event,
    extras: { volatile?: boolean },
  ): EventEnvelope {
    return {
      type: event.type,
      session_id: sessionId,
      timestamp:
        event.time !== undefined ? new Date(event.time).toISOString() : new Date().toISOString(),
      payload: event,
      ...extras,
    };
  }

  private *allTargets(): Iterable<BroadcastTarget> {
    for (const state of this.sessions.values()) {
      for (const target of state.targets.keys()) yield target;
    }
  }
}

const VOLATILE_SIGNAL_TYPES = [
  'assistant.delta',
  'thinking.delta',
  'tool.call.delta',
  'tool.progress',
  'tool.updated',
  'shell.output',
  'shell.started',
  'shell.completed',
  'background.task.output',
  'agent.status.updated',
] as const;

const volatileSignalTypeSet: ReadonlySet<string> = new Set(VOLATILE_SIGNAL_TYPES);

function isVolatileSignal(type: string): boolean {
  return volatileSignalTypeSet.has(type);
}

const V1_EVENT_TYPE_ALIASES: Readonly<Record<string, string>> = {
  'task.output': 'background.task.output',
};

function legacyTaskEvent(
  event: Event2<any>,
  agentId: string,
  sessionId: string,
): Event | undefined {
  if (event.type !== 'task.started' && event.type !== 'task.terminated') return undefined;
  const legacyType =
    event.type === 'task.started' ? 'background.task.started' : 'background.task.terminated';
  return Object.assign({}, event, { type: legacyType, agentId, sessionId }) as unknown as Event;
}

function isGlobalEvent(type: string): boolean {
  return (
    type === 'ui_preferences' ||
    type === 'session.meta.updated' ||
    type.startsWith('event.session.') ||
    type.startsWith('event.workspace.') ||
    type.startsWith('event.config.') ||
    type.startsWith('event.model_catalog.') ||
    type.startsWith('event.plugin.') ||
    type.startsWith('event.capability.') ||
    type.startsWith('event.host.') ||
    type.startsWith('event.di.')
  );
}

function isAgentLifecycleEvent(type: string): boolean {
  return type === 'agent.created' || type === 'agent.disposed';
}

function matchesAgentFilter(envelope: EventEnvelope, filter: AgentFilter): boolean {
  if (filter === undefined) return true;
  if (isGlobalEvent(envelope.type)) return true;
  if (isAgentLifecycleEvent(envelope.type)) return true;
  const payload = envelope.payload;
  const agentId =
    typeof payload === 'object' && payload !== null
      ? (payload as { agentId?: unknown }).agentId
      : undefined;
  if (typeof agentId !== 'string') return true;
  return filter.has(agentId);
}

const TRANSCRIPT_PROJECTED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'turn.started',
  'turn.ended',
  'turn.step.started',
  'turn.step.completed',
  'turn.step.interrupted',
  'turn.step.retrying',
  'assistant.delta',
  'thinking.delta',
  'tool.call.delta',
  'tool.call.started',
  'tool.progress',
  'tool.result',
  'shell.started',
  'shell.output',
  'shell.completed',
  'task.started',
  'task.terminated',
  'background.task.started',
  'background.task.terminated',
  'task.notified',
  'subagent.spawned',
  'subagent.started',
  'subagent.completed',
  'subagent.failed',
  'subagent.cancelled',
  'subagent.suspended',
  'compaction.started',
  'compaction.blocked',
  'compaction.cancelled',
  'compaction.completed',
  'skill.activated',
  'plugin_command.activated',
  'cron.fired',
  'error',
  'warning',
  'goal.updated',
  'plan.revision',
  'context.spliced',
  'agent.status.updated',
  'hook.result',
  'prompt.submitted',
  'prompt.started',
  'prompt.completed',
  'prompt.aborted',
  'prompt.steered',
  'turn.steer',
]);

function suppressedByTranscript(
  envelope: EventEnvelope,
  spec: TranscriptGradeSpec | undefined,
): boolean {
  if (spec === undefined) return false;
  if (isGlobalEvent(envelope.type)) return false;
  if (isAgentLifecycleEvent(envelope.type)) return false;
  const payload = envelope.payload;
  const agentId =
    typeof payload === 'object' && payload !== null
      ? (payload as { agentId?: unknown }).agentId
      : undefined;
  if (typeof agentId !== 'string') return false;
  if (gradeFor(spec, agentId) === 'off') return false;
  return TRANSCRIPT_PROJECTED_EVENT_TYPES.has(envelope.type);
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
): { sessionId: string; workspaceId: string } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as { sessionId?: unknown; workspaceId?: unknown };
  if (typeof candidate.sessionId !== 'string' || candidate.sessionId.length === 0) {
    return undefined;
  }
  if (typeof candidate.workspaceId !== 'string' || candidate.workspaceId.length === 0) {
    return undefined;
  }
  return { sessionId: candidate.sessionId, workspaceId: candidate.workspaceId };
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
  return {
    id: ws.id,
    root: ws.root,
    name: ws.name,
    kind: ws.kind === 'managed' ? 'managed' : 'implicit',
    additionalDirs: Array.isArray(ws.additionalDirs)
      ? ws.additionalDirs.filter((dir): dir is string => typeof dir === 'string')
      : [],
    createdAt: ws.createdAt,
    lastOpenedAt: ws.lastOpenedAt,
  };
}

function workspaceDeletedPayload(
  payload: unknown,
): { workspaceId: string; root: string } | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const candidate = payload as { workspaceId?: unknown; root?: unknown };
  if (typeof candidate.workspaceId !== 'string' || candidate.workspaceId.length === 0) {
    return undefined;
  }
  if (typeof candidate.root !== 'string' || candidate.root.length === 0) return undefined;
  return { workspaceId: candidate.workspaceId, root: candidate.root };
}

interface CapabilityChangedPayload {
  capability_id: string;
  install: {
    running: boolean;
    step?: string;
    percent?: number;
    error?: string;
    note?: string;
    confirmationRequired?: 'stop-processes';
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
  if ((install as { confirmationRequired?: unknown }).confirmationRequired === 'stop-processes') {
    out.confirmationRequired = 'stop-processes';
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
): { changedFields: string[]; config: unknown } | undefined {
  const parsed = configChangedPayloadSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  return { changedFields: parsed.data.changedFields, config: parsed.data.config };
}

function modelCatalogChangedPayload(payload: unknown):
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
