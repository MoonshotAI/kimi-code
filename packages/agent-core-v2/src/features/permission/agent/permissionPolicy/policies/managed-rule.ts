import { blockedErrorMessage, IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { matchPermissionRule } from '#/features/permission/agent/permissionRules/matchesRule';
import { IAgentPermissionRulesService, type PermissionRuleDecision } from '#/features/permission/agent/permissionRules/permissionRules';
import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

import { evaluateUserConfiguredRule, UNRESOLVED_PATH_REASON } from './user-configured-rule';

const DECISION_ORDER: readonly PermissionRuleDecision[] = ['deny', 'ask', 'allow'];

export class ManagedRulePermissionPolicyService implements PermissionPolicy {
  readonly name = 'managed-rule';

  constructor(
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
  ) {}

  evaluate(context: PermissionPolicyContext): PermissionPolicyResult | undefined {
    const rules = this.managedPolicy?.managedRules ?? [];
    if (rules.length === 0) return undefined;
    for (const decision of DECISION_ORDER) {
      for (const rule of rules) {
        if (rule.decision !== decision) continue;
        const match = matchPermissionRule({
          rule,
          toolName: context.toolCall.name,
          execution: context.execution,
        });
        if (match === undefined) continue;
        if (decision === 'deny') {
          const detail = context.execution.pathUnresolved === true ? UNRESOLVED_PATH_REASON : rule.reason ?? `tool "${context.toolCall.name}" is denied by managed rule`;
          return { kind: 'deny', message: blockedErrorMessage(detail) };
        }
        if (decision === 'ask') {
          const literally = matchPermissionRule({
            rule: { ...rule, decision: 'allow' },
            toolName: context.toolCall.name,
            execution: context.execution,
          });
          if (literally === undefined && evaluateUserConfiguredRule(context, 'deny', this.rulesService) !== undefined) return undefined;
          return { kind: 'ask', reviewable: 'never' };
        }
        return { kind: 'approve', reason: { managed_rule: true } };
      }
    }
    return undefined;
  }
}
