import { describe, expect, it } from 'bun:test';

import { makeAssessment, makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine subscriptions', () => {
  it('delivers a follow-up to the live ticket without a new evaluation', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', actor: 'alice', addressed: false, body: 'any progress?' }),
    );

    expect(followUp.outcome).toBe('delivered');
    expect(followUp.ticketId).toBe(ticketId);
    expect(Object.keys(harness.engine.snapshot().evaluations)).toHaveLength(0);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.lastHumanInputAt).toBe(
      harness.clock.now(),
    );
  });

  it('reopens an ended ticket under the same mandate when a person returns', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = intake.ticketId as string;
    const mandateId = harness.engine.snapshot().tickets[ticketId]?.mandate.id as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });
    await harness.engine.closeTicket(ticketId, { outcome: 'merged', reason: 'PR #12 merged' });
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeDefined();

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', body: 'now fix the lexer too' }),
    );

    expect(followUp.outcome).toBe('resumed');
    expect(followUp.ticketId).toBe(ticketId);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.mandate.id).toBe(mandateId);
    expect(ticket?.latestReport).toBeUndefined();
    expect(ticket?.assignment?.state).toBe('pending');
    const resume = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'resume',
    );
    expect(resume?.payload['text']).toContain('now fix the lexer too');

    await harness.engine.drainEffects(harness.clock.now());
    const resumed = harness.sessions.submittedOf('resume');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.text).toContain('now fix the lexer too');
  });

  it('notifies the router session about a human follow-up the executor owns', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'please stop this work' }));

    expect(Object.keys(harness.engine.snapshot().evaluations)).toHaveLength(0);
    expect(harness.sessions.notifications).toHaveLength(1);
    expect(harness.sessions.notifications[0]?.sessionId).toBe(harness.sessions.routerSession());
    expect(harness.sessions.notifications[0]?.text).toContain(ticketId);
    expect(harness.sessions.notifications[0]?.text).toContain('SuperAgentStop');
  });

  it('attaches a candidate to the live ticket it names and subscribes that thread', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const first = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = first.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const candidate = await harness.engine.intake(
      makeTrigger({
        externalId: 'e2',
        threadKey: 'issue#2',
        addressed: false,
        body: 'the parser ticket also needs this',
      }),
    );
    expect(candidate.outcome).toBe('evaluated');
    await harness.engine.drainEffects(harness.clock.now());

    const evaluationId = candidate.evaluationId as string;
    const decided = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({
        decision: 'attach',
        ticketId,
        reason: 'the message names that ticket',
        rules: [],
      }),
    );

    expect(decided).toEqual({
      status: 'decided',
      evaluationId,
      decision: { kind: 'attach', ticketId, reason: 'the message names that ticket' },
      ticketId,
    });
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.subscriptions).toEqual(['issue#1', 'issue#2']);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);
  });

  it('reopens an ended ticket when a candidate is attached to it', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const first = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = first.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'done' });
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('completed');

    const candidate = await harness.engine.intake(
      makeTrigger({
        externalId: 'e2',
        threadKey: 'issue#2',
        addressed: false,
        body: 'more work for that ticket',
      }),
    );
    await harness.engine.drainEffects(harness.clock.now());

    const decided = await harness.engine.submitAssessment(
      candidate.evaluationId as string,
      makeAssessment({ decision: 'attach', ticketId, reason: 'it names that ticket', rules: [] }),
    );

    expect(decided.status).toBe('decided');
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.subscriptions).toEqual(['issue#1', 'issue#2']);
  });

  it('ignores an attach to a ticket that does not exist', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const candidate = await harness.engine.intake(
      makeTrigger({ externalId: 'e1', addressed: false, body: 'something for another ticket' }),
    );
    expect(candidate.outcome).toBe('evaluated');
    await harness.engine.drainEffects(harness.clock.now());

    const evaluationId = candidate.evaluationId as string;
    const decided = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({
        decision: 'attach',
        ticketId: 'ticket_missing',
        reason: 'it names that ticket',
        rules: [],
      }),
    );

    expect(decided).toEqual({
      status: 'decided',
      evaluationId,
      decision: { kind: 'ignore', reason: 'attach-refused' },
    });
  });

  it('starts a fresh ticket when the old mandate no longer revalidates', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice', 'bob'] }) });
    const intake = await harness.engine.intake(makeTrigger({ externalId: 'e1' }));
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.closeTicket(ticketId, { outcome: 'closed', reason: 'PR closed' });
    await harness.engine.policyChanged(makePolicy({ allowed: ['bob'] }));

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', body: 'one more thing' }),
    );

    expect(followUp.outcome).toBe('rejected');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeDefined();
  });
});
