import { describe, expect, it } from 'bun:test';

import { FakeStore, makePolicy, makeTrigger, rule, startEngine } from './fakes';

describe('superagent engine policy changes', () => {
  it('notifies only the tickets whose mandate no longer revalidates and requeues evals', async () => {
    const policy = makePolicy({ allowed: ['alice', 'bob'], rules: [rule('r1')] });
    const harness = await startEngine({ policy });
    const alice = await harness.engine.intake(
      makeTrigger({ externalId: 'a1', threadKey: 'issue#1', actor: 'alice' }),
    );
    const bob = await harness.engine.intake(
      makeTrigger({ externalId: 'b1', threadKey: 'issue#2', actor: 'bob' }),
    );
    const candidate = await harness.engine.intake(
      makeTrigger({ externalId: 'c1', threadKey: 'issue#3', addressed: false }),
    );
    await harness.engine.drainEffects(harness.clock.now());
    const evaluationId = candidate.evaluationId as string;
    expect(harness.engine.snapshot().evaluations[evaluationId]?.state).toBe('running');

    const change = await harness.engine.policyChanged(
      makePolicy({ allowed: ['bob'], rules: [rule('r1')] }),
    );

    expect(change.affected).toEqual([alice.ticketId as string]);
    expect(change.affected).not.toContain(bob.ticketId as string);
    expect(change.evaluations).toBe(1);
    expect(change.version).not.toBe(policy.version);
    expect(harness.engine.policy().version).toBe(change.version);

    const notifies = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'notify',
    );
    expect(notifies).toHaveLength(1);
    expect(notifies[0]?.payload['ticketId']).toBe(alice.ticketId as string);

    const requeued = harness.engine.snapshot().evaluations[evaluationId];
    expect(requeued?.state).toBe('queued');
    expect(requeued?.deadlineAt).toBeUndefined();
    const assess = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'assess' && effect.payload['evaluationId'] === evaluationId,
    );
    expect(assess?.dueAt).toBe(harness.clock.now());

    const before = harness.sessions.submittedOf('assess').length;
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.sessions.submittedOf('assess').length).toBe(before + 1);
    expect(harness.sessions.notifications).toHaveLength(1);
    expect(harness.sessions.notifications[0]?.sessionId).toBe(`worker-${alice.ticketId as string}`);
    expect(harness.sessions.notifications[0]?.text).toContain('no longer covers');
  });

  it('keeps a live mandate when the policy still covers it', async () => {
    const harness = await startEngine({
      policy: makePolicy({ allowed: ['alice'], rules: [rule('r1')] }),
    });
    const intake = await harness.engine.intake(makeTrigger());
    const ticketId = intake.ticketId as string;

    const change = await harness.engine.policyChanged(
      makePolicy({ allowed: ['alice'], rules: [rule('r1'), rule('r2', false)] }),
    );

    expect(change.affected).toEqual([]);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.mandate.policyVersion).not.toBe(change.version);
    expect(ticket?.ended).toBeUndefined();
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'notify'),
    ).toHaveLength(0);
  });

  it('refuses to resume an ended ticket whose mandate stopped revalidating', async () => {
    const harness = await startEngine({
      policy: makePolicy({ allowed: ['alice'], rules: [rule('r1')] }),
    });
    const intake = await harness.engine.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.closeTicket(ticketId, { outcome: 'closed', reason: 'PR closed' });

    await harness.engine.policyChanged(makePolicy({ allowed: ['bob'], rules: [rule('r1')] }));
    const resumed = await harness.engine.resumeTicket(ticketId);

    expect(resumed).toBe(false);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeDefined();

    const later = await harness.engine.intake(
      makeTrigger({ externalId: 'event-9', body: 'can you pick this up again' }),
    );
    expect(later.outcome).toBe('rejected');
    expect(later.reason).toBe('not_a_member');

    const other = await harness.engine.intake(
      makeTrigger({ externalId: 'event-10', actor: 'bob', body: 'I can pick this up' }),
    );
    expect(other.outcome).toBe('accepted');
    expect(other.ticketId).not.toBe(ticketId);
  });

  it('applies a changed config policy on a restart over persisted state', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy({ acceptMode: 'observe' }) });
    const firstVersion = first.engine.policy().version;
    expect(firstVersion.startsWith('config@')).toBe(true);
    await first.engine.stop();

    const second = await startEngine({ store, policy: makePolicy({ acceptMode: 'auto' }) });

    expect(second.engine.policy().acceptMode).toBe('auto');
    expect(second.engine.policy().version).not.toBe(firstVersion);
    expect(second.engine.policy().version.startsWith('config@')).toBe(true);
  });

  it('keeps a policy changed through updatePolicy across a restart', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy({ acceptMode: 'observe' }) });
    const change = await first.engine.policyChanged(
      makePolicy({ acceptMode: 'auto', allowed: ['bob'] }),
    );
    expect(change.version.startsWith('api@')).toBe(true);
    await first.engine.stop();

    const second = await startEngine({ store, policy: makePolicy({ acceptMode: 'off' }) });

    expect(second.engine.policy().acceptMode).toBe('auto');
    expect(second.engine.policy().version).toBe(change.version);
    expect(second.engine.policy().version.startsWith('api@')).toBe(true);
  });

  it('resets assessment attempts when a policy change requeues an evaluation', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    harness.sessions.submitError = new Error('router is down');

    const first = await harness.engine.drainEffects(harness.clock.now());
    expect(first.retried).toBe(1);
    const failed = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'assess',
    );
    expect(failed?.attempts).toBe(1);
    expect(failed?.lastError).toBe('router is down');

    await harness.engine.policyChanged(makePolicy({ rules: [rule('r1')] }));

    expect(harness.engine.snapshot().evaluations[evaluationId]?.state).toBe('queued');
    const reset = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'assess',
    );
    expect(reset?.attempts).toBe(0);
    expect(reset?.lastError).toBeUndefined();
    expect(reset?.dueAt).toBe(harness.clock.now());

    harness.sessions.submitError = undefined;
    const second = await harness.engine.drainEffects(harness.clock.now());
    expect(second.submitted).toBe(1);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);
  });

  it('resumes an ended ticket while its mandate still revalidates', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice'] }) });
    const intake = await harness.engine.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    const mandateId = harness.engine.snapshot().tickets[ticketId]?.mandate.id;
    await harness.engine.closeTicket(ticketId, { outcome: 'closed', reason: 'PR closed' });

    const resumed = await harness.engine.resumeTicket(ticketId);

    expect(resumed).toBe(true);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.mandate.id).toBe(mandateId as string);
    expect(ticket?.assignment?.state).toBe('pending');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(1);
  });

  it('stamps the configured origin on the policy version', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const api = await harness.engine.policyChanged(makePolicy({ acceptMode: 'auto' }));
    expect(api.version.startsWith('api@')).toBe(true);

    const reset = await harness.engine.policyChanged(makePolicy(), 'config');
    expect(reset.version.startsWith('config@')).toBe(true);
    expect(harness.engine.policy().version).toBe(reset.version);
  });

  it('treats an identical policy update as a no-op', async () => {
    const harness = await startEngine({ policy: makePolicy({ allowed: ['alice', 'bob'] }) });
    await harness.engine.intake(makeTrigger());
    await harness.engine.drainEffects(harness.clock.now());
    const before = harness.engine.snapshot().lastEventSeq;

    const change = await harness.engine.policyChanged(
      makePolicy({ allowed: ['alice', 'bob'] }),
      'config',
    );

    expect(change.affected).toEqual([]);
    expect(change.evaluations).toBe(0);
    expect(harness.engine.snapshot().lastEventSeq).toBe(before);
  });
});
