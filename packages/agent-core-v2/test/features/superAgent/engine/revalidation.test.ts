import { describe, expect, it } from 'bun:test';

import {
  makeAssessment,
  makePolicy,
  makeTrigger,
  rule,
  startEngine,
  type EngineHarness,
} from './fakes';

async function inferredTicket(harness: EngineHarness): Promise<string> {
  const intake = await harness.engine.intake(
    makeTrigger({ externalId: 'c1', addressed: false, body: 'fix the parser' }),
  );
  await harness.engine.drainEffects(harness.clock.now());
  const accepted = await harness.engine.submitAssessment(
    intake.evaluationId as string,
    makeAssessment({ rules: ['r1'], matched: ['r1'] }),
  );
  if (accepted.status !== 'decided' || accepted.ticketId === undefined) {
    throw new Error('the inferred candidate was not accepted');
  }
  await harness.engine.drainEffects(harness.clock.now());
  return accepted.ticketId;
}

async function blockedInferredTicket(harness: EngineHarness): Promise<string> {
  const ticketId = await inferredTicket(harness);
  await harness.engine.reportAssignment(ticketId, {
    state: 'blocked',
    summary: 'the target branch is unclear',
    question: 'Which branch should I target?',
  });
  return ticketId;
}

describe('superagent engine revalidation on restart paths', () => {
  it('refuses a follow-up that would resume a mandate after its matched rule was disabled', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', rules: [rule('r1')] }),
    });
    const ticketId = await inferredTicket(harness);
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });
    await harness.engine.policyChanged(
      makePolicy({ acceptMode: 'auto', rules: [rule('r1', false)] }),
    );
    const before = Object.keys(harness.engine.snapshot().effects).length;

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'f1', body: 'please pick this up again' }),
    );

    expect(followUp.outcome).toBe('rejected');
    expect(followUp.reason).toBe('mandate_revoked');
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.assignment?.state).toBe('ended');
    expect(ticket?.latestReport?.state).toBe('ready');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(0);
    expect(Object.keys(harness.engine.snapshot().effects)).toHaveLength(before);
  });

  it('refuses retry and answer once the matched rule was disabled', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', rules: [rule('r1')] }),
    });
    const ticketId = await blockedInferredTicket(harness);
    await harness.engine.policyChanged(
      makePolicy({ acceptMode: 'auto', rules: [rule('r1', false)] }),
    );

    expect(await harness.engine.retryTicket(ticketId)).toBe(false);
    expect(await harness.engine.answerAttention(ticketId, 'Target main')).toBe(false);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.status).toBe('pending');
    expect(ticket?.assignment?.state).toBe('ended');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
  });

  it('refuses retry and answer once the sender left the allowlist', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice'] }) });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'the target branch is unclear',
      question: 'Which branch should I target?',
    });
    await harness.engine.policyChanged(makePolicy({ allowed: ['bob'] }));

    expect(await harness.engine.retryTicket(ticketId)).toBe(false);
    expect(await harness.engine.answerAttention(ticketId, 'Target main')).toBe(false);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.status).toBe('pending');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
  });

  it('refuses a follow-up from a new allowed sender once the original mandate was revoked', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice'] }) });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });
    await harness.engine.policyChanged(makePolicy({ allowed: ['bob'] }));

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'f2', actor: 'bob', body: 'I can pick this up' }),
    );

    expect(followUp.outcome).toBe('rejected');
    expect(followUp.reason).toBe('mandate_revoked');
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.assignment?.state).toBe('ended');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
  });

  it('does not submit a queued resume once the policy no longer revalidates', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice'] }) });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });
    await harness.engine.closeTicket(ticketId, { outcome: 'closed', reason: 'superseded' });

    harness.engine.pause();
    expect(await harness.engine.resumeTicket(ticketId)).toBe(true);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('pending');

    await harness.engine.policyChanged(makePolicy({ allowed: ['bob'] }));
    harness.engine.resume();

    await harness.engine.drainEffects(harness.clock.now());

    expect(harness.sessions.submittedOf('resume')).toHaveLength(0);
    expect(harness.sessions.resumes).toEqual([]);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.assignment?.state).toBe('ended');
    expect(harness.engine.ticketView(ticketId)?.stage).not.toEqual({ stage: 'working' });
    const health = harness.engine.healthReport();
    expect(health.ok).toBe(false);
    expect(
      health.entries.some(
        (entry) =>
          entry.key === `effect:resume:${ticketId}` && entry.detail.includes('no longer revalidates'),
      ),
    ).toBe(true);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
  });
});
