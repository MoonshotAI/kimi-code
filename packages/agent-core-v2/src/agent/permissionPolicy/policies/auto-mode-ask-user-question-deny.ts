import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { isProjectThreadAgent } from '#/features/project/projectTypes';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';

export class AutoModeAskUserQuestionDenyPermissionPolicyService implements PermissionPolicy {
  readonly name = 'auto-mode-ask-user-question-deny';

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  evaluate(
    context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyResult | undefined {
    if ((state?.mode ?? this.modeService.mode) !== 'auto') return undefined;
    if (context.toolCall.name !== 'AskUserQuestion') return undefined;
    if (isProjectThreadAgent(this.scopeContext.meta)) return undefined;
    return {
      kind: 'deny',
      message:
        'AskUserQuestion is disabled while auto permission mode is active; decide and continue.',
    };
  }
}
