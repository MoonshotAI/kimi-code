import type {
  PermissionRule,
  PermissionRuleDecision,
  PermissionRuleScope,
  IAgentPermissionRulesService,
} from '#/agent/permissionRules/permissionRules';
import {
  matchPermissionRule,
  type PermissionRuleMatch,
} from '#/agent/permissionRules/matchesRule';
import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type {
  PermissionPolicyAskObligation,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';
import { makeAskObligation } from './obligation';

const USER_CONFIGURED_SCOPES = new Set<PermissionRuleScope>([
  'turn-override',
  'project',
  'user',
]);

export type UserIntentDecision =
  | { readonly kind: 'deny'; readonly evaluation: PermissionPolicyEvaluation }
  | { readonly kind: 'ask'; readonly obligation: PermissionPolicyAskObligation }
  | { readonly kind: 'allow'; readonly evaluation: PermissionPolicyEvaluation };

export function evaluateUserIntentDomain(
  context: ResolvedToolExecutionHookContext,
  rulesService: IAgentPermissionRulesService,
): UserIntentDecision | undefined {
  const configuredRules = rulesService.rules.filter((rule): rule is PermissionRule =>
    USER_CONFIGURED_SCOPES.has(rule.scope),
  );
  const denyMatch = firstMatchingConfiguredRule(context, 'deny', configuredRules);
  if (denyMatch !== undefined) {
    return {
      kind: 'deny',
      evaluation: {
        policyName: 'user-configured-deny',
        result: {
          kind: 'deny',
          message: defaultPermissionRuleDenyMessage(context.toolCall.name, denyMatch.rule.reason),
        },
      },
    };
  }
  const sessionMatch = matchSessionApprovalHistory(context, rulesService.sessionApprovalRulePatterns);
  if (sessionMatch !== undefined) {
    return {
      kind: 'allow',
      evaluation: {
        policyName: 'session-approval-history',
        result: {
          kind: 'approve',
          reason: {
            has_rule_args: sessionMatch.hasRuleArgs,
            match_strategy: sessionMatch.strategy,
          },
        },
      },
    };
  }
  if (firstMatchingConfiguredRule(context, 'ask', configuredRules) !== undefined) {
    return {
      kind: 'ask',
      obligation: makeAskObligation('user-configured-ask', 'user'),
    };
  }
  if (firstMatchingConfiguredRule(context, 'allow', configuredRules) !== undefined) {
    return {
      kind: 'allow',
      evaluation: {
        policyName: 'user-configured-allow',
        result: { kind: 'approve' },
      },
    };
  }
  return undefined;
}

export function evaluateUserConfiguredRule(
  context: ResolvedToolExecutionHookContext,
  decision: PermissionRuleDecision,
  rulesService: IAgentPermissionRulesService,
): PermissionPolicyResult | undefined {
  const configuredRules = rulesService.rules.filter((rule): rule is PermissionRule =>
    USER_CONFIGURED_SCOPES.has(rule.scope),
  );
  const match = firstMatchingConfiguredRule(context, decision, configuredRules);
  if (match === undefined) return undefined;
  if (decision === 'deny') {
    return {
      kind: 'deny',
      message: defaultPermissionRuleDenyMessage(context.toolCall.name, match.rule.reason),
    };
  }
  if (decision === 'ask') return { kind: 'ask' };
  return { kind: 'approve' };
}

function defaultPermissionRuleDenyMessage(tool: string, reason: string | undefined): string {
  const suffix = reason !== undefined && reason.length > 0 ? ` Reason: ${reason}` : '';
  return `Tool "${tool}" was denied by permission rule.${suffix}`;
}

function firstMatchingConfiguredRule(
  context: ResolvedToolExecutionHookContext,
  decision: PermissionRuleDecision,
  rules: readonly PermissionRule[],
): PermissionRuleMatch | undefined {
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

function matchSessionApprovalHistory(
  context: ResolvedToolExecutionHookContext,
  patterns: readonly string[],
): PermissionRuleMatch | undefined {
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
    if (match !== undefined) return match;
  }
  return undefined;
}
