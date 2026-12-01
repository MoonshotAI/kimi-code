import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine unlisted follow-ups', () => {
  it('does not deliver an unlisted follow-up in observe mode', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'observe' }) });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'stop this' }),
    );

    expect(followUp.outcome).toBe('rejected');
    expect(followUp.reason).toBe('not_a_member');
    expect(followUp.ticketId).toBeUndefined();
    expect(harness.sessions.notifications).toHaveLength(0);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(0);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();

    const replay = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'stop this' }),
    );
    expect(replay.outcome).toBe('deduped');
  });

  it('does not deliver an unlisted follow-up in off mode', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'off' }) });
    await harness.engine.intake(makeTrigger({ externalId: 'e1' }));

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention' }),
    );

    expect(followUp.outcome).toBe('rejected');
    expect(harness.sessions.notifications).toHaveLength(0);
  });

  it('delivers an unlisted follow-up in auto mode', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'and the lexer' }),
    );

    expect(followUp.outcome).toBe('delivered');
    expect(followUp.ticketId).toBe(ticketId);
    expect(harness.sessions.notifications).toHaveLength(1);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);
  });

  it('keeps an allowlisted follow-up working in every mode', async () => {
    for (const acceptMode of ['off', 'observe', 'auto'] as const) {
      const harness = await startEngine({ policy: makePolicy({ acceptMode }) });
      const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' })))
        .ticketId as string;
      await harness.engine.drainEffects(harness.clock.now());

      const followUp = await harness.engine.intake(
        makeTrigger({ externalId: 'a1', actor: 'alice', addressed: false, body: 'any progress?' }),
      );

      expect(followUp.outcome).toBe('delivered');
      expect(followUp.ticketId).toBe(ticketId);
      expect(harness.sessions.notifications).toHaveLength(1);
      await harness.engine.stop();
    }
  });
});
