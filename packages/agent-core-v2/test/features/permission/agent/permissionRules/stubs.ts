import type {
  IAgentPermissionRulesService,
  PermissionRule,
} from '#/features/permission/agent/permissionRules/permissionRules';

export function stubPermissionRulesService(
  rules: () => readonly PermissionRule[],
): IAgentPermissionRulesService {
  return {
    _serviceBrand: undefined,
    get rules() {
      return rules();
    },
    sessionApprovalRulePatterns: [],
    addRules: () => Promise.resolve(),
    recordApprovalResult: () => {},
  };
}
