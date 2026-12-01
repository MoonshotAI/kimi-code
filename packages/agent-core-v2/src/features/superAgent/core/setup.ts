import type { Policy } from './model';

export type SetupProblemCode =
  | 'empty_allowlist'
  | 'no_enabled_rules'
  | 'github_token_missing'
  | 'feishu_secret_missing';

export interface SetupProblem {
  readonly code: SetupProblemCode;
  readonly detail: string;
  readonly setting: string;
}

export interface SetupInput {
  readonly policy: Policy;
  readonly sourceIssues?: readonly SetupProblem[];
}

export function setupProblems(input: SetupInput): readonly SetupProblem[] {
  const problems: SetupProblem[] = [];
  const allowed = Object.values(input.policy.sources).some(
    (source) => source.allowed.length > 0,
  );
  if (!allowed) {
    problems.push({
      code: 'empty_allowlist',
      detail: 'No source has an allowed sender, so no person can ask the superagent for work.',
      setting: 'superagent.allowed',
    });
  }
  const enabled = input.policy.rules.filter((rule) => rule.enabled).length;
  if (input.policy.acceptMode !== 'off' && enabled === 0) {
    problems.push({
      code: 'no_enabled_rules',
      detail: 'No rule is enabled, so no inferred candidate can be assessed as acceptable.',
      setting: 'superagent.rules',
    });
  }
  problems.push(...(input.sourceIssues ?? []));
  return problems;
}
