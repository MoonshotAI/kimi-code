import { IInstantiationService } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { AutoModeApprovePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/auto-mode-approve';
import { AutoModeAskUserQuestionDenyPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/auto-mode-ask-user-question-deny';
import { BashReadOnlyApprovePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/bash-read-only';
import { DangerousCommandAskPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/dangerous-command-ask';
import { DefaultToolApprovePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/default-tool-approve';
import { FallbackAskPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/fallback-ask';
import { GitControlPathAccessAskPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/git-control-path-access-ask';
import { GitCwdWriteApprovePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/git-cwd-write-approve';
import { ManagedRulePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/managed-rule';
import { SensitiveFileAccessAskPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/sensitive-file-access-ask';
import { SessionApprovalHistoryPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/session-approval-history';
import { UserConfiguredAllowPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/user-configured-allow';
import { UserConfiguredAskPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/user-configured-ask';
import { UserConfiguredDenyPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/user-configured-deny';
import { YoloModeApprovePermissionPolicyService } from '#/features/permission/agent/permissionPolicy/policies/yolo-mode-approve';
import {
  IAgentPermissionPolicyService,
  type PermissionPolicyEvaluateOptions,
  type PermissionPolicyEvaluation,
} from './permissionPolicy';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
} from './types';

export class AgentPermissionPolicyService
  extends Service
  implements IAgentPermissionPolicyService
{
  declare readonly _serviceBrand: undefined;

  private readonly policies: readonly PermissionPolicy[];

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
  ) {
    super();
    this.policies = [
      this.instantiation.createInstance(ManagedRulePermissionPolicyService),
      this.instantiation.createInstance(AutoModeAskUserQuestionDenyPermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredDenyPermissionPolicyService),
      this.instantiation.createInstance(SessionApprovalHistoryPermissionPolicyService),
      this.instantiation.createInstance(AutoModeApprovePermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredAskPermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredAllowPermissionPolicyService),
      this.instantiation.createInstance(DangerousCommandAskPermissionPolicyService),
      this.instantiation.createInstance(SensitiveFileAccessAskPermissionPolicyService),
      this.instantiation.createInstance(GitControlPathAccessAskPermissionPolicyService),
      this.instantiation.createInstance(YoloModeApprovePermissionPolicyService),
      this.instantiation.createInstance(DefaultToolApprovePermissionPolicyService),
      this.instantiation.createInstance(GitCwdWriteApprovePermissionPolicyService),
      this.instantiation.createInstance(BashReadOnlyApprovePermissionPolicyService),
      this.instantiation.createInstance(FallbackAskPermissionPolicyService),
    ];
  }

  async evaluate(
    context: PermissionPolicyContext,
    options?: PermissionPolicyEvaluateOptions,
  ): Promise<PermissionPolicyEvaluation | undefined> {
    let fallbackReason: PermissionPolicyEvaluationState['fallbackReason'];
    for (const policy of this.policies) {
      const mode = options?.mode ?? this.modeService.mode;
      if (
        policy.name === 'dangerous-command-ask' &&
        this.bootstrap.args.nonInteractive === true &&
        mode === 'yolo'
      ) {
        continue;
      }
      const state: PermissionPolicyEvaluationState = {
        mode,
        ...(fallbackReason === undefined ? {} : { fallbackReason }),
      };
      const decision = await policy.evaluate(context, state);
      if (decision === undefined) continue;
      if (decision.kind === 'pass') {
        if (decision.fallbackReason !== undefined) fallbackReason = decision.fallbackReason;
        continue;
      }
      return { policyName: policy.name, result: decision };
    }
    return undefined;
  }
}
