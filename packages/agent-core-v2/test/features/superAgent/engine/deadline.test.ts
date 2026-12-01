import { describe, expect, it } from 'bun:test';

import { makeAssessment, makePolicy, makeTrigger, rule, startEngine } from './fakes';

describe('superagent engine evaluation deadlines', () => {
  it('requeues an assessment when the deadline expires ahead of the effect backoff', async () => {
    const harness = await startEngine({
      policy: makePolicy({ rules: [rule('r1')] }),
      evaluationTimeoutMs: 5_000,
      effectBaseDelayMs: 10_000,
    });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    const startedAt = harness.clock.now();

    await harness.engine.drainEffects(startedAt);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);
    expect(harness.engine.snapshot().evaluations[evaluationId]?.state).toBe('running');
    expect(harness.engine.snapshot().evaluations[evaluationId]?.deadlineAt).toBe(
      startedAt + 5_000,
    );

    harness.clock.set(startedAt + 1_000);
    await expect(
      harness.engine.submitAssessment(
        evaluationId,
        makeAssessment({ rules: ['r1', 'r2'], matched: ['r1'] }),
      ),
    ).rejects.toThrow();
    const pending = harness.engine.snapshot().evaluations[evaluationId];
    expect(pending?.state).toBe('running');
    const assess = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'assess',
    );
    expect(assess?.dueAt).toBe(startedAt + 21_000);

    const early = await harness.engine.drainEffects(startedAt + 3_000);
    expect(early.processed).toBe(0);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);

    const expired = await harness.engine.drainEffects(startedAt + 6_000);
    expect(expired.submitted).toBe(1);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(2);
    const next = harness.engine.snapshot().evaluations[evaluationId];
    expect(next?.state).toBe('running');
    expect(next?.deadlineAt).toBe(startedAt + 11_000);
  });

  it('decides an evaluation unavailable at its deadline once the attempts are spent', async () => {
    const harness = await startEngine({
      policy: makePolicy({ rules: [rule('r1')] }),
      evaluationTimeoutMs: 5_000,
      effectBaseDelayMs: 10_000,
      maxEvaluationAttempts: 1,
    });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    const startedAt = harness.clock.now();
    await harness.engine.drainEffects(startedAt);

    harness.clock.set(startedAt + 1_000);
    await expect(
      harness.engine.submitAssessment(
        evaluationId,
        makeAssessment({ rules: ['r1', 'r2'], matched: ['r1'] }),
      ),
    ).rejects.toThrow();

    await harness.engine.drainEffects(startedAt + 6_000);

    const evaluation = harness.engine.snapshot().evaluations[evaluationId];
    expect(evaluation?.state).toBe('decided');
    expect(evaluation?.decision?.kind).toBe('unavailable');
    expect(
      Object.values(harness.engine.snapshot().effects).filter(
        (effect) => effect.kind === 'assess',
      ),
    ).toHaveLength(0);
    expect(harness.engine.healthReport().ok).toBe(false);
  });
});
