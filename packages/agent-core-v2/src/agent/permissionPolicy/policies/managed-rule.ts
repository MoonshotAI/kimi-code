import { blockedErrorMessage, IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { matchPermissionRule } from '#/agent/permissionRules/matchesRule';
import type { PermissionRuleDecision } from '#/agent/permissionRules/permissionRules';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type {
  PermissionPolicy,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';

const DECISION_ORDER: readonly PermissionRuleDecision[] = ['deny', 'ask', 'allow'];

export class ManagedRulePermissionPolicyService implements PermissionPolicy {
  readonly name = 'managed-rule';

  constructor(@IManagedPolicyService private readonly managedPolicy: IManagedPolicyService) {}

  evaluate(context: ResolvedToolExecutionHookContext): PermissionPolicyResult | undefined {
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
          const detail = rule.reason ?? `tool "${context.toolCall.name}" is denied by managed rule`;
          return { kind: 'deny', message: blockedErrorMessage(detail) };
        }
        if (decision === 'ask') return { kind: 'ask', reviewable: 'never' };
        return { kind: 'approve', reason: { managed_rule: true } };
      }
    }
    return undefined;
  }
}
