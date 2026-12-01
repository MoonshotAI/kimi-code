import { describe, expect, it } from 'bun:test';

import { FakeSessions, FakeStore, makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine dedupe', () => {
  it('keeps an accepted explicit trigger deduped after a restart', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy() });
    const accepted = await first.engine.intake(makeTrigger({ externalId: 'ticket-9' }));
    expect(accepted.outcome).toBe('accepted');
    expect(store.current().seenTriggers['inbox\u0000ticket-9']).toEqual({ at: 1_000 });
    store.restorePreviousSave();
    await first.engine.stop();

    const restarted = await startEngine({
      store,
      sessions: new FakeSessions(),
      policy: makePolicy(),
    });
    const replay = await restarted.engine.intake(makeTrigger({ externalId: 'ticket-9' }));

    expect(replay.outcome).toBe('deduped');
    expect(Object.keys(restarted.engine.snapshot().tickets)).toEqual([
      accepted.ticketId as string,
    ]);
  });

  it('keeps a rejected trigger deduped after a restart', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy({ allowed: ['alice'] }) });
    const rejected = await first.engine.intake(makeTrigger({ externalId: 'x-1', actor: 'mallory' }));
    expect(rejected.outcome).toBe('rejected');
    await first.engine.stop();

    const restarted = await startEngine({ store, policy: makePolicy({ allowed: ['alice'] }) });
    const replay = await restarted.engine.intake(makeTrigger({ externalId: 'x-1', actor: 'mallory' }));

    expect(replay.outcome).toBe('deduped');
  });

  it('creates one ticket for a repeated source and external id', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const first = await harness.engine.intake(makeTrigger({ externalId: 'event-1' }));
    const second = await harness.engine.intake(makeTrigger({ externalId: 'event-1' }));
    const third = await harness.engine.intake({
      ...makeTrigger({ externalId: 'event-1' }),
      id: 'rewritten-id',
    });

    expect(first.outcome).toBe('accepted');
    expect(second.outcome).toBe('deduped');
    expect(third.outcome).toBe('deduped');
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
  });

  it('creates one evaluation for a repeated inferred candidate', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const first = await harness.engine.intake(makeTrigger({ externalId: 'event-2', addressed: false }));
    const second = await harness.engine.intake(makeTrigger({ externalId: 'event-2', addressed: false }));

    expect(first.outcome).toBe('evaluated');
    expect(second.outcome).toBe('deduped');
    expect(Object.keys(harness.engine.snapshot().evaluations)).toHaveLength(1);
  });

  it('separates distinct external ids on the same thread', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const first = await harness.engine.intake(makeTrigger({ externalId: 'event-1' }));
    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', body: 'and the lexer too' }),
    );

    expect(first.outcome).toBe('accepted');
    expect(second.outcome).toBe('delivered');
    expect(second.ticketId).toBe(first.ticketId);
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);
  });
});
