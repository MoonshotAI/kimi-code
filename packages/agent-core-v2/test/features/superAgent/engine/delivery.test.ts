import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine } from './fakes';

async function running() {
  const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
  const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
  await harness.engine.drainEffects(harness.clock.now());
  return { harness, ticketId, workerSessionId: `worker-${ticketId}` };
}

describe('superagent delivery after the worker session was reclaimed', () => {
  it('resumes the worker session instead of dropping the follow-up', async () => {
    const { harness, ticketId, workerSessionId } = await running();
    harness.sessions.reaped.add(workerSessionId);

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'alice', addressed: 'direct', body: 'and the lexer' }),
    );
    expect(followUp.outcome).toBe('delivered');
    for (let attempt = 0; attempt < 8; attempt += 1) {
      harness.clock.advance(60_000);
      await harness.engine.drainEffects(harness.clock.now());
    }

    expect(harness.sessions.resumes).toContain(workerSessionId);
    expect(harness.sessions.workers.some((entry) => entry.ticketId === ticketId)).toBe(true);
    const delivered = harness.sessions.submittedOf('deliver');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.sessionId).toBe(workerSessionId);
    expect(delivered[0]?.text).toContain('and the lexer');
    expect(harness.engine.snapshot().tickets[ticketId]?.deliveryError).toBeUndefined();
  });

  it('keeps the message body when delivery fails for good', async () => {
    const { harness, ticketId } = await running();
    harness.sessions.submitError = new Error('superagent.session_unavailable');

    await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'alice', addressed: 'direct', body: 'and the lexer' }),
    );
    for (let attempt = 0; attempt < 10; attempt += 1) {
      harness.clock.advance(60_000);
      await harness.engine.drainEffects(harness.clock.now());
    }

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.deliveryError).toBe('superagent.session_unavailable');
    expect(ticket?.pendingInputs?.join('\n')).toContain('and the lexer');
  });
});
