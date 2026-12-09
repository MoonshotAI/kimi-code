import type { AssignmentVerdict, VerdictEvidence } from '../bunny/verdict';

export type AcceptMode = 'off' | 'observe' | 'auto';

export type Strength = 'explicit' | 'inferred';

export type Admission = 'ignore' | 'inferred' | 'explicit';

export type Addressed = 'mention' | 'direct';

export type GateReason =
  | 'not_a_member'
  | 'no_mention'
  | 'admission_ignored'
  | 'not_human'
  | 'source_ignored';

export type ReportState =
  | 'progress'
  | 'waiting'
  | 'ready'
  | 'blocked'
  | 'failed'
  | 'dropped';

export type AssignmentState = 'pending' | 'running' | 'ended';

export type TicketOutcome = 'completed' | 'stopped' | 'merged' | 'closed' | 'dropped';

export type EffectKind = 'assess' | 'launch' | 'deliver' | 'reply' | 'notify' | 'resume';

export interface ActorRef {
  readonly source: string;
  readonly id: string;
  readonly name?: string;
}

export interface Rule {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly instruction: string;
}

export interface AdmissionRow {
  readonly listedUnaddressed?: 'ignore' | 'inferred';
  readonly unlistedAddressed?: Admission;
  readonly unlistedUnaddressed?: 'ignore' | 'inferred';
}

export type AdmissionTable = Readonly<Record<string, AdmissionRow>>;

export interface SourcePolicy {
  readonly allowed: readonly ActorRef[];
  readonly bots: readonly ActorRef[];
  readonly admission: AdmissionTable;
}

export interface Policy {
  readonly version: string;
  readonly acceptMode: AcceptMode;
  readonly rules: readonly Rule[];
  readonly sources: Readonly<Record<string, SourcePolicy>>;
}

export interface GateScope {
  readonly listened: boolean;
  readonly observed: boolean;
  readonly scopeId?: string;
  readonly row?: string;
}

export interface Trigger {
  readonly id: string;
  readonly source: string;
  readonly externalId: string;
  readonly threadKey: string;
  readonly actor: ActorRef;
  readonly human: boolean;
  readonly addressed: Addressed | false;
  readonly body: string;
  readonly receivedAt: number;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface Thread {
  readonly key: string;
  readonly source: string;
  readonly ticketIds: readonly string[];
  readonly subscriptions: readonly string[];
  readonly context: readonly string[];
}

export interface MandateBasis {
  readonly via: 'addressed' | 'followup' | 'admission' | 'bot' | 'operator';
  readonly scope?: string;
  readonly row?: string;
  readonly cell?: 'listedUnaddressed' | 'unlistedAddressed' | 'unlistedUnaddressed';
  readonly sender?: string;
  readonly addressed?: Addressed;
  readonly observation?: { readonly mode: AcceptMode };
}

export interface Mandate {
  readonly id: string;
  readonly policyVersion: string;
  readonly scope: string;
  readonly strength: Strength;
  readonly rules: readonly string[];
  readonly actor: ActorRef;
  readonly source: string;
  readonly basis: MandateBasis;
}

export interface PullRequestRef {
  readonly repo: string;
  readonly number: number;
}

export interface Report {
  readonly state: ReportState;
  readonly summary: string;
  readonly question?: string;
  readonly pullRequest?: PullRequestRef;
  readonly evidence?: readonly VerdictEvidence[];
  readonly at: number;
}

export interface Attention {
  readonly id: string;
  readonly question: string;
  readonly since: number;
  readonly status: 'pending' | 'answered' | 'expired';
  readonly answer?: string;
  readonly followUps?: readonly string[];
  readonly expiresAt?: number;
}

export interface Assignment {
  readonly id: string;
  readonly workerSessionId: string;
  readonly state: AssignmentState;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface TicketEnd {
  readonly at: number;
  readonly outcome: TicketOutcome;
  readonly reason: string;
  readonly verdict?: AssignmentVerdict;
}

export interface Ticket {
  readonly id: string;
  readonly title: string;
  readonly scope: string;
  readonly spaceId?: string;
  readonly mandate: Mandate;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly subscriptions: readonly string[];
  readonly assignment?: Assignment;
  readonly latestReport?: Report;
  readonly reportHistory?: readonly Report[];
  readonly dispatchSessionId?: string;
  readonly pullRequest?: PullRequestRef;
  readonly attention?: Attention;
  readonly pendingInputs?: readonly string[];
  readonly deliveryError?: string;
  readonly lastHumanInputAt?: number;
  readonly ended?: TicketEnd;
}

export interface Input {
  readonly id: string;
  readonly ticketId: string;
  readonly kind: 'trigger' | 'policy' | 'resume' | 'note';
  readonly text: string;
  readonly at: number;
  readonly readAt?: number;
}

export interface DecisionAccept {
  readonly kind: 'accept';
  readonly title: string;
  readonly scope: string;
  readonly reason: string;
  readonly rules: readonly string[];
}

export interface DecisionStop {
  readonly kind: 'stop';
  readonly reason: string;
}

export interface DecisionAttach {
  readonly kind: 'attach';
  readonly ticketId: string;
  readonly reason: string;
}

export interface DecisionIgnore {
  readonly kind: 'ignore';
  readonly reason: string;
  readonly wouldAccept?: boolean;
}

export interface DecisionUnavailable {
  readonly kind: 'unavailable';
  readonly reason: string;
}

export type Decision =
  | DecisionAccept
  | DecisionStop
  | DecisionAttach
  | DecisionIgnore
  | DecisionUnavailable;

export type EvaluationState = 'queued' | 'running' | 'decided';

export interface Evaluation {
  readonly id: string;
  readonly threadKey: string;
  readonly triggerIds: readonly string[];
  readonly state: EvaluationState;
  readonly deadlineAt?: number;
  readonly decision?: Decision;
}

export interface Effect {
  readonly id: string;
  readonly kind: EffectKind;
  readonly key: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attempts: number;
  readonly dueAt: number;
  readonly lastError?: string;
}

export interface HealthEntry {
  readonly key: string;
  readonly state: 'ready' | 'error';
  readonly detail: string;
  readonly at: number;
}

export type WorkingStateKind = 'correction' | 'constraint' | 'open_question';

export type WorkingStateScope =
  | { readonly kind: 'global' }
  | { readonly kind: 'thread'; readonly threadKey: string }
  | { readonly kind: 'ticket'; readonly ticketId: string }
  | { readonly kind: 'space'; readonly spaceId: string };

export type WorkingStateStatus = 'active' | 'superseded' | 'closed';

export interface WorkingStateEntry {
  readonly id: string;
  readonly kind: WorkingStateKind;
  readonly scope: WorkingStateScope;
  readonly text: string;
  readonly replaces?: string;
  readonly status: WorkingStateStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number;
}

export interface Space {
  readonly id: string;
  readonly name: string;
  readonly goal?: string;
  readonly projects?: readonly string[];
  readonly context?: string;
  readonly contextRevision?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}
