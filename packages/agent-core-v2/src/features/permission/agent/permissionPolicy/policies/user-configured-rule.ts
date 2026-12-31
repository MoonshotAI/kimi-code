import type {
  PermissionRule,
  PermissionRuleDecision,
  PermissionRuleScope,
  IAgentPermissionRulesService,
} from '#/features/permission/agent/permissionRules/permissionRules';
import {
  matchPermissionRule,
  type PermissionRuleMatch,
} from '#/features/permission/agent/permissionRules/matchesRule';
import type {
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/features/permission/agent/permissionPolicy/types';

export const UNRESOLVED_PATH_REASON =
  'It is unclear which file this path leads to, for example because the target of a link is missing, so every deny rule with a path applies.';

const USER_CONFIGURED_SCOPES = new Set<PermissionRuleScope>([
  'turn-override',
  'project',
  'user',
]);

export function evaluateUserConfiguredRule(
  context: PermissionPolicyContext,
  decision: PermissionRuleDecision,
  rulesService: IAgentPermissionRulesService,
): PermissionPolicyResult | undefined {
  const match = decision === 'deny' ? undefined : firstMatchingRule(context, decision, rulesService, USER_CONFIGURED_SCOPES);
  if (match === undefined) return undefined;
  if (decision === 'deny') {
    return {
      kind: 'deny',
      message: defaultPermissionRuleDenyMessage(
        context.toolCall.name,
        context.execution.pathUnresolved === true ? UNRESOLVED_PATH_REASON : match.rule.reason,
      ),
    };
  }
  if (decision === 'ask') return { kind: 'ask', reviewable: 'auto' };
  return { kind: 'approve' };
}

function defaultPermissionRuleDenyMessage(tool: string, reason: string | undefined): string {
  const suffix = reason !== undefined && reason.length > 0 ? ` Reason: ${reason}` : '';
  return `Tool "${tool}" was denied by permission rule.${suffix}`;
}

function firstMatchingRule(
  context: PermissionPolicyContext,
  decision: PermissionRuleDecision,
  rulesService: IAgentPermissionRulesService,
  scopes: ReadonlySet<PermissionRuleScope>,
): PermissionRuleMatch | undefined {
  const rules = rulesService.rules.filter((rule): rule is PermissionRule =>
    scopes.has(rule.scope),
  );
  for (const rule of rules) {
    if (rule.decision !== decision) continue;
    const match = matchPermissionRule({
      rule,
      toolName: context.toolCall.name,
      execution: context.execution,
    });
    if (match !== undefined) return match;
  }
  return undefined;
}
