import { describe, expect, it } from 'bun:test';

import { SourceSendError } from '#/features/superAgent/sources/kind';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine effects', () => {
  it('retries a failed effect with exponential backoff', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    harness.sessions.submitError = new Error('provider down');

    const first = await harness.engine.drainEffects(harness.clock.now());
    expect(first.retried).toBe(1);

    const launch = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'launch',
    );
    expect(launch?.attempts).toBe(1);
    expect(launch?.lastError).toBe('provider down');
    expect(launch?.dueAt).toBe(harness.clock.now() + 2_000);

    const early = await harness.engine.drainEffects(harness.clock.now() + 1_000);
    expect(early.processed).toBe(0);

    harness.sessions.submitError = undefined;
    const second = await harness.engine.drainEffects(harness.clock.now() + 2_000);
    expect(second.submitted).toBe(1);
    expect(harness.sessions.submits).toHaveLength(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
  });

  it('fails the ticket and opens an attention when the launch keeps failing', async () => {
    const harness = await startEngine({ policy: makePolicy(), maxEffectAttempts: 2 });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    harness.sessions.submitError = new Error('provider down');

    await harness.engine.drainEffects(harness.clock.now());
    const second = await harness.engine.drainEffects(harness.clock.now() + 2_000);

    expect(second.failed).toBe(1);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'launch'),
    ).toHaveLength(0);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport?.state).toBe('failed');
    expect(ticket?.attention?.status).toBe('pending');
    expect(ticket?.assignment?.state).toBe('ended');
    expect(harness.engine.healthReport().ok).toBe(false);
  });

  it('fails a launch permanently when the worker session cannot be prepared', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    harness.sessions.workerError = Object.assign(
      new Error('the worktree setup script exceeded 600000 ms and was killed'),
      { permanent: true },
    );

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.failed).toBe(1);
    expect(drained.retried).toBe(0);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'launch'),
    ).toHaveLength(0);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('ended');
  });

  it('keeps the reply idempotency key across a retry and accepts a duplicate', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });

    harness.sources.sendResults.push(new SourceSendError('rate limited', { retryable: true }));
    harness.sources.sendResults.push({
      externalId: 'comment:1',
      duplicate: true,
      at: harness.clock.now(),
    });

    const first = await harness.engine.drainEffects(harness.clock.now());
    expect(first.retried).toBe(1);
    const reply = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'reply',
    );
    expect(reply?.attempts).toBe(1);
    expect(reply?.dueAt).toBe(harness.clock.now() + 5_000);

    const second = await harness.engine.drainEffects(harness.clock.now() + 5_000);
    expect(second.submitted).toBe(1);
    expect(harness.sources.sends).toHaveLength(2);
    expect(harness.sources.sends[0]?.message.idempotencyKey).toBe(
      harness.sources.sends[1]?.message.idempotencyKey,
    );
    expect(harness.sources.sends[0]?.message.threadKey).toBe('issue#1');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'reply'),
    ).toHaveLength(0);
  });

  it('drops a reply that the source refuses permanently and records health', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'done' });
    harness.sources.sendResults.push(new SourceSendError('no channel', { retryable: false }));

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.failed).toBe(1);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'reply'),
    ).toHaveLength(0);
    expect(harness.engine.healthReport().ok).toBe(false);
  });

  it('records an exhausted delivery on the ticket so it can be retried', async () => {
    const harness = await startEngine({ policy: makePolicy(), maxEffectAttempts: 2 });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', body: 'and the lexer too' }),
    );
    harness.sessions.submitError = new Error('worker session is gone');

    await harness.engine.drainEffects(harness.clock.now());
    const failed = await harness.engine.drainEffects(harness.clock.now() + 2_000);

    expect(failed.failed).toBe(1);
    const view = harness.engine.ticketView(ticketId);
    expect(view?.ticket.deliveryError).toBe('worker session is gone');
    expect(view?.stage).toEqual({ stage: 'person', action: 'delivery' });
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(0);

    harness.sessions.submitError = undefined;
    expect(await harness.engine.retryTicket(ticketId)).toBe(true);
    const retried = harness.engine.snapshot().tickets[ticketId];
    expect(retried?.deliveryError).toBeUndefined();
    expect(retried?.assignment?.state).toBe('pending');

    await harness.engine.drainEffects(harness.clock.now() + 2_000);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
  });

  it('gives every reply effect an unpredictable idempotency key', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const firstId = (
      await harness.engine.intake(makeTrigger({ externalId: 'a1', threadKey: 'issue#1' }))
    ).ticketId as string;
    const secondId = (
      await harness.engine.intake(
        makeTrigger({ externalId: 'b1', threadKey: 'issue#2', body: 'fix the lexer' }),
      )
    ).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(firstId, { state: 'ready', summary: 'first done' });
    await harness.engine.reportAssignment(secondId, { state: 'ready', summary: 'second done' });

    const replies = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'reply',
    );
    expect(replies).toHaveLength(2);
    const keys = replies.map((effect) => effect.payload['idempotencyKey']);
    expect(typeof keys[0]).toBe('string');
    expect(typeof keys[1]).toBe('string');
    expect(keys[0]).not.toBe(keys[1]);
    for (const [index, reply] of replies.entries()) {
      expect(keys[index]).not.toBe(reply.id);
    }
  });

  it('records an exhausted resume on the ticket so it can be retried', async () => {
    const harness = await startEngine({ policy: makePolicy(), maxEffectAttempts: 2 });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', body: 'and the lexer too' }),
    );
    expect(followUp.outcome).toBe('delivered');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(1);

    harness.sessions.submitError = new Error('worker session is gone');
    const first = await harness.engine.drainEffects(harness.clock.now());
    expect(first.retried).toBe(1);
    const exhausted = await harness.engine.drainEffects(harness.clock.now() + 2_000);

    expect(exhausted.failed).toBe(1);
    const view = harness.engine.ticketView(ticketId);
    expect(view?.ticket.deliveryError).toBe('worker session is gone');
    expect(view?.stage).toEqual({ stage: 'person', action: 'delivery' });
    expect(view?.ticket.assignment?.state).toBe('ended');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(0);
    expect(
      harness.engine
        .healthReport()
        .entries.some((entry) => entry.key === `effect:resume:${ticketId}` && entry.state === 'error'),
    ).toBe(true);

    harness.sessions.submitError = undefined;
    expect(await harness.engine.retryTicket(ticketId)).toBe(true);
    const retried = harness.engine.snapshot().tickets[ticketId];
    expect(retried?.deliveryError).toBeUndefined();
    expect(retried?.assignment?.state).toBe('pending');

    await harness.engine.drainEffects(harness.clock.now() + 4_000);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
  });

  it('keeps per-ticket order so a message waits for the assignment launch', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger());
    expect(intake.outcome).toBe('accepted');

    const message = await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', body: 'and the lexer too' }),
    );
    expect(message.outcome).toBe('delivered');
    expect(
      Object.values(harness.engine.snapshot().effects).map((effect) => effect.kind),
    ).toEqual(['launch', 'deliver']);

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.submitted).toBe(2);
    expect(harness.sessions.submits.map((submit) => submit.origin.kind)).toEqual([
      'launch',
      'deliver',
    ]);
    expect(harness.sessions.submits[1]?.text).toContain('and the lexer too');
  });
});
