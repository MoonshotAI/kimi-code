import { PlanReviewDecision, reviewDecisionFromLabel } from '#/agent/interaction/reviewDecisions';
import type { ApprovalResponse, PermissionPolicyResolution } from '#/agent/permissionPolicy/types';
import type { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import type {
  BeforeExecuteDecision,
  ResolvedToolExecutionHookContext,
} from '#/agent/toolExecutor/toolHooks';
import type { PlanResolvedEvent, PlanSubmittedEvent } from '#/app/telemetry/events';
import type { ITelemetryService } from '#/app/telemetry/telemetry';

import type { IAgentPlanService } from './plan';

function planPreflightResult(
  display: Extract<NonNullable<ResolvedToolExecutionHookContext['execution']['display']>, { kind: 'plan_review' }>,
): BeforeExecuteDecision {
  const lines = ['Plan preflight review did not pass. Fix the findings and call ExitPlanMode again.'];
  const preflight = display.preflight;
  if (preflight === undefined) {
    lines.push('- preflight review is unavailable');
  } else {
    for (const finding of preflight.findings) {
      if (finding.severity !== 'blocking') continue;
      lines.push(`- [${finding.area}] ${finding.finding}`);
    }
    if (lines.length === 1) lines.push(`- ${preflight.summary}`);
  }
  return { veto: { isError: false, output: lines.join('\n') } };
}

const PLAN_REVIEW_NON_INTERACTIVE_MESSAGE =
  'Nobody can review this plan in a non-interactive run, so plan mode stays active for the rest of this run and you cannot edit files other than the plan file.';

export class ExitPlanModeReview {
  constructor(
    private readonly plan: IAgentPlanService,
    private readonly toolApproval: IAgentToolApprovalService,
    private readonly telemetry: ITelemetryService,
  ) {}

  async requestApproval(
    context: ResolvedToolExecutionHookContext,
  ): Promise<BeforeExecuteDecision | undefined> {
    const display = context.execution.display;
    if (display?.kind !== 'plan_review') return undefined;
    if (display.plan.trim().length === 0) return undefined;
    if (display.preflight === undefined || !display.preflight.ok) {
      return planPreflightResult(display);
    }
    this.trackPlanTelemetry('plan_submitted', {
      has_options: display.options !== undefined && display.options.length >= 2,
    });
    return this.toolApproval.requestToolApproval(
      context,
      {
        kind: 'ask',
        reason: {
          has_options: display.options !== undefined,
        },
        resolveApproval: (result) => this.approvalResult(result),
        resolveNonInteractive: () => ({ kind: 'deny', message: PLAN_REVIEW_NON_INTERACTIVE_MESSAGE }),
      },
      'exit-plan-mode-review-ask',
    );
  }

  private approvalResult(result: ApprovalResponse): PermissionPolicyResolution | undefined {
    if (result.decision !== 'approved') {
      return this.rejectedApprovalResult(result);
    }

    if (result.selectedLabel !== undefined && result.selectedLabel.length > 0) {
      this.trackPlanTelemetry('plan_resolved', {
        outcome: 'approved',
        chosen_option: result.selectedLabel,
      });
    } else {
      this.trackPlanTelemetry('plan_resolved', { outcome: 'approved' });
    }

    return {
      kind: 'approve',
      executionMetadata: {
        planReview: { selectedLabel: result.selectedLabel },
      },
    };
  }

  private rejectedApprovalResult(result: ApprovalResponse): PermissionPolicyResolution {
    this.trackRejectedPlanResolution(result);

    if (result.decision === 'cancelled') {
      return {
        kind: 'result',
        result: {
          isError: false,
          output: 'Plan approval dismissed. Plan mode remains active.',
        },
      };
    }

    const decision = reviewDecisionFromLabel(result.selectedLabel);
    if (decision === PlanReviewDecision.REJECT_AND_EXIT) {
      this.plan.exit();
      return {
        kind: 'result',
        result: {
          isError: true,
          stopTurn: true,
          output: 'Plan rejected by user. Plan mode deactivated.',
        },
      };
    }

    const feedback = result.feedback ?? '';
    if (decision === PlanReviewDecision.REVISE || feedback.length > 0) {
      return {
        kind: 'result',
        result: {
          isError: false,
          output:
            feedback.length > 0
              ? `User rejected the plan. Feedback:\n\n${feedback}`
              : 'User requested revisions. Plan mode remains active.',
        },
      };
    }

    return {
      kind: 'result',
      result: {
        isError: true,
        stopTurn: true,
        output: 'Plan rejected by user. Plan mode remains active.',
      },
    };
  }

  private trackRejectedPlanResolution(result: ApprovalResponse): void {
    if (result.decision === 'cancelled') {
      this.trackPlanTelemetry('plan_resolved', { outcome: 'dismissed' });
      return;
    }

    const decision = reviewDecisionFromLabel(result.selectedLabel);
    if (decision === PlanReviewDecision.REJECT_AND_EXIT) {
      this.trackPlanTelemetry('plan_resolved', { outcome: 'rejected_and_exited' });
      return;
    }

    const feedback = result.feedback ?? '';
    if (decision === PlanReviewDecision.REVISE || feedback.length > 0) {
      this.trackPlanTelemetry('plan_resolved', {
        outcome: 'revise',
        has_feedback: feedback.length > 0,
      });
      return;
    }

    this.trackPlanTelemetry('plan_resolved', { outcome: 'rejected' });
  }

  private trackPlanTelemetry(event: 'plan_submitted', properties: PlanSubmittedEvent): void;
  private trackPlanTelemetry(event: 'plan_resolved', properties: PlanResolvedEvent): void;
  private trackPlanTelemetry(
    event: 'plan_submitted' | 'plan_resolved',
    properties: PlanSubmittedEvent | PlanResolvedEvent,
  ): void {
    if (event === 'plan_submitted') {
      this.telemetry.track2('plan_submitted', properties as PlanSubmittedEvent);
    } else {
      this.telemetry.track2('plan_resolved', properties as PlanResolvedEvent);
    }
  }
}
