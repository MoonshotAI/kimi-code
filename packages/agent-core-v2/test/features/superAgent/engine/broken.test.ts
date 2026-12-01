import { describe, expect, it } from 'bun:test';

import { SuperAgentEngineError } from '#/features/superAgent/engine/engine';

import { FakeStore, makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine fail-closed commits', () => {
  it('stops accepting changes after a commit fails', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    store.failSaves = 1;

    const failed = await harness.engine.intake(makeTrigger()).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toContain('state write failed');

    const refused = await harness.engine
      .intake(makeTrigger({ externalId: 'event-2' }))
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SuperAgentEngineError);
    expect((refused as SuperAgentEngineError).code).toBe('superagent.broken');

    const stopped = await harness.engine.stopTicket('ticket_1').catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(SuperAgentEngineError);

    const drained = await harness.engine.drainEffects(harness.clock.now()).catch(
      (error: unknown) => error,
    );
    expect(drained).toBeInstanceOf(SuperAgentEngineError);
  });

  it('surfaces the broken engine through the health report', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    expect(harness.engine.healthReport().ok).toBe(true);

    store.failSaves = 1;
    await harness.engine.intake(makeTrigger()).catch(() => null);

    const health = harness.engine.healthReport();
    expect(health.ok).toBe(false);
    const entry = health.entries.find((item) => item.key === 'engine');
    expect(entry?.state).toBe('error');
    expect(entry?.detail).toContain('state write failed');
  });

  it('stays usable when no commit failed', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger());

    expect(intake.outcome).toBe('accepted');
    expect(harness.engine.healthReport().ok).toBe(true);
  });
});
