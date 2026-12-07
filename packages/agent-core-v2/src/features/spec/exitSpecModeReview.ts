import { reviewDecisionFromLabel, SpecReviewDecision } from '#/agent/interaction/reviewDecisions';
import type { ApprovalResponse, PermissionPolicyResolution } from '#/agent/permissionPolicy/types';
import type { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import type {
  BeforeExecuteDecision,
  ResolvedToolExecutionHookContext,
} from '#/agent/toolExecutor/toolHooks';
import type { SpecResolvedEvent } from '#/app/telemetry/events';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import type { IAgentSpecService } from './spec';

type SpecReviewDisplay = Extract<ToolInputDisplay, { kind: 'spec_review' }>;
type SpecReviewOption = NonNullable<SpecReviewDisplay['options']>[number];

export class ExitSpecModeReview {
  constructor(
    private readonly spec: IAgentSpecService,
    private readonly toolApproval: IAgentToolApprovalService,
    private readonly telemetry: ITelemetryService,
  ) {}

  async requestApproval(
    context: ResolvedToolExecutionHookContext,
  ): Promise<BeforeExecuteDecision | undefined> {
    const display = context.execution.display;
    if (display?.kind !== 'spec_review') return undefined;
    if (display.documents.length === 0) return undefined;
    if (display.preflight === undefined || !display.preflight.ok) {
      return this.preflightResult(display);
    }
    return this.toolApproval.requestToolApproval(
      context,
      {
        kind: 'ask',
        reason: { has_options: display.options !== undefined },
        resolveApproval: (result) => this.approvalResult(result, display),
      },
      'exit-spec-mode-review-ask',
    );
  }

  private preflightResult(display: SpecReviewDisplay): BeforeExecuteDecision {
    const lines = ['Spec preflight review did not pass. Fix the findings and call ExitSpecMode again.'];
    const findings = display.preflight?.findings ?? [];
    for (const finding of findings) {
      if (finding.severity !== 'blocking') continue;
      lines.push(`- [${finding.area}] ${finding.finding}`);
    }
    if (lines.length === 1) lines.push(`- ${display.preflight?.summary ?? 'preflight review is unavailable'}`);
    return {
      veto: {
        isError: false,
        output: lines.join('\n'),
      },
    };
  }

  private approvalResult(
    result: ApprovalResponse,
    display: SpecReviewDisplay,
  ): PermissionPolicyResolution | undefined {
    if (result.decision !== 'approved') {
      return this.rejectedApprovalResult(result);
    }

    try {
      this.spec.approve();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start the spec-goal run.';
      return {
        kind: 'result',
        result: {
          isError: true,
          output: `Failed to start the spec-goal run: ${message}`,
        },
      };
    }

    this.telemetry.track2('spec_resolved', {
      outcome: 'approved',
    } as SpecResolvedEvent);

    const selected = selectedSpecOption(display.options, result.selectedLabel);
    const optionPrefix =
      selected === undefined
        ? ''
        : `Selected approach: ${selected.label}\nExecute ONLY the selected approach. Do not execute any unselected alternatives.\n\n`;
    return {
      kind: 'result',
      result: {
        isError: false,
        output: `Spec approved. ${optionPrefix}The spec-goal run started at ${display.dir} and continues automatically until independent verification passes.`,
      },
    };
  }

  private rejectedApprovalResult(result: ApprovalResponse): PermissionPolicyResolution {
    this.trackRejected(result);

    if (result.decision === 'cancelled') {
      return {
        kind: 'result',
        result: {
          isError: false,
          output: 'Spec approval dismissed. Spec mode remains active.',
        },
      };
    }

    const decision = reviewDecisionFromLabel(result.selectedLabel);
    if (decision === SpecReviewDecision.REJECT_AND_EXIT) {
      this.spec.exit();
      return {
        kind: 'result',
        result: {
          isError: true,
          stopTurn: true,
          output: 'Spec rejected by user. Spec mode deactivated.',
        },
      };
    }

    const feedback = result.feedback ?? '';
    if (decision === SpecReviewDecision.REVISE || feedback.length > 0) {
      return {
        kind: 'result',
        result: {
          isError: false,
          output:
            feedback.length > 0
              ? `User rejected the spec. Feedback:\n\n${feedback}`
              : 'User requested revisions. Spec mode remains active.',
        },
      };
    }

    return {
      kind: 'result',
      result: {
        isError: true,
        stopTurn: true,
        output: 'Spec rejected by user. Spec mode remains active.',
      },
    };
  }

  private trackRejected(result: ApprovalResponse): void {
    if (result.decision === 'cancelled') {
      this.telemetry.track2('spec_resolved', { outcome: 'dismissed' } as SpecResolvedEvent);
      return;
    }
    const decision = reviewDecisionFromLabel(result.selectedLabel);
    if (decision === SpecReviewDecision.REJECT_AND_EXIT) {
      this.telemetry.track2('spec_resolved', {
        outcome: 'rejected_and_exited',
      } as SpecResolvedEvent);
      return;
    }
    const feedback = result.feedback ?? '';
    if (decision === SpecReviewDecision.REVISE || feedback.length > 0) {
      this.telemetry.track2('spec_resolved', {
        outcome: 'revise',
        has_feedback: feedback.length > 0,
      } as SpecResolvedEvent);
      return;
    }
    this.telemetry.track2('spec_resolved', { outcome: 'rejected' } as SpecResolvedEvent);
  }
}

function selectedSpecOption(
  options: readonly SpecReviewOption[] | undefined,
  label: string | undefined,
): SpecReviewOption | undefined {
  if (options === undefined || label === undefined) return undefined;
  return options.find((option) => option.label === label);
}
