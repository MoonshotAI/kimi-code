import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export class YoloModeApprovePermissionPolicyService implements PermissionPolicy {
  readonly name = 'yolo-mode-approve';

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
  ) {}

  evaluate(
    _context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyResult | undefined {
    return (state?.mode ?? this.modeService.mode) === 'yolo'
      ? { kind: 'approve', unconditional: true }
      : undefined;
  }
}
