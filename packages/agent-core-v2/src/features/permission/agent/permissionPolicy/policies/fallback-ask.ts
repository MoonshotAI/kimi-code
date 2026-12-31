import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyEvaluationState,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export class FallbackAskPermissionPolicyService implements PermissionPolicy {
  readonly name = 'fallback-ask';

  evaluate(
    context: PermissionPolicyContext,
    state?: PermissionPolicyEvaluationState,
  ): PermissionPolicyResult {
    const reason = context.toolCall.name === 'Bash' ? state?.fallbackReason : undefined;
    return { kind: 'ask', reviewable: 'always', ...(reason === undefined ? {} : { reason }) };
  }
}
