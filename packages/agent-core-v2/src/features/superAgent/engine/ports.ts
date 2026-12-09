import type { AssignmentVerdict, VerdictEvidence, VerdictOutcome } from '../bunny/verdict';
import type {
  AcceptMode,
  ActorRef,
  Decision,
  HealthEntry,
  Policy,
  ReportState,
  Space,
  Ticket,
  TicketOutcome,
  WorkingStateKind,
  WorkingStateScope,
} from '../core/model';
import type { TicketStage } from '../core/stage';
import type { SetupProblem } from '../core/setup';
import type { SourceMessage, SourcePollResult, SourceSendResult } from '../sources/kind';
import type { SourceCursor } from '../store/state';
import type { SuperAgentStore } from '../store/store';

export interface SuperAgentSessionRef {
  readonly sessionId: string;
  readonly created: boolean;
}

export interface SuperAgentWorkerRequest {
  readonly ticketId: string;
  readonly assignmentId: string;
  readonly title: string;
  readonly scope: string;
  readonly mandateId: string;
  readonly threadKey?: string;
  readonly previousSessionId?: string;
  readonly recovered: boolean;
}

export type SuperAgentSubmitKind = 'assess' | 'launch' | 'deliver' | 'resume';

export interface SuperAgentSubmitOrigin {
  readonly kind: SuperAgentSubmitKind;
  readonly ticketId?: string;
  readonly evaluationId?: string;
  readonly effectId?: string;
}

export interface SuperAgentSessionHost {
  ensureRouter(workspaceId: string): Promise<SuperAgentSessionRef>;
  ensureWorker(ticket: SuperAgentWorkerRequest): Promise<SuperAgentSessionRef>;
  submit(sessionId: string, text: string, origin: SuperAgentSubmitOrigin): Promise<void>;
  notify(sessionId: string, text: string): Promise<void>;
  isBusy(sessionId: string): Promise<boolean>;
  resume(sessionId: string): Promise<void>;
  closeWorker(sessionId: string): Promise<void>;
}

export interface SuperAgentClock {
  now(): number;
}

export interface SuperAgentIds {
  next(prefix: string): string;
  seed?(ids: Iterable<string>): void;
}

export interface SuperAgentSourceDefinition {
  readonly id: string;
  readonly kind: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly enabled?: boolean;
}

export interface SuperAgentSourceInfo {
  readonly id: string;
  readonly kind: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cursor?: SourceCursor;
  readonly enabled: boolean;
}

export interface SuperAgentSourcePollRequest {
  readonly source: SuperAgentSourceInfo;
  readonly threads: readonly string[];
  readonly now: number;
}

export interface SuperAgentSourceSendRequest {
  readonly source: SuperAgentSourceInfo;
  readonly message: SourceMessage;
  readonly now: number;
}

export interface SuperAgentSourceHost {
  list(): readonly SuperAgentSourceDefinition[];
  poll(request: SuperAgentSourcePollRequest): Promise<SourcePollResult>;
  send(request: SuperAgentSourceSendRequest): Promise<SourceSendResult>;
}

export interface SuperAgentEngineOptions {
  readonly workspaceId: string;
  readonly store: SuperAgentStore;
  readonly sessions: SuperAgentSessionHost;
  readonly sources: SuperAgentSourceHost;
  readonly clock?: SuperAgentClock;
  readonly ids?: SuperAgentIds;
  readonly policy?: Policy;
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
  readonly maxEndedTickets?: number;
  readonly maxDecidedEvaluations?: number;
  readonly maxAttentions?: number;
  readonly maxHealthEntries?: number;
  readonly healthRetentionMs?: number;
}

export interface SuperAgentSettings {
  readonly workspaceId: string;
  readonly maxWorkers: number;
  readonly reviewReady: boolean;
  readonly maxEvaluationAttempts: number;
  readonly maxEffectAttempts: number;
  readonly maxReplyAttempts: number;
  readonly evaluationTimeoutMs: number;
  readonly busyRetryMs: number;
  readonly slotRetryMs: number;
  readonly effectBaseDelayMs: number;
  readonly effectMaxDelayMs: number;
  readonly replyBaseDelayMs: number;
  readonly replyMaxDelayMs: number;
  readonly dedupeLimit: number;
  readonly sourceStaleMs: number;
  readonly workerInactiveMs: number;
  readonly attentionTtlMs: number;
  readonly maxEndedTickets: number;
  readonly maxDecidedEvaluations: number;
  readonly maxAttentions: number;
  readonly maxHealthEntries: number;
  readonly healthRetentionMs: number;
}

export interface SuperAgentHealthCheck {
  readonly staleSources: number;
  readonly inactiveWorkers: number;
  readonly expiredAttentions: number;
}

export interface SuperAgentEndedTicket {
  readonly ticketId: string;
  readonly title: string;
  readonly endedAt: number;
}

export interface SuperAgentWorktreeCleanupReport {
  readonly offered: number;
  readonly removed: number;
  readonly kept: number;
  readonly failed: number;
  readonly detail?: string;
}

export interface SuperAgentCleanupPort {
  cleanupEndedTickets(
    tickets: readonly SuperAgentEndedTicket[],
  ): Promise<SuperAgentWorktreeCleanupReport>;
}

export interface SuperAgentSourceView {
  readonly id: string;
  readonly kind: string;
  readonly enabled: boolean;
  readonly failures: number;
  readonly lastPolledAt?: number;
  readonly lastError?: string;
  readonly cursor?: SourceCursor;
}

export interface SuperAgentStatusCounts {
  readonly open: number;
  readonly ended: number;
  readonly attention: number;
  readonly review: number;
  readonly working: number;
  readonly idle: number;
}

export interface SuperAgentStatus {
  readonly workspaceId: string;
  readonly started: boolean;
  readonly paused: boolean;
  readonly policyVersion: string;
  readonly acceptMode: AcceptMode;
  readonly tickets: SuperAgentStatusCounts;
  readonly evaluations: number;
  readonly effects: number;
  readonly sources: number;
  readonly health: { readonly ok: boolean; readonly errors: number };
  readonly lastEventSeq: number;
  readonly updatedAt: number;
  readonly lastError?: string;
}

export interface SuperAgentSetupReport {
  readonly ready: boolean;
  readonly problems: readonly SetupProblem[];
}

export interface SuperAgentServiceStatus extends SuperAgentStatus {
  readonly setup: SuperAgentSetupReport;
}

export interface SuperAgentTicketFilter {
  readonly stage?: TicketStage['stage'];
  readonly action?: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' | 'queued';
  readonly attentionOnly?: boolean;
  readonly spaceId?: string;
  readonly limit?: number;
}

export interface SuperAgentTicketView {
  readonly ticket: Ticket;
  readonly stage: TicketStage;
  readonly worktree?: SuperAgentTicketWorktree;
}

export interface SuperAgentTicketWorktree {
  readonly path: string;
  readonly branch: string;
}

export interface SuperAgentWorktreeDiff {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly untracked: number;
  readonly summary: string;
}

export interface SuperAgentHealthReport {
  readonly ok: boolean;
  readonly entries: readonly HealthEntry[];
}

export interface SuperAgentIntakeResult {
  readonly outcome:
    | 'deduped'
    | 'paused'
    | 'rejected'
    | 'ignored'
    | 'delivered'
    | 'resumed'
    | 'accepted'
    | 'evaluated';
  readonly evaluationId?: string;
  readonly ticketId?: string;
  readonly threadKey?: string;
  readonly reason?: string;
}

export interface SuperAgentDispatchInput {
  readonly title: string;
  readonly scope: string;
  readonly instruction: string;
  readonly actor: ActorRef;
  readonly sessionId?: string;
  readonly space?: string;
}

export interface SuperAgentDispatchRequest {
  readonly title: string;
  readonly scope: string;
  readonly instruction: string;
  readonly sessionId?: string;
  readonly space?: string;
}

export type SuperAgentDispatchResult =
  | { readonly status: 'dispatched'; readonly ticketId: string; readonly stage: TicketStage }
  | {
      readonly status: 'refused';
      readonly reason: 'paused' | 'not_started' | 'invalid' | 'unknown-space';
    };

export type SuperAgentAssessmentResult =
  | {
      readonly status: 'decided';
      readonly evaluationId: string;
      readonly decision: Decision;
      readonly ticketId?: string;
    }
  | { readonly status: 'ignored'; readonly evaluationId: string; readonly reason: string };

export type SuperAgentRouterStopResult =
  | { readonly status: 'stopped'; readonly ticketId: string }
  | { readonly status: 'refused'; readonly ticketId: string; readonly detail: string };

export interface SuperAgentPullRequestInput {
  readonly number: number;
  readonly repo?: string;
}

export interface SuperAgentReportInput {
  readonly state: ReportState;
  readonly summary: string;
  readonly question?: string;
  readonly pullRequest?: SuperAgentPullRequestInput | string;
  readonly evidence?: readonly VerdictEvidence[];
  readonly assignmentId?: string;
  readonly workerSessionId?: string;
}

export interface SuperAgentWorkingStateInput {
  readonly kind: WorkingStateKind;
  readonly scope: WorkingStateScope;
  readonly text: string;
  readonly replaces?: string;
  readonly expiresAt?: number;
}

export interface SuperAgentSpaceCreateInput {
  readonly name: string;
  readonly goal?: string;
  readonly projects?: readonly string[];
  readonly context?: string;
}

export interface SuperAgentSpaceUpdateInput {
  readonly name?: string;
  readonly goal?: string;
  readonly projects?: readonly string[];
  readonly context?: string;
}

export interface SuperAgentSpaceView {
  readonly space: Space;
  readonly counts: {
    readonly open: number;
    readonly ended: number;
  };
}

export type SuperAgentSpaceWriteResult =
  | { readonly status: 'created'; readonly space: Space }
  | { readonly status: 'updated'; readonly space: Space }
  | {
      readonly status: 'refused';
      readonly reason: 'invalid' | 'duplicate' | 'unknown';
    };

export type SuperAgentSpaceContextResult =
  | { readonly status: 'read'; readonly context?: string; readonly revision: string }
  | { readonly status: 'written'; readonly context?: string; readonly revision: string }
  | { readonly status: 'refused'; readonly reason: 'invalid' | 'unknown' | 'revision' };

export type SuperAgentReportResult =
  | { readonly accepted: true; readonly ticketId: string; readonly stage: TicketStage }
  | { readonly accepted: false; readonly ticketId: string; readonly reason: string };

export interface SuperAgentCloseInput {
  readonly outcome: Exclude<TicketOutcome, 'stopped'>;
  readonly reason: string;
  readonly verdict?: AssignmentVerdict;
}

export interface SuperAgentAcceptOptions {
  readonly outcome?: VerdictOutcome;
  readonly evidence?: readonly VerdictEvidence[];
}

export type SuperAgentAcceptResult =
  | { readonly accepted: true; readonly ticketId: string }
  | { readonly accepted: false; readonly ticketId: string; readonly reason: string };

export interface SuperAgentDrainResult {
  readonly processed: number;
  readonly submitted: number;
  readonly retried: number;
  readonly deferred: number;
  readonly failed: number;
}

export interface SuperAgentPolicyChange {
  readonly version: string;
  readonly affected: readonly string[];
  readonly evaluations: number;
}

export interface SuperAgentPollSummary {
  readonly sourceId: string;
  readonly outcome: 'polled' | 'paused' | 'disabled' | 'unknown';
  readonly triggers: number;
  readonly issues: number;
  readonly failures: number;
  readonly error?: string;
}
