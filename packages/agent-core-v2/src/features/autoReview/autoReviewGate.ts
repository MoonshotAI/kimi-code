import type { PermissionGateReviewer } from '#/agent/permissionGate/permissionGate';
import type { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type {
  IAgentPermissionPolicyService,
  PermissionPolicyEvaluation,
} from '#/agent/permissionPolicy/permissionPolicy';
import { inferAskAuthority } from '#/agent/permissionPolicy/policies/obligation';
import type {
  AskAuthority,
  AskPermissionPolicyResult,
  PermissionDecisionReason,
  PermissionMode,
  PermissionPolicyAskObligation,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { IFlagService } from '#/app/flag/flag';
import { isMcpToolName } from '#/tool/toolContract';

import { AUTO_REVIEW_FLAG_ID } from './flag';
import type { AutoReviewOutcome, IAutoReviewService } from './review';

const AUTO_REVIEW_ORIGIN = 'auto-review';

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
    const obligation = await resolveAskObligation(context, evaluation, policies);
    if (obligation === undefined || !canDelegateAskObligation(obligation.authority, modes.mode)) {
      return undefined;
    }
    const review = await reviewService.review(context, obligation.policyName);
    const mode = flags.enabled(AUTO_REVIEW_FLAG_ID) ? modes.mode : 'manual';
    if (
      review.decision === 'failed' &&
      review.kind === 'unavailable' &&
      canDelegateAskObligation(obligation.authority, mode)
    ) {
      return undefined;
    }
    return resolveAutoReview(
      context,
      evaluation,
      obligation.result,
      review,
      mode,
      obligation.authority,
    );
  };
}

export function resolveAutoReview(
  context: ResolvedToolExecutionHookContext,
  evaluation: PermissionPolicyEvaluation,
  baseAsk: AskPermissionPolicyResult,
  review: AutoReviewOutcome,
  mode: PermissionMode,
  authority: AskAuthority = 'fallback',
): PermissionPolicyEvaluation {
  if (review.decision === 'allow' && canDelegateAskObligation(authority, mode)) {
    return {
      policyName: AUTO_REVIEW_ORIGIN,
      result: {
        kind: 'approve',
        reason: { ...baseAsk.reason, review_risk: review.risk },
        executionMetadata:
          evaluation.result.kind === 'approve' ? evaluation.result.executionMetadata : undefined,
      },
    };
  }
  if (mode === 'auto') {
    return { policyName: AUTO_REVIEW_ORIGIN, result: denial(context, review, baseAsk.reason) };
  }
  return { policyName: AUTO_REVIEW_ORIGIN, result: fallbackAsk(context, review, baseAsk) };
}

function canDelegateAskObligation(authority: AskAuthority, mode: PermissionMode): boolean {
  if (mode === 'manual' || authority === 'managed') return false;
  if (mode === 'yolo' && authority === 'user') return false;
  return true;
}

async function resolveAskObligation(
  context: ResolvedToolExecutionHookContext,
  evaluation: PermissionPolicyEvaluation,
  policies: IAgentPermissionPolicyService,
): Promise<PermissionPolicyAskObligation | undefined> {
  if (evaluation.result.kind === 'ask') {
    return {
      policyName: evaluation.policyName,
      authority: evaluation.askAuthority ?? inferAskAuthority(evaluation.policyName),
      result: evaluation.result,
    };
  }
  if (evaluation.result.kind !== 'approve') return undefined;
  if (evaluation.resolveAskObligation !== undefined) {
    return evaluation.resolveAskObligation();
  }
  const manual = await policies.evaluate(context, { mode: 'manual' });
  if (manual?.result.kind !== 'ask') return undefined;
  return {
    policyName: manual.policyName,
    authority: manual.askAuthority ?? inferAskAuthority(manual.policyName),
    result: manual.result,
  };
}

function denial(
  context: ResolvedToolExecutionHookContext,
  review: AutoReviewOutcome,
  baseReason?: PermissionDecisionReason,
): Extract<PermissionPolicyResult, { kind: 'deny' }> {
  if (review.decision === 'failed') {
    return {
      kind: 'deny',
      message: `Auto Review could not complete; the tool was not executed: ${review.reason} Do not retry the same action or attempt to fix the review configuration yourself; inform the user in your response that Auto Review failed and include this reason.`,
      reason: { ...baseReason, review_error: true },
    };
  }
  const suffix = review.decision === 'deny' && review.reason !== undefined ? ` ${review.reason}` : '';
  const guidance = review.risk === 'high'
    ? 'High-risk actions cannot be authorized through Auto Review. Do not retry it or work around the review; tell the user it was blocked.'
    : 'Do not retry it or work around the review. If the action is still required, end your reply by stating the exact action and its target and asking the user to confirm.';
  return {
    kind: 'deny',
    message: `Auto Review denied tool "${context.toolCall.name}"; it was not executed.${suffix} ${guidance}`,
    reason: { ...baseReason, review_risk: review.risk },
  };
}

function fallbackAsk(
  context: ResolvedToolExecutionHookContext,
  review: AutoReviewOutcome,
  baseAsk: AskPermissionPolicyResult,
): AskPermissionPolicyResult {
  if (review.decision === 'allow') {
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
      outcome: 'denied',
      risk: review.risk,
      reason: reviewReason,
    },
    resolveNonInteractive: () => denial(context, review, baseAsk.reason),
    resolveApproval: (response) => response.decision === 'approved'
      ? baseAsk.resolveApproval?.(response)
      : {
          kind: 'deny',
          message: `Tool "${context.toolCall.name}" was not run because ${response.decision === 'cancelled' ? 'the approval request was cancelled' : 'the user rejected the approval request'}.${response.feedback !== undefined && response.feedback.length > 0 ? ` User feedback: ${response.feedback}` : ''}\nAuto Review had flagged this action (${review.risk} risk): ${reviewReason}`,
        },
  };
}

function feedbackSuffix(feedback: string | undefined): string {
  return feedback !== undefined && feedback.length > 0 ? ` Reason: ${feedback}` : '';
}
