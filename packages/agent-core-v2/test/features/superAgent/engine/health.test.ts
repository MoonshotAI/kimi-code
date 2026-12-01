import { describe, expect, it } from 'bun:test';

import { SourceSendError } from '#/features/superAgent/sources/kind';

import { makePolicy, makeTrigger, startEngine } from './fakes';

const MINUTE = 60_000;

describe('superagent engine health recovery', () => {
  it('clears the attention health entry once the question is answered', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(15 * MINUTE);
    const check = await harness.engine.checkHealth(harness.clock.now());
    expect(check.inactiveWorkers).toBe(1);
    const attentionId = harness.engine.snapshot().tickets[ticketId]?.attention?.id ?? '';
    expect(attentionId.length).toBeGreaterThan(0);
    expect(harness.engine.healthReport().ok).toBe(false);

    expect(await harness.engine.answerAttention(ticketId, 'keep going')).toBe(true);

    const report = harness.engine.healthReport();
    expect(report.entries.some((entry) => entry.key === `attention:${attentionId}`)).toBe(false);
    expect(report.ok).toBe(true);
  });

  it('reports an expired attention as an error', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(15 * MINUTE);
    await harness.engine.checkHealth(harness.clock.now());
    const attention = harness.engine.snapshot().tickets[ticketId]?.attention;
    expect(attention?.status).toBe('pending');
    expect(harness.engine.healthReport().ok).toBe(false);
    const expiresAt = attention?.expiresAt ?? 0;

    harness.clock.set(expiresAt + 1);
    const expired = await harness.engine.checkHealth(harness.clock.now());

    expect(expired.expiredAttentions).toBe(1);
    const entry = harness.engine
      .healthReport()
      .entries.find((item) => item.key === `attention:${attention?.id ?? ''}`);
    expect(entry?.state).toBe('error');
    expect(entry?.detail).toContain('expired');
    expect(harness.engine.healthReport().ok).toBe(false);
  });

  it('asks again once an expired attention is left unanswered', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(15 * MINUTE);
    await harness.engine.checkHealth(harness.clock.now());
    const first = harness.engine.snapshot().tickets[ticketId]?.attention;
    expect(first?.status).toBe('pending');

    harness.clock.set((first?.expiresAt ?? 0) + 1);
    await harness.engine.checkHealth(harness.clock.now());
    expect(harness.engine.snapshot().tickets[ticketId]?.attention?.status).toBe('expired');

    harness.clock.advance(15 * MINUTE);
    const again = await harness.engine.checkHealth(harness.clock.now());

    expect(again.inactiveWorkers).toBe(1);
    const second = harness.engine.snapshot().tickets[ticketId]?.attention;
    expect(second?.status).toBe('pending');
    expect(second?.id).not.toBe(first?.id);
  });

  it('clears an effect error when the same kind succeeds and keeps other entries', async () => {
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

    await harness.engine.reportAssignment(firstId, {
      state: 'ready',
      summary: 'done',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });
    harness.sources.sendResults.push(new SourceSendError('no channel', { retryable: false }));
    await harness.engine.drainEffects(harness.clock.now());
    expect(
      harness.engine
        .healthReport()
        .entries.some((entry) => entry.key === `effect:reply:${firstId}` && entry.state === 'error'),
    ).toBe(true);

    harness.clock.advance(15 * MINUTE);
    await harness.engine.checkHealth(harness.clock.now());
    const attentionId = harness.engine.snapshot().tickets[secondId]?.attention?.id ?? '';
    expect(attentionId.length).toBeGreaterThan(0);

    expect(await harness.engine.replyTicket(firstId, 'one more reply')).toBe(true);
    await harness.engine.drainEffects(harness.clock.now());

    const after = harness.engine.healthReport();
    expect(after.entries.some((entry) => entry.key === `effect:reply:${firstId}`)).toBe(false);
    expect(after.entries.some((entry) => entry.key === `attention:${attentionId}`)).toBe(true);
    expect(after.ok).toBe(false);
  });

  it('keeps one ticket failing when another ticket of the same effect kind succeeds', async () => {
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

    harness.sources.sendResults.push(new SourceSendError('no channel', { retryable: false }));
    harness.sources.sendResults.push(new SourceSendError('no channel', { retryable: false }));
    await harness.engine.replyTicket(firstId, 'first reply');
    await harness.engine.replyTicket(secondId, 'second reply');
    await harness.engine.drainEffects(harness.clock.now());

    const keys = harness.engine.healthReport().entries.map((entry) => entry.key);
    expect(keys).toContain(`effect:reply:${firstId}`);
    expect(keys).toContain(`effect:reply:${secondId}`);

    await harness.engine.replyTicket(firstId, 'retry reply');
    await harness.engine.drainEffects(harness.clock.now());

    const after = harness.engine.healthReport().entries.map((entry) => entry.key);
    expect(after).not.toContain(`effect:reply:${firstId}`);
    expect(after).toContain(`effect:reply:${secondId}`);
  });
});
