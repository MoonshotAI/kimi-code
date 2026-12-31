import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import type { ToolCallRejection } from '@moonshot-ai/core/tool/types';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { toPermissionPolicyContext } from '#/features/permission/agent/permissionPolicy/context';
import {
  IAgentPermissionPolicyService,
  type PermissionPolicyEvaluation,
} from '#/features/permission/agent/permissionPolicy/permissionPolicy';
import type {
  PermissionData,
  PermissionPolicyContext,
  ToolAuthorizationDecision,
} from '#/features/permission/agent/permissionPolicy/types';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { IAgentToolApprovalService } from '#/features/permission/agent/toolApproval/toolApproval';
import {
  IAgentToolExecutorService,
  type AgentToolDecisionContext,
} from '#/agent/toolExecutor/toolExecutor';
import { rejectToolCall } from '#/agent/toolExecutor/toolResult';
import { ITelemetryService } from '#/app/telemetry/telemetry';

import {
  IAgentPermissionGate,
  type PermissionGateReviewer,
  type ToolAuthorizationRule,
} from './permissionGate';

export class AgentPermissionGate extends Service implements IAgentPermissionGate {
  declare readonly _serviceBrand: undefined;
  private readonly authorizationRules = new Set<ToolAuthorizationRule>();
  private reviewer: PermissionGateReviewer | undefined;

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
    @IAgentPermissionPolicyService private readonly policyService: IAgentPermissionPolicyService,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
  ) {
    super();
    this._register(toolExecutor.registerPermitting((context) => this.permit(context)));
  }

  data(): PermissionData {
    return {
      mode: this.modeService.mode,
      rules: [...this.rulesService.rules],
    };
  }

  registerAuthorization(rule: ToolAuthorizationRule): IDisposable {
    this.authorizationRules.add(rule);
    return toDisposable(() => {
      this.authorizationRules.delete(rule);
    });
  }

  registerReviewer(reviewer: PermissionGateReviewer): IDisposable {
    this.reviewer = reviewer;
    return toDisposable(() => {
      if (this.reviewer === reviewer) this.reviewer = undefined;
    });
  }

  private async permit(decisionContext: AgentToolDecisionContext): Promise<ToolCallRejection | void> {
    for (const rule of this.authorizationRules) {
      const decision = await rule(decisionContext);
      if (decision === undefined) continue;
      const rejection = this.applyDecision(decisionContext, decision);
      if (rejection !== undefined || (decision.kind === 'approve' && decision.final === true)) {
        return rejection;
      }
    }
    const context = toPermissionPolicyContext(decisionContext);
    const evaluation = await this.policyService.evaluate(context);
    if (evaluation === undefined) return undefined;
    const reviewed = this.reviewer === undefined
      ? undefined
      : await this.reviewer(context, evaluation);
    if (reviewed !== undefined) {
      this.trackPolicyDecision(context, reviewed);
      const resolved = await this.toolApproval.resolvePermissionResolution(
        reviewed.result,
        context,
        reviewed.policyName,
      );
      return this.applyDecision(decisionContext, resolved);
    }
    this.trackPolicyDecision(context, evaluation);
    const { result, policyName } = evaluation;
    if (result.kind === 'approve') return this.applyDecision(decisionContext, result);
    const decision = result.kind === 'ask'
      ? await this.toolApproval.requestToolApproval(context, result, policyName)
      : await this.toolApproval.resolvePermissionResolution(result, context, policyName);
    return this.applyDecision(decisionContext, decision);
  }

  private applyDecision(
    decisionContext: AgentToolDecisionContext,
    decision: ToolAuthorizationDecision | undefined,
  ): ToolCallRejection | void {
    if (decision === undefined) return undefined;
    if (decision.kind === 'deny') return rejectToolCall(decisionContext, decision.result);
    if (decision.executionMetadata !== undefined) {
      (decisionContext.context as { metadata?: unknown }).metadata = decision.executionMetadata;
    }
    return undefined;
  }

  private trackPolicyDecision(
    context: PermissionPolicyContext,
    evaluation: PermissionPolicyEvaluation,
  ): void {
    this.telemetry.track2('permission_policy_decision', {
      turn_id: context.turnId,
      tool_call_id: context.toolCall.id,
      policy_name: evaluation.policyName,
      tool_name: context.toolCall.name,
      permission_mode: this.modeService.mode,
      decision: evaluation.result.kind,
      ...evaluation.result.reason,
    });
  }
}
