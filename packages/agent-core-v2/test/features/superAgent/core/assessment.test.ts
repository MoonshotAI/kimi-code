import { describe, expect, it } from 'bun:test';

import type { Decision, Policy, Rule, Strength } from '#/features/superAgent/core/model';
import {
  assessmentOutcome,
  type Assessment,
  type AssessmentDirection,
  type RuleAssessment,
} from '#/features/superAgent/core/assessment';

const RULES: readonly Rule[] = [
  { id: 'fix-parser', name: 'Fix the parser', enabled: true, instruction: 'accept parser bug reports' },
  { id: 'release-train', name: 'Release train', enabled: false, instruction: 'retired rule' },
];

function makePolicy(acceptMode: Policy['acceptMode'] = 'observe'): Policy {
  return { version: 'v1', acceptMode, rules: RULES, sources: {} };
}

function direction(overrides: Partial<AssessmentDirection> = {}): AssessmentDirection {
  return {
    implementationRequested: true,
    targetBasis: 'specified',
    requiresDesignDecision: false,
    evidence: 'the issue states the desired behavior',
    ...overrides,
  };
}

function judged(ruleId: string, matched: boolean): RuleAssessment {
  return { ruleId, matched, reason: matched ? 'matches' : 'does not match' };
}

function makeAssessment(overrides: Partial<Assessment> = {}): Assessment {
  return {
    decision: 'accept',
    ruleAssessments: [judged('fix-parser', true)],
    direction: direction(),
    title: 'Fix the parser',
    scope: 'parser',
    reason: 'matches the parser rule',
    intentEvidence: 'please fix the parser',
    ...overrides,
  };
}

const ACCEPT: Decision = {
  kind: 'accept',
  title: 'Fix the parser',
  scope: 'parser',
  reason: 'matches the parser rule',
  rules: ['fix-parser'],
};

interface OutcomeCase {
  readonly name: string;
  readonly assessment: Assessment;
  readonly policy: Policy;
  readonly strength: Strength;
  readonly expected: Decision;
}

const outcomeCases: readonly OutcomeCase[] = [
  {
    name: 'accepts an explicit request in observe mode',
    assessment: makeAssessment(),
    policy: makePolicy('observe'),
    strength: 'explicit',
    expected: ACCEPT,
  },
  {
    name: 'records an inferred candidate in observe mode',
    assessment: makeAssessment(),
    policy: makePolicy('observe'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'observed', wouldAccept: true },
  },
  {
    name: 'accepts an inferred candidate in auto mode',
    assessment: makeAssessment(),
    policy: makePolicy('auto'),
    strength: 'inferred',
    expected: ACCEPT,
  },
  {
    name: 'ignores an accept without a matching rule',
    assessment: makeAssessment({ ruleAssessments: [judged('fix-parser', false)] }),
    policy: makePolicy('auto'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'noRuleMatched' },
  },
  {
    name: 'ignores an accept that is not an implementation request',
    assessment: makeAssessment({ direction: direction({ implementationRequested: false }) }),
    policy: makePolicy('auto'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'directionUnsettled' },
  },
  {
    name: 'ignores an accept without a target basis',
    assessment: makeAssessment({ direction: direction({ targetBasis: 'undetermined' }) }),
    policy: makePolicy('auto'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'directionUnsettled' },
  },
  {
    name: 'ignores an accept that requires a design decision',
    assessment: makeAssessment({ direction: direction({ requiresDesignDecision: true }) }),
    policy: makePolicy('auto'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'directionUnsettled' },
  },
  {
    name: 'passes an unavailable assessment through',
    assessment: makeAssessment({ decision: 'unavailable', reason: 'router unavailable' }),
    policy: makePolicy('observe'),
    strength: 'explicit',
    expected: { kind: 'unavailable', reason: 'router unavailable' },
  },
  {
    name: 'passes an ignore assessment through',
    assessment: makeAssessment({ decision: 'ignore', reason: 'not a request' }),
    policy: makePolicy('observe'),
    strength: 'inferred',
    expected: { kind: 'ignore', reason: 'not a request' },
  },
  {
    name: 'passes an attach assessment through with the ticket it names',
    assessment: makeAssessment({
      decision: 'attach',
      ticketId: 'ticket_1',
      reason: 'the message names that ticket',
    }),
    policy: makePolicy('observe'),
    strength: 'inferred',
    expected: { kind: 'attach', ticketId: 'ticket_1', reason: 'the message names that ticket' },
  },
];

describe('assessmentOutcome', () => {
  for (const testCase of outcomeCases) {
    it(testCase.name, () => {
      expect(assessmentOutcome(testCase.assessment, testCase.policy, testCase.strength)).toEqual(
        testCase.expected,
      );
    });
  }

  it('throws when an enabled rule has no judgement', () => {
    expect(() =>
      assessmentOutcome(makeAssessment({ ruleAssessments: [] }), makePolicy('auto'), 'inferred'),
    ).toThrow();
  });

  it('throws when a disabled rule is judged', () => {
    expect(() =>
      assessmentOutcome(
        makeAssessment({
          ruleAssessments: [judged('fix-parser', true), judged('release-train', false)],
        }),
        makePolicy('auto'),
        'inferred',
      ),
    ).toThrow();
  });

  it('throws when an unknown rule is judged', () => {
    expect(() =>
      assessmentOutcome(
        makeAssessment({ ruleAssessments: [judged('unknown-rule', true)] }),
        makePolicy('auto'),
        'inferred',
      ),
    ).toThrow();
  });

  it('throws when the same rule is judged twice', () => {
    expect(() =>
      assessmentOutcome(
        makeAssessment({
          ruleAssessments: [judged('fix-parser', true), judged('fix-parser', true)],
        }),
        makePolicy('auto'),
        'inferred',
      ),
    ).toThrow();
  });

  it('throws when a non-accept assessment skips rule judgement', () => {
    expect(() =>
      assessmentOutcome(
        makeAssessment({ decision: 'unavailable', ruleAssessments: [] }),
        makePolicy('observe'),
        'inferred',
      ),
    ).toThrow();
  });

  it('throws when an attach decision carries no ticket id', () => {
    expect(() =>
      assessmentOutcome(makeAssessment({ decision: 'attach' }), makePolicy('observe'), 'inferred'),
    ).toThrow();
  });

  it('throws when an accept has no intent evidence', () => {
    expect(() =>
      assessmentOutcome(makeAssessment({ intentEvidence: undefined }), makePolicy('auto'), 'explicit'),
    ).toThrow();
  });

  it('throws when intent evidence is blank', () => {
    expect(() =>
      assessmentOutcome(makeAssessment({ intentEvidence: '   ' }), makePolicy('auto'), 'explicit'),
    ).toThrow();
  });

  it('reports an unsettled direction before requiring intent evidence', () => {
    const assessment = makeAssessment({
      direction: direction({ requiresDesignDecision: true }),
      intentEvidence: undefined,
    });
    expect(assessmentOutcome(assessment, makePolicy('auto'), 'explicit')).toEqual({
      kind: 'ignore',
      reason: 'directionUnsettled',
    });
  });
});
