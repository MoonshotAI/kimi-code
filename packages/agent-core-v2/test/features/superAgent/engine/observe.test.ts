import { describe, expect, it } from 'bun:test';

import { makeAssessment, makePolicy, makeTrigger, rule, startEngine } from './fakes';

describe('superagent engine observe mode', () => {
  it('records an inferred candidate as would-accept without creating a ticket', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'observe', rules: [rule('r1')] }),
    });

    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    expect(intake.outcome).toBe('evaluated');
    const evaluationId = intake.evaluationId as string;
    expect(evaluationId.length).toBeGreaterThan(0);

    const dumped = await harness.engine.drainEffects(harness.clock.now());
    expect(dumped.submitted).toBe(1);
    const submitted = harness.sessions.submittedOf('assess');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toContain(evaluationId);
    expect(harness.engine.snapshot().evaluations[evaluationId]?.state).toBe('running');

    const result = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({ rules: ['r1'], matched: ['r1'] }),
    );

    expect(result.status).toBe('decided');
    if (result.status !== 'decided') return;
    expect(result.decision).toEqual({ kind: 'ignore', reason: 'observed', wouldAccept: true });
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);
    expect(harness.engine.snapshot().evaluations[evaluationId]?.decision).toEqual(result.decision);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'assess'),
    ).toHaveLength(0);
  });

  it('accepts an inferred candidate once the policy is auto and a rule matches', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', rules: [rule('r1')] }),
    });

    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    await harness.engine.drainEffects(harness.clock.now());
    const evaluationId = intake.evaluationId as string;
    const result = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({ rules: ['r1'], matched: ['r1'] }),
    );

    expect(result.status).toBe('decided');
    if (result.status !== 'decided') return;
    expect(result.decision.kind).toBe('accept');
    const ticketId = result.ticketId as string;
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.mandate.strength).toBe('inferred');
    expect(ticket?.mandate.rules).toEqual(['r1']);
    expect(ticket?.mandate.basis.via).toBe('admission');
    expect(ticket?.mandate.basis.observation).toEqual({ mode: 'auto' });
  });

  it('ignores an inferred candidate whose direction is unsettled', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', rules: [rule('r1')] }),
    });

    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    await harness.engine.drainEffects(harness.clock.now());
    const evaluationId = intake.evaluationId as string;
    const result = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({
        rules: ['r1'],
        matched: ['r1'],
        direction: { targetBasis: 'undetermined' },
      }),
    );

    expect(result.status).toBe('decided');
    if (result.status !== 'decided') return;
    expect(result.decision).toEqual({ kind: 'ignore', reason: 'directionUnsettled' });
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);
  });

  it('batches candidates that arrive before the thread evaluation starts', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });

    const first = await harness.engine.intake(
      makeTrigger({ externalId: 'e1', addressed: false, body: 'fix the parser' }),
    );
    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', addressed: false, body: 'and the lexer' }),
    );

    expect(second.outcome).toBe('evaluated');
    expect(second.evaluationId).toBe(first.evaluationId as string);
    const evaluation = harness.engine.snapshot().evaluations[first.evaluationId as string];
    expect(evaluation?.triggerIds).toEqual(['inbox:e1', 'inbox:e2']);

    await harness.engine.drainEffects(harness.clock.now());
    const submitted = harness.sessions.submittedOf('assess');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toContain('fix the parser');
    expect(submitted[0]?.text).toContain('and the lexer');
  });

  it('serializes evaluations on one thread', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    const first = await harness.engine.intake(
      makeTrigger({ externalId: 'e1', addressed: false, body: 'fix the parser' }),
    );
    await harness.engine.drainEffects(harness.clock.now());

    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', addressed: false, body: 'and the lexer' }),
    );
    expect(second.evaluationId).not.toBe(first.evaluationId as string);
    const waiting = await harness.engine.drainEffects(harness.clock.now());
    expect(waiting.submitted).toBe(0);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);

    await harness.engine.submitAssessment(
      first.evaluationId as string,
      makeAssessment({ rules: ['r1'] }),
    );
    harness.clock.advance(2_000);
    const next = await harness.engine.drainEffects(harness.clock.now());

    expect(next.submitted).toBe(1);
    const submitted = harness.sessions.submittedOf('assess');
    expect(submitted).toHaveLength(2);
    expect(submitted[1]?.text).toContain('and the lexer');
  });

  it('holds queued effects while paused and drains them after resume', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    await harness.engine.intake(makeTrigger({ addressed: false }));

    harness.engine.pause();
    const paused = await harness.engine.drainEffects(harness.clock.now());
    expect(paused.processed).toBe(0);
    expect(harness.sessions.submits).toHaveLength(0);

    harness.engine.resume();
    const resumed = await harness.engine.drainEffects(harness.clock.now());
    expect(resumed.submitted).toBe(1);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);
  });

  it('refuses new intake while paused without remembering the trigger', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.engine.pause();

    const paused = await harness.engine.intake(makeTrigger());
    expect(paused.outcome).toBe('paused');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);

    harness.engine.resume();
    const accepted = await harness.engine.intake(makeTrigger());
    expect(accepted.outcome).toBe('accepted');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
  });

  it('rejects an assessment that does not judge every enabled rule', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', rules: [rule('r1'), rule('r2')] }),
    });

    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    await harness.engine.drainEffects(harness.clock.now());
    const evaluationId = intake.evaluationId as string;

    await expect(
      harness.engine.submitAssessment(evaluationId, makeAssessment({ rules: ['r1'] })),
    ).rejects.toThrow();

    expect(harness.engine.snapshot().evaluations[evaluationId]?.state).toBe('running');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);
  });
});
