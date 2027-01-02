import { matchPermissionRule } from '#/features/permission/agent/permissionRules/matchesRule';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export class SessionApprovalHistoryPermissionPolicyService implements PermissionPolicy {
  readonly name = 'session-approval-history';

  constructor(
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
  ) {}

  evaluate(context: PermissionPolicyContext): PermissionPolicyResult | undefined {
    const patterns = this.rulesService.sessionApprovalRulePatterns;
    if (context.toolCall.name === 'Bash') {
      const rule = context.execution.approvalRule;
      if (!patterns.includes(rule)) return undefined;
      return {
        kind: 'approve',
        sessionApprovalRule: rule,
        reason: { has_rule_args: true, match_strategy: 'matches_rule' },
      };
    }
    for (const pattern of patterns) {
      const match = matchPermissionRule({
        rule: {
          decision: 'allow',
          scope: 'session-runtime',
          pattern,
          reason: 'approve for session',
        },
        toolName: context.toolCall.name,
        execution: context.execution,
      });
      if (match !== undefined) {
        return {
          kind: 'approve',
          sessionApprovalRule: pattern,
          reason: {
            has_rule_args: match.hasRuleArgs,
            match_strategy: match.strategy,
          },
        };
      }
    }
    return undefined;
  }
}
