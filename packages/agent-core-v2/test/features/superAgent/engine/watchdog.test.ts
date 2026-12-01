import { describe, expect, it } from 'bun:test';

import { SOURCE, makePolicy, makeTrigger, startEngine } from './fakes';

const MINUTE = 60_000;
const DEFAULT_ATTENTION_TTL_MS = 24 * 60 * MINUTE;

describe('superagent engine health sweep', () => {
  it('opens an attention for a running worker that has been inactive for 15 minutes', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');

    harness.clock.advance(15 * MINUTE);
    const check = await harness.engine.checkHealth(harness.clock.now());

    expect(check.inactiveWorkers).toBe(1);
    const attention = harness.engine.snapshot().tickets[ticketId]?.attention;
    expect(attention?.status).toBe('pending');
    expect(attention?.question).toContain('inactive for 15 minutes');
    expect(attention?.question).toContain('retry or stop');
    expect(attention?.expiresAt).toBe(harness.clock.now() + DEFAULT_ATTENTION_TTL_MS);
    const entry = harness.engine
      .healthReport()
      .entries.find((item) => item.key === `attention:${attention?.id ?? ''}`);
    expect(entry?.state).toBe('error');
    expect(entry?.detail).toContain(ticketId);
  });

  it('leaves a healthy worker untouched and does not duplicate the attention', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(14 * MINUTE);
    const healthy = await harness.engine.checkHealth(harness.clock.now());

    expect(healthy.inactiveWorkers).toBe(0);
    expect(harness.engine.snapshot().tickets[ticketId]?.attention).toBeUndefined();
    expect(harness.engine.healthReport().ok).toBe(true);

    harness.clock.advance(2 * MINUTE);
    await harness.engine.checkHealth(harness.clock.now());
    const attentionId = harness.engine.snapshot().tickets[ticketId]?.attention?.id;

    harness.clock.advance(MINUTE);
    const repeated = await harness.engine.checkHealth(harness.clock.now());

    expect(repeated.inactiveWorkers).toBe(0);
    expect(harness.engine.snapshot().tickets[ticketId]?.attention?.id).toBe(attentionId as string);
  });

  it('ignores a worker that reported progress inside the inactivity window', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(10 * MINUTE);
    await harness.engine.reportAssignment(ticketId, { state: 'progress', summary: 'half done' });
    harness.clock.advance(10 * MINUTE);

    const check = await harness.engine.checkHealth(harness.clock.now());

    expect(check.inactiveWorkers).toBe(0);
    expect(harness.engine.snapshot().tickets[ticketId]?.attention).toBeUndefined();
  });

  it('expires an unanswered attention and refuses the answer', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'the target branch is unclear',
      question: 'Ship it?',
    });
    const expiresAt = harness.engine.snapshot().tickets[ticketId]?.attention?.expiresAt;
    if (expiresAt === undefined) throw new Error('missing expiresAt');

    harness.clock.set(expiresAt + 1);
    expect(await harness.engine.answerAttention(ticketId, 'too late')).toBe(false);

    const check = await harness.engine.checkHealth(harness.clock.now());

    expect(check.expiredAttentions).toBe(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.attention?.status).toBe('expired');
    expect(harness.engine.ticketView(ticketId)?.stage).not.toEqual({
      stage: 'person',
      action: 'answer',
    });
    expect(
      harness.engine
        .healthReport()
        .entries.some((item) => item.key.startsWith('attention:')),
    ).toBe(true);

    harness.clock.set(expiresAt + 2);
    const repeated = await harness.engine.checkHealth(harness.clock.now());
    expect(repeated.expiredAttentions).toBe(0);
  });

  it('marks a source that has not polled within three intervals as stale', async () => {
    const harness = await startEngine({ policy: makePolicy(), sourceStaleMs: 90_000 });
    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
    });
    await harness.engine.pollSource(SOURCE);

    harness.clock.advance(90_001);
    const check = await harness.engine.checkHealth(harness.clock.now());

    expect(check.staleSources).toBe(1);
    const stale = harness.engine
      .healthReport()
      .entries.find((item) => item.key === `source:${SOURCE}:stale`);
    expect(stale?.state).toBe('error');

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
    });
    await harness.engine.pollSource(SOURCE);

    expect(
      harness.engine
        .healthReport()
        .entries.some((item) => item.key === `source:${SOURCE}:stale`),
    ).toBe(false);
  });
});
