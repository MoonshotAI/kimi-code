import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export class AutoModeApprovePermissionPolicyService implements PermissionPolicy {
  readonly name = 'auto-mode-approve';

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
  ) {}

  evaluate(
    _context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyResult | undefined {
    return (state?.mode ?? this.modeService.mode) === 'auto'
      ? { kind: 'approve', unconditional: true }
      : undefined;
  }
}
