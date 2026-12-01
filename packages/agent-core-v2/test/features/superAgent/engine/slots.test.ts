import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine worker slots', () => {
  it('defers a launch in memory without journaling or rewriting the state file', async () => {
    const harness = await startEngine({
      policy: makePolicy(),
      maxWorkers: 1,
      slotRetryMs: 5_000,
    });
    await harness.engine.intake(makeTrigger({ externalId: 'a1', threadKey: 'issue#A' }));
    await harness.engine.drainEffects(harness.clock.now());

    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'b1', threadKey: 'issue#B' }),
    );
    const secondId = second.ticketId as string;
    const journalLength = harness.store.journal.length;
    const saves = harness.store.saves.length;

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.deferred).toBe(1);
    expect(harness.store.journal).toHaveLength(journalLength);
    expect(harness.store.saves).toHaveLength(saves);
    const launch = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'launch' && effect.payload['ticketId'] === secondId,
    );
    expect(launch?.dueAt).toBe(harness.clock.now() + 5_000);
  });

  it('defers launches past maxWorkers while human input takes the extra slot', async () => {
    const harness = await startEngine({
      policy: makePolicy(),
      maxWorkers: 1,
      slotRetryMs: 5_000,
    });

    const first = await harness.engine.intake(
      makeTrigger({ externalId: 'b1', threadKey: 'issue#B' }),
    );
    const firstId = first.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(firstId, {
      state: 'ready',
      summary: 'B is ready',
      pullRequest: { repo: 'acme/widgets', number: 21 },
    });

    const second = await harness.engine.intake(
      makeTrigger({ externalId: 'a1', threadKey: 'issue#A' }),
    );
    const secondId = second.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.snapshot().tickets[secondId]?.assignment?.state).toBe('running');

    const third = await harness.engine.intake(
      makeTrigger({ externalId: 'c1', threadKey: 'issue#C' }),
    );
    const thirdId = third.ticketId as string;
    const deferred = await harness.engine.drainEffects(harness.clock.now());
    expect(deferred.deferred).toBe(1);
    const launch = Object.values(harness.engine.snapshot().effects).find(
      (effect) => effect.kind === 'launch' && effect.payload['ticketId'] === thirdId,
    );
    expect(launch?.dueAt).toBe(harness.clock.now() + 5_000);
    expect(harness.sessions.workers.some((worker) => worker.ticketId === thirdId)).toBe(false);

    const human = await harness.engine.intake(
      makeTrigger({ externalId: 'b2', threadKey: 'issue#B', body: 'one more change please' }),
    );
    expect(human.outcome).toBe('delivered');
    expect(human.ticketId).toBe(firstId);
    const resumed = await harness.engine.drainEffects(harness.clock.now());
    expect(resumed.submitted).toBe(1);
    expect(harness.sessions.submittedOf('resume')).toHaveLength(1);
    expect(harness.engine.snapshot().tickets[firstId]?.assignment?.state).toBe('running');

    await harness.engine.reportAssignment(secondId, {
      state: 'ready',
      summary: 'A is ready',
      pullRequest: { repo: 'acme/widgets', number: 22 },
    });
    const stillFull = await harness.engine.drainEffects(harness.clock.now() + 5_000);
    expect(stillFull.deferred).toBe(1);
    expect(harness.sessions.workers.some((worker) => worker.ticketId === thirdId)).toBe(false);

    await harness.engine.reportAssignment(firstId, {
      state: 'ready',
      summary: 'B is ready again',
      pullRequest: { repo: 'acme/widgets', number: 21 },
    });
    const released = await harness.engine.drainEffects(harness.clock.now() + 10_000);

    const launchSubmits = harness.sessions.submits.filter(
      (submit) => submit.origin.ticketId === thirdId,
    );
    expect(released.deferred).toBe(0);
    expect(launchSubmits).toHaveLength(1);
    expect(launchSubmits[0]?.origin.kind).toBe('launch');
    expect(harness.sessions.workers.some((worker) => worker.ticketId === thirdId)).toBe(true);
    expect(harness.engine.snapshot().tickets[thirdId]?.assignment?.state).toBe('running');
  });

  it('caps resumes at maxWorkers plus the human slot instead of checking the session id', async () => {
    const harness = await startEngine({
      policy: makePolicy(),
      maxWorkers: 1,
      slotRetryMs: 5_000,
    });
    const tickets: { readonly ticketId: string; readonly threadKey: string }[] = [];

    for (const [index, thread] of ['A', 'B', 'C'].entries()) {
      const threadKey = `issue#${thread}`;
      const intake = await harness.engine.intake(
        makeTrigger({ externalId: `t${String(index)}`, threadKey }),
      );
      const ticketId = intake.ticketId as string;
      await harness.engine.drainEffects(harness.clock.now());
      expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: `${thread} is ready`,
        pullRequest: { repo: 'acme/widgets', number: 30 + index },
      });
      await harness.engine.drainEffects(harness.clock.now());
      tickets.push({ ticketId, threadKey });
    }

    for (const [index, ticket] of tickets.entries()) {
      const followUp = await harness.engine.intake(
        makeTrigger({
          externalId: `f${String(index)}`,
          threadKey: ticket.threadKey,
          body: 'one more change please',
        }),
      );
      expect(followUp.outcome).toBe('delivered');
    }

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.deferred).toBe(1);
    expect(harness.sessions.submittedOf('resume')).toHaveLength(2);
    const deferred = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'resume',
    );
    expect(deferred).toHaveLength(1);
    expect(deferred[0]?.dueAt).toBe(harness.clock.now() + 5_000);

    await harness.engine.reportAssignment(tickets[0]?.ticketId as string, {
      state: 'ready',
      summary: 'A is ready again',
    });
    const released = await harness.engine.drainEffects(harness.clock.now() + 5_000);

    expect(released.deferred).toBe(0);
    expect(harness.sessions.submittedOf('resume')).toHaveLength(3);
  });
});
