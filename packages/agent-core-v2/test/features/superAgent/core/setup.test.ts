import { describe, expect, it } from 'bun:test';

import type { Policy } from '#/features/superAgent/core/model';
import { setupProblems } from '#/features/superAgent/core/setup';

function policy(overrides: Partial<Policy> = {}): Policy {
  return {
    version: 'v1',
    acceptMode: 'observe',
    rules: [{ id: 'copy', name: 'Copy fixes', enabled: true, instruction: 'fix copy' }],
    sources: { inbox: { allowed: [{ source: 'inbox', id: 'alice' }], bots: [], admission: {} } },
    ...overrides,
  };
}

describe('setupProblems', () => {
  it('reports nothing when an allowlist and an enabled rule exist', () => {
    expect(setupProblems({ policy: policy() })).toEqual([]);
  });

  it('reports an empty allowlist', () => {
    const problems = setupProblems({
      policy: policy({
        sources: { inbox: { allowed: [], bots: [], admission: {} } },
      }),
    });
    expect(problems.map((problem) => problem.code)).toEqual(['empty_allowlist']);
    expect(problems[0]?.setting).toBe('superagent.allowed');
  });

  it('reports missing rules unless the accept mode is off', () => {
    const withoutRules = policy({ rules: [] });
    expect(setupProblems({ policy: withoutRules }).map((problem) => problem.code)).toEqual([
      'no_enabled_rules',
    ]);
    expect(setupProblems({ policy: { ...withoutRules, acceptMode: 'off' } })).toEqual([]);
  });

  it('ignores disabled rules', () => {
    const disabled = policy({
      rules: [{ id: 'copy', name: 'Copy fixes', enabled: false, instruction: 'fix copy' }],
    });
    expect(setupProblems({ policy: disabled }).map((problem) => problem.code)).toEqual([
      'no_enabled_rules',
    ]);
  });

  it('keeps the source issues the host reports', () => {
    const problems = setupProblems({
      policy: policy(),
      sourceIssues: [
        {
          code: 'github_token_missing',
          detail: 'no token',
          setting: 'superagent.github.token_env',
        },
      ],
    });
    expect(problems.map((problem) => problem.code)).toEqual(['github_token_missing']);
  });
});
