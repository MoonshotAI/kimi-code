import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

export type ApprovalDecision = 'approved' | 'rejected' | 'cancelled';

export interface ApprovalReviewDetail {
  readonly outcome: 'escalated' | 'failed';
  readonly risk?: 'low' | 'medium' | 'high';
  readonly reason: string;
}

export function formatApprovalReviewTitle(review: ApprovalReviewDetail): string | undefined {
  return review.outcome === 'failed' ? "Tool approval review couldn't finish" : undefined;
}

export interface ApprovalRequest {
  readonly id?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly turnId?: number;
  readonly toolCallId?: string;
  readonly toolName: string;
  readonly action: string;
  readonly display: ToolInputDisplay;
  readonly approvalDetail?: ApprovalReviewDetail;
}

export interface ApprovalResponse {
  readonly decision: ApprovalDecision;
  readonly scope?: 'session';
  readonly feedback?: string;
  readonly selectedLabel?: string;
}

/** An unavailable approval is not a decision and must never enter session permission rules. */
export type ApprovalResult =
  | ApprovalResponse
  | { readonly decision: 'error'; readonly error: 'request_failed' | 'invalid_option' };
