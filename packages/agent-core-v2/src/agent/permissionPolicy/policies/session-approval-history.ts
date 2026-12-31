import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';

export class SessionApprovalHistoryPermissionPolicyService implements PermissionPolicy {
  readonly name = 'session-approval-history';

  constructor(
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
  ) {}

  evaluate(context: PermissionPolicyContext): PermissionPolicyResult | undefined {
    const rule = context.execution.approvalRule;
    if (!this.rulesService.sessionApprovalRulePatterns.includes(rule)) return undefined;
    const hasRuleArgs = rule.endsWith(')') && !rule.endsWith('()');
    return {
      kind: 'approve',
      sessionApprovalRule: rule,
      reason: {
        has_rule_args: hasRuleArgs,
        match_strategy: hasRuleArgs ? 'matches_rule' : 'tool_name_only',
      },
    };
  }
}
