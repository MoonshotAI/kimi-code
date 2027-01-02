import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export class AutoModeAskUserQuestionDenyPermissionPolicyService implements PermissionPolicy {
  readonly name = 'auto-mode-ask-user-question-deny';

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
  ) {}

  evaluate(
    context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyResult | undefined {
    if ((state?.mode ?? this.modeService.mode) !== 'auto') return undefined;
    if (context.toolCall.name !== 'AskUserQuestion') return undefined;
    return {
      kind: 'deny',
      message:
        'AskUserQuestion is disabled while auto permission mode is active; decide and continue.',
    };
  }
}
