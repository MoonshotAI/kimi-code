import type {
  IAgentPermissionPolicyService,
  PermissionPolicyEvaluation,
} from '#/features/permission/agent/permissionPolicy/permissionPolicy';

export function stubPermissionPolicyService(
  next: () => PermissionPolicyEvaluation | undefined,
): IAgentPermissionPolicyService {
  return {
    _serviceBrand: undefined,
    evaluate: () => Promise.resolve(next()),
  };
}
