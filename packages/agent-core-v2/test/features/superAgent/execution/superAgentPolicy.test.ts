import { describe, expect, it } from 'bun:test';

import {
  SUPERAGENT_DEFAULT_RULES,
  SuperAgentConfigSchema,
} from '#/features/superAgent/configSection';
import { assessmentOutcome, type Assessment } from '#/features/superAgent/core/assessment';
import { superAgentPolicy } from '#/features/superAgent/execution/superAgentService';

function configOf(overrides: Record<string, unknown> = {}) {
  return SuperAgentConfigSchema.parse(overrides);
}

describe('superAgentPolicy', () => {
  it('builds the inbox and github allowlists from config', () => {
    const policy = superAgentPolicy({
      acceptMode: 'observe',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
      github: {
        repo: 'owner/name',
        allowed: ['bob'],
        bots: ['dependabot[bot]'],
      },
    });

    expect(policy.acceptMode).toBe('observe');
    expect(policy.sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['alice']);
    expect(policy.sources['github']?.allowed.map((actor) => actor.id)).toEqual(['bob']);
    expect(policy.sources['github']?.bots.map((actor) => actor.id)).toEqual(['dependabot[bot]']);
    expect(policy.version.length).toBeGreaterThan(0);
  });

  it('inherits the global allowlist for github when none is set', () => {
    const policy = superAgentPolicy({
      acceptMode: 'auto',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
      github: { repo: 'owner/name' },
    });

    expect(policy.sources['github']?.allowed.map((actor) => actor.id)).toEqual(['alice']);
  });

  it('omits github when no repository is configured', () => {
    const policy = superAgentPolicy({
      acceptMode: 'observe',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
    });

    expect(policy.sources['github']).toBeUndefined();
    expect(policy.sources['inbox']?.allowed.map((actor) => actor.id)).toEqual(['alice']);
  });

  it('adds the feishu allowlist when the source is configured', () => {
    const policy = superAgentPolicy({
      acceptMode: 'observe',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
      feishu: { appId: 'cli_1', allowedUsers: ['ou_bob'] },
    });

    expect(policy.sources['feishu']?.allowed.map((actor) => actor.id)).toEqual(['ou_bob']);
    expect(policy.sources['feishu']?.bots).toEqual([]);
  });

  it('inherits the global allowlist for feishu and omits it when unconfigured', () => {
    const inherited = superAgentPolicy({
      acceptMode: 'auto',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
      feishu: { appId: 'cli_1' },
    });
    expect(inherited.sources['feishu']?.allowed.map((actor) => actor.id)).toEqual(['alice']);

    const absent = superAgentPolicy({
      acceptMode: 'observe',
      maxWorkers: 3,
      reviewReady: false,
      allowed: ['alice'],
      rules: [],
    });
    expect(absent.sources['feishu']).toBeUndefined();
  });

  it('passes configured rules into the policy with enabled defaulting to true', () => {
    const config = configOf({
      rules: [
        { id: 'triage', name: 'Triage issues', instruction: 'Label and route new issues' },
        { id: 'fix-bugs', name: 'Fix bugs', enabled: false, instruction: 'Fix reported bugs' },
      ],
    });

    const policy = superAgentPolicy(config);

    expect(policy.rules).toEqual([
      {
        id: 'triage',
        name: 'Triage issues',
        enabled: true,
        instruction: 'Label and route new issues',
      },
      {
        id: 'fix-bugs',
        name: 'Fix bugs',
        enabled: false,
        instruction: 'Fix reported bugs',
      },
    ]);
  });

  it('defaults to the shipped rules and rejects invalid rule fields', () => {
    expect(SuperAgentConfigSchema.parse({}).rules).toEqual([...SUPERAGENT_DEFAULT_RULES]);
    expect(configOf({}).rules).toEqual([...SUPERAGENT_DEFAULT_RULES]);
    expect(SuperAgentConfigSchema.parse({ rules: [] }).rules).toEqual([]);
    expect(configOf({ rules: [] }).rules).toEqual([]);

    const invalid = [
      { id: 'UPPER', name: 'Name', instruction: 'Instruction' },
      { id: 'with space', name: 'Name', instruction: 'Instruction' },
      { id: `r${'a'.repeat(64)}`, name: 'Name', instruction: 'Instruction' },
      { id: 'ok', name: '', instruction: 'Instruction' },
      { id: 'ok', name: 'Name', instruction: '' },
      { id: 'ok', name: 'Name', instruction: 'x'.repeat(2001) },
      { id: 'ok', name: 'Name', instruction: 'Instruction', extra: true },
    ];
    for (const rule of invalid) {
      expect(SuperAgentConfigSchema.safeParse({ rules: [rule] }).success).toBe(false);
    }

    const duplicate = [
      { id: 'dup', name: 'One', instruction: 'Instruction' },
      { id: 'dup', name: 'Two', instruction: 'Instruction' },
    ];
    expect(SuperAgentConfigSchema.safeParse({ rules: duplicate }).success).toBe(false);
  });

  it('accepts an inferred candidate when auto mode has a matching config rule', () => {
    const policy = superAgentPolicy(
      configOf({
        acceptMode: 'auto',
        rules: [{ id: 'fix', name: 'Fix bugs', instruction: 'Fix reported bugs' }],
      }),
    );
    const assessment: Assessment = {
      decision: 'accept',
      ruleAssessments: [{ ruleId: 'fix', matched: true, reason: 'the message reports a bug' }],
      direction: {
        implementationRequested: true,
        targetBasis: 'specified',
        requiresDesignDecision: false,
        evidence: 'the failing checkout test is named',
      },
      title: 'Fix the flaky checkout test',
      scope: 'inbox:checkout',
      reason: 'the fix rule matched',
      intentEvidence: 'the author asks for the test to be fixed',
    };

    const accepted = assessmentOutcome(assessment, policy, 'inferred');

    expect(accepted).toEqual({
      kind: 'accept',
      title: 'Fix the flaky checkout test',
      scope: 'inbox:checkout',
      reason: 'the fix rule matched',
      rules: ['fix'],
    });

    const observePolicy = superAgentPolicy(configOf({ acceptMode: 'observe', rules: policy.rules }));
    expect(assessmentOutcome(assessment, observePolicy, 'inferred')).toEqual({
      kind: 'ignore',
      reason: 'observed',
      wouldAccept: true,
    });
  });
});
