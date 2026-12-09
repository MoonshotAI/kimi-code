import { randomUUID } from 'node:crypto';

import { collectNotifyBatchForSession } from '../bunny/notifyBatch';
import { normalizeVerdict, normalizeVerdictEvidence } from '../bunny/verdict';
import { assessmentOutcome, type Assessment } from '../core/assessment';
import type {
  ActorRef,
  Attention,
  Decision,
  Effect,
  Evaluation,
  GateScope,
  HealthEntry,
  MandateBasis,
  Policy,
  PullRequestRef,
  Report,
  Strength,
  Space,
  Ticket,
  Trigger,
  WorkingStateEntry,
} from '../core/model';
import {
  allowedSender,
  gate,
  policyOriginOf,
  policyWithOrigin,
  revalidate,
  sameActor,
  type PolicyOrigin,
  type SuperAgentGateResult,
} from '../core/policy';
import { canRetry, ticketStage, type TicketStage } from '../core/stage';
import type { SourcePollResult, SourcePullRequestOutcome } from '../sources/kind';
import {
  createInitialState,
  createSourceState,
  type PullRequestOutcome,
  type SourceCursor,
  type SuperAgentState,
} from '../store/state';
import type { SuperAgentStore } from '../store/store';

import {
  encodeEngineEvent,
  reduceEngineEvent,
  replayEngineEvents,
  type SuperAgentEngineEvent,
} from './events';
import type {
  SuperAgentAcceptOptions,
  SuperAgentAcceptResult,
  SuperAgentAssessmentResult,
  SuperAgentCloseInput,
  SuperAgentDispatchInput,
  SuperAgentDispatchResult,
  SuperAgentDrainResult,
  SuperAgentEngineOptions,
  SuperAgentHealthCheck,
  SuperAgentIds,
  SuperAgentIntakeResult,
  SuperAgentPollSummary,
  SuperAgentPolicyChange,
  SuperAgentReportInput,
  SuperAgentReportResult,
  SuperAgentPullRequestInput,
  SuperAgentRouterStopResult,
  SuperAgentSessionHost,
  SuperAgentSettings,
  SuperAgentSourceDefinition,
  SuperAgentSourceHost,
  SuperAgentSourceView,
  SuperAgentSpaceContextResult,
  SuperAgentSpaceCreateInput,
  SuperAgentSpaceUpdateInput,
  SuperAgentSpaceView,
  SuperAgentSpaceWriteResult,
  SuperAgentStatusCounts,
  SuperAgentTicketFilter,
  SuperAgentTicketView,
  SuperAgentWorkingStateInput,
} from './ports';
import { NotifiedTickets } from './notices';
import { RoutableEvaluations } from './routing';
import {
  ENGINE_HEALTH_KEY,
  JOURNAL_HEALTH_KEY,
  RECOVERY_NOTE,
  ROUTER_HEALTH_KEY,
  appendReportHistory,
  assessPayloadOf,
  backoffDelay,
  healthKeyOf,
  isPermanentWorkerFailure,
  isRetryableFailure,
  liveTicketOn,
  mandateScopeOf,
  messageOf,
  normalizePullRequestRef,
  pullRequestThreadKey,
  renderAnswer,
  renderAssignment,
  renderAttentionFollowUp,
  renderCandidate,
  renderCloseReply,
  renderCoordinatorNotice,
  renderDelivery,
  renderFollowUpNotice,
  renderInactiveWorkerQuestion,
  renderPolicyNotice,
  renderPullRequestEnd,
  renderReportReply,
  renderResume,
  renderSpaceContext,
  resolveSettings,
  retryAfterOf,
  runningWorkers,
  sourceInfoOf,
  strongestStrength,
  strongOf,
  threadEffectKey,
  threadOf,
  ticketsOnThread,
  ticketEffectKey,
  ticketIdOf,
  titleOf,
  triggerKeyOf,
  withPendingInputs,
  workerSessionOf,
  workingStateFor,
} from './support';

export type SuperAgentReplyPurpose = 'acknowledgement' | 'answer' | 'result';

export type SuperAgentEngineErrorCode =
  | 'superagent.not_started'
  | 'superagent.stopped'
  | 'superagent.broken'
  | 'superagent.unknown_source'
  | 'superagent.report_question_required'
  | 'superagent.report_invalid_pull_request'
  | 'superagent.stale_assignment';

export class SuperAgentEngineError extends Error {
  readonly code: SuperAgentEngineErrorCode;

  constructor(code: SuperAgentEngineErrorCode, message: string) {
    super(message);
    this.name = 'SuperAgentEngineError';
    this.code = code;
  }
}

const DEFAULTS: SuperAgentSettings = {
  workspaceId: '',
  maxWorkers: 3,
  reviewReady: false,
  maxEvaluationAttempts: 3,
  maxEffectAttempts: 5,
  maxReplyAttempts: 8,
  evaluationTimeoutMs: 10 * 60 * 1_000,
  busyRetryMs: 1_000,
  slotRetryMs: 5_000,
  effectBaseDelayMs: 2_000,
  effectMaxDelayMs: 60_000,
  replyBaseDelayMs: 5_000,
  replyMaxDelayMs: 300_000,
  dedupeLimit: 4_096,
  sourceStaleMs: 90_000,
  workerInactiveMs: 15 * 60 * 1_000,
  attentionTtlMs: 24 * 60 * 60 * 1_000,
  maxEndedTickets: 200,
  maxDecidedEvaluations: 200,
  maxAttentions: 200,
  maxHealthEntries: 200,
  healthRetentionMs: 7 * 24 * 60 * 60 * 1_000,
};

const SOURCE_FAILURE_THRESHOLD = 3;
const MAX_EFFECTS_PER_RUN = 64;
const SPACE_NAME_MAX = 80;
const SPACE_GOAL_MAX = 500;
const SPACE_CONTEXT_MAX = 4_000;
const SPACE_PROJECT_MAX = 200;
const SPACE_PROJECTS_MAX = 20;

interface AcceptDraft {
  readonly title: string;
  readonly scope: string;
  readonly strength: Strength;
  readonly rules: readonly string[];
  readonly actor: ActorRef;
  readonly source: string;
  readonly basis: MandateBasis;
  readonly threadKey: string;
  readonly request: string;
  readonly triggers: readonly Trigger[];
  readonly evaluationId?: string;
  readonly dispatchSessionId?: string;
  readonly spaceId?: string;
  readonly decision: Decision;
}

type EffectStep =
  | { readonly status: 'handled' }
  | { readonly status: 'submitted' }
  | { readonly status: 'deferred'; readonly retryAfterMs: number }
  | {
      readonly status: 'retried';
      readonly retryAfterMs: number;
      readonly error: string;
      readonly maxAttempts?: number;
      readonly permanent?: boolean;
    };

export class SuperAgentEngine {
  private readonly settings: SuperAgentSettings;
  private readonly store: SuperAgentStore;
  private readonly sessions: SuperAgentSessionHost;
  private readonly sources: SuperAgentSourceHost;
  private readonly clock: { now(): number };
  private readonly ids: SuperAgentIds;
  private readonly initialPolicy: Policy | undefined;
  private readonly dedupe = new Set<string>();
  private readonly routable = new RoutableEvaluations();
  private readonly notified = new NotifiedTickets();
  private state: SuperAgentState;
  private tail: Promise<unknown> = Promise.resolve();
  private started = false;
  private closed = false;
  private pausedFlag = false;
  private broken: string | undefined;
  private batchingSaves = false;
  private saveDeferred = false;

  constructor(options: SuperAgentEngineOptions) {
    if (options.workspaceId.trim().length === 0) {
      throw new TypeError('superagent workspaceId must not be empty');
    }
    const policy =
      options.policy === undefined ? undefined : policyWithOrigin(options.policy, 'config');
    this.settings = resolveSettings(options, DEFAULTS);
    this.initialPolicy = policy;
    this.store = options.store;
    this.sessions = options.sessions;
    this.sources = options.sources;
    this.clock = options.clock ?? { now: () => Date.now() };
    this.ids = options.ids ?? { next: (prefix: string) => `${prefix}_${randomToken()}` };
    this.state = createInitialState(policy);
  }

  async start(): Promise<void> {
    if (this.started) return;
    await this.enqueue(async () => {
      if (this.started) return;
      const loaded = await this.store.load();
      const replay = replayEngineEvents(loaded.state, loaded.replayed);
      this.state = replay.state;
      this.ids.seed?.(existingIdsOf(this.state));
      this.seedDedupe();
      const events: SuperAgentEngineEvent[] = [];
      if (replay.skipped.length > 0) {
        events.push({
          type: 'health.updated',
          entry: {
            key: JOURNAL_HEALTH_KEY,
            state: 'error',
            detail: `skipped journal frames: ${replay.skipped.join(', ')}`,
            at: this.clock.now(),
          },
        });
      }
      if (loaded.journalError !== undefined) {
        events.push({
          type: 'health.updated',
          entry: {
            key: JOURNAL_HEALTH_KEY,
            state: 'error',
            detail: `journal rotation: ${loaded.journalError}`,
            at: this.clock.now(),
          },
        });
      }
      this.seedPolicyInto(events);
      this.reconcileSourcesInto(events);
      this.pruneEffectsInto(events);
      this.recoverAssignmentsInto(events);
      this.pruneRetentionInto(events, this.now());
      await this.commitBoot(events);
      this.started = true;
    });
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.tail;
  }

  snapshot(): SuperAgentState {
    return this.state;
  }

  settingsSnapshot(): SuperAgentSettings {
    return this.settings;
  }

  policy(): Policy {
    return this.state.policy;
  }

  canRouteEvaluation(sessionId: string, evaluationId: string): boolean {
    return this.routable.canRoute(sessionId, evaluationId);
  }

  isPaused(): boolean {
    return this.pausedFlag;
  }

  pause(): void {
    this.pausedFlag = true;
  }

  resume(): void {
    this.pausedFlag = false;
  }

  healthReport(): { readonly ok: boolean; readonly entries: readonly HealthEntry[] } {
    const entries = Object.values(this.state.health).toSorted((left, right) =>
      left.key.localeCompare(right.key),
    );
    if (this.broken !== undefined) {
      entries.push({
        key: ENGINE_HEALTH_KEY,
        state: 'error',
        detail: `the engine stopped accepting changes after a failed commit: ${this.broken}`,
        at: this.now(),
      });
    }
    return { ok: entries.every((entry) => entry.state === 'ready'), entries };
  }

  sourceViews(): readonly SuperAgentSourceView[] {
    return Object.values(this.state.sources)
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((source) => ({
        id: source.id,
        kind: source.kind,
        enabled: source.enabled,
        failures: source.failures,
        ...(source.lastPolledAt === undefined ? {} : { lastPolledAt: source.lastPolledAt }),
        ...(source.lastError === undefined ? {} : { lastError: source.lastError }),
        ...(source.cursor === undefined ? {} : { cursor: source.cursor }),
      }));
  }

  ticketView(ticketId: string): SuperAgentTicketView | undefined {
    const ticket = this.state.tickets[ticketId];
    return ticket === undefined ? undefined : { ticket, stage: ticketStage(ticket) };
  }

  listTicketViews(filter: SuperAgentTicketFilter = {}): readonly SuperAgentTicketView[] {
    const views = Object.values(this.state.tickets)
      .toSorted((left, right) => right.updatedAt - left.updatedAt)
      .map((ticket) => ({ ticket, stage: ticketStage(ticket) }))
      .filter((view) => filter.stage === undefined || view.stage.stage === filter.stage)
      .filter((view) => filter.action === undefined || stageActionOf(view.stage) === filter.action)
      .filter(
        (view) => filter.spaceId === undefined || view.ticket.spaceId === filter.spaceId,
      )
      .filter(
        (view) =>
          filter.attentionOnly !== true ||
          (view.ticket.ended === undefined && view.ticket.attention?.status === 'pending'),
      );
    return filter.limit === undefined ? views : views.slice(0, filter.limit);
  }

  statusCounts(): SuperAgentStatusCounts {
    let open = 0;
    let ended = 0;
    let attention = 0;
    let review = 0;
    let working = 0;
    let idle = 0;
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.ended !== undefined) {
        ended += 1;
        continue;
      }
      open += 1;
      const stage = ticketStage(ticket);
      if (ticket.attention?.status === 'pending') attention += 1;
      if (stage.stage === 'person' && stage.action === 'review') review += 1;
      if (stage.stage === 'working') working += 1;
      if (stage.stage === 'idle') idle += 1;
    }
    return { open, ended, attention, review, working, idle };
  }

  addSource(definition: SuperAgentSourceDefinition): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      await this.commit([this.sourceRecordEvent(definition, this.clock.now())]);
    });
  }

  intake(trigger: Trigger, scope?: Partial<GateScope>): Promise<SuperAgentIntakeResult> {
    return this.enqueue(() => this.intakeUnlocked(trigger, scope));
  }

  dispatch(input: SuperAgentDispatchInput): Promise<SuperAgentDispatchResult> {
    return this.enqueue(() => this.dispatchUnlocked(input));
  }

  createSpace(input: SuperAgentSpaceCreateInput): Promise<SuperAgentSpaceWriteResult> {
    return this.enqueue(() => this.createSpaceUnlocked(input));
  }

  updateSpace(spaceId: string, input: SuperAgentSpaceUpdateInput): Promise<SuperAgentSpaceWriteResult> {
    return this.enqueue(() => this.updateSpaceUnlocked(spaceId, input));
  }

  spaces(): readonly SuperAgentSpaceView[] {
    return Object.values(this.state.spaces)
      .toSorted(
        (left, right) =>
          left.createdAt - right.createdAt || left.id.localeCompare(right.id),
      )
      .map((space) => this.spaceViewOf(space));
  }

  space(spaceId: string): SuperAgentSpaceView | undefined {
    const space = this.state.spaces[spaceId];
    return space === undefined ? undefined : this.spaceViewOf(space);
  }

  spaceContext(spaceId: string): SuperAgentSpaceContextResult {
    const space = this.state.spaces[spaceId];
    if (space === undefined) return { status: 'refused', reason: 'unknown' };
    return {
      status: 'read',
      ...(space.context === undefined ? {} : { context: space.context }),
      revision: this.spaceRevisionOf(space),
    };
  }

  writeSpaceContext(
    spaceId: string,
    context: string,
    revision: string,
  ): Promise<SuperAgentSpaceContextResult> {
    return this.enqueue(() => this.writeSpaceContextUnlocked(spaceId, context, revision));
  }

  private spaceViewOf(space: Space): SuperAgentSpaceView {
    let open = 0;
    let ended = 0;
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.spaceId !== space.id) continue;
      if (ticket.ended === undefined) open += 1;
      else ended += 1;
    }
    return { space, counts: { open, ended } };
  }

  private resolveSpaceRef(ref: string): Space | undefined {
    const key = ref.trim();
    if (key.length === 0) return undefined;
    const direct = this.state.spaces[key];
    if (direct !== undefined) return direct;
    const folded = key.toLowerCase();
    return Object.values(this.state.spaces).find(
      (space) => space.name.trim().toLowerCase() === folded,
    );
  }

  private async dispatchUnlocked(
    input: SuperAgentDispatchInput,
  ): Promise<SuperAgentDispatchResult> {
    if (!this.started) return { status: 'refused', reason: 'not_started' };
    this.assertOpen();
    const title = input.title.trim();
    const scope = input.scope.trim();
    const instruction = input.instruction.trim();
    if (title.length === 0 || scope.length === 0 || instruction.length === 0) {
      return { status: 'refused', reason: 'invalid' };
    }
    if (this.pausedFlag) return { status: 'refused', reason: 'paused' };
    const spaceRef = input.space?.trim() ?? '';
    const space = spaceRef.length === 0 ? undefined : this.resolveSpaceRef(spaceRef);
    if (spaceRef.length > 0 && space === undefined) {
      return { status: 'refused', reason: 'unknown-space' };
    }
    const threadKey = `${input.actor.source}:${input.actor.id}:${this.ids.next('thread')}`;
    const dispatchSessionId = input.sessionId?.trim();
    const accepted = await this.acceptUnlocked(
      {
        title,
        scope,
        strength: 'explicit',
        rules: [],
        actor: input.actor,
        source: input.actor.source,
        basis: { via: 'operator', addressed: 'direct', sender: input.actor.id },
        threadKey,
        request: instruction,
        triggers: [],
        ...(dispatchSessionId === undefined || dispatchSessionId.length === 0
          ? {}
          : { dispatchSessionId }),
        ...(space === undefined ? {} : { spaceId: space.id }),
        decision: { kind: 'accept', title, scope, reason: 'operator-dispatch', rules: [] },
      },
      this.now(),
    );
    return {
      status: 'dispatched',
      ticketId: accepted.ticket.id,
      stage: ticketStage(accepted.ticket),
    };
  }

  submitAssessment(
    evaluationId: string,
    assessment: Assessment,
  ): Promise<SuperAgentAssessmentResult> {
    return this.enqueue(() => this.submitAssessmentUnlocked(evaluationId, assessment));
  }

  drainEffects(now: number = this.clock.now()): Promise<SuperAgentDrainResult> {
    return this.enqueue(() => this.drainUnlocked(now));
  }

  checkHealth(now: number = this.clock.now()): Promise<SuperAgentHealthCheck> {
    return this.enqueue(() => this.checkHealthUnlocked(now));
  }

  pollSource(sourceId: string): Promise<SuperAgentPollSummary> {
    return this.enqueue(() => this.pollSourceUnlocked(sourceId));
  }

  noteSourceCursor(sourceId: string, cursor: SourceCursor): Promise<boolean> {
    return this.enqueue(() => this.noteSourceCursorUnlocked(sourceId, cursor));
  }

  reportAssignment(
    ticketId: string,
    input: SuperAgentReportInput,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<SuperAgentReportResult> {
    return this.enqueue(() => this.reportUnlocked(ticketId, input, assignmentId, workerSessionId));
  }

  replyTicket(
    ticketId: string,
    text: string,
    purpose: SuperAgentReplyPurpose = 'acknowledgement',
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    return this.enqueue(() =>
      this.replyUnlocked(ticketId, text, purpose, assignmentId, workerSessionId),
    );
  }

  stopTicket(ticketId: string, reason = 'stopped by a person'): Promise<boolean> {
    return this.enqueue(() => this.stopUnlocked(ticketId, reason));
  }

  stopTicketFromRouter(
    sessionId: string,
    ticketId: string,
    reason: string,
  ): Promise<SuperAgentRouterStopResult> {
    return this.enqueue(() => this.stopFromRouterUnlocked(sessionId, ticketId, reason));
  }

  retryTicket(ticketId: string): Promise<boolean> {
    return this.enqueue(() => this.retryUnlocked(ticketId));
  }

  resumeTicket(ticketId: string): Promise<boolean> {
    return this.enqueue(() => this.resumeTicketUnlocked(ticketId));
  }

  answerAttention(ticketId: string, answer: string, attentionId?: string): Promise<boolean> {
    return this.enqueue(() => this.answerUnlocked(ticketId, answer, attentionId));
  }

  rememberWorkingState(input: SuperAgentWorkingStateInput): Promise<WorkingStateEntry | undefined> {
    return this.enqueue(() => this.rememberWorkingStateUnlocked(input));
  }

  workingState(ticketId?: string): readonly WorkingStateEntry[] {
    const now = this.now();
    if (ticketId === undefined) {
      return Object.values(this.state.workingState)
        .filter((entry) => entry.status === 'active')
        .filter((entry) => entry.expiresAt === undefined || entry.expiresAt > now)
        .toSorted(
          (left, right) =>
            left.createdAt - right.createdAt || left.id.localeCompare(right.id),
        );
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined) return [];
    return workingStateFor(
      this.state.workingState,
      ticket,
      ticket.subscriptions[0] ?? '',
      now,
    );
  }

  closeWorkingState(entryId: string): Promise<boolean> {
    return this.enqueue(() => this.closeWorkingStateUnlocked(entryId));
  }

  closeTicket(
    ticketId: string,
    input: SuperAgentCloseInput,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    return this.enqueue(() => this.closeUnlocked(ticketId, input, assignmentId, workerSessionId));
  }

  acceptTicket(
    ticketId: string,
    reason?: string,
    options?: SuperAgentAcceptOptions,
  ): Promise<SuperAgentAcceptResult> {
    return this.enqueue(() => this.acceptTicketUnlocked(ticketId, reason, options));
  }

  policyChanged(policy: Policy, origin: PolicyOrigin = 'api'): Promise<SuperAgentPolicyChange> {
    return this.enqueue(() => this.policyChangedUnlocked(policy, origin));
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation, operation);
    this.tail = run.catch(() => null);
    return run;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new SuperAgentEngineError(
        'superagent.stopped',
        `the superagent engine for ${this.settings.workspaceId} is stopped`,
      );
    }
    if (this.broken !== undefined) {
      throw new SuperAgentEngineError(
        'superagent.broken',
        `the superagent engine for ${this.settings.workspaceId} stopped accepting changes after a failed commit: ${this.broken}`,
      );
    }
    if (!this.started) {
      throw new SuperAgentEngineError(
        'superagent.not_started',
        `the superagent engine for ${this.settings.workspaceId} has not been started`,
      );
    }
  }

  private assertAssignment(
    ticket: Ticket,
    ticketId: string,
    assignmentId: string | undefined,
  ): void {
    if (assignmentId === undefined || assignmentId.length === 0) return;
    const current = ticket.assignment?.id;
    if (current === assignmentId) return;
    throw new SuperAgentEngineError(
      'superagent.stale_assignment',
      `the call for ${ticketId} came from assignment ${assignmentId}, but the ticket is bound to ${current ?? 'no assignment'}`,
    );
  }

  private assertWorkerSession(
    ticket: Ticket,
    ticketId: string,
    workerSessionId: string | undefined,
  ): void {
    if (workerSessionId === undefined || workerSessionId.length === 0) return;
    const current = ticket.assignment?.workerSessionId;
    if (current === workerSessionId) return;
    const bound = current === undefined || current.length === 0 ? 'no worker session' : current;
    throw new SuperAgentEngineError(
      'superagent.stale_assignment',
      `the call for ${ticketId} came from session ${workerSessionId}, but the ticket is bound to worker session ${bound}`,
    );
  }

  private now(): number {
    return this.clock.now();
  }

  private async applyEvents(events: readonly SuperAgentEngineEvent[]): Promise<void> {
    for (const event of events) {
      const frame = await this.store.appendEvent(event.type, encodeEngineEvent(event));
      this.state = {
        ...reduceEngineEvent(this.state, event),
        lastEventSeq: Math.max(this.state.lastEventSeq, frame.seq),
      };
    }
  }

  private applyInMemory(events: readonly SuperAgentEngineEvent[]): void {
    for (const event of events) {
      this.state = reduceEngineEvent(this.state, event);
    }
  }

  private async commit(events: readonly SuperAgentEngineEvent[]): Promise<void> {
    try {
      await this.applyEvents(events);
      await this.persistState();
    } catch (error) {
      this.broken = messageOf(error);
      throw error;
    }
  }

  private async persistState(): Promise<void> {
    if (this.batchingSaves) {
      this.saveDeferred = true;
      return;
    }
    this.saveDeferred = false;
    await this.store.save(this.state);
  }

  private async flushDeferredState(): Promise<void> {
    if (!this.saveDeferred) return;
    this.saveDeferred = false;
    await this.store.save(this.state);
  }

  private async commitBoot(events: readonly SuperAgentEngineEvent[]): Promise<void> {
    await this.applyEvents(events);
    await this.store.save(this.state);
  }

  private healthRemoval(key: string): SuperAgentEngineEvent[] {
    return this.state.health[key] === undefined ? [] : [{ type: 'health.removed', key }];
  }

  private attentionHealthRemoval(attention: Attention | undefined): SuperAgentEngineEvent[] {
    return attention === undefined ? [] : this.healthRemoval(`attention:${attention.id}`);
  }

  private effectHealthKeyFor(kind: Effect['kind'], ticketId: string | undefined): string {
    return healthKeyOf('effect', ticketId === undefined ? kind : `${kind}:${ticketId}`);
  }

  private effectHealthRemoval(effect: Effect): SuperAgentEngineEvent[] {
    const key = this.effectHealthKeyFor(effect.kind, ticketIdOf(effect));
    const entry = this.state.health[key];
    if (entry?.state !== 'error' || !entry.detail.startsWith(`${effect.id}:`)) return [];
    return [{ type: 'health.removed', key }];
  }

  private pruneRetentionInto(events: SuperAgentEngineEvent[], now: number): void {
    const ended = Object.values(this.state.tickets)
      .filter((ticket) => ticket.ended !== undefined)
      .toSorted(
        (left, right) =>
          (left.ended?.at ?? 0) - (right.ended?.at ?? 0) || left.id.localeCompare(right.id),
      );
    const staleTickets = ended.slice(0, Math.max(0, ended.length - this.settings.maxEndedTickets));
    for (const ticket of staleTickets) {
      events.push({ type: 'ticket.removed', ticketId: ticket.id });
      events.push({ type: 'pull_request.outcome', ticketId: ticket.id });
      for (const effect of Object.values(this.state.effects)) {
        if (effect.payload['ticketId'] === ticket.id) {
          events.push({ type: 'effect.removed', effectId: effect.id });
        }
      }
    }
    const decided = Object.keys(this.state.evaluations).filter(
      (id) => this.state.evaluations[id]?.state === 'decided',
    );
    const staleEvaluations = Math.max(0, decided.length - this.settings.maxDecidedEvaluations);
    for (const id of decided.slice(0, staleEvaluations)) {
      events.push({ type: 'evaluation.removed', evaluationId: id });
    }
    const settled = Object.values(this.state.attentions)
      .filter((attention) => attention.status !== 'pending')
      .toSorted((left, right) => left.since - right.since || left.id.localeCompare(right.id));
    const staleAttentions = Math.max(0, settled.length - this.settings.maxAttentions);
    for (const attention of settled.slice(0, staleAttentions)) {
      events.push({ type: 'attention.removed', attentionId: attention.id });
    }
    const health = Object.values(this.state.health).toSorted(
      (left, right) => left.at - right.at || left.key.localeCompare(right.key),
    );
    const removals = new Set<string>();
    for (const entry of health) {
      if (now - entry.at > this.settings.healthRetentionMs) removals.add(entry.key);
    }
    const excess = Math.max(0, health.length - this.settings.maxHealthEntries);
    for (const entry of health.slice(0, excess)) removals.add(entry.key);
    for (const key of removals) events.push({ type: 'health.removed', key });
  }

  private seedDedupe(): void {
    for (const key of Object.keys(this.state.seenTriggers)) this.rememberKey(key);
    for (const evaluation of Object.values(this.state.evaluations)) {
      for (const triggerId of evaluation.triggerIds) this.rememberKey(triggerId);
    }
  }

  private remember(trigger: Trigger): void {
    this.rememberKey(triggerKeyOf(trigger));
    this.rememberKey(trigger.id);
  }

  private async rememberTrigger(trigger: Trigger): Promise<void> {
    this.remember(trigger);
    const key = triggerKeyOf(trigger);
    if (this.state.seenTriggers[key] !== undefined) return;
    await this.commit([{ type: 'trigger.remembered', triggers: [{ key, at: this.now() }] }]);
  }

  private rememberKey(key: string): void {
    if (key.length === 0) return;
    this.dedupe.delete(key);
    this.dedupe.add(key);
    while (this.dedupe.size > this.settings.dedupeLimit) {
      const oldest = this.dedupe.values().next().value;
      if (oldest === undefined) break;
      this.dedupe.delete(oldest);
    }
  }

  private known(trigger: Trigger): boolean {
    const key = triggerKeyOf(trigger);
    return (
      this.dedupe.has(key) ||
      this.dedupe.has(trigger.id) ||
      this.state.seenTriggers[key] !== undefined
    );
  }

  private async noteSourceCursorUnlocked(
    sourceId: string,
    cursor: SourceCursor,
  ): Promise<boolean> {
    this.assertOpen();
    const source = this.state.sources[sourceId];
    if (source === undefined) return false;
    if (JSON.stringify(source.cursor ?? {}) === JSON.stringify(cursor)) return false;
    await this.commit([
      { type: 'source.cursor', source: { ...source, cursor, updatedAt: this.now() } },
    ]);
    return true;
  }

  private sourceRecordEvent(
    definition: SuperAgentSourceDefinition,
    now: number,
  ): SuperAgentEngineEvent {
    const existing = this.state.sources[definition.id];
    const enabled = definition.enabled ?? true;
    if (existing === undefined) {
      return {
        type: 'source.recorded',
        source: createSourceState({
          id: definition.id,
          kind: definition.kind,
          config: definition.config,
          enabled,
          now,
        }),
      };
    }
    return {
      type: 'source.recorded',
      source: { ...existing, kind: definition.kind, config: definition.config, enabled, updatedAt: now },
    };
  }

  private seedPolicyInto(events: SuperAgentEngineEvent[]): void {
    const policy = this.initialPolicy;
    if (policy === undefined || this.state.policy.version === policy.version) return;
    const origin = policyOriginOf(this.state.policy);
    if (origin === 'api') return;
    if (origin === undefined) {
      const untouched =
        this.state.lastEventSeq === 0 &&
        Object.keys(this.state.tickets).length === 0 &&
        Object.keys(this.state.evaluations).length === 0 &&
        Object.keys(this.state.sources).length === 0;
      if (!untouched) return;
    }
    events.push({ type: 'policy.updated', policy });
  }

  private reconcileSourcesInto(events: SuperAgentEngineEvent[]): void {
    let definitions: readonly SuperAgentSourceDefinition[];
    try {
      definitions = this.sources.list();
    } catch {
      return;
    }
    const now = this.now();
    for (const definition of definitions) {
      const existing = this.state.sources[definition.id];
      const enabled = definition.enabled ?? true;
      if (
        existing !== undefined &&
        existing.kind === definition.kind &&
        existing.enabled === enabled &&
        JSON.stringify(existing.config) === JSON.stringify(definition.config)
      ) {
        continue;
      }
      events.push(this.sourceRecordEvent(definition, now));
    }
  }

  private effectOrphaned(effect: Effect): boolean {
    switch (effect.kind) {
      case 'assess': {
        const payload = assessPayloadOf(effect);
        if (payload === undefined) return true;
        const evaluation = this.state.evaluations[payload.evaluationId];
        return evaluation === undefined || evaluation.state === 'decided';
      }
      case 'launch':
      case 'deliver':
      case 'resume': {
        const ticketId = ticketIdOf(effect);
        if (ticketId === undefined) return true;
        const ticket = this.state.tickets[ticketId];
        return ticket === undefined || ticket.ended !== undefined;
      }
      case 'notify':
      case 'reply': {
        const ticketId = ticketIdOf(effect);
        return ticketId === undefined || this.state.tickets[ticketId] === undefined;
      }
    }
  }

  private pruneEffectsInto(events: SuperAgentEngineEvent[]): void {
    for (const effect of Object.values(this.state.effects)) {
      if (!this.effectOrphaned(effect)) continue;
      events.push({ type: 'effect.removed', effectId: effect.id });
      events.push(...this.effectHealthRemoval(effect));
    }
  }

  private recoverAssignmentsInto(events: SuperAgentEngineEvent[]): void {
    const now = this.now();
    let policy = this.state.policy;
    const sources = { ...this.state.sources };
    for (const event of events) {
      if (event.type === 'policy.updated') policy = event.policy;
      if (
        event.type === 'source.recorded' ||
        event.type === 'source.polled' ||
        event.type === 'source.failed'
      ) {
        sources[event.source.id] = event.source;
      }
    }
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.ended !== undefined) continue;
      const assignment = ticket.assignment;
      if (assignment === undefined || assignment.state !== 'running') continue;
      const listened = sources[ticket.mandate.source]?.enabled === true;
      if (!revalidate(policy, ticket.mandate, mandateScopeOf(policy, ticket, listened))) {
        events.push({
          type: 'ticket.updated',
          ticket: {
            ...ticket,
            updatedAt: now,
            assignment: { ...assignment, state: 'ended', endedAt: now },
          },
        });
        for (const effect of Object.values(this.state.effects)) {
          if (effect.kind !== 'launch' || effect.payload['ticketId'] !== ticket.id) continue;
          events.push({ type: 'effect.removed', effectId: effect.id });
          events.push(...this.effectHealthRemoval(effect));
        }
        events.push({
          type: 'health.updated',
          entry: {
            key: this.effectHealthKeyFor('launch', ticket.id),
            state: 'error',
            detail: `${ticket.id}: the mandate no longer revalidates under policy ${policy.version}, so the recovered assignment was not launched`,
            at: now,
          },
        });
        continue;
      }
      const pending = Object.values(this.state.effects).some(
        (effect) =>
          effect.kind === 'launch' &&
          effect.payload['ticketId'] === ticket.id &&
          effect.payload['assignmentId'] === assignment.id,
      );
      if (pending) continue;
      const recovered: Ticket = {
        ...ticket,
        updatedAt: now,
        assignment: { ...assignment, state: 'pending' },
      };
      events.push({
        type: 'ticket.updated',
        ticket: recovered,
        effects: [this.launchEffect(recovered, assignment.id, RECOVERY_NOTE, true, now)],
      });
    }
  }

  private gateScopeOf(trigger: Trigger, override?: Partial<GateScope>): GateScope {
    const source = this.state.sources[trigger.source];
    const enabled = source?.enabled === true;
    const row = rowOf(trigger);
    const merged: GateScope = {
      listened: enabled,
      observed: enabled,
      ...(row === undefined ? {} : { row }),
    };
    if (override === undefined) return merged;
    return {
      listened: override.listened ?? merged.listened,
      observed: override.observed ?? merged.observed,
      ...(override.scopeId ?? merged.scopeId) === undefined
        ? {}
        : { scopeId: override.scopeId ?? merged.scopeId },
      ...(override.row ?? merged.row) === undefined ? {} : { row: override.row ?? merged.row },
    };
  }

  private revalidatesWith(policy: Policy, ticket: Ticket): boolean {
    const source = this.state.sources[ticket.mandate.source];
    return revalidate(policy, ticket.mandate, mandateScopeOf(policy, ticket, source?.enabled === true));
  }

  private revalidates(ticket: Ticket): boolean {
    return this.revalidatesWith(this.state.policy, ticket);
  }

  private pullRequestRefOf(
    ticket: Ticket,
    input: SuperAgentPullRequestInput | string,
  ): PullRequestRef {
    const source = this.state.sources[ticket.mandate.source];
    const fallbackRepo =
      source !== undefined && typeof source.config['repo'] === 'string'
        ? source.config['repo']
        : undefined;
    try {
      return normalizePullRequestRef(input, fallbackRepo);
    } catch (error) {
      throw new SuperAgentEngineError(
        'superagent.report_invalid_pull_request',
        `the pull request reference for ${ticket.id} is invalid: ${messageOf(error)}`,
      );
    }
  }

  private bindPullRequest(ticket: Ticket, pullRequest: PullRequestRef): Ticket {
    const threadKey = pullRequestThreadKey(pullRequest);
    const subscriptions = ticket.subscriptions.includes(threadKey)
      ? ticket.subscriptions
      : [...ticket.subscriptions, threadKey];
    return { ...ticket, pullRequest, subscriptions };
  }

  private async intakeUnlocked(
    trigger: Trigger,
    scope?: Partial<GateScope>,
  ): Promise<SuperAgentIntakeResult> {
    this.assertOpen();
    if (this.known(trigger)) return { outcome: 'deduped', threadKey: trigger.threadKey };
    if (this.pausedFlag) return { outcome: 'paused', threadKey: trigger.threadKey };
    const tickets = ticketsOnThread(this.state.tickets, trigger.threadKey);
    const gateScope = this.gateScopeOf(trigger, scope);
    const verdict: SuperAgentGateResult = gate(
      this.state.policy,
      trigger,
      threadOf(trigger.threadKey, trigger.source, tickets),
      tickets,
      gateScope,
    );
    if (!verdict.admissible) {
      await this.rememberTrigger(trigger);
      return { outcome: 'rejected', reason: verdict.reason, threadKey: trigger.threadKey };
    }
    const now = this.now();
    const live = tickets.filter((ticket) => ticket.ended === undefined);
    const target = live.at(-1);
    if (target !== undefined) {
      const delivered = await this.deliverUnlocked(target, trigger, now);
      await this.rememberTrigger(trigger);
      if (delivered === 'refused') {
        return {
          outcome: 'rejected',
          reason: 'mandate_revoked',
          ticketId: target.id,
          threadKey: trigger.threadKey,
        };
      }
      if (trigger.human) await this.notifyFollowUp(target, trigger, now);
      return { outcome: 'delivered', ticketId: target.id, threadKey: trigger.threadKey };
    }
    const ended = tickets.findLast((ticket) => ticket.ended !== undefined);
    if (ended?.ended?.outcome === 'stopped') {
      await this.rememberTrigger(trigger);
      return {
        outcome: 'ignored',
        reason: 'stopped',
        ticketId: ended.id,
        threadKey: trigger.threadKey,
      };
    }
    if (
      ended !== undefined &&
      verdict.strength === 'explicit' &&
      this.revalidatesWith(this.state.policy, ended)
    ) {
      const reopened = await this.reopenUnlocked(ended, trigger, now);
      await this.rememberTrigger(trigger);
      return { outcome: 'resumed', ticketId: reopened.id, threadKey: trigger.threadKey };
    }
    if (verdict.strength === 'explicit') {
      const scopeName = gateScope.scopeId ?? trigger.threadKey;
      const accepted = await this.acceptUnlocked(
        {
          title: titleOf(trigger.body),
          scope: scopeName,
          strength: 'explicit',
          rules: [],
          actor: trigger.actor,
          source: trigger.source,
          basis: verdict.basis,
          threadKey: trigger.threadKey,
          request: trigger.body,
          triggers: [trigger],
          decision: {
            kind: 'accept',
            title: titleOf(trigger.body),
            scope: scopeName,
            reason: 'explicit',
            rules: [],
          },
        },
        now,
      );
      await this.rememberTrigger(trigger);
      return {
        outcome: accepted.kind === 'accepted' ? 'accepted' : 'delivered',
        ticketId: accepted.ticket.id,
        threadKey: trigger.threadKey,
      };
    }
    const evaluationId = await this.queueEvaluationUnlocked(
      trigger,
      this.gateScopeOf(trigger, scope),
      verdict,
      now,
    );
    await this.rememberTrigger(trigger);
    return {
      outcome: 'evaluated',
      evaluationId,
      threadKey: trigger.threadKey,
    };
  }

  private activeEvaluationsOn(threadKey: string): readonly Evaluation[] {
    return Object.values(this.state.evaluations).filter(
      (evaluation) => evaluation.threadKey === threadKey && evaluation.state !== 'decided',
    );
  }

  private effectForEvaluation(evaluationId: string): Effect | undefined {
    return Object.values(this.state.effects).find((effect) => {
      if (effect.kind !== 'assess') return false;
      return effect.payload['evaluationId'] === evaluationId;
    });
  }

  private async queueEvaluationUnlocked(
    trigger: Trigger,
    scope: GateScope,
    verdict: Extract<SuperAgentGateResult, { admissible: true }>,
    now: number,
  ): Promise<string> {
    const active = this.activeEvaluationsOn(trigger.threadKey);
    const pending = active.find((evaluation) => evaluation.state === 'queued');
    if (pending !== undefined) {
      const effect = this.effectForEvaluation(pending.id);
      const payload = effect === undefined ? undefined : assessPayloadOf(effect);
      if (effect !== undefined && payload !== undefined && effect.attempts === 0) {
        const evaluation: Evaluation = {
          ...pending,
          triggerIds: [...pending.triggerIds, trigger.id],
        };
        const nextEffect: Effect = {
          ...effect,
          payload: {
            ...payload,
            strength: strongestStrength(payload.strength, verdict.strength),
            triggers: [...payload.triggers, trigger],
          },
        };
        await this.commit([{ type: 'evaluation.batched', evaluation, effect: nextEffect }]);
        return pending.id;
      }
    }
    const evaluation: Evaluation = {
      id: this.ids.next('evaluation'),
      threadKey: trigger.threadKey,
      triggerIds: [trigger.id],
      state: 'queued',
    };
    const effect: Effect = {
      id: this.ids.next('effect'),
      kind: 'assess',
      key: threadEffectKey(trigger.threadKey),
      payload: {
        evaluationId: evaluation.id,
        threadKey: trigger.threadKey,
        strength: verdict.strength,
        triggers: [trigger],
        scope,
        basis: verdict.basis,
      },
      attempts: 0,
      dueAt: now,
    };
    await this.commit([{ type: 'evaluation.queued', evaluation, effect }]);
    return evaluation.id;
  }

  private newAssignment(ticket: Ticket): {
    readonly id: string;
    readonly workerSessionId: string;
    readonly state: 'pending';
  } {
    return {
      id: this.ids.next('assignment'),
      workerSessionId: ticket.assignment?.workerSessionId ?? '',
      state: 'pending',
    };
  }

  private launchEffect(
    ticket: Ticket,
    assignmentId: string,
    request: string,
    recovered: boolean,
    now: number,
  ): Effect {
    const threadKey = ticket.subscriptions[0] ?? ticket.id;
    return {
      id: this.ids.next('effect'),
      kind: 'launch',
      key: ticketEffectKey(ticket.id),
      payload: {
        ticketId: ticket.id,
        assignmentId,
        queuedAt: now,
        text: renderAssignment({
          ticket,
          threadKey,
          request,
          workingState: workingStateFor(this.state.workingState, ticket, threadKey, now),
          ...(ticket.spaceId === undefined || this.state.spaces[ticket.spaceId] === undefined
            ? {}
            : { space: this.state.spaces[ticket.spaceId] }),
        }),
        recovered,
      },
      attempts: 0,
      dueAt: now,
    };
  }

  private deliverEffect(ticket: Ticket, text: string, now: number): Effect {
    return {
      id: this.ids.next('effect'),
      kind: 'deliver',
      key: ticketEffectKey(ticket.id),
      payload: { ticketId: ticket.id, text },
      attempts: 0,
      dueAt: now,
    };
  }

  private resumeEffect(
    ticket: Ticket,
    text: string,
    reason: 'human' | 'retry' | 'attention' | 'recovery',
    now: number,
  ): Effect {
    const space = ticket.spaceId === undefined ? undefined : this.state.spaces[ticket.spaceId];
    const spaceText = renderSpaceContext(space);
    return {
      id: this.ids.next('effect'),
      kind: 'resume',
      key: ticketEffectKey(ticket.id),
      payload: {
        ticketId: ticket.id,
        assignmentId: ticket.assignment?.id ?? '',
        text: spaceText === undefined ? text : `${text}\n\n${spaceText}`,
        reason,
      },
      attempts: 0,
      dueAt: now,
    };
  }

  private notifyEffect(ticket: Ticket, text: string, now: number, sessionId?: string): Effect {
    return {
      id: this.ids.next('effect'),
      kind: 'notify',
      key: ticketEffectKey(ticket.id),
      payload: {
        ticketId: ticket.id,
        text,
        ...(sessionId === undefined || sessionId.length === 0 ? {} : { sessionId }),
      },
      attempts: 0,
      dueAt: now,
    };
  }

  private coordinatorNotify(ticket: Ticket, text: string, now: number): Effect | undefined {
    const sessionId = ticket.dispatchSessionId;
    if (sessionId === undefined || sessionId.length === 0) return undefined;
    return this.notifyEffect(ticket, text, now, sessionId);
  }

  private replyEffect(ticket: Ticket, text: string, now: number): Effect | undefined {
    const threadKey = ticket.subscriptions[0];
    if (threadKey === undefined) return undefined;
    if (ticket.mandate.basis.via === 'operator') return undefined;
    const id = this.ids.next('effect');
    return {
      id,
      kind: 'reply',
      key: threadEffectKey(threadKey),
      payload: {
        ticketId: ticket.id,
        threadKey,
        text,
        idempotencyKey: `${id}-${randomToken()}`,
      },
      attempts: 0,
      dueAt: now,
    };
  }

  private async deliverUnlocked(
    ticket: Ticket,
    trigger: Trigger,
    now: number,
  ): Promise<'delivered' | 'queued' | 'refused'> {
    const text = renderDelivery(trigger, trigger.threadKey);
    const assignment = ticket.assignment;
    if (assignment !== undefined && assignment.state !== 'ended') {
      const next: Ticket = {
        ...ticket,
        updatedAt: now,
        ...(trigger.human ? { lastHumanInputAt: now } : {}),
      };
      await this.commit([
        { type: 'ticket.updated', ticket: next, effects: [this.deliverEffect(next, text, now)] },
      ]);
      return 'delivered';
    }
    if (!this.revalidates(ticket)) return 'refused';
    if (ticket.attention?.status === 'pending') {
      const next: Ticket = {
        ...ticket,
        updatedAt: now,
        ...(trigger.human ? { lastHumanInputAt: now } : {}),
        pendingInputs: [...(ticket.pendingInputs ?? []), text],
      };
      await this.commit([{ type: 'ticket.updated', ticket: next }]);
      return 'queued';
    }
    const nextAssignment = this.newAssignment(ticket);
    const resumed: Ticket = {
      ...ticket,
      updatedAt: now,
      ...(trigger.human ? { lastHumanInputAt: now } : {}),
      assignment: nextAssignment,
      latestReport: undefined,
      deliveryError: undefined,
      ...(ticket.pendingInputs === undefined ? {} : { pendingInputs: undefined }),
    };
    await this.commit([
      {
        type: 'ticket.updated',
        ticket: resumed,
        effects: [
          this.resumeEffect(
            resumed,
            withPendingInputs(text, ticket.pendingInputs),
            'human',
            now,
          ),
        ],
      },
    ]);
    return 'delivered';
  }

  private async reopenUnlocked(ticket: Ticket, trigger: Trigger, now: number): Promise<Ticket> {
    const assignment = this.newAssignment(ticket);
    const reopened: Ticket = {
      ...ticket,
      updatedAt: now,
      ended: undefined,
      attention: undefined,
      latestReport: undefined,
      deliveryError: undefined,
      pendingInputs: undefined,
      lastHumanInputAt: now,
      assignment,
    };
    await this.commit([
      {
        type: 'ticket.updated',
        ticket: reopened,
        effects: [
          this.resumeEffect(
            reopened,
            withPendingInputs(
              renderResume(reopened, renderDelivery(trigger, trigger.threadKey)),
              ticket.pendingInputs,
            ),
            'human',
            now,
          ),
        ],
      },
      ...this.attentionReplacementEvents(ticket.attention),
    ]);
    return reopened;
  }

  private async notifyFollowUp(ticket: Ticket, trigger: Trigger, now: number): Promise<void> {
    const notice = renderFollowUpNotice(ticket, trigger);
    const dispatchSessionId = ticket.dispatchSessionId;
    if (dispatchSessionId !== undefined && dispatchSessionId.length > 0) {
      try {
        await this.sessions.notify(dispatchSessionId, notice);
      } catch (error) {
        const health = this.routerHealth(
          'error',
          `follow-up notice failed: ${messageOf(error)}`,
          now,
        );
        await this.commit(health === undefined ? [] : [health]);
      }
      return;
    }
    try {
      const router = await this.sessions.ensureRouter(this.settings.workspaceId);
      await this.sessions.notify(router.sessionId, notice);
      this.notified.record(router.sessionId, ticket.id, this.stopAuthorityOf(ticket, trigger));
    } catch (error) {
      const health = this.routerHealth(
        'error',
        `follow-up notice failed: ${messageOf(error)}`,
        now,
      );
      await this.commit(health === undefined ? [] : [health]);
    }
  }

  private stopAuthorityOf(ticket: Ticket, trigger: Trigger): boolean {
    if (!trigger.human) return false;
    return (
      allowedSender(this.state.policy, trigger.actor) ||
      sameActor(ticket.mandate.actor, trigger.actor)
    );
  }

  private async attachUnlocked(
    ticketId: string,
    triggers: readonly Trigger[],
    now: number,
  ): Promise<Ticket | undefined> {
    const ticket = this.state.tickets[ticketId];
    const primary = triggers.at(-1);
    if (ticket === undefined || primary === undefined) return undefined;
    if (ticket.mandate.source !== primary.source) return undefined;
    const subscribed = ticket.subscriptions.includes(primary.threadKey)
      ? ticket
      : { ...ticket, subscriptions: [...ticket.subscriptions, primary.threadKey] };
    if (ticket.ended === undefined) {
      if (subscribed !== ticket) await this.commit([{ type: 'ticket.updated', ticket: subscribed }]);
      const delivered = await this.deliverUnlocked(subscribed, primary, now);
      return delivered === 'refused' ? undefined : this.state.tickets[ticketId];
    }
    if (ticket.ended.outcome === 'stopped' || !this.revalidates(ticket)) return undefined;
    if (subscribed !== ticket) await this.commit([{ type: 'ticket.updated', ticket: subscribed }]);
    return this.reopenUnlocked(subscribed, primary, now);
  }

  private async acceptUnlocked(
    draft: AcceptDraft,
    now: number,
  ): Promise<{ readonly kind: 'accepted' | 'delivered'; readonly ticket: Ticket }> {
    const live = liveTicketOn(this.state.tickets, draft.threadKey);
    if (live !== undefined) {
      const primary = draft.triggers.at(-1);
      if (primary !== undefined) await this.deliverUnlocked(live, primary, now);
      if (draft.evaluationId !== undefined) {
        await this.commit([
          {
            type: 'evaluation.decided',
            evaluationId: draft.evaluationId,
            decision: { kind: 'ignore', reason: 'live-ticket' },
          },
        ]);
      }
      return { kind: 'delivered', ticket: live };
    }
    const assignment = { id: this.ids.next('assignment'), workerSessionId: '', state: 'pending' as const };
    const ticket: Ticket = {
      id: this.ids.next('ticket'),
      title: draft.title,
      scope: draft.scope,
      mandate: {
        id: this.ids.next('mandate'),
        policyVersion: this.state.policy.version,
        scope: draft.basis.scope ?? draft.threadKey,
        strength: draft.strength,
        rules: draft.rules,
        actor: draft.actor,
        source: draft.source,
        basis: draft.basis,
      },
      createdAt: now,
      updatedAt: now,
      subscriptions: [draft.threadKey],
      assignment,
      ...(draft.dispatchSessionId === undefined
        ? {}
        : { dispatchSessionId: draft.dispatchSessionId }),
      ...(draft.spaceId === undefined ? {} : { spaceId: draft.spaceId }),
      ...(draft.triggers.some((trigger) => trigger.human) ? { lastHumanInputAt: now } : {}),
    };
    const effects: Effect[] = [
      this.launchEffect(ticket, assignment.id, draft.request, false, now),
    ];
    const followUps: SuperAgentEngineEvent[] = [];
    for (const other of this.activeEvaluationsOn(draft.threadKey)) {
      if (other.id === draft.evaluationId) continue;
      const otherEffect = this.effectForEvaluation(other.id);
      const otherPayload = otherEffect === undefined ? undefined : assessPayloadOf(otherEffect);
      if (otherPayload !== undefined) {
        const latest = otherPayload.triggers.at(-1);
        if (latest !== undefined) {
          effects.push(this.deliverEffect(ticket, renderDelivery(latest, draft.threadKey), now));
        }
      }
      followUps.push({
        type: 'evaluation.decided',
        evaluationId: other.id,
        decision: { kind: 'ignore', reason: 'absorbed' },
      });
      if (otherEffect !== undefined) {
        followUps.push({ type: 'effect.removed', effectId: otherEffect.id });
      }
    }
    await this.commit([
      {
        type: 'ticket.accepted',
        ticket,
        ...(draft.evaluationId === undefined ? {} : { evaluationId: draft.evaluationId }),
        decision: draft.decision,
        effects,
      },
      ...followUps,
    ]);
    return { kind: 'accepted', ticket };
  }

  private async submitAssessmentUnlocked(
    evaluationId: string,
    assessment: Assessment,
  ): Promise<SuperAgentAssessmentResult> {
    this.assertOpen();
    const evaluation = this.state.evaluations[evaluationId];
    if (evaluation === undefined) {
      return { status: 'ignored', evaluationId, reason: 'unknown-evaluation' };
    }
    if (evaluation.state === 'decided') {
      return { status: 'ignored', evaluationId, reason: 'already-decided' };
    }
    const effect = this.effectForEvaluation(evaluationId);
    const payload = effect === undefined ? undefined : assessPayloadOf(effect);
    if (effect === undefined || payload === undefined) {
      return { status: 'ignored', evaluationId, reason: 'no-candidate' };
    }
    let decision: Decision;
    try {
      decision = assessmentOutcome(assessment, this.state.policy, payload.strength);
    } catch (error) {
      const now = this.now();
      await this.commit([
        {
          type: 'effect.updated',
          effect: {
            ...effect,
            lastError: messageOf(error),
            dueAt: now + this.backoffFor(effect),
          },
        },
      ]);
      throw error;
    }
    if (decision.kind === 'accept') {
      const accepted = await this.acceptUnlocked(
        {
          title: decision.title,
          scope: decision.scope,
          strength: payload.strength,
          rules: decision.rules,
          actor: strongOf(payload.triggers)?.actor ?? {
            source: payload.triggers[0]?.source ?? '',
            id: '',
          },
          source: payload.triggers[0]?.source ?? '',
          basis: payload.basis,
          threadKey: payload.threadKey,
          request: payload.triggers.map((trigger) => trigger.body).join('\n\n'),
          triggers: payload.triggers,
          evaluationId,
          decision,
        },
        this.now(),
      );
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'decided', evaluationId, decision, ticketId: accepted.ticket.id };
    }
    if (decision.kind === 'attach') {
      const attached = await this.attachUnlocked(decision.ticketId, payload.triggers, this.now());
      if (attached === undefined) {
        const ignored: Decision = { kind: 'ignore', reason: 'attach-refused' };
        await this.commit([
          { type: 'evaluation.decided', evaluationId, decision: ignored },
          { type: 'effect.removed', effectId: effect.id },
        ]);
        return { status: 'decided', evaluationId, decision: ignored };
      }
      await this.commit([
        { type: 'evaluation.decided', evaluationId, decision },
        { type: 'effect.removed', effectId: effect.id },
      ]);
      return { status: 'decided', evaluationId, decision, ticketId: attached.id };
    }
    if (decision.kind === 'stop') {
      const reason =
        'the router answered with an unsupported decision; a ticket can only be stopped from a follow-up notice';
      await this.failEvaluationUnlocked(evaluation, effect, reason, this.now());
      return { status: 'decided', evaluationId, decision: { kind: 'unavailable', reason } };
    }
    await this.commit([
      { type: 'evaluation.decided', evaluationId, decision },
      { type: 'effect.removed', effectId: effect.id },
    ]);
    return { status: 'decided', evaluationId, decision };
  }

  private async reportUnlocked(
    ticketId: string,
    input: SuperAgentReportInput,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<SuperAgentReportResult> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined) return { accepted: false, ticketId, reason: 'unknown-ticket' };
    if (ticket.ended !== undefined) return { accepted: false, ticketId, reason: 'ended' };
    const assignment = ticket.assignment;
    const supplied = assignmentId ?? input.assignmentId;
    if (supplied !== undefined && supplied.length > 0 && supplied !== assignment?.id) {
      return { accepted: false, ticketId, reason: 'stale-assignment' };
    }
    const caller = workerSessionId ?? input.workerSessionId;
    if (caller !== undefined && caller.length > 0 && assignment?.workerSessionId !== caller) {
      return { accepted: false, ticketId, reason: 'stale-assignment' };
    }
    if (assignment === undefined || assignment.state !== 'running') {
      return { accepted: false, ticketId, reason: 'no-running-assignment' };
    }
    if (
      (input.state === 'blocked' || input.state === 'failed') &&
      (input.question ?? '').trim().length === 0
    ) {
      throw new SuperAgentEngineError(
        'superagent.report_question_required',
        `a ${input.state} report for ${ticketId} must carry one concrete question`,
      );
    }
    const now = this.now();
    const pullRequest =
      input.pullRequest === undefined
        ? undefined
        : this.pullRequestRefOf(ticket, input.pullRequest);
    const evidence = normalizeVerdictEvidence(input.evidence);
    const report: Report = {
      state: input.state,
      summary: input.summary.trim(),
      ...(input.question === undefined ? {} : { question: input.question.trim() }),
      ...(pullRequest === undefined ? {} : { pullRequest }),
      ...(evidence.length === 0 ? {} : { evidence }),
      at: now,
    };
    const terminal =
      input.state === 'ready' ||
      input.state === 'blocked' ||
      input.state === 'failed' ||
      input.state === 'dropped';
    let next: Ticket = {
      ...ticket,
      updatedAt: now,
      latestReport: report,
      reportHistory: appendReportHistory(ticket.reportHistory, report),
      ...(terminal ? { assignment: { ...assignment, state: 'ended' as const, endedAt: now } } : {}),
    };
    if (pullRequest !== undefined) next = this.bindPullRequest(next, pullRequest);
    const events: SuperAgentEngineEvent[] = [];
    const attention =
      input.state === 'blocked' || input.state === 'failed'
        ? {
            id: this.ids.next('attention'),
            question: report.question ?? report.summary,
            since: now,
            status: 'pending' as const,
            expiresAt: now + this.settings.attentionTtlMs,
          }
        : undefined;
    if (attention !== undefined) {
      events.push(...this.attentionReplacementEvents(ticket.attention));
      next = { ...next, attention };
      events.push({ type: 'attention.opened', attention });
    }
    let outcome: PullRequestOutcome | undefined;
    const pending = this.state.pullRequestOutcomes[ticketId];
    if (input.state === 'ready' && pending !== undefined) {
      const binding = next.pullRequest;
      if (
        pending.pullRequest === undefined ||
        (binding !== undefined && samePullRequest(pending.pullRequest, binding))
      ) {
        const threadKey =
          pending.pullRequest !== undefined
            ? pullRequestThreadKey(pending.pullRequest)
            : binding === undefined
              ? ticket.id
              : pullRequestThreadKey(binding);
        outcome = pending;
        events.push({ type: 'pull_request.outcome', ticketId });
        next = {
          ...next,
          ended: {
            at: now,
            outcome: pending.state,
            reason: pending.reason ?? renderPullRequestEnd(threadKey, pending.state),
          },
        };
      } else {
        events.push({ type: 'pull_request.outcome', ticketId });
      }
    }
    const completedWithoutPullRequest =
      input.state === 'ready' &&
      outcome === undefined &&
      next.pullRequest === undefined &&
      !this.settings.reviewReady;
    if (completedWithoutPullRequest) {
      next = {
        ...next,
        ended: { at: now, outcome: 'completed', reason: report.summary },
      };
    }
    if (input.state === 'dropped') {
      events.push({ type: 'pull_request.outcome', ticketId });
      next = {
        ...next,
        ended: { at: now, outcome: 'dropped', reason: report.summary },
      };
    }
    const closed = outcome !== undefined || completedWithoutPullRequest;
    const replyText =
      closed && next.ended !== undefined
        ? renderCloseReply(next, next.ended.outcome, next.ended.reason)
        : renderReportReply(next, report);
    const reply = terminal ? this.replyEffect(next, replyText, now) : undefined;
    const coordinator =
      input.state === 'ready' || input.state === 'blocked' || input.state === 'failed'
        ? this.coordinatorNotify(next, renderCoordinatorNotice(next, report), now)
        : undefined;
    if (next.ended !== undefined && next.attention?.status === 'pending') {
      const expired: Attention = { ...next.attention, status: 'expired' };
      events.push({ type: 'attention.expired', attention: expired });
      events.push(...this.attentionHealthRemoval(next.attention));
      next = { ...next, attention: expired };
    }
    const effects = [reply, coordinator].filter((effect): effect is Effect => effect !== undefined);
    events.push({
      type: 'ticket.updated',
      ticket: next,
      ...(effects.length === 0 ? {} : { effects }),
    });
    if (closed) {
      for (const effect of Object.values(this.state.effects)) {
        if (effect.key !== ticketEffectKey(ticketId)) continue;
        if (effect.kind === 'reply' || effect.kind === 'notify') continue;
        events.push({ type: 'effect.removed', effectId: effect.id });
        events.push(...this.effectHealthRemoval(effect));
      }
    }
    if (input.state === 'dropped') {
      for (const effect of Object.values(this.state.effects)) {
        if (effect.key !== ticketEffectKey(ticketId)) continue;
        if (effect.kind === 'reply') continue;
        events.push({ type: 'effect.removed', effectId: effect.id });
        events.push(...this.effectHealthRemoval(effect));
      }
    }
    await this.commit(events);
    return { accepted: true, ticketId, stage: ticketStage(next) };
  }

  private attentionReplacementEvents(previous: Attention | undefined): SuperAgentEngineEvent[] {
    if (previous === undefined) return [];
    const events: SuperAgentEngineEvent[] = [];
    if (previous.status === 'pending') {
      events.push({ type: 'attention.expired', attention: { ...previous, status: 'expired' } });
    }
    events.push(...this.attentionHealthRemoval(previous));
    return events;
  }

  private async replyUnlocked(
    ticketId: string,
    text: string,
    purpose: SuperAgentReplyPurpose,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    const body = text.trim();
    if (ticket === undefined || ticket.ended !== undefined || body.length === 0) return false;
    this.assertAssignment(ticket, ticketId, assignmentId);
    this.assertWorkerSession(ticket, ticketId, workerSessionId);
    const effect = this.replyEffect(ticket, body, this.now());
    if (effect === undefined) return false;
    await this.commit([
      { type: 'effect.updated', effect: { ...effect, payload: { ...effect.payload, purpose } } },
    ]);
    return true;
  }

  private async stopFromRouterUnlocked(
    sessionId: string,
    ticketId: string,
    reason: string,
  ): Promise<SuperAgentRouterStopResult> {
    this.assertOpen();
    const authority = this.notified.authorityOf(sessionId, ticketId);
    if (authority === undefined) {
      return {
        status: 'refused',
        ticketId,
        detail: `Ticket ${ticketId} was not announced to this router session, so it cannot be stopped from here.`,
      };
    }
    if (!authority) {
      return {
        status: 'refused',
        ticketId,
        detail: `The last message about ticket ${ticketId} did not come from a person on the allowlist or from the person who holds its mandate, so the stop was refused.`,
      };
    }
    const stopped = await this.stopUnlocked(ticketId, reason);
    if (!stopped) {
      return {
        status: 'refused',
        ticketId,
        detail: `Ticket ${ticketId} is unknown or already ended; nothing was stopped.`,
      };
    }
    return { status: 'stopped', ticketId };
  }

  private async stopUnlocked(ticketId: string, reason: string): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) return false;
    const now = this.now();
    const assignment = ticket.assignment;
    const closedAttention =
      ticket.attention === undefined
        ? undefined
        : { ...ticket.attention, status: 'answered' as const, answer: reason };
    const stopped: Ticket = {
      ...ticket,
      updatedAt: now,
      ...(assignment === undefined
        ? {}
        : { assignment: { ...assignment, state: 'ended' as const, endedAt: now } }),
      ...(closedAttention === undefined ? {} : { attention: closedAttention }),
      pendingInputs: undefined,
      ended: { at: now, outcome: 'stopped', reason },
    };
    const events: SuperAgentEngineEvent[] = [
      { type: 'ticket.updated', ticket: stopped },
      { type: 'pull_request.outcome', ticketId },
    ];
    if (closedAttention !== undefined) {
      events.push({ type: 'attention.answered', attention: closedAttention });
      events.push(...this.attentionHealthRemoval(ticket.attention));
    }
    const threadKeys = new Set(ticket.subscriptions.map((key) => threadEffectKey(key)));
    for (const effect of Object.values(this.state.effects)) {
      const ticketScoped = effect.key === ticketEffectKey(ticketId);
      const threadReply = threadKeys.has(effect.key) && ticketIdOf(effect) === ticketId;
      if (ticketScoped || threadReply) {
        events.push({ type: 'effect.removed', effectId: effect.id });
        events.push(...this.effectHealthRemoval(effect));
      }
    }
    await this.commit(events);
    if (assignment !== undefined && assignment.workerSessionId.length > 0) {
      await this.closeWorkerQuietly(assignment.workerSessionId, ticketId);
    }
    return true;
  }

  private async closeWorkerQuietly(sessionId: string, ticketId: string): Promise<void> {
    try {
      await this.sessions.closeWorker(sessionId);
    } catch (error) {
      await this.commit([
        {
          type: 'health.updated',
          entry: {
            key: healthKeyOf('worker', sessionId),
            state: 'error',
            detail: `closing the worker for ${ticketId} failed: ${messageOf(error)}`,
            at: this.now(),
          },
        },
      ]);
    }
  }

  private async retryUnlocked(ticketId: string): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined || !canRetry(ticket)) return false;
    if (!this.revalidates(ticket)) return false;
    const now = this.now();
    const assignment = this.newAssignment(ticket);
    const reason = ticket.deliveryError ?? ticket.latestReport?.summary ?? ticket.mandate.basis.via;
    const retried: Ticket = {
      ...ticket,
      updatedAt: now,
      assignment,
      attention: undefined,
      latestReport: undefined,
      deliveryError: undefined,
      pendingInputs: undefined,
      lastHumanInputAt: now,
    };
    await this.commit([
      {
        type: 'ticket.updated',
        ticket: retried,
        effects: [
          this.launchEffect(
            retried,
            assignment.id,
            withPendingInputs(`Retry of ticket ${ticket.id}: ${reason}`, ticket.pendingInputs),
            false,
            now,
          ),
        ],
      },
      ...this.attentionReplacementEvents(ticket.attention),
    ]);
    return true;
  }

  private async resumeTicketUnlocked(ticketId: string): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended === undefined) return false;
    if (!this.revalidatesWith(this.state.policy, ticket)) return false;
    const now = this.now();
    const assignment = this.newAssignment(ticket);
    const resumed: Ticket = {
      ...ticket,
      updatedAt: now,
      ended: undefined,
      attention: undefined,
      latestReport: undefined,
      deliveryError: undefined,
      pendingInputs: undefined,
      lastHumanInputAt: now,
      assignment,
    };
    await this.commit([
      {
        type: 'ticket.updated',
        ticket: resumed,
        effects: [
          this.resumeEffect(
            resumed,
            withPendingInputs(
              renderResume(resumed, 'A person resumed this ticket under the same mandate.'),
              ticket.pendingInputs,
            ),
            'human',
            now,
          ),
        ],
      },
      ...this.attentionReplacementEvents(ticket.attention),
    ]);
    return true;
  }

  private async answerUnlocked(
    ticketId: string,
    answer: string,
    attentionId?: string,
  ): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) return false;
    const attention = ticket.attention;
    if (attention === undefined) return false;
    if (attentionId !== undefined && attention.id !== attentionId) return false;
    const now = this.now();
    if (attention.status !== 'pending') {
      return this.followUpUnlocked(ticket, attention, answer, now);
    }
    if (attention.expiresAt !== undefined && attention.expiresAt <= now) return false;
    const assignment = ticket.assignment;
    const restarted = assignment === undefined || assignment.state !== 'running';
    if (restarted && !this.revalidates(ticket)) return false;
    const answered: Attention = { ...attention, status: 'answered', answer };
    const nextAssignment = restarted ? this.newAssignment(ticket) : assignment;
    const next: Ticket = {
      ...ticket,
      updatedAt: now,
      attention: answered,
      lastHumanInputAt: now,
      pendingInputs: undefined,
      ...(restarted
        ? { assignment: nextAssignment, latestReport: undefined, deliveryError: undefined }
        : {}),
    };
    const text = withPendingInputs(renderAnswer(next, answered, answer), ticket.pendingInputs);
    const effect = restarted
      ? this.resumeEffect(next, text, 'attention', now)
      : this.deliverEffect(next, text, now);
    await this.commit([
      { type: 'attention.answered', attention: answered },
      { type: 'ticket.updated', ticket: next, effects: [effect] },
      ...this.attentionHealthRemoval(attention),
    ]);
    return true;
  }

  private async followUpUnlocked(
    ticket: Ticket,
    attention: Attention,
    text: string,
    now: number,
  ): Promise<boolean> {
    const assignment = ticket.assignment;
    const running = assignment !== undefined && assignment.state === 'running';
    if (!running && !this.revalidates(ticket)) return false;
    const followed: Attention = {
      ...attention,
      followUps: [...(attention.followUps ?? []), text],
    };
    const body = renderAttentionFollowUp(ticket, attention, text);
    const next: Ticket = {
      ...ticket,
      updatedAt: now,
      attention: followed,
      lastHumanInputAt: now,
    };
    if (running) {
      await this.commit([
        { type: 'attention.answered', attention: followed },
        { type: 'ticket.updated', ticket: next, effects: [this.deliverEffect(next, body, now)] },
      ]);
      return true;
    }
    const queued = Object.values(this.state.effects).find(
      (effect) => effect.kind === 'resume' && effect.key === ticketEffectKey(ticket.id),
    );
    if (queued !== undefined) {
      await this.commit([
        { type: 'attention.answered', attention: followed },
        { type: 'ticket.updated', ticket: next },
        {
          type: 'effect.updated',
          effect: {
            ...queued,
            payload: { ...queued.payload, text: `${textOfEffect(queued)}\n\n${body}` },
          },
        },
      ]);
      return true;
    }
    const resumed: Ticket = {
      ...next,
      assignment: this.newAssignment(ticket),
      latestReport: undefined,
      deliveryError: undefined,
      ...(ticket.pendingInputs === undefined ? {} : { pendingInputs: undefined }),
    };
    await this.commit([
      { type: 'attention.answered', attention: followed },
      {
        type: 'ticket.updated',
        ticket: resumed,
        effects: [
          this.resumeEffect(resumed, withPendingInputs(body, ticket.pendingInputs), 'human', now),
        ],
      },
    ]);
    return true;
  }

  private async rememberWorkingStateUnlocked(
    input: SuperAgentWorkingStateInput,
  ): Promise<WorkingStateEntry | undefined> {
    this.assertOpen();
    const text = input.text.trim();
    if (text.length === 0 || text.length > 500) return undefined;
    if (input.scope.kind === 'space' && this.state.spaces[input.scope.spaceId] === undefined) {
      return undefined;
    }
    const now = this.now();
    const active = Object.values(this.state.workingState).filter(
      (entry) => entry.status === 'active',
    );
    if (active.length >= 100) return undefined;
    if (
      input.expiresAt !== undefined &&
      (!Number.isFinite(input.expiresAt) || input.expiresAt <= now)
    ) {
      return undefined;
    }
    const events: SuperAgentEngineEvent[] = [];
    if (input.replaces !== undefined) {
      const replaced = this.state.workingState[input.replaces];
      if (replaced !== undefined && replaced.status === 'active') {
        events.push({
          type: 'working_state.updated',
          entry: { ...replaced, status: 'superseded', updatedAt: now },
        });
      }
    }
    const entry: WorkingStateEntry = {
      id: this.ids.next('state'),
      kind: input.kind,
      scope: input.scope,
      text,
      ...(input.replaces === undefined ? {} : { replaces: input.replaces }),
      status: 'active',
      createdAt: now,
      updatedAt: now,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    };
    events.push({ type: 'working_state.updated', entry });
    await this.commit(events);
    return entry;
  }

  private async closeWorkingStateUnlocked(entryId: string): Promise<boolean> {
    this.assertOpen();
    const entry = this.state.workingState[entryId];
    if (entry === undefined || entry.status !== 'active') return false;
    await this.commit([
      {
        type: 'working_state.updated',
        entry: { ...entry, status: 'closed', updatedAt: this.now() },
      },
    ]);
    return true;
  }

  private async createSpaceUnlocked(
    input: SuperAgentSpaceCreateInput,
  ): Promise<SuperAgentSpaceWriteResult> {
    this.assertOpen();
    const name = input.name.trim();
    if (name.length === 0 || name.length > SPACE_NAME_MAX) {
      return { status: 'refused', reason: 'invalid' };
    }
    const goal = input.goal?.trim();
    if (goal !== undefined && goal.length > SPACE_GOAL_MAX) {
      return { status: 'refused', reason: 'invalid' };
    }
    const context = input.context?.trim();
    if (context !== undefined && context.length > SPACE_CONTEXT_MAX) {
      return { status: 'refused', reason: 'invalid' };
    }
    const projects = input.projects?.map((project) => project.trim());
    if (
      projects !== undefined &&
      (projects.length > SPACE_PROJECTS_MAX ||
        projects.some(
          (project) => project.length === 0 || project.length > SPACE_PROJECT_MAX,
        ))
    ) {
      return { status: 'refused', reason: 'invalid' };
    }
    if (this.spaceNameTaken(name)) return { status: 'refused', reason: 'duplicate' };
    const now = this.now();
    const space: Space = {
      id: this.ids.next('space'),
      name,
      ...(goal === undefined || goal.length === 0 ? {} : { goal }),
      ...(projects === undefined || projects.length === 0 ? {} : { projects }),
      ...(context === undefined || context.length === 0 ? {} : { context }),
      contextRevision: 'c1',
      createdAt: now,
      updatedAt: now,
    };
    await this.commit([{ type: 'space.updated', space }]);
    return { status: 'created', space };
  }

  private async updateSpaceUnlocked(
    spaceId: string,
    input: SuperAgentSpaceUpdateInput,
  ): Promise<SuperAgentSpaceWriteResult> {
    this.assertOpen();
    const current = this.state.spaces[spaceId];
    if (current === undefined) return { status: 'refused', reason: 'unknown' };
    if (
      input.name === undefined &&
      input.goal === undefined &&
      input.projects === undefined &&
      input.context === undefined
    ) {
      return { status: 'refused', reason: 'invalid' };
    }
    let name = current.name;
    if (input.name !== undefined) {
      name = input.name.trim();
      if (name.length === 0 || name.length > SPACE_NAME_MAX) {
        return { status: 'refused', reason: 'invalid' };
      }
      if (this.spaceNameTaken(name, current.id)) {
        return { status: 'refused', reason: 'duplicate' };
      }
    }
    const goal = input.goal === undefined ? current.goal : input.goal.trim();
    if (goal !== undefined && goal.length > SPACE_GOAL_MAX) {
      return { status: 'refused', reason: 'invalid' };
    }
    const context =
      input.context === undefined ? current.context : input.context.trim();
    if (context !== undefined && context.length > SPACE_CONTEXT_MAX) {
      return { status: 'refused', reason: 'invalid' };
    }
    const projects =
      input.projects === undefined
        ? current.projects
        : input.projects.map((project) => project.trim());
    if (
      projects !== undefined &&
      (projects.length > SPACE_PROJECTS_MAX ||
        projects.some(
          (project) => project.length === 0 || project.length > SPACE_PROJECT_MAX,
        ))
    ) {
      return { status: 'refused', reason: 'invalid' };
    }
    const now = this.now();
    const currentRevision = this.spaceRevisionOf(current);
    const contextChanged =
      input.context !== undefined && (context ?? '') !== (current.context ?? '');
    const revision = contextChanged ? this.nextSpaceRevision(currentRevision) : currentRevision;
    const space: Space = {
      id: current.id,
      name,
      ...(goal === undefined || goal.length === 0 ? {} : { goal }),
      ...(projects === undefined || projects.length === 0 ? {} : { projects }),
      ...(context === undefined || context.length === 0 ? {} : { context }),
      contextRevision: revision,
      createdAt: current.createdAt,
      updatedAt: now,
    };
    await this.commit([{ type: 'space.updated', space }]);
    return { status: 'updated', space };
  }

  private spaceRevisionOf(space: Space): string {
    return space.contextRevision ?? 'c1';
  }

  private nextSpaceRevision(revision: string): string {
    const match = /^c(\d+)$/.exec(revision);
    return match === null ? 'c2' : `c${String(Number(match[1]) + 1)}`;
  }

  private async writeSpaceContextUnlocked(
    spaceId: string,
    context: string,
    revision: string,
  ): Promise<SuperAgentSpaceContextResult> {
    this.assertOpen();
    const space = this.state.spaces[spaceId];
    if (space === undefined) return { status: 'refused', reason: 'unknown' };
    const text = context.trim();
    if (text.length > SPACE_CONTEXT_MAX) return { status: 'refused', reason: 'invalid' };
    const expected = revision.trim();
    if (expected.length === 0 || expected !== this.spaceRevisionOf(space)) {
      return { status: 'refused', reason: 'revision' };
    }
    const nextRevision = this.nextSpaceRevision(expected);
    const next: Space = {
      id: space.id,
      name: space.name,
      ...(space.goal === undefined ? {} : { goal: space.goal }),
      ...(space.projects === undefined ? {} : { projects: space.projects }),
      ...(text.length === 0 ? {} : { context: text }),
      contextRevision: nextRevision,
      createdAt: space.createdAt,
      updatedAt: this.now(),
    };
    await this.commit([{ type: 'space.updated', space: next }]);
    return {
      status: 'written',
      ...(text.length === 0 ? {} : { context: text }),
      revision: nextRevision,
    };
  }

  private spaceNameTaken(name: string, exceptId?: string): boolean {
    const folded = name.toLowerCase();
    return Object.values(this.state.spaces).some(
      (space) => space.id !== exceptId && space.name.toLowerCase() === folded,
    );
  }

  private async acceptTicketUnlocked(
    ticketId: string,
    reason?: string,
    options?: SuperAgentAcceptOptions,
  ): Promise<SuperAgentAcceptResult> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined) return { accepted: false, ticketId, reason: 'unknown-ticket' };
    if (ticket.ended !== undefined) return { accepted: false, ticketId, reason: 'ended' };
    const report = ticket.latestReport;
    if (report === undefined || report.state !== 'ready') {
      return { accepted: false, ticketId, reason: 'not-ready' };
    }
    if (
      ticket.pullRequest !== undefined ||
      this.state.pullRequestOutcomes[ticketId] !== undefined
    ) {
      return { accepted: false, ticketId, reason: 'pull-request' };
    }
    const body = reason?.trim() ?? '';
    const summary = report.summary.trim();
    const closeReason =
      body.length > 0 ? body : summary.length > 0 ? summary : 'accepted after review';
    const hasVerdictInput =
      options?.outcome !== undefined ||
      options?.evidence !== undefined ||
      (report.evidence !== undefined && report.evidence.length > 0);
    const verdict = hasVerdictInput
      ? normalizeVerdict({
          outcome: options?.outcome ?? 'pass',
          evidence: options?.evidence ?? report.evidence,
          source: 'coordinator',
          at: this.now(),
          summary: closeReason,
        })
      : undefined;
    const closed = await this.closeUnlocked(ticketId, {
      outcome: 'completed',
      reason: closeReason,
      ...(verdict === undefined ? {} : { verdict }),
    });
    if (!closed) return { accepted: false, ticketId, reason: 'ended' };
    return { accepted: true, ticketId };
  }

  private async closeUnlocked(
    ticketId: string,
    input: SuperAgentCloseInput,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    this.assertOpen();
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) return false;
    this.assertAssignment(ticket, ticketId, assignmentId);
    this.assertWorkerSession(ticket, ticketId, workerSessionId);
    const now = this.now();
    const assignment = ticket.assignment;
    const settledAttention =
      ticket.attention !== undefined && ticket.attention.status === 'pending'
        ? { ...ticket.attention, status: 'expired' as const }
        : ticket.attention;
    const closed: Ticket = {
      ...ticket,
      updatedAt: now,
      ...(settledAttention === undefined ? {} : { attention: settledAttention }),
      ...(assignment === undefined
        ? {}
        : { assignment: { ...assignment, state: 'ended' as const, endedAt: now } }),
      pendingInputs: undefined,
      ended: {
        at: now,
        outcome: input.outcome,
        reason: input.reason,
        ...(input.verdict === undefined ? {} : { verdict: input.verdict }),
      },
    };
    const events: SuperAgentEngineEvent[] = [
      { type: 'pull_request.outcome', ticketId },
      ...(settledAttention !== undefined && settledAttention !== ticket.attention
        ? [{ type: 'attention.expired' as const, attention: settledAttention }]
        : []),
    ];
    const reply = this.replyEffect(closed, renderCloseReply(closed, input.outcome, input.reason), now);
    events.push({
      type: 'ticket.updated',
      ticket: closed,
      ...(reply === undefined ? {} : { effects: [reply] }),
    });
    events.push(...this.attentionHealthRemoval(ticket.attention));
    for (const effect of Object.values(this.state.effects)) {
      if (effect.key !== ticketEffectKey(ticketId)) continue;
      if (effect.kind === 'reply' || effect.kind === 'notify') continue;
      events.push({ type: 'effect.removed', effectId: effect.id });
      events.push(...this.effectHealthRemoval(effect));
    }
    await this.commit(events);
    return true;
  }

  private async policyChangedUnlocked(
    policy: Policy,
    origin: PolicyOrigin,
  ): Promise<SuperAgentPolicyChange> {
    this.assertOpen();
    const versioned: Policy = policyWithOrigin(policy, origin);
    if (versioned.version === this.state.policy.version) {
      return { version: versioned.version, affected: [], evaluations: 0 };
    }
    const now = this.now();
    const events: SuperAgentEngineEvent[] = [{ type: 'policy.updated', policy: versioned }];
    const affected: string[] = [];
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.ended !== undefined) continue;
      if (this.revalidatesWith(versioned, ticket)) continue;
      affected.push(ticket.id);
      events.push({
        type: 'effect.updated',
        effect: this.notifyEffect(ticket, renderPolicyNotice(versioned, ticket), now),
      });
    }
    let evaluations = 0;
    for (const evaluation of Object.values(this.state.evaluations)) {
      if (evaluation.state === 'decided') continue;
      evaluations += 1;
      events.push({ type: 'evaluation.requeued', evaluationId: evaluation.id });
      const effect = this.effectForEvaluation(evaluation.id);
      if (effect !== undefined) {
        events.push({
          type: 'effect.updated',
          effect: { ...effect, attempts: 0, dueAt: now, lastError: undefined },
        });
      }
    }
    await this.commit(events);
    return { version: versioned.version, affected, evaluations };
  }

  private async pollSourceUnlocked(sourceId: string): Promise<SuperAgentPollSummary> {
    this.assertOpen();
    const source = this.state.sources[sourceId];
    if (source === undefined) {
      return { sourceId, outcome: 'unknown', triggers: 0, issues: 0, failures: 0 };
    }
    if (!source.enabled) {
      return { sourceId, outcome: 'disabled', triggers: 0, issues: 0, failures: source.failures };
    }
    if (this.pausedFlag) {
      return { sourceId, outcome: 'paused', triggers: 0, issues: 0, failures: source.failures };
    }
    const now = this.now();
    let result: SourcePollResult;
    try {
      result = await this.sources.poll({
        source: sourceInfoOf(source),
        threads: this.liveThreads(),
        now,
      });
    } catch (error) {
      const failures = source.failures + 1;
      const detail = messageOf(error);
      const events: SuperAgentEngineEvent[] = [
        {
          type: 'source.failed',
          source: { ...source, failures, lastError: detail, updatedAt: now },
        },
      ];
      if (failures >= SOURCE_FAILURE_THRESHOLD) {
        events.push({
          type: 'health.updated',
          entry: {
            key: healthKeyOf('source', source.id),
            state: 'error',
            detail: `${source.id}: ${detail} (${String(failures)} consecutive failures)`,
            at: now,
          },
        });
      }
      await this.commit(events);
      return { sourceId, outcome: 'polled', triggers: 0, issues: 0, failures, error: detail };
    }
    let triggers = 0;
    let interrupted = false;
    for (const trigger of result.triggers) {
      const intake = await this.intakeUnlocked(trigger);
      if (intake.outcome === 'paused') {
        interrupted = true;
        break;
      }
      if (intake.outcome !== 'deduped' && intake.outcome !== 'rejected') triggers += 1;
    }
    const events: SuperAgentEngineEvent[] = [
      {
        type: 'source.polled',
        source: {
          ...source,
          ...(interrupted ? {} : { cursor: result.cursor }),
          lastPolledAt: result.polledAt,
          failures: 0,
          lastError: undefined,
          updatedAt: now,
        },
      },
    ];
    const issuePrefix = `${healthKeyOf('source', source.id)}:`;
    for (const key of Object.keys(this.state.health)) {
      if (key.startsWith(issuePrefix)) events.push({ type: 'health.removed', key });
    }
    events.push({
      type: 'health.updated',
      entry: {
        key: healthKeyOf('source', source.id),
        state: 'ready',
        detail: `${source.id}: polled ${String(result.triggers.length)} trigger(s)`,
        at: now,
      },
    });
    for (const issue of result.issues) {
      events.push({
        type: 'health.updated',
        entry: {
          key: `${issuePrefix}${issue.key}`,
          state: 'error',
          detail: issue.detail,
          at: now,
        },
      });
    }
    await this.commit(events);
    if (interrupted) {
      return {
        sourceId,
        outcome: 'paused',
        triggers,
        issues: result.issues.length,
        failures: 0,
      };
    }
    if (result.pullRequests !== undefined && result.pullRequests.length > 0) {
      await this.applyPullRequestsUnlocked(source.id, result.pullRequests);
    }
    if (result.ack !== undefined) {
      try {
        await result.ack();
      } catch (error) {
        await this.commit([
          {
            type: 'health.updated',
            entry: {
              key: `${healthKeyOf('source', source.id)}:ack`,
              state: 'error',
              detail: `${source.id}: acknowledging the poll failed: ${messageOf(error)}`,
              at: this.now(),
            },
          },
        ]);
      }
    }
    return {
      sourceId,
      outcome: 'polled',
      triggers,
      issues: result.issues.length,
      failures: 0,
    };
  }

  private async applyPullRequestsUnlocked(
    sourceId: string,
    outcomes: readonly SourcePullRequestOutcome[],
  ): Promise<void> {
    for (const outcome of outcomes) {
      const ticket = this.ticketOnThread(sourceId, outcome.threadKey);
      if (ticket === undefined) continue;
      if (this.isReadyForReview(ticket)) {
        await this.closeUnlocked(ticket.id, {
          outcome: outcome.state,
          reason: renderPullRequestEnd(outcome.threadKey, outcome.state, outcome.reason),
        });
        continue;
      }
      const pending: PullRequestOutcome = {
        state: outcome.state,
        at: this.now(),
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(ticket.pullRequest === undefined ? {} : { pullRequest: ticket.pullRequest }),
      };
      const current = this.state.pullRequestOutcomes[ticket.id];
      if (
        current !== undefined &&
        current.state === pending.state &&
        current.reason === pending.reason &&
        current.pullRequest?.repo === pending.pullRequest?.repo &&
        current.pullRequest?.number === pending.pullRequest?.number
      ) {
        continue;
      }
      await this.commit([
        { type: 'pull_request.outcome', ticketId: ticket.id, outcome: pending },
      ]);
    }
  }

  private isReadyForReview(ticket: Ticket): boolean {
    return (
      ticket.latestReport?.state === 'ready' &&
      (ticket.assignment === undefined || ticket.assignment.state === 'ended')
    );
  }

  private ticketOnThread(sourceId: string, threadKey: string): Ticket | undefined {
    return Object.values(this.state.tickets)
      .filter(
        (ticket) =>
          ticket.ended === undefined &&
          ticket.mandate.source === sourceId &&
          (ticket.pullRequest !== undefined
            ? pullRequestThreadKey(ticket.pullRequest) === threadKey
            : ticket.subscriptions.includes(threadKey)),
      )
      .toSorted((left, right) =>
        left.createdAt === right.createdAt
          ? left.id.localeCompare(right.id)
          : left.createdAt - right.createdAt,
      )
      .at(-1);
  }

  private liveThreads(): readonly string[] {
    const keys = new Set<string>();
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.ended !== undefined) continue;
      for (const key of ticket.subscriptions) keys.add(key);
    }
    return [...keys];
  }

  private async checkHealthUnlocked(now: number): Promise<SuperAgentHealthCheck> {
    this.assertOpen();
    const events: SuperAgentEngineEvent[] = [];
    let staleSources = 0;
    if (!this.pausedFlag) {
      for (const source of Object.values(this.state.sources)) {
        if (!source.enabled) continue;
        const lastPolledAt = source.lastPolledAt;
        if (lastPolledAt === undefined) continue;
        if (now - lastPolledAt <= this.settings.sourceStaleMs) continue;
        const key = `${healthKeyOf('source', source.id)}:stale`;
        const detail = `${source.id}: not polled since ${new Date(lastPolledAt).toISOString()}`;
        const current = this.state.health[key];
        if (current?.state === 'error' && current.detail === detail) continue;
        staleSources += 1;
        events.push({
          type: 'health.updated',
          entry: { key, state: 'error', detail, at: now },
        });
      }
    }
    let inactiveWorkers = 0;
    let expiredAttentions = 0;
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.ended !== undefined) continue;
      const attention = ticket.attention;
      if (
        attention?.status === 'pending' &&
        attention.expiresAt !== undefined &&
        attention.expiresAt <= now
      ) {
        const expired: Attention = { ...attention, status: 'expired' };
        events.push({ type: 'attention.expired', attention: expired });
        events.push({
          type: 'ticket.updated',
          ticket: { ...ticket, updatedAt: now, attention: expired },
        });
        events.push({
          type: 'health.updated',
          entry: {
            key: `attention:${attention.id}`,
            state: 'error',
            detail: `attention ${attention.id} on ticket ${ticket.id} expired unanswered: ${attention.question}`,
            at: now,
          },
        });
        expiredAttentions += 1;
        continue;
      }
      if (ticket.assignment?.state !== 'running') continue;
      if (now - ticket.updatedAt < this.settings.workerInactiveMs) continue;
      if (attention?.status === 'pending') continue;
      const question = renderInactiveWorkerQuestion(ticket.id, this.settings.workerInactiveMs);
      const opened: Attention = {
        id: this.ids.next('attention'),
        question,
        since: now,
        status: 'pending',
        expiresAt: now + this.settings.attentionTtlMs,
      };
      events.push({ type: 'attention.opened', attention: opened });
      events.push({
        type: 'ticket.updated',
        ticket: { ...ticket, updatedAt: now, attention: opened },
      });
      events.push({
        type: 'health.updated',
        entry: {
          key: `attention:${opened.id}`,
          state: 'error',
          detail: `attention ${opened.id} on ticket ${ticket.id} asks: ${question}`,
          at: now,
        },
      });
      inactiveWorkers += 1;
    }
    this.pruneRetentionInto(events, now);
    if (events.length > 0) await this.commit(events);
    return { staleSources, inactiveWorkers, expiredAttentions };
  }

  private async drainUnlocked(now: number): Promise<SuperAgentDrainResult> {
    this.assertOpen();
    const summary = { processed: 0, submitted: 0, retried: 0, deferred: 0, failed: 0 };
    if (this.pausedFlag) return summary;
    this.batchingSaves = true;
    try {
      await this.enforceDeadlinesUnlocked(now);
      for (let guard = 0; guard < MAX_EFFECTS_PER_RUN; guard += 1) {
        const effect = this.nextDueEffect(now);
        if (effect === undefined) break;
        summary.processed += 1;
        const step = await this.processEffectUnlocked(effect, now);
        switch (step.status) {
          case 'submitted':
            summary.submitted += 1;
            break;
          case 'deferred':
            summary.deferred += 1;
            this.applyInMemory([
              {
                type: 'effect.updated',
                effect: {
                  ...effect,
                  dueAt: now + Math.max(1, step.retryAfterMs),
                },
              },
            ]);
            break;
          case 'retried': {
            const attempts = effect.attempts + 1;
            const maxAttempts = step.maxAttempts ?? this.maxAttemptsFor(effect.kind);
            if (step.permanent === true || attempts >= maxAttempts) {
              summary.failed += 1;
              await this.failEffectUnlocked(effect, step.error, now);
              break;
            }
            summary.retried += 1;
            await this.commit([
              {
                type: 'effect.updated',
                effect: {
                  ...effect,
                  attempts,
                  dueAt: now + Math.max(1, step.retryAfterMs),
                  lastError: step.error,
                },
              },
            ]);
            break;
          }
          case 'handled':
            break;
        }
      }
    } finally {
      this.batchingSaves = false;
    }
    await this.flushDeferredState();
    return summary;
  }

  private async enforceDeadlinesUnlocked(now: number): Promise<void> {
    for (const evaluation of Object.values(this.state.evaluations)) {
      if (evaluation.state !== 'running') continue;
      const deadlineAt = evaluation.deadlineAt;
      if (deadlineAt === undefined || deadlineAt > now) continue;
      const effect = this.effectForEvaluation(evaluation.id);
      if (effect === undefined) {
        await this.expireEvaluationUnlocked(
          evaluation,
          'the assessment deadline expired without a pending assessment',
          now,
        );
        continue;
      }
      if (effect.attempts >= this.settings.maxEvaluationAttempts) {
        await this.failEvaluationUnlocked(
          evaluation,
          effect,
          effect.lastError ?? 'the assessment did not settle before its deadline',
          now,
        );
        continue;
      }
      if (effect.dueAt <= now) continue;
      await this.commit([{ type: 'effect.updated', effect: { ...effect, dueAt: now } }]);
    }
  }

  private async expireEvaluationUnlocked(
    evaluation: Evaluation,
    error: string,
    now: number,
  ): Promise<void> {
    await this.commit([
      {
        type: 'evaluation.decided',
        evaluationId: evaluation.id,
        decision: { kind: 'unavailable', reason: error },
      },
      {
        type: 'health.updated',
        entry: {
          key: `evaluation:${evaluation.id}`,
          state: 'error',
          detail: error,
          at: now,
        },
      },
    ]);
  }

  private nextDueEffect(now: number): Effect | undefined {
    const dueByKey = new Map<string, Effect>();
    for (const effect of Object.values(this.state.effects)) {
      if (effect.dueAt > now) continue;
      if (dueByKey.has(effect.key)) continue;
      dueByKey.set(effect.key, effect);
    }
    const due = [...dueByKey.values()];
    if (due.length === 0) return undefined;
    due.sort(
      (left, right) =>
        this.priorityOf(right) - this.priorityOf(left) ||
        this.queuedAtOf(left) - this.queuedAtOf(right) ||
        left.id.localeCompare(right.id),
    );
    return due[0];
  }

  private queuedAtOf(effect: Effect): number {
    const queuedAt = effect.payload['queuedAt'];
    return typeof queuedAt === 'number' && Number.isFinite(queuedAt)
      ? queuedAt
      : effect.dueAt;
  }

  private priorityOf(effect: Effect): number {
    if (effect.kind === 'deliver' || effect.kind === 'resume') return 2;
    if (effect.kind === 'assess') return 1;
    return 0;
  }

  private maxAttemptsFor(kind: Effect['kind']): number {
    return kind === 'reply' ? this.settings.maxReplyAttempts : this.settings.maxEffectAttempts;
  }

  private backoffFor(effect: Effect): number {
    const attempts = effect.attempts + 1;
    return effect.kind === 'reply'
      ? backoffDelay(attempts, this.settings.replyBaseDelayMs, this.settings.replyMaxDelayMs)
      : backoffDelay(attempts, this.settings.effectBaseDelayMs, this.settings.effectMaxDelayMs);
  }

  private processEffectUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    switch (effect.kind) {
      case 'assess':
        return this.processAssessUnlocked(effect, now);
      case 'launch':
        return this.processLaunchUnlocked(effect, now);
      case 'deliver':
        return this.processDeliverUnlocked(effect, now);
      case 'resume':
        return this.processResumeUnlocked(effect, now);
      case 'reply':
        return this.processReplyUnlocked(effect, now);
      case 'notify':
        return this.processNotifyUnlocked(effect, now);
    }
  }

  private async processAssessUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const payload = assessPayloadOf(effect);
    if (payload === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const evaluation = this.state.evaluations[payload.evaluationId];
    if (evaluation === undefined || evaluation.state === 'decided') {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const busyThread = this.activeEvaluationsOn(payload.threadKey).some(
      (candidate) => candidate.id !== evaluation.id && candidate.state === 'running',
    );
    if (busyThread) return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
    if (effect.attempts >= this.settings.maxEvaluationAttempts) {
      await this.failEvaluationUnlocked(
        evaluation,
        effect,
        effect.lastError ?? 'the assessment did not settle before its deadline',
        now,
      );
      return { status: 'handled' };
    }
    let sessionId: string;
    try {
      const router = await this.sessions.ensureRouter(this.settings.workspaceId);
      sessionId = router.sessionId;
      if (await this.sessions.isBusy(sessionId)) {
        return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
      }
      await this.sessions.submit(
        sessionId,
        renderCandidate({
          evaluationId: payload.evaluationId,
          threadKey: payload.threadKey,
          source: payload.triggers[0]?.source ?? '',
          strength: payload.strength,
          policy: this.state.policy,
          scope: payload.scope,
          triggers: payload.triggers,
          tickets: ticketsOnThread(this.state.tickets, payload.threadKey),
        }),
        { kind: 'assess', evaluationId: payload.evaluationId, effectId: effect.id },
      );
      this.routable.record(sessionId, payload.evaluationId);
    } catch (error) {
      const detail = messageOf(error);
      const health = this.routerHealth('error', detail, now);
      await this.commit(health === undefined ? [] : [health]);
      return {
        status: 'retried',
        error: detail,
        retryAfterMs: this.backoffFor(effect),
        maxAttempts: this.settings.maxEvaluationAttempts,
      };
    }
    const deadlineAt = now + this.settings.evaluationTimeoutMs;
    const events: SuperAgentEngineEvent[] = [
      { type: 'evaluation.started', evaluationId: evaluation.id, deadlineAt },
      {
        type: 'effect.updated',
        effect: {
          ...effect,
          attempts: effect.attempts + 1,
          dueAt: deadlineAt,
          lastError: undefined,
        },
      },
    ];
    const health = this.routerHealth('ready', `${sessionId}: assessment submitted`, now);
    if (health !== undefined) events.push(health);
    await this.commit(events);
    return { status: 'submitted' };
  }

  private routerHealth(
    state: 'ready' | 'error',
    detail: string,
    now: number,
  ): SuperAgentEngineEvent | undefined {
    const current = this.state.health[ROUTER_HEALTH_KEY];
    if (current?.state === state) return undefined;
    return {
      type: 'health.updated',
      entry: { key: ROUTER_HEALTH_KEY, state, detail, at: now },
    };
  }

  private async processLaunchUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const ticketId = ticketIdOf(effect);
    if (ticketId === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const assignment = ticket.assignment;
    if (assignment === undefined || assignment.state === 'ended') {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    if (!this.revalidates(ticket)) {
      await this.refuseLaunchUnlocked(effect, ticket, now);
      return { status: 'handled' };
    }
    if (runningWorkers(this.state.tickets) >= this.settings.maxWorkers) {
      return { status: 'deferred', retryAfterMs: this.settings.slotRetryMs };
    }
    let sessionId: string;
    try {
      sessionId = await workerSessionOf(this.sessions, ticket, effect.payload['recovered'] === true);
    } catch (error) {
      return {
        status: 'retried',
        error: messageOf(error),
        retryAfterMs: this.backoffFor(effect),
        permanent: isPermanentWorkerFailure(error),
      };
    }
    const running: Ticket = {
      ...ticket,
      updatedAt: now,
      assignment: { ...assignment, state: 'running', startedAt: now, workerSessionId: sessionId },
    };
    await this.commit([{ type: 'ticket.updated', ticket: running }]);
    try {
      await this.sessions.submit(sessionId, textOfEffect(effect), {
        kind: 'launch',
        ticketId: ticket.id,
        effectId: effect.id,
      });
    } catch (error) {
      return {
        status: 'retried',
        error: messageOf(error),
        retryAfterMs: this.backoffFor(effect),
      };
    }
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      ...this.healthRemoval(this.effectHealthKeyFor('launch', ticketIdOf(effect))),
    ]);
    return { status: 'submitted' };
  }

  private async refuseLaunchUnlocked(effect: Effect, ticket: Ticket, now: number): Promise<void> {
    const current = ticket.assignment;
    const assignmentId = effect.payload['assignmentId'];
    const endedAssignment =
      current !== undefined &&
      current.state !== 'ended' &&
      (typeof assignmentId !== 'string' ||
        assignmentId.length === 0 ||
        assignmentId === current.id)
        ? { ...current, state: 'ended' as const, endedAt: now }
        : undefined;
    const next: Ticket = {
      ...ticket,
      updatedAt: now,
      ...(endedAssignment === undefined ? {} : { assignment: endedAssignment }),
    };
    const events: SuperAgentEngineEvent[] = [];
    for (const candidate of Object.values(this.state.effects)) {
      if (candidate.kind !== 'launch' || candidate.payload['ticketId'] !== ticket.id) continue;
      events.push({ type: 'effect.removed', effectId: candidate.id });
      events.push(...this.effectHealthRemoval(candidate));
    }
    events.push({
      type: 'health.updated',
      entry: {
        key: this.effectHealthKeyFor('launch', ticketIdOf(effect)),
        state: 'error',
        detail: `${effect.id}: the mandate for ticket ${ticket.id} no longer revalidates under policy ${this.state.policy.version}, so the launch was not submitted`,
        at: now,
      },
    });
    events.push({ type: 'ticket.updated', ticket: next });
    await this.commit(events);
  }

  private async processDeliverUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const ticketId = ticketIdOf(effect);
    if (ticketId === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const assignment = ticket.assignment;
    if (assignment === undefined || assignment.state === 'ended') {
      if (ticket.attention?.status === 'pending') {
        return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
      }
      if (!this.revalidates(ticket)) {
        await this.failDeliveryUnlocked(effect, 'the mandate no longer revalidates', now);
        return { status: 'handled' };
      }
      await this.commit([
        { type: 'effect.removed', effectId: effect.id },
        {
          type: 'ticket.updated',
          ticket: { ...ticket, updatedAt: now, pendingInputs: undefined },
        },
        {
          type: 'effect.updated',
          effect: this.resumeEffect(
            ticket,
            withPendingInputs(textOfEffect(effect), ticket.pendingInputs),
            'human',
            now,
          ),
        },
        ...this.healthRemoval(this.effectHealthKeyFor('deliver', ticketIdOf(effect))),
      ]);
      return { status: 'handled' };
    }
    if (assignment.state !== 'running' || assignment.workerSessionId.length === 0) {
      return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
    }
    let sessionId: string;
    try {
      sessionId = await workerSessionOf(this.sessions, ticket, false);
      if (sessionId !== assignment.workerSessionId) {
        await this.commit([
          {
            type: 'ticket.updated',
            ticket: {
              ...ticket,
              updatedAt: now,
              assignment: { ...assignment, workerSessionId: sessionId },
            },
          },
        ]);
      }
      await this.sessions.resume(sessionId);
      await this.sessions.submit(sessionId, textOfEffect(effect), {
        kind: 'deliver',
        ticketId: ticket.id,
        effectId: effect.id,
      });
    } catch (error) {
      return {
        status: 'retried',
        error: messageOf(error),
        retryAfterMs: this.backoffFor(effect),
        permanent: isPermanentWorkerFailure(error),
      };
    }
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      ...this.healthRemoval(this.effectHealthKeyFor('deliver', ticketIdOf(effect))),
    ]);
    return { status: 'submitted' };
  }

  private async processResumeUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const ticketId = ticketIdOf(effect);
    if (ticketId === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined || ticket.ended !== undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    if (!this.revalidates(ticket)) {
      await this.refuseResumeUnlocked(effect, ticket, now);
      return { status: 'handled' };
    }
    const assignment = ticket.assignment;
    if (assignment === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    if (runningWorkers(this.state.tickets) >= this.settings.maxWorkers + 1) {
      return { status: 'deferred', retryAfterMs: this.settings.slotRetryMs };
    }
    let sessionId: string | undefined;
    try {
      sessionId = await workerSessionOf(this.sessions, ticket, assignment.state === 'pending');
      if (assignment.state !== 'running' || assignment.workerSessionId !== sessionId) {
        await this.commit([
          {
            type: 'ticket.updated',
            ticket: {
              ...ticket,
              updatedAt: now,
              assignment: {
                ...assignment,
                state: 'running',
                startedAt: assignment.startedAt ?? now,
                workerSessionId: sessionId,
              },
            },
          },
        ]);
      }
      await this.sessions.resume(sessionId);
      await this.sessions.submit(sessionId, textOfEffect(effect), {
        kind: 'resume',
        ticketId: ticket.id,
        effectId: effect.id,
      });
    } catch (error) {
      const detail = messageOf(error);
      await this.commit([
        {
          type: 'health.updated',
          entry: {
            key:
              sessionId === undefined
                ? this.effectHealthKeyFor('resume', ticketIdOf(effect))
                : healthKeyOf('worker', sessionId),
            state: 'error',
            detail,
            at: now,
          },
        },
      ]);
      return {
        status: 'retried',
        error: detail,
        retryAfterMs: this.backoffFor(effect),
        permanent: isPermanentWorkerFailure(error),
      };
    }
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      ...this.healthRemoval(this.effectHealthKeyFor('resume', ticketIdOf(effect))),
      ...(sessionId === undefined ? [] : this.healthRemoval(healthKeyOf('worker', sessionId))),
    ]);
    return { status: 'submitted' };
  }

  private async refuseResumeUnlocked(effect: Effect, ticket: Ticket, now: number): Promise<void> {
    const current = ticket.assignment;
    const assignmentId = effect.payload['assignmentId'];
    const endedAssignment =
      current !== undefined &&
      current.state !== 'ended' &&
      (typeof assignmentId !== 'string' ||
        assignmentId.length === 0 ||
        assignmentId === current.id)
        ? { ...current, state: 'ended' as const, endedAt: now }
        : undefined;
    const next: Ticket = {
      ...ticket,
      updatedAt: now,
      ...(endedAssignment === undefined ? {} : { assignment: endedAssignment }),
    };
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      {
        type: 'health.updated',
        entry: {
          key: this.effectHealthKeyFor('resume', ticketIdOf(effect)),
          state: 'error',
          detail: `${effect.id}: the mandate for ticket ${ticket.id} no longer revalidates under policy ${this.state.policy.version}, so the resume was not submitted`,
          at: now,
        },
      },
      { type: 'ticket.updated', ticket: next },
    ]);
  }

  private async processReplyUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const ticketId = ticketIdOf(effect);
    const threadKey = effect.payload['threadKey'];
    const idempotencyKey = effect.payload['idempotencyKey'];
    if (
      ticketId === undefined ||
      typeof threadKey !== 'string' ||
      typeof idempotencyKey !== 'string'
    ) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const source = this.state.sources[ticket.mandate.source];
    if (source === undefined) {
      if (ticket.mandate.basis.via === 'operator') {
        await this.commit([
          { type: 'effect.removed', effectId: effect.id },
          ...this.effectHealthRemoval(effect),
        ]);
        return { status: 'handled' };
      }
      await this.failEffectUnlocked(effect, `source ${ticket.mandate.source} is not configured`, now);
      return { status: 'handled' };
    }
    try {
      await this.sources.send({
        source: sourceInfoOf(source),
        message: { threadKey, body: textOfEffect(effect), idempotencyKey },
        now,
      });
    } catch (error) {
      const retryAfter = retryAfterOf(error);
      return {
        status: 'retried',
        error: messageOf(error),
        retryAfterMs:
          retryAfter === undefined ? this.backoffFor(effect) : Math.max(1, retryAfter),
        permanent: !isRetryableFailure(error),
      };
    }
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      ...this.healthRemoval(this.effectHealthKeyFor('reply', ticketIdOf(effect))),
    ]);
    return { status: 'submitted' };
  }

  private async processNotifyUnlocked(effect: Effect, now: number): Promise<EffectStep> {
    const ticketId = ticketIdOf(effect);
    if (ticketId === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const ticket = this.state.tickets[ticketId];
    if (ticket === undefined) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    const batch = collectNotifyBatchForSession(this.state.effects, this.state.tickets, effect, now);
    if (batch !== undefined) {
      if (await this.sessions.isBusy(batch.sessionId)) {
        return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
      }
      try {
        await this.sessions.notify(batch.sessionId, batch.text);
      } catch (error) {
        return {
          status: 'retried',
          error: messageOf(error),
          retryAfterMs: this.backoffFor(effect),
        };
      }
      await this.commit([
        ...batch.effectIds.map((effectId) => ({ type: 'effect.removed' as const, effectId })),
        ...batch.ticketIds.flatMap((id) => this.healthRemoval(this.effectHealthKeyFor('notify', id))),
      ]);
      return { status: 'handled' };
    }
    const sessionId = ticket.assignment?.workerSessionId;
    if (sessionId === undefined || sessionId.length === 0) {
      await this.commit([{ type: 'effect.removed', effectId: effect.id }]);
      return { status: 'handled' };
    }
    if (await this.sessions.isBusy(sessionId)) {
      return { status: 'deferred', retryAfterMs: this.settings.busyRetryMs };
    }
    try {
      await this.sessions.notify(sessionId, textOfEffect(effect));
    } catch (error) {
      return {
        status: 'retried',
        error: messageOf(error),
        retryAfterMs: this.backoffFor(effect),
      };
    }
    await this.commit([
      { type: 'effect.removed', effectId: effect.id },
      ...this.healthRemoval(this.effectHealthKeyFor('notify', ticketIdOf(effect))),
    ]);
    return { status: 'handled' };
  }

  private async failEffectUnlocked(effect: Effect, error: string, now: number): Promise<void> {
    if (effect.kind === 'assess') {
      const payload = assessPayloadOf(effect);
      const evaluation = payload === undefined ? undefined : this.state.evaluations[payload.evaluationId];
      if (evaluation !== undefined) {
        await this.failEvaluationUnlocked(evaluation, effect, error, now);
        return;
      }
    }
    if (effect.kind === 'launch') {
      await this.failLaunchUnlocked(effect, error, now);
      return;
    }
    if (effect.kind === 'deliver') {
      await this.failDeliveryUnlocked(effect, error, now);
      return;
    }
    if (effect.kind === 'resume') {
      await this.failResumeUnlocked(effect, error, now);
      return;
    }
    await this.commit([
      {
        type: 'health.updated',
        entry: {
          key: this.effectHealthKeyFor(effect.kind, ticketIdOf(effect)),
          state: 'error',
          detail: `${effect.id}: ${error}`,
          at: now,
        },
      },
      { type: 'effect.removed', effectId: effect.id },
    ]);
  }

  private async failEvaluationUnlocked(
    evaluation: Evaluation,
    effect: Effect,
    error: string,
    now: number,
  ): Promise<void> {
    await this.commit([
      {
        type: 'evaluation.decided',
        evaluationId: evaluation.id,
        decision: { kind: 'unavailable', reason: error },
      },
      { type: 'effect.removed', effectId: effect.id },
      {
        type: 'health.updated',
        entry: {
          key: `evaluation:${evaluation.id}`,
          state: 'error',
          detail: error,
          at: now,
        },
      },
    ]);
  }

  private async failDeliveryUnlocked(effect: Effect, error: string, now: number): Promise<void> {
    const ticketId = ticketIdOf(effect);
    const ticket = ticketId === undefined ? undefined : this.state.tickets[ticketId];
    const events: SuperAgentEngineEvent[] = [];
    if (ticket !== undefined && ticket.ended === undefined) {
      const text = textOfEffect(effect);
      const pendingInputs =
        text.length === 0 ? ticket.pendingInputs : [...(ticket.pendingInputs ?? []), text];
      events.push({
        type: 'ticket.updated',
        ticket: {
          ...ticket,
          updatedAt: now,
          deliveryError: error,
          ...(pendingInputs === undefined ? {} : { pendingInputs }),
        },
      });
    }
    events.push({ type: 'effect.removed', effectId: effect.id });
    events.push({
      type: 'health.updated',
      entry: {
        key: this.effectHealthKeyFor('deliver', ticketIdOf(effect)),
        state: 'error',
        detail: `${effect.id}: ${error}`,
        at: now,
      },
    });
    await this.commit(events);
  }

  private async failResumeUnlocked(effect: Effect, error: string, now: number): Promise<void> {
    const ticketId = ticketIdOf(effect);
    const ticket = ticketId === undefined ? undefined : this.state.tickets[ticketId];
    const events: SuperAgentEngineEvent[] = [{ type: 'effect.removed', effectId: effect.id }];
    if (ticket !== undefined && ticket.ended === undefined) {
      const assignment = ticket.assignment;
      const endedAssignment =
        assignment === undefined || assignment.state === 'ended'
          ? assignment
          : { ...assignment, state: 'ended' as const, endedAt: now };
      events.push({
        type: 'ticket.updated',
        ticket: {
          ...ticket,
          updatedAt: now,
          deliveryError: error,
          ...(endedAssignment === undefined ? {} : { assignment: endedAssignment }),
        },
      });
    }
    events.push({
      type: 'health.updated',
      entry: {
        key: this.effectHealthKeyFor('resume', ticketIdOf(effect)),
        state: 'error',
        detail: `${effect.id}: ${error}`,
        at: now,
      },
    });
    await this.commit(events);
  }

  private async failLaunchUnlocked(effect: Effect, error: string, now: number): Promise<void> {
    const ticketId = ticketIdOf(effect);
    const ticket = ticketId === undefined ? undefined : this.state.tickets[ticketId];
    const events: SuperAgentEngineEvent[] = [{ type: 'effect.removed', effectId: effect.id }];
    if (ticket !== undefined && ticket.ended === undefined) {
      const attention: Attention = {
        id: this.ids.next('attention'),
        question: `The worker for ticket ${ticket.id} could not start: ${error}`,
        since: now,
        status: 'pending',
        expiresAt: now + this.settings.attentionTtlMs,
      };
      const report: Report = {
        state: 'failed',
        summary: error,
        question: attention.question,
        at: now,
      };
      const failed: Ticket = {
        ...ticket,
        updatedAt: now,
        attention,
        latestReport: report,
        ...(ticket.assignment === undefined
          ? {}
          : { assignment: { ...ticket.assignment, state: 'ended' as const, endedAt: now } }),
      };
      const reply = this.replyEffect(failed, renderReportReply(failed, report), now);
      const coordinator = this.coordinatorNotify(
        failed,
        renderCoordinatorNotice(failed, report),
        now,
      );
      const effects = [reply, coordinator].filter((effect): effect is Effect => effect !== undefined);
      events.push(...this.attentionReplacementEvents(ticket.attention));
      events.push({ type: 'attention.opened', attention });
      events.push({
        type: 'ticket.updated',
        ticket: failed,
        ...(effects.length === 0 ? {} : { effects }),
      });
    }
    events.push({
      type: 'health.updated',
      entry: {
        key: this.effectHealthKeyFor('launch', ticketIdOf(effect)),
        state: 'error',
        detail: `${effect.id}: ${error}`,
        at: now,
      },
    });
    await this.commit(events);
  }
}

function rowOf(trigger: Trigger): string | undefined {
  const meta = trigger.meta;
  if (meta === undefined) return undefined;
  const kind = meta['kind'];
  return typeof kind === 'string' && kind.length > 0 ? kind : undefined;
}

function stageActionOf(
  stage: TicketStage,
): 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' | 'queued' | undefined {
  if (stage.stage === 'person') return stage.action;
  if (stage.stage === 'working') return stage.action;
  return undefined;
}

function textOfEffect(effect: Effect): string {
  const text = effect.payload['text'];
  return typeof text === 'string' ? text : '';
}

function samePullRequest(left: PullRequestRef, right: PullRequestRef): boolean {
  return left.repo === right.repo && left.number === right.number;
}

function randomToken(): string {
  return randomUUID().replaceAll('-', '');
}

function existingIdsOf(state: SuperAgentState): readonly string[] {
  const ids: string[] = [];
  for (const ticket of Object.values(state.tickets)) {
    ids.push(ticket.id, ticket.mandate.id);
    if (ticket.assignment !== undefined) ids.push(ticket.assignment.id);
    if (ticket.attention !== undefined) ids.push(ticket.attention.id);
  }
  ids.push(
    ...Object.keys(state.evaluations),
    ...Object.keys(state.attentions),
    ...Object.keys(state.effects),
  );
  return ids;
}
