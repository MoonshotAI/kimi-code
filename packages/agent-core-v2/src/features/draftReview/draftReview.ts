import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export const DRAFT_REVIEW_AGENT_HELPER = 'draft_review';

export type DraftReviewKind = 'spec' | 'plan';
export type DraftReviewSeverity = 'blocking' | 'suggestion';
export type DraftReviewArea =
  | 'scope'
  | 'requirements'
  | 'design'
  | 'tasks'
  | 'risk'
  | 'verification'
  | 'investigation';

export interface DraftReviewFinding {
  readonly severity: DraftReviewSeverity;
  readonly area: DraftReviewArea;
  readonly finding: string;
  readonly requiredFix: string;
}

export interface DraftReviewVerdict {
  readonly ok: boolean;
  readonly summary: string;
  readonly findings: readonly DraftReviewFinding[];
  readonly checked: readonly string[];
}

export interface DraftReviewRequest {
  readonly kind: DraftReviewKind;
  readonly draft: string;
  readonly draftSha256: string;
  readonly userRequest?: string;
  readonly signal?: AbortSignal;
}

export interface IDraftReviewService {
  readonly _serviceBrand: undefined;
  review(request: DraftReviewRequest): Promise<DraftReviewVerdict>;
}

export const IDraftReviewService: ServiceIdentifier<IDraftReviewService> =
  createDecorator<IDraftReviewService>('draftReviewService');