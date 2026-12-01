import { describe, expect, it } from 'bun:test';

import { ticketStage } from '#/features/superAgent/core/stage';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine explicit intake', () => {
  it('creates ticket, mandate, subscription, assignment and a launch effect', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const intake = await harness.engine.intake(makeTrigger());
    expect(intake.outcome).toBe('accepted');
    const ticketId = intake.ticketId as string;

    const snapshot = harness.engine.snapshot();
    const ticket = snapshot.tickets[ticketId];
    expect(ticket?.title).toBe('please fix the parser');
    expect(ticket?.mandate.strength).toBe('explicit');
    expect(ticket?.mandate.basis.via).toBe('addressed');
    expect(ticket?.mandate.policyVersion).toBe(harness.engine.policy().version);
    expect(ticket?.mandate.policyVersion.length).toBeGreaterThan(0);
    expect(ticket?.mandate.actor.id).toBe('alice');
    expect(ticket?.mandate.source).toBe('inbox');
    expect(ticket?.subscriptions).toEqual(['issue#1']);
    expect(ticket?.assignment?.state).toBe('pending');
    expect(ticket?.assignment?.workerSessionId).toBe('');
    expect(ticket?.ended).toBeUndefined();

    const launches = Object.values(snapshot.effects).filter((effect) => effect.kind === 'launch');
    expect(launches).toHaveLength(1);
    expect(launches[0]?.payload['ticketId']).toBe(ticketId);
    expect(launches[0]?.key).toBe(`ticket:${ticketId}`);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(0);

    const drained = await harness.engine.drainEffects(harness.clock.now());
    expect(drained.submitted).toBe(1);
    expect(harness.sessions.workers[0]?.ticketId).toBe(ticketId);
    expect(harness.sessions.workers[0]?.mandateId).toBe(ticket?.mandate.id);
    expect(harness.sessions.submits).toHaveLength(1);
    expect(harness.sessions.submits[0]?.origin.kind).toBe('launch');
    expect(harness.sessions.submits[0]?.sessionId).toBe(`worker-${ticketId}`);

    const running = harness.engine.snapshot().tickets[ticketId];
    expect(running?.assignment?.state).toBe('running');
    expect(running?.assignment?.workerSessionId).toBe(`worker-${ticketId}`);
    expect(running?.assignment?.startedAt).toBe(harness.clock.now());
    expect(running === undefined ? undefined : ticketStage(running)).toEqual({ stage: 'working' });
  });

  it('accepts explicit requests even when the policy is off', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'off' }) });

    const intake = await harness.engine.intake(makeTrigger());
    expect(intake.outcome).toBe('accepted');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
  });

  it('rejects a listed but unaddressed message on a fresh thread while observing', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'off' }) });

    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    expect(intake.outcome).toBe('rejected');
    expect(intake.reason).toBe('no_mention');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);
    expect(Object.keys(harness.engine.snapshot().evaluations)).toHaveLength(0);
  });
});
