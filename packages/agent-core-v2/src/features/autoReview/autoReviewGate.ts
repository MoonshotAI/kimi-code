import type { PermissionGateReviewer } from '#/agent/permissionGate/permissionGate';
import type { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type {
  IAgentPermissionPolicyService,
  PermissionPolicyEvaluation,
} from '#/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionDecisionReason,
  PermissionMode,
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import { MCP_READ_ONLY_APPROVAL } from '#/agent/toolExecutor/toolPrepared';
import type { IFlagService } from '#/app/flag/flag';
import type { ReviewedMerge } from '#/features/project/tools/mergeThreadsTool';
import { isMcpToolName } from '#/tool/toolContract';

import { AUTO_REVIEW_FLAG_ID } from './flag';
import type { AutoReviewOutcome, IAutoReviewService } from './review';

const AUTO_REVIEW_ORIGIN = 'auto-review';
/** A sub-session of a project gets its approvals from the project chat, and the next review reads them there. */
const PROJECT_THREAD_GUIDANCE =
  'Do not work around the review. Do what you can without this action, then report to the coordinator that it waits for the user: state the exact command and its target, so that the user can approve just that. When you hear that the user approved it, run the same command again: the new review reads what the user wrote in the project chat and here.';

/** Without a policy that asks for it, because the button or the words of the user are the approval in every mode. */
const PROJECT_MERGE_TOOL = 'MergeThreads';
const PROJECT_MERGE_ASK = {
  policyName: 'project-merge',
  result: { kind: 'ask', reviewable: 'always' },
} as const satisfies PermissionPolicyEvaluation;

type AskPolicyResult = Extract<PermissionPolicyResult, { readonly kind: 'ask' }>;

export function createAutoReviewReviewer(
  flags: IFlagService,
  modes: IAgentPermissionModeService,
  policies: IAgentPermissionPolicyService,
  reviewService: Pick<IAutoReviewService, 'review'>,
  inProjectThread = false,
  userWroteInTurn: (context: PermissionPolicyContext) => boolean = () => true,
): PermissionGateReviewer {
  return async (context, evaluation) => {
    const mode = modes.mode;
    if (
      !flags.enabled(AUTO_REVIEW_FLAG_ID) ||
      mode === 'manual' ||
      (context.toolCall.name !== 'Bash' && !isMcpToolName(context.toolCall.name) && !isProjectMerge(context))
    ) {
      return undefined;
    }
    let askEval: PermissionPolicyEvaluation | undefined;
    if (evaluation.result.kind === 'ask') {
      askEval = evaluation;
    } else if (evaluation.result.kind === 'approve' && isProjectMerge(context)) {
      askEval = PROJECT_MERGE_ASK;
    } else if (evaluation.result.kind === 'approve' && evaluation.result.unconditional === true) {
      const manual = await policies.evaluate(context, { mode: 'manual' });
      askEval = manual?.result.kind === 'ask' ? manual : undefined;
    }
    if (askEval?.result.kind !== 'ask' || !canDelegateReview(askEval.result, mode)) {
      return undefined;
    }
    if (
      evaluation.result.kind === 'approve' &&
      askEval.policyName === 'fallback-ask' &&
      isMcpToolName(context.toolCall.name) &&
      context.execution.isTrustedMcpReadOnly?.(context.args) === true
    ) {
      return {
        policyName: 'mcp-read-only',
        result: { kind: 'approve', executionMetadata: MCP_READ_ONLY_APPROVAL },
      };
    }
    const review = await reviewService.review(context, askEval.policyName);
    if (review.decision === 'failed' && review.kind === 'unavailable') {
      return undefined;
    }
    if (!isProjectMerge(context)) {
      return resolveAutoReview(context, evaluation, askEval.result, review, mode, inProjectThread);
    }
    if (review.decision === 'allow') return allowedMerge(review.risk);
    // After a report nobody waits for a permission prompt: the coordinator asks at the end of its turn instead.
    return !userWroteInTurn(context) || review.decision === 'deny' || mode === 'auto'
      ? { policyName: AUTO_REVIEW_ORIGIN, result: refusedMerge(review) }
      : resolveAutoReview(context, evaluation, askEval.result, review, mode);
  };
}

/** Told to the tool, because a call that was never reviewed is approved too. */
function allowedMerge(risk: string): PermissionPolicyEvaluation {
  const executionMetadata: ReviewedMerge = { mergeAllowedByReview: true };
  return { policyName: AUTO_REVIEW_ORIGIN, result: { kind: 'approve', reason: { review_risk: risk }, executionMetadata } };
}

function refusedMerge(
  review: Exclude<AutoReviewOutcome, { readonly decision: 'allow' }>,
): Extract<PermissionPolicyResult, { kind: 'deny' }> {
  return {
    kind: 'deny',
    message: `Auto Review did not allow it, so nothing was merged.${review.reason ? ` ${review.reason}` : ''} Do not try again in this turn. Ask the user with WrapUp, \`ask\` and \`options\`, unless they were asked about this work already.`,
    reason: review.decision === 'failed' ? { review_error: true } : { review_risk: review.risk },
  };
}

/** Taking an approval back needs no review. */
export function isProjectMerge({ toolCall, args }: Pick<PermissionPolicyContext, 'toolCall' | 'args'>): boolean {
  return toolCall.name === PROJECT_MERGE_TOOL && (args as { readonly cancel?: unknown } | undefined)?.cancel !== true;
}

function canDelegateReview(ask: AskPolicyResult, mode: PermissionMode): boolean {
  if (mode === 'manual' || ask.reviewable === 'never') return false;
  if (mode === 'yolo' && ask.reviewable === 'auto') return false;
  return true;
}

export function resolveAutoReview(
  context: PermissionPolicyContext,
  evaluation: PermissionPolicyEvaluation,
  baseAsk: AskPolicyResult,
  review: AutoReviewOutcome,
  mode: PermissionMode,
  inProjectThread = false,
): PermissionPolicyEvaluation {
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
    return { policyName: AUTO_REVIEW_ORIGIN, result: denial(context, review, baseAsk.reason, inProjectThread) };
  }
  return { policyName: AUTO_REVIEW_ORIGIN, result: fallbackAsk(context, review, baseAsk, inProjectThread) };
}

function denial(
  context: PermissionPolicyContext,
  review: Exclude<AutoReviewOutcome, { readonly decision: 'allow' }>,
  baseReason: PermissionDecisionReason | undefined,
  inProjectThread: boolean,
): Extract<PermissionPolicyResult, { kind: 'deny' }> {
  if (review.decision === 'failed') {
    return {
      kind: 'deny',
      message: `Auto Review could not complete; the tool was not executed: ${review.reason} Do not retry the same action or attempt to fix the review configuration yourself; inform the user in your response that Auto Review failed and include this reason.`,
      reason: { ...baseReason, review_error: true },
    };
  }
  const suffix = review.reason !== undefined && review.reason.length > 0 ? ` ${review.reason}` : '';
  if (inProjectThread && review.risk !== 'high') {
    const verdict = review.decision === 'escalate'
      ? `did not auto-run tool "${context.toolCall.name}" because user authorization is ambiguous`
      : `denied tool "${context.toolCall.name}"; it was not executed`;
    return {
      kind: 'deny',
      message: `Auto Review ${verdict}.${suffix} ${PROJECT_THREAD_GUIDANCE}`,
      reason: { ...baseReason, review_risk: review.risk },
    };
  }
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
  context: PermissionPolicyContext,
  review: Extract<AutoReviewOutcome, { readonly decision: 'escalate' | 'failed' }>,
  baseAsk: AskPolicyResult,
  inProjectThread: boolean,
): AskPolicyResult {
  const isFailed = review.decision === 'failed';
  const reviewReason = review.reason ?? 'The reviewer did not provide a reason.';
  return {
    ...baseAsk,
    kind: 'ask',
    reason: isFailed
      ? { ...baseAsk.reason, review_error: true }
      : { ...baseAsk.reason, review_risk: review.risk },
    approvalDetail: isFailed
      ? { outcome: 'failed', reason: review.reason }
      : { outcome: 'escalated', risk: review.risk, reason: reviewReason },
    resolveNonInteractive: () => denial(context, review, baseAsk.reason, inProjectThread),
    resolveApproval: (response) => {
      if (response.decision === 'approved') return baseAsk.resolveApproval?.(response);
      const cause = response.decision === 'cancelled'
        ? 'the approval request was cancelled'
        : 'the user rejected the approval request';
      const detail = isFailed
        ? ` (Auto Review failed: ${review.reason}).${feedbackSuffix(response.feedback)}`
        : `.${response.feedback !== undefined && response.feedback.length > 0 ? ` User feedback: ${response.feedback}` : ''}\nAuto Review had escalated this action for confirmation (${review.risk} risk): ${reviewReason}`;
      return {
        kind: 'deny',
        message: `Tool "${context.toolCall.name}" was not run because ${cause}${detail}`,
      };
    },
  };
}

function feedbackSuffix(feedback: string | undefined): string {
  return feedback !== undefined && feedback.length > 0 ? ` Reason: ${feedback}` : '';
}
