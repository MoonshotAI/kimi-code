import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine stop', () => {
  it('withdraws the mandate and cancels pending work', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;

    const stopped = await harness.engine.stopTicket(ticketId, 'no longer needed');
    expect(stopped).toBe(true);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toEqual({
      at: harness.clock.now(),
      outcome: 'stopped',
      reason: 'no longer needed',
    });
    expect(Object.keys(harness.engine.snapshot().effects)).toHaveLength(0);
    expect(harness.engine.ticketView(ticketId)?.stage).toEqual({ stage: 'ended' });
  });

  it('ignores later messages on the stopped thread', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.stopTicket(ticketId);

    const later = await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', body: 'please change one more thing' }),
    );

    expect(later.outcome).toBe('ignored');
    expect(later.reason).toBe('stopped');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('stopped');
    expect(harness.sessions.submits).toHaveLength(0);
  });

  it('withdraws thread-keyed replies for the stopped ticket only', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const firstId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'e2', threadKey: 'issue#2' }),
    );
    const secondId = second.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(firstId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });
    await harness.engine.reportAssignment(secondId, {
      state: 'ready',
      summary: 'PR #13 is open',
      pullRequest: { repo: 'acme/widgets', number: 13 },
    });
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'reply'),
    ).toHaveLength(2);

    await harness.engine.stopTicket(firstId);

    const replies = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'reply',
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.payload['ticketId']).toBe(secondId);
    expect(harness.engine.snapshot().tickets[firstId]?.ended?.outcome).toBe('stopped');
    expect(harness.engine.snapshot().tickets[secondId]?.ended).toBeUndefined();
  });

  it('closes the worker session when stopping a running assignment', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');

    await harness.engine.stopTicket(ticketId);

    expect(harness.sessions.closed).toEqual([`worker-${ticketId}`]);
    expect(await harness.engine.stopTicket(ticketId)).toBe(false);
  });
});
