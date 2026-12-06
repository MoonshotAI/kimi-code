import { IInstantiationService } from "#/_base/di/instantiation";
import { ScopeActivation, registerScopedService } from "#/_base/di/scope";
import { Service } from "#/_base/di/service";
import { AutoModeApprovePermissionPolicyService } from "#/agent/permissionPolicy/policies/auto-mode-approve";
import { AutoModeAskUserQuestionDenyPermissionPolicyService } from "#/agent/permissionPolicy/policies/auto-mode-ask-user-question-deny";
import { BashReadOnlyApprovePermissionPolicyService } from "#/agent/permissionPolicy/policies/bash-read-only";
import { DangerousCommandAskPermissionPolicyService } from "#/agent/permissionPolicy/policies/dangerous-command-ask";
import { CompactionAuthorizationGuardPermissionPolicyService } from "#/agent/permissionPolicy/policies/compaction-authorization-guard";
import { DefaultToolApprovePermissionPolicyService } from "#/agent/permissionPolicy/policies/default-tool-approve";
import { FallbackAskPermissionPolicyService } from "#/agent/permissionPolicy/policies/fallback-ask";
import { GitControlPathAccessAskPermissionPolicyService } from "#/agent/permissionPolicy/policies/git-control-path-access-ask";
import { GitCwdWriteApprovePermissionPolicyService } from "#/agent/permissionPolicy/policies/git-cwd-write-approve";
import { GuardianReviewPermissionPolicyService } from "#/agent/permissionPolicy/policies/guardian-review";
import { ManagedRulePermissionPolicyService } from "#/agent/permissionPolicy/policies/managed-rule";
import { SensitiveFileAccessAskPermissionPolicyService } from "#/agent/permissionPolicy/policies/sensitive-file-access-ask";
import { SessionApprovalHistoryPermissionPolicyService } from "#/agent/permissionPolicy/policies/session-approval-history";
import { UserConfiguredAllowPermissionPolicyService } from "#/agent/permissionPolicy/policies/user-configured-allow";
import { UserConfiguredAskPermissionPolicyService } from "#/agent/permissionPolicy/policies/user-configured-ask";
import { UserConfiguredDenyPermissionPolicyService } from "#/agent/permissionPolicy/policies/user-configured-deny";
import { YoloModeApprovePermissionPolicyService } from "#/agent/permissionPolicy/policies/yolo-mode-approve";
import type { ResolvedToolExecutionHookContext } from "#/agent/toolExecutor/toolHooks";
import { IBootstrapService } from "#/app/bootstrap/bootstrap";
import { LifecycleScope } from "#/app/scopes";
import { IAgentPermissionPolicyService, type PermissionPolicyEvaluation } from "./permissionPolicy";
import type { PermissionPolicy } from "./types";

export class AgentPermissionPolicyService extends Service implements IAgentPermissionPolicyService {
  declare readonly _serviceBrand: undefined;

  private readonly policies: readonly PermissionPolicy[];

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IBootstrapService bootstrap: IBootstrapService,
  ) {
    super();
    this.policies = [
      this.instantiation.createInstance(ManagedRulePermissionPolicyService),
      this.instantiation.createInstance(AutoModeAskUserQuestionDenyPermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredDenyPermissionPolicyService),
      this.instantiation.createInstance(CompactionAuthorizationGuardPermissionPolicyService),
      ...(bootstrap.args.nonInteractive
        ? []
        : [this.instantiation.createInstance(DangerousCommandAskPermissionPolicyService)]),
      this.instantiation.createInstance(AutoModeApprovePermissionPolicyService),
      this.instantiation.createInstance(SessionApprovalHistoryPermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredAskPermissionPolicyService),
      this.instantiation.createInstance(UserConfiguredAllowPermissionPolicyService),
      this.instantiation.createInstance(SensitiveFileAccessAskPermissionPolicyService),
      this.instantiation.createInstance(GitControlPathAccessAskPermissionPolicyService),
      this.instantiation.createInstance(GuardianReviewPermissionPolicyService),
      this.instantiation.createInstance(YoloModeApprovePermissionPolicyService),
      this.instantiation.createInstance(DefaultToolApprovePermissionPolicyService),
      this.instantiation.createInstance(GitCwdWriteApprovePermissionPolicyService),
      this.instantiation.createInstance(BashReadOnlyApprovePermissionPolicyService),
      this.instantiation.createInstance(FallbackAskPermissionPolicyService),
    ];
  }

  async evaluate(
    context: ResolvedToolExecutionHookContext,
  ): Promise<PermissionPolicyEvaluation | undefined> {
    for (const policy of this.policies) {
      const result = await policy.evaluate(context);
      if (result !== undefined) return { policyName: policy.name, result };
    }
    return undefined;
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentPermissionPolicyService,
  AgentPermissionPolicyService,
  ScopeActivation.OnScopeCreated,
  'permissionPolicy',
);
