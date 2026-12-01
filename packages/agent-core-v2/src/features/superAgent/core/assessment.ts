import type { Decision, Policy, Strength } from './model';

export interface RuleAssessment {
  readonly ruleId: string;
  readonly matched: boolean;
  readonly reason: string;
}

export interface AssessmentDirection {
  readonly implementationRequested: boolean;
  readonly targetBasis: 'specified' | 'existing-standard' | 'undetermined';
  readonly requiresDesignDecision: boolean;
  readonly evidence: string;
}

export type AssessmentDecision = 'accept' | 'ignore' | 'unavailable' | 'attach';

export interface Assessment {
  readonly decision: AssessmentDecision;
  readonly ruleAssessments: readonly RuleAssessment[];
  readonly direction?: AssessmentDirection;
  readonly title?: string;
  readonly scope?: string;
  readonly reason: string;
  readonly intentEvidence?: string;
  readonly ticketId?: string;
}

function directionAllowed(direction: AssessmentDirection): boolean {
  return (
    direction.implementationRequested &&
    direction.targetBasis !== 'undetermined' &&
    !direction.requiresDesignDecision
  );
}

export function assessmentOutcome(
  assessment: Assessment,
  policy: Policy,
  strength: Strength,
): Decision {
  const enabled = policy.rules.filter((rule) => rule.enabled);
  const judged = assessment.ruleAssessments;
  const ids = new Set(judged.map((item) => item.ruleId));
  if (
    judged.length !== enabled.length ||
    ids.size !== judged.length ||
    enabled.some((rule) => !ids.has(rule.id))
  ) {
    throw new Error(
      'Exactly one assessment for every enabled rule is required; disabled, unknown or missing rule IDs are not allowed',
    );
  }
  if (assessment.decision === 'attach') {
    const ticketId = assessment.ticketId?.trim() ?? '';
    if (ticketId.length === 0) {
      throw new Error('An attach decision requires the id of the ticket to attach to');
    }
    return { kind: 'attach', ticketId, reason: assessment.reason };
  }
  if (assessment.decision !== 'accept') {
    return { kind: assessment.decision, reason: assessment.reason };
  }
  const title = assessment.title?.trim() ?? '';
  const scope = assessment.scope?.trim() ?? '';
  if (title.length === 0 || scope.length === 0) {
    throw new Error('Acceptance requires a ticket title and a scope');
  }
  if (assessment.direction === undefined || !directionAllowed(assessment.direction)) {
    return { kind: 'ignore', reason: 'directionUnsettled' };
  }
  const matched = judged.filter((item) => item.matched).map((item) => item.ruleId);
  if (matched.length === 0) {
    return { kind: 'ignore', reason: 'noRuleMatched' };
  }
  if (assessment.intentEvidence === undefined || assessment.intentEvidence.trim().length === 0) {
    throw new Error('Acceptance requires intentEvidence');
  }
  if (strength === 'inferred' && policy.acceptMode !== 'auto') {
    return { kind: 'ignore', reason: 'observed', wouldAccept: true };
  }
  return {
    kind: 'accept',
    title,
    scope,
    reason: assessment.reason,
    rules: matched,
  };
}
