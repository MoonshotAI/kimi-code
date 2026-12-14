import { blockedErrorMessage } from '#/app/managedPolicy/managedPolicy';
import { matchPermissionRule } from '#/agent/permissionRules/matchesRule';
import type {
  PermissionRule,
  PermissionRuleDecision,
} from '#/agent/permissionRules/permissionRules';
import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { evaluationFromObligation, makeAskObligation } from './obligation';

const MANAGED_POLICY_NAME = 'managed-rule';
const DECISION_ORDER: readonly PermissionRuleDecision[] = ['deny', 'ask', 'allow'];

export function evaluateManagedDomain(
  context: ResolvedToolExecutionHookContext,
  rules: readonly PermissionRule[],
): PermissionPolicyEvaluation | undefined {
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
        return {
          policyName: MANAGED_POLICY_NAME,
          result: { kind: 'deny', message: blockedErrorMessage(detail) },
        };
      }
      if (decision === 'ask') {
        return evaluationFromObligation(makeAskObligation(MANAGED_POLICY_NAME, 'managed'));
      }
      return {
        policyName: MANAGED_POLICY_NAME,
        result: { kind: 'approve', reason: { managed_rule: true } },
      };
    }
  }
  return undefined;
}
