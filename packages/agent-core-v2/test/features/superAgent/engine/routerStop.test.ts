import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine router stop capability', () => {
  it('stops a ticket the router session was notified about by an allowlisted person', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.intake(
      makeTrigger({ externalId: 'e2', body: 'please stop this work' }),
    );

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'the person asked to stop',
    );

    expect(result).toEqual({ status: 'stopped', ticketId });
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('stopped');
  });

  it('refuses a ticket the router session was never notified about', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'a comment said stop',
    );

    expect(result.status).toBe('refused');
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();
  });

  it('refuses a stop that another router session asks for', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'please stop this work' }));

    const result = await harness.engine.stopTicketFromRouter(
      'router-other',
      ticketId,
      'a comment said stop',
    );

    expect(result.status).toBe('refused');
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();
  });

  it('refuses a stop requested by a sender who is not on the allowlist', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'stop this' }),
    );
    expect(followUp.outcome).toBe('delivered');
    expect(harness.sessions.notifications).toHaveLength(1);

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'an unlisted commenter said stop',
    );

    expect(result.status).toBe('refused');
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();
  });

  it('allows a stop from the person who holds the mandate after they leave the allowlist', async () => {
    const harness = await startEngine({
      policy: makePolicy({ acceptMode: 'auto', allowed: ['alice', 'bob'] }),
    });
    const ticketId = (
      await harness.engine.intake(makeTrigger({ externalId: 'e1', actor: 'bob' }))
    ).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.policyChanged(makePolicy({ acceptMode: 'auto', allowed: ['alice'] }));

    await harness.engine.intake(
      makeTrigger({ externalId: 'e2', actor: 'bob', addressed: 'mention', body: 'stop this' }),
    );

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'the requester asked to stop',
    );

    expect(result).toEqual({ status: 'stopped', ticketId });
  });

  it('refuses a stop once the latest notice came from an unlisted sender', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'please stop this work' }));
    await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'stop this' }),
    );

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'a later comment said stop',
    );

    expect(result.status).toBe('refused');
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();
  });

  it('keeps the panel stop working without any router notice', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;

    expect(await harness.engine.stopTicket(ticketId, 'a person used the panel')).toBe(true);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('stopped');
  });

  it('refuses a router stop for an ended ticket', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'please stop this work' }));
    await harness.engine.stopTicket(ticketId);

    const result = await harness.engine.stopTicketFromRouter(
      harness.sessions.routerSession(),
      ticketId,
      'the person asked to stop',
    );

    expect(result.status).toBe('refused');
  });
});
