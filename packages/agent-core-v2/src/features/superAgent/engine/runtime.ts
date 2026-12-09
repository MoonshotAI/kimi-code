import { IntervalTimer } from '#/_base/utils/timer';
import type { FetchLike } from '#/_base/utils/fetchLike';

import type { HealthEntry, Policy } from '../core/model';
import type { PolicyOrigin } from '../core/policy';
import { SourceSendError, type SourceKind } from '../sources/kind';
import type { SourceCursor } from '../store/state';
import type { SuperAgentStore } from '../store/store';

import { SuperAgentEngine } from './engine';
import type {
  SuperAgentAcceptOptions,
  SuperAgentAcceptResult,
  SuperAgentAssessmentResult,
  SuperAgentCleanupPort,
  SuperAgentClock,
  SuperAgentDispatchInput,
  SuperAgentDispatchResult,
  SuperAgentDrainResult,
  SuperAgentEndedTicket,
  SuperAgentIds,
  SuperAgentIntakeResult,
  SuperAgentPollSummary,
  SuperAgentPolicyChange,
  SuperAgentRouterStopResult,
  SuperAgentSessionHost,
  SuperAgentSourceDefinition,
  SuperAgentSourceHost,
  SuperAgentSourcePollRequest,
  SuperAgentSourceSendRequest,
  SuperAgentSourceView,
  SuperAgentStatus,
  SuperAgentTicketFilter,
  SuperAgentTicketView,
} from './ports';

export interface SuperAgentRuntimeOptions {
  readonly workspaceId: string;
  readonly store: SuperAgentStore;
  readonly sessions: SuperAgentSessionHost;
  readonly kinds: readonly SourceKind[];
  readonly sources?: readonly SuperAgentSourceDefinition[];
  readonly fetch?: FetchLike;
  readonly clock?: SuperAgentClock;
  readonly ids?: SuperAgentIds;
  readonly policy?: Policy;
  readonly cleanup?: SuperAgentCleanupPort;
  readonly pollIntervalMs?: number;
  readonly drainIntervalMs?: number;
  readonly healthIntervalMs?: number;
  readonly maxWorkers?: number;
  readonly reviewReady?: boolean;
  readonly maxEvaluationAttempts?: number;
  readonly maxEffectAttempts?: number;
  readonly maxReplyAttempts?: number;
  readonly evaluationTimeoutMs?: number;
  readonly busyRetryMs?: number;
  readonly slotRetryMs?: number;
  readonly effectBaseDelayMs?: number;
  readonly effectMaxDelayMs?: number;
  readonly replyBaseDelayMs?: number;
  readonly replyMaxDelayMs?: number;
  readonly dedupeLimit?: number;
  readonly sourceStaleMs?: number;
  readonly workerInactiveMs?: number;
  readonly attentionTtlMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const DEFAULT_DRAIN_INTERVAL_MS = 1_000;
const DEFAULT_HEALTH_INTERVAL_MS = 30_000;

class RegistrySourceHost implements SuperAgentSourceHost {
  private readonly kinds: ReadonlyMap<string, SourceKind>;
  private readonly definitions: readonly SuperAgentSourceDefinition[];
  private readonly fetch: FetchLike;

  constructor(
    kinds: readonly SourceKind[],
    definitions: readonly SuperAgentSourceDefinition[],
    fetch: FetchLike,
  ) {
    this.kinds = new Map(kinds.map((kind) => [kind.type, kind]));
    this.definitions = definitions;
    this.fetch = fetch;
  }

  list(): readonly SuperAgentSourceDefinition[] {
    return this.definitions;
  }

  poll(request: SuperAgentSourcePollRequest) {
    const kind = this.kinds.get(request.source.kind);
    if (kind === undefined) {
      throw new SourceSendError(
        `source ${request.source.id} has unknown kind "${request.source.kind}"`,
        { retryable: false },
      );
    }
    return kind.poll({
      instanceId: request.source.id,
      config: request.source.config,
      ...(request.source.cursor === undefined ? {} : { cursor: request.source.cursor }),
      threads: request.threads,
      now: request.now,
      fetch: this.fetch,
    });
  }

  send(request: SuperAgentSourceSendRequest) {
    const kind = this.kinds.get(request.source.kind);
    if (kind?.send === undefined) {
      throw new SourceSendError(
        `source ${request.source.id} (${request.source.kind}) has no outgoing channel`,
        { retryable: false },
      );
    }
    return kind.send(
      {
        instanceId: request.source.id,
        config: request.source.config,
        ...(request.source.cursor === undefined ? {} : { cursor: request.source.cursor }),
        now: request.now,
        fetch: this.fetch,
      },
      request.message,
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SuperAgentRuntime {
  readonly engine: SuperAgentEngine;
  private readonly store: SuperAgentStore;
  private readonly clock: SuperAgentClock;
  private readonly cleanup: SuperAgentCleanupPort | undefined;
  private readonly cleanupOffered = new Set<string>();
  private readonly pollIntervalMs: number;
  private readonly drainIntervalMs: number;
  private readonly healthIntervalMs: number;
  private readonly pollTimer = new IntervalTimer({ unref: true });
  private readonly drainTimer = new IntervalTimer({ unref: true });
  private readonly healthTimer = new IntervalTimer({ unref: true });
  private tickTail: Promise<unknown> = Promise.resolve();
  private started = false;
  private stopped = false;
  private lastError: string | undefined;

  constructor(options: SuperAgentRuntimeOptions) {
    const fetchImpl: FetchLike =
      options.fetch ?? ((input: string | URL | Request, init?: RequestInit) => fetch(input, init));
    const sourceHost = new RegistrySourceHost(
      options.kinds,
      options.sources ?? [],
      fetchImpl,
    );
    this.store = options.store;
    this.clock = options.clock ?? { now: () => Date.now() };
    this.cleanup = options.cleanup;
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.drainIntervalMs = Math.max(20, options.drainIntervalMs ?? DEFAULT_DRAIN_INTERVAL_MS);
    this.healthIntervalMs = Math.max(50, options.healthIntervalMs ?? DEFAULT_HEALTH_INTERVAL_MS);
    this.engine = new SuperAgentEngine({
      workspaceId: options.workspaceId,
      store: options.store,
      sessions: options.sessions,
      sources: sourceHost,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.ids === undefined ? {} : { ids: options.ids }),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.maxWorkers === undefined ? {} : { maxWorkers: options.maxWorkers }),
      ...(options.reviewReady === undefined ? {} : { reviewReady: options.reviewReady }),
      ...(options.maxEvaluationAttempts === undefined
        ? {}
        : { maxEvaluationAttempts: options.maxEvaluationAttempts }),
      ...(options.maxEffectAttempts === undefined
        ? {}
        : { maxEffectAttempts: options.maxEffectAttempts }),
      ...(options.maxReplyAttempts === undefined
        ? {}
        : { maxReplyAttempts: options.maxReplyAttempts }),
      ...(options.evaluationTimeoutMs === undefined
        ? {}
        : { evaluationTimeoutMs: options.evaluationTimeoutMs }),
      ...(options.busyRetryMs === undefined ? {} : { busyRetryMs: options.busyRetryMs }),
      ...(options.slotRetryMs === undefined ? {} : { slotRetryMs: options.slotRetryMs }),
      ...(options.effectBaseDelayMs === undefined
        ? {}
        : { effectBaseDelayMs: options.effectBaseDelayMs }),
      ...(options.effectMaxDelayMs === undefined
        ? {}
        : { effectMaxDelayMs: options.effectMaxDelayMs }),
      ...(options.replyBaseDelayMs === undefined
        ? {}
        : { replyBaseDelayMs: options.replyBaseDelayMs }),
      ...(options.replyMaxDelayMs === undefined
        ? {}
        : { replyMaxDelayMs: options.replyMaxDelayMs }),
      ...(options.dedupeLimit === undefined ? {} : { dedupeLimit: options.dedupeLimit }),
      ...(options.workerInactiveMs === undefined
        ? {}
        : { workerInactiveMs: options.workerInactiveMs }),
      ...(options.attentionTtlMs === undefined ? {} : { attentionTtlMs: options.attentionTtlMs }),
      sourceStaleMs: options.sourceStaleMs ?? this.pollIntervalMs * 3,
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    await this.engine.start();
    this.started = true;
    this.pollTimer.cancelAndSet(() => {
      void this.tick(() => this.pollAll());
    }, this.pollIntervalMs);
    this.drainTimer.cancelAndSet(() => {
      void this.tick(() => this.drainOnce());
    }, this.drainIntervalMs);
    this.healthTimer.cancelAndSet(() => {
      void this.tick(() => this.healthOnce());
    }, this.healthIntervalMs);
    await this.tick(() => this.drainOnce());
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.pollTimer.cancel();
    this.drainTimer.cancel();
    this.healthTimer.cancel();
    await this.tickTail.catch(() => null);
    await this.engine.stop();
    await this.store.close();
  }

  snapshot() {
    return this.engine.snapshot();
  }

  status(): SuperAgentStatus {
    const snapshot = this.engine.snapshot();
    const health = this.engine.healthReport();
    return {
      workspaceId: this.engine.settingsSnapshot().workspaceId,
      started: this.started && !this.stopped,
      paused: this.engine.isPaused(),
      policyVersion: snapshot.policy.version,
      acceptMode: snapshot.policy.acceptMode,
      tickets: this.engine.statusCounts(),
      evaluations: Object.values(snapshot.evaluations).filter(
        (evaluation) => evaluation.state !== 'decided',
      ).length,
      effects: Object.keys(snapshot.effects).length,
      sources: Object.keys(snapshot.sources).length,
      health: {
        ok: health.ok,
        errors: health.entries.filter((entry) => entry.state === 'error').length,
      },
      lastEventSeq: snapshot.lastEventSeq,
      updatedAt: this.clock.now(),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    };
  }

  listTickets(filter: SuperAgentTicketFilter = {}): readonly SuperAgentTicketView[] {
    return this.engine.listTicketViews(filter);
  }

  getTicket(ticketId: string): SuperAgentTicketView | undefined {
    return this.engine.ticketView(ticketId);
  }

  stopTicket(ticketId: string, reason?: string): Promise<boolean> {
    return this.engine.stopTicket(ticketId, reason);
  }

  stopTicketFromRouter(
    sessionId: string,
    ticketId: string,
    reason: string,
  ): Promise<SuperAgentRouterStopResult> {
    return this.engine.stopTicketFromRouter(sessionId, ticketId, reason);
  }

  retryTicket(ticketId: string): Promise<boolean> {
    return this.engine.retryTicket(ticketId);
  }

  resumeTicket(ticketId: string): Promise<boolean> {
    return this.engine.resumeTicket(ticketId);
  }

  answerAttention(ticketId: string, answer: string, attentionId?: string): Promise<boolean> {
    return this.engine.answerAttention(ticketId, answer, attentionId);
  }

  dispatch(input: SuperAgentDispatchInput): Promise<SuperAgentDispatchResult> {
    return this.engine.dispatch(input);
  }

  pause(): Promise<void> {
    this.engine.pause();
    return Promise.resolve();
  }

  resume(): Promise<void> {
    this.engine.resume();
    return Promise.resolve();
  }

  policy(): Policy {
    return this.engine.policy();
  }

  updatePolicy(policy: Policy, origin: PolicyOrigin = 'api'): Promise<SuperAgentPolicyChange> {
    return this.engine.policyChanged(policy, origin);
  }

  sources(): readonly SuperAgentSourceView[] {
    return this.engine.sourceViews();
  }

  pollSource(sourceId: string): Promise<SuperAgentPollSummary> {
    return this.engine.pollSource(sourceId);
  }

  recordSourceCursor(sourceId: string, cursor: SourceCursor): Promise<boolean> {
    return this.engine.noteSourceCursor(sourceId, cursor);
  }

  health(): { readonly ok: boolean; readonly entries: readonly HealthEntry[] } {
    return this.engine.healthReport();
  }

  drain(): Promise<SuperAgentDrainResult> {
    return this.engine.drainEffects();
  }

  intake(trigger: Parameters<SuperAgentEngine['intake']>[0]): Promise<SuperAgentIntakeResult> {
    return this.engine.intake(trigger);
  }

  reportAssignment(
    ticketId: string,
    input: Parameters<SuperAgentEngine['reportAssignment']>[1],
    assignmentId?: string,
    workerSessionId?: string,
  ): ReturnType<SuperAgentEngine['reportAssignment']> {
    return this.engine.reportAssignment(ticketId, input, assignmentId, workerSessionId);
  }

  closeTicket(
    ticketId: string,
    input: Parameters<SuperAgentEngine['closeTicket']>[1],
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    return this.engine.closeTicket(ticketId, input, assignmentId, workerSessionId);
  }

  acceptTicket(
    ticketId: string,
    reason?: string,
    options?: SuperAgentAcceptOptions,
  ): Promise<SuperAgentAcceptResult> {
    return this.engine.acceptTicket(ticketId, reason, options);
  }

  canRouteEvaluation(sessionId: string, evaluationId: string): boolean {
    return this.engine.canRouteEvaluation(sessionId, evaluationId);
  }

  submitAssessment(
    evaluationId: string,
    assessment: Parameters<SuperAgentEngine['submitAssessment']>[1],
  ): Promise<SuperAgentAssessmentResult> {
    return this.engine.submitAssessment(evaluationId, assessment);
  }

  private tick(task: () => Promise<void>): Promise<void> {
    const run = this.tickTail.then(task, task).catch((error: unknown) => {
      this.lastError = messageOf(error);
    });
    this.tickTail = run;
    return run;
  }

  private async pollAll(): Promise<void> {
    if (this.stopped || this.engine.isPaused()) return;
    for (const source of this.engine.sourceViews()) {
      if (!source.enabled) continue;
      await this.engine.pollSource(source.id);
    }
  }

  private async drainOnce(): Promise<void> {
    if (this.stopped) return;
    await this.engine.drainEffects();
  }

  private async healthOnce(): Promise<void> {
    if (this.stopped) return;
    await this.cleanupEndedWorktreesOnce();
    await this.engine.checkHealth(this.clock.now());
  }

  private async cleanupEndedWorktreesOnce(): Promise<void> {
    const cleanup = this.cleanup;
    if (cleanup === undefined) return;
    const ended = this.engine.listTicketViews({ stage: 'ended' });
    const present = new Set<string>();
    const pending: SuperAgentEndedTicket[] = [];
    for (const view of ended) {
      const key = cleanupKeyOf(view.ticket.id, view.ticket.ended?.at ?? 0);
      present.add(key);
      if (this.cleanupOffered.has(key)) continue;
      pending.push({
        ticketId: view.ticket.id,
        title: view.ticket.title,
        endedAt: view.ticket.ended?.at ?? 0,
      });
    }
    for (const key of this.cleanupOffered) {
      if (!present.has(key)) this.cleanupOffered.delete(key);
    }
    if (pending.length === 0) return;
    try {
      const report = await cleanup.cleanupEndedTickets(pending);
      if (report.failed === 0) {
        for (const ticket of pending) {
          this.cleanupOffered.add(cleanupKeyOf(ticket.ticketId, ticket.endedAt));
        }
      } else {
        const failed = String(report.failed);
        const offered = String(report.offered);
        this.lastError =
          report.detail ?? `worktree cleanup failed for ${failed} of ${offered} ticket(s)`;
      }
    } catch (error) {
      this.lastError = `worktree cleanup failed: ${messageOf(error)}`;
    }
  }
}

function cleanupKeyOf(ticketId: string, endedAt: number): string {
  return `${ticketId}\u0000${String(endedAt)}`;
}

export function createSuperAgentRuntime(options: SuperAgentRuntimeOptions): SuperAgentRuntime {
  return new SuperAgentRuntime(options);
}
