import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type SpecRunPhase =
  | 'idle'
  | 'implementing'
  | 'verifying'
  | 'complete'
  | 'blocked'
  | 'cancelled';

export type SpecBlockedKind =
  | 'budget'
  | 'verifier_error'
  | 'contract_tamper'
  | 'spec_defect'
  | 'impossible'
  | 'install_pending'
  | 'other';

export interface SpecPreflightRecord {
  readonly draftSha256: string;
  readonly ok: boolean;
  readonly at: number;
  readonly reviewerAgentId?: string;
  readonly summary?: string;
}

export interface SpecVerdictSummary {
  readonly ok: boolean;
  readonly reason: string;
  readonly missing: readonly string[];
}

export interface SpecSubmitResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface SpecRunState {
  readonly phase: SpecRunPhase;
  readonly specId?: string;
  readonly revisionKey?: string;
  readonly revisionSha256?: string;
  readonly round: number;
  readonly turns: number;
  readonly lastVerdict?: SpecVerdictSummary;
  readonly blockedKind?: SpecBlockedKind;
  readonly blockedReason?: string;
  readonly verifierErrors: number;
  readonly preflight?: SpecPreflightRecord;
}

export interface IAgentSpecRunService {
  readonly _serviceBrand: undefined;
  ensureContinuation(): void;
  block(kind: SpecBlockedKind, reason: string): Promise<void>;
  complete(reason: string): Promise<void>;
  submitForReview(acceptanceReport: string, signal?: AbortSignal): Promise<SpecSubmitResult>;
}

export const IAgentSpecRunService: ServiceIdentifier<IAgentSpecRunService> =
  createDecorator<IAgentSpecRunService>('agentSpecRunService');