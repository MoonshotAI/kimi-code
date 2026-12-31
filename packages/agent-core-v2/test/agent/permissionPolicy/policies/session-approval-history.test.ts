import { describe, expect, it } from 'vitest';

import { SessionApprovalHistoryPermissionPolicyService } from '#/agent/permissionPolicy/policies/session-approval-history';
import type { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import type { PermissionPolicyContext } from '#/agent/permissionPolicy/types';
import { literalRulePattern, matchesGlobRuleSubject, matchesPathRuleSubject } from '#/tool/rule-match';
import { ToolAccesses } from '#/tool/toolContract';

function policy(patterns: readonly string[]): SessionApprovalHistoryPermissionPolicyService {
  return new SessionApprovalHistoryPermissionPolicyService({
    _serviceBrand: undefined,
    rules: [],
    sessionApprovalRulePatterns: patterns,
    addRules: () => Promise.resolve(),
    recordApprovalResult: () => {},
  } satisfies IAgentPermissionRulesService);
}

function context(toolName: string, approvalRule: string, extra: Partial<PermissionPolicyContext['execution']> = {}): PermissionPolicyContext {
  return {
    origin: 'loop',
    turnId: 0,
    signal: new AbortController().signal,
    args: {},
    toolCall: { type: 'function', id: 'call_1', name: toolName, arguments: '{}' },
    execution: { accesses: ToolAccesses.none(), approvalRule, ...extra },
  };
}

const editMatchesRule = (subject: string): Pick<PermissionPolicyContext['execution'], 'matchesRule'> => ({
  matchesRule: (ruleArgs, decision) => matchesPathRuleSubject(ruleArgs, subject, { cwd: '/repo', pathClass: 'posix' }, decision),
});

describe('SessionApprovalHistoryPermissionPolicyService', () => {
  it('approves the recorded call and reports argument rules', () => {
    const rule = literalRulePattern('Edit', '/repo/a.ts');
    expect(policy([rule]).evaluate(context('Edit', rule))).toEqual({
      kind: 'approve',
      sessionApprovalRule: rule,
      reason: { has_rule_args: true, match_strategy: 'matches_rule' },
    });
  });

  it('keeps reporting tool-name-only rules as such', () => {
    expect(policy(['CronDelete']).evaluate(context('CronDelete', 'CronDelete'))).toMatchObject({
      kind: 'approve',
      reason: { has_rule_args: false, match_strategy: 'tool_name_only' },
    });
  });

  it('matches paths by exact spelling rather than glob or case-insensitive variants', () => {
    const rule = literalRulePattern('Edit', '/repo/Foo.txt');
    const session = policy([rule]);

    expect(session.evaluate(context('Edit', literalRulePattern('Edit', '/repo/foo.txt'), editMatchesRule('/repo/foo.txt')))).toBeUndefined();
    expect(session.evaluate(context('Edit', literalRulePattern('Edit', '/repo/Foo.txt'), editMatchesRule('/repo/Foo.txt')))).toMatchObject({ kind: 'approve' });
  });

  it('does not strip ./ when matching non-Bash subjects', () => {
    const rule = literalRulePattern('Glob', './notes.txt');
    const session = policy([rule]);
    const other = literalRulePattern('Glob', 'notes.txt');

    expect(session.evaluate(context('Glob', other, { matchesRule: (args, decision) => matchesGlobRuleSubject(args, 'notes.txt', decision) }))).toBeUndefined();
    expect(session.evaluate(context('Glob', rule))).toMatchObject({ kind: 'approve' });
  });

  it('scopes an empty-subject rule to that exact call instead of the whole tool', () => {
    const empty = literalRulePattern('Grep', '');
    const session = policy([empty]);

    expect(session.evaluate(context('Grep', literalRulePattern('Grep', 'secret')))).toBeUndefined();
    expect(session.evaluate(context('Grep', empty))).toMatchObject({
      kind: 'approve',
      reason: { has_rule_args: false, match_strategy: 'tool_name_only' },
    });
  });

  it('does not throw on rules above the glob length limit and leaves later calls alone', () => {
    const huge = literalRulePattern('Write', `/tmp/${'x'.repeat(66_000)}`);
    const session = policy([huge]);
    const normal = literalRulePattern('Write', '/tmp/a.txt');

    expect(session.evaluate(context('Write', normal, editMatchesRule('/tmp/a.txt')))).toBeUndefined();
    expect(session.evaluate(context('Write', huge))).toMatchObject({ kind: 'approve' });
  });
});
