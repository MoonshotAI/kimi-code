import { describe, expect, it } from 'bun:test';

import { FakeStore, makePolicy, startEngine } from './fakes';

const ACTOR = { source: 'operator', id: 'operator' } as const;

const REQUEST = {
  title: 'Fix the flaky checkout test',
  scope: 'checkout',
  instruction: 'reproduce the failure and fix it',
  actor: ACTOR,
};

describe('superagent engine operator dispatch', () => {
  it('creates one explicit ticket with a launch effect and no evaluation', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const result = await harness.engine.dispatch(REQUEST);

    expect(result.status).toBe('dispatched');
    if (result.status !== 'dispatched') return;
    expect(result.stage).toEqual({ stage: 'working', action: 'queued' });

    const snapshot = harness.engine.snapshot();
    const ticket = snapshot.tickets[result.ticketId];
    expect(Object.keys(snapshot.tickets)).toHaveLength(1);
    expect(ticket?.title).toBe('Fix the flaky checkout test');
    expect(ticket?.mandate.strength).toBe('explicit');
    expect(ticket?.mandate.basis.via).toBe('operator');
    expect(ticket?.mandate.basis.addressed).toBe('direct');
    expect(ticket?.mandate.basis.sender).toBe('operator');
    expect(ticket?.mandate.source).toBe('operator');
    expect(ticket?.mandate.actor.id).toBe('operator');
    expect(ticket?.mandate.policyVersion).toBe(harness.engine.policy().version);
    expect(ticket?.assignment?.state).toBe('pending');
    expect(ticket?.assignment?.workerSessionId).toBe('');
    expect(ticket?.ended).toBeUndefined();
    expect(Object.keys(snapshot.evaluations)).toHaveLength(0);

    const launches = Object.values(snapshot.effects).filter((effect) => effect.kind === 'launch');
    expect(launches).toHaveLength(1);
    expect(launches[0]?.payload['ticketId']).toBe(result.ticketId);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(0);

    const drained = await harness.engine.drainEffects(harness.clock.now());
    expect(drained.submitted).toBe(1);
    expect(harness.sessions.workers[0]?.ticketId).toBe(result.ticketId);
    expect(harness.sessions.workers[0]?.mandateId).toBe(ticket?.mandate.id);
    expect(harness.sessions.submits[0]?.origin.kind).toBe('launch');
    expect(harness.sessions.submits[0]?.sessionId).toBe(`worker-${result.ticketId}`);
  });

  it('dispatches when the policy is off and no source is configured', async () => {
    const harness = await startEngine({
      policy: { version: 'policy-off', acceptMode: 'off', rules: [], sources: {} },
    });

    const result = await harness.engine.dispatch(REQUEST);

    expect(result.status).toBe('dispatched');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
  });

  it('gives every dispatch its own thread so a live ticket never absorbs it', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const first = await harness.engine.dispatch(REQUEST);
    const second = await harness.engine.dispatch(REQUEST);

    expect(first.status).toBe('dispatched');
    expect(second.status).toBe('dispatched');
    if (first.status !== 'dispatched' || second.status !== 'dispatched') return;
    expect(first.ticketId).not.toBe(second.ticketId);
    const tickets = Object.values(harness.engine.snapshot().tickets);
    expect(tickets).toHaveLength(2);
    expect(new Set(tickets.map((ticket) => ticket.subscriptions[0])).size).toBe(2);
  });

  it('refuses invalid input before any state change', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const before = harness.engine.snapshot().lastEventSeq;

    for (const input of [
      { ...REQUEST, title: '   ' },
      { ...REQUEST, scope: '' },
      { ...REQUEST, instruction: '\n' },
    ]) {
      const result = await harness.engine.dispatch(input);
      expect(result).toEqual({ status: 'refused', reason: 'invalid' });
    }

    const snapshot = harness.engine.snapshot();
    expect(snapshot.lastEventSeq).toBe(before);
    expect(Object.keys(snapshot.tickets)).toHaveLength(0);
    expect(harness.store.journal).toHaveLength(before);
  });

  it('refuses while the engine is paused', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.engine.pause();

    const result = await harness.engine.dispatch(REQUEST);

    expect(result).toEqual({ status: 'refused', reason: 'paused' });
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(0);
  });

  it('refuses before the engine is started', async () => {
    const harness = await startEngine({ policy: makePolicy(), autoStart: false });

    const result = await harness.engine.dispatch(REQUEST);

    expect(result).toEqual({ status: 'refused', reason: 'not_started' });
  });

  it('queues no reply when an operator ticket ends, so health stays clean', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const result = await harness.engine.dispatch(REQUEST);
    expect(result.status).toBe('dispatched');
    if (result.status !== 'dispatched') return;
    await harness.engine.drainEffects(harness.clock.now());

    const reported = await harness.engine.reportAssignment(result.ticketId, {
      state: 'ready',
      summary: 'the checkout test is fixed',
    });
    expect(reported.accepted).toBe(true);

    const replies = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'reply',
    );
    expect(replies).toHaveLength(0);

    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.sources.sends).toHaveLength(0);
    expect(harness.engine.healthReport().ok).toBe(true);
  });

  it('drops a queued operator reply effect without recording a health error', async () => {
    const first = await startEngine({ policy: makePolicy() });
    const result = await first.engine.dispatch(REQUEST);
    if (result.status !== 'dispatched') throw new Error('dispatch was refused');
    const snapshot = first.engine.snapshot();
    const threadKey = snapshot.tickets[result.ticketId]?.subscriptions[0] ?? '';
    const effect = {
      id: 'effect_queued_reply',
      kind: 'reply' as const,
      key: `thread:${threadKey}`,
      payload: {
        ticketId: result.ticketId,
        threadKey,
        text: 'the checkout test is fixed',
        idempotencyKey: 'k1',
      },
      attempts: 0,
      dueAt: first.clock.now(),
    };
    const harness = await startEngine({
      policy: makePolicy(),
      store: new FakeStore({ ...snapshot, effects: { [effect.id]: effect } }),
    });

    await harness.engine.drainEffects(harness.clock.now());

    expect(Object.values(harness.engine.snapshot().effects)).toHaveLength(0);
    expect(harness.sources.sends).toHaveLength(0);
    expect(harness.engine.healthReport().ok).toBe(true);
  });
});
