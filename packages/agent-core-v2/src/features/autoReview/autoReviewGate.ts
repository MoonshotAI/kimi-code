import type { PermissionGateReviewer } from '#/agent/permissionGate/permissionGate';
import type { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type {
  IAgentPermissionPolicyService,
  PermissionPolicyEvaluation,
} from '#/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionDecisionReason,
  PermissionMode,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { IFlagService } from '#/app/flag/flag';
import { isMcpToolName } from '#/tool/toolContract';

import { AUTO_REVIEW_FLAG_ID } from './flag';
import type { AutoReviewOutcome, IAutoReviewService } from './review';

const AUTO_REVIEW_ORIGIN = 'auto-review';

type AskPolicyResult = Extract<PermissionPolicyResult, { readonly kind: 'ask' }>;

export function createAutoReviewReviewer(
  flags: IFlagService,
  modes: IAgentPermissionModeService,
  policies: IAgentPermissionPolicyService,
  reviewService: Pick<IAutoReviewService, 'review'>,
): PermissionGateReviewer {
  return async (context, evaluation) => {
    if (
      !flags.enabled(AUTO_REVIEW_FLAG_ID) ||
      modes.mode === 'manual' ||
      (context.toolCall.name !== 'Bash' && !isMcpToolName(context.toolCall.name))
    ) {
      return undefined;
    }
    let askEval: PermissionPolicyEvaluation | undefined;
    if (evaluation.result.kind === 'ask') {
      askEval = evaluation;
    } else if (evaluation.result.kind === 'approve' && evaluation.result.unconditional === true) {
      const manual = await policies.evaluate(context, { mode: 'manual' });
      askEval = manual?.result.kind === 'ask' ? manual : undefined;
    }
    if (askEval?.result.kind !== 'ask' || !canDelegateReview(askEval.result, modes.mode)) {
      return undefined;
    }
    const review = await reviewService.review(context, askEval.policyName);
    const mode = flags.enabled(AUTO_REVIEW_FLAG_ID) ? modes.mode : 'manual';
    if (
      canDelegateReview(askEval.result, mode) &&
      review.decision === 'failed' &&
      review.kind === 'unavailable'
    ) {
      return undefined;
    }
    return resolveAutoReview(context, evaluation, askEval.result, review, mode);
  };
}

function canDelegateReview(ask: AskPolicyResult, mode: PermissionMode): boolean {
  if (mode === 'manual' || ask.reviewable === 'never') return false;
  if (mode === 'yolo' && ask.reviewable === 'auto') return false;
  return true;
}

export function resolveAutoReview(
  context: ResolvedToolExecutionHookContext,
  evaluation: PermissionPolicyEvaluation,
  baseAsk: AskPolicyResult,
  review: AutoReviewOutcome,
  mode: PermissionMode,
): PermissionPolicyEvaluation {
  if (canDelegateReview(baseAsk, mode)) {
    if (review.decision === 'allow') {
      return {
        policyName: AUTO_REVIEW_ORIGIN,
        result: {
          kind: 'approve',
          reason: { ...baseAsk.reason, review_risk: review.risk },
          executionMetadata: evaluation.result.kind === 'approve' ? evaluation.result.executionMetadata : undefined,
        },
      };
    }
    if (review.decision === 'deny' || mode === 'auto') {
      return { policyName: AUTO_REVIEW_ORIGIN, result: denial(context, review, baseAsk.reason) };
    }
  }
  return { policyName: AUTO_REVIEW_ORIGIN, result: fallbackAsk(context, review, baseAsk) };
}

function denial(
  context: ResolvedToolExecutionHookContext,
  review: Exclude<AutoReviewOutcome, { readonly decision: 'allow' }>,
  baseReason?: PermissionDecisionReason,
): Extract<PermissionPolicyResult, { kind: 'deny' }> {
  if (review.decision === 'failed') {
    return {
      kind: 'deny',
      message: `Auto Review could not complete; the tool was not executed: ${review.reason} Do not retry the same action or attempt to fix the review configuration yourself; inform the user in your response that Auto Review failed and include this reason.`,
      reason: { ...baseReason, review_error: true },
    };
  }
  const suffix = review.reason !== undefined && review.reason.length > 0 ? ` ${review.reason}` : '';
  if (review.decision === 'escalate') {
    return {
      kind: 'deny',
      message: `Auto Review did not auto-run tool "${context.toolCall.name}" because user authorization is ambiguous.${suffix} Do not retry the same broad or irreversible action. Prefer a reversible or narrower alternative and continue autonomously; only stop to ask the user in your reply if this exact action and target are strictly required.`,
      reason: { ...baseReason, review_risk: review.risk },
    };
  }
  const guidance = review.risk === 'high'
    ? 'High-risk actions cannot be authorized through Auto Review. Do not retry it or work around the review; tell the user it was blocked.'
    : 'Do not retry it or work around the review; continue without this action if possible, or end your reply by stating the exact action and its target and asking the user to confirm.';
  return {
    kind: 'deny',
    message: `Auto Review denied tool "${context.toolCall.name}"; it was not executed.${suffix} ${guidance}`,
    reason: { ...baseReason, review_risk: review.risk },
  };
}

function fallbackAsk(
  context: ResolvedToolExecutionHookContext,
  review: AutoReviewOutcome,
  baseAsk: AskPolicyResult,
): AskPolicyResult {
  if (review.decision === 'allow' || review.decision === 'deny') {
    return {
      ...baseAsk,
      kind: 'ask',
      reason: { ...baseAsk.reason, review_risk: review.risk, review_mode_changed: true },
    };
  }
  if (review.decision === 'failed') {
    return {
      ...baseAsk,
      kind: 'ask',
      reason: { ...baseAsk.reason, review_error: true },
      approvalDetail: { outcome: 'failed', reason: review.reason },
      resolveNonInteractive: () => denial(context, review, baseAsk.reason),
      resolveApproval: (response) => response.decision === 'approved'
        ? baseAsk.resolveApproval?.(response)
        : {
            kind: 'deny',
            message: `Tool "${context.toolCall.name}" was not run because ${response.decision === 'cancelled' ? 'the approval request was cancelled' : 'the user rejected the approval request'} (Auto Review failed: ${review.reason}).${feedbackSuffix(response.feedback)}`,
          },
      resolveError: (error) =>
        baseAsk.resolveError?.(error) ?? {
          kind: 'deny',
          message: 'Auto Review and the fallback approval both failed; the tool was not executed.',
          reason: { ...baseAsk.reason, review_error: true },
        },
    };
  }
  const reviewReason = review.reason ?? 'The reviewer did not provide a reason.';
  return {
    ...baseAsk,
    kind: 'ask',
    reason: { ...baseAsk.reason, review_risk: review.risk },
    approvalDetail: {
      outcome: 'escalated',
      risk: review.risk,
      reason: reviewReason,
    },
    resolveNonInteractive: () => denial(context, review, baseAsk.reason),
    resolveApproval: (response) => response.decision === 'approved'
      ? baseAsk.resolveApproval?.(response)
      : {
          kind: 'deny',
          message: `Tool "${context.toolCall.name}" was not run because ${response.decision === 'cancelled' ? 'the approval request was cancelled' : 'the user rejected the approval request'}.${response.feedback !== undefined && response.feedback.length > 0 ? ` User feedback: ${response.feedback}` : ''}\nAuto Review had escalated this action for confirmation (${review.risk} risk): ${reviewReason}`,
        },
  };
}

function feedbackSuffix(feedback: string | undefined): string {
  return feedback !== undefined && feedback.length > 0 ? ` Reason: ${feedback}` : '';
}
