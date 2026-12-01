import { describe, expect, it } from 'bun:test';

import { SuperAgentEngineError } from '#/features/superAgent/engine/engine';

import { makePolicy, makeTrigger, startEngine, type EngineHarness } from './fakes';

const MINUTE = 60_000;

async function blockedTicket(harness: EngineHarness): Promise<string> {
  const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' }))).ticketId as string;
  await harness.engine.drainEffects(harness.clock.now());
  await harness.engine.reportAssignment(ticketId, {
    state: 'blocked',
    summary: 'the target branch is unclear',
    question: 'Ship it?',
  });
  return ticketId;
}

function expectAttentionKept(harness: EngineHarness, ticketId: string): void {
  const ticket = harness.engine.snapshot().tickets[ticketId];
  expect(ticket?.attention?.status).toBe('pending');
  expect(ticket?.attention?.question).toBe('Ship it?');
  expect(ticket?.assignment?.state).toBe('ended');
  expect(
    Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
  ).toHaveLength(0);
  expect(
    Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
  ).toHaveLength(0);
  expect(ticket?.pendingInputs).toHaveLength(1);
}

describe('superagent engine attention', () => {
  it('opens an attention on a blocked report and resumes after the answer', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await expect(
      harness.engine.reportAssignment(ticketId, {
        state: 'blocked',
        summary: 'the target branch is unclear',
      }),
    ).rejects.toThrow(SuperAgentEngineError);

    const blocked = await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'the target branch is unclear',
      question: 'Which branch should I target?',
    });
    expect(blocked.accepted).toBe(true);

    const view = harness.engine.ticketView(ticketId);
    expect(view?.ticket.attention?.status).toBe('pending');
    expect(view?.ticket.attention?.question).toBe('Which branch should I target?');
    expect(view?.stage).toEqual({ stage: 'person', action: 'answer' });
    expect(view?.ticket.assignment?.state).toBe('ended');

    const answered = await harness.engine.answerAttention(ticketId, 'Target main');
    expect(answered).toBe(true);
    const afterAnswer = harness.engine.snapshot().tickets[ticketId];
    expect(afterAnswer?.attention?.status).toBe('answered');
    expect(afterAnswer?.attention?.answer).toBe('Target main');
    expect(afterAnswer?.assignment?.state).toBe('pending');
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(1);

    await harness.engine.drainEffects(harness.clock.now());
    const resumed = harness.sessions.submittedOf('resume');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.text).toContain('Target main');
    expect(harness.sessions.resumes).toContain(`worker-${ticketId}`);
    expect(harness.engine.ticketView(ticketId)?.stage.stage).toBe('working');
  });

  it('opens an attention on a failed report', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const failed = await harness.engine.reportAssignment(ticketId, {
      state: 'failed',
      summary: 'the test runner cannot start',
      question: 'May I install the missing runner dependency?',
    });

    expect(failed.accepted).toBe(true);
    const view = harness.engine.ticketView(ticketId);
    expect(view?.ticket.attention?.status).toBe('pending');
    expect(view?.stage).toEqual({ stage: 'person', action: 'answer' });
  });

  it('keeps a pending attention when a listed bot comments', async () => {
    const harness = await startEngine({ policy: makePolicy({ bots: ['dependabot'] }) });
    const ticketId = await blockedTicket(harness);

    const followUp = await harness.engine.intake(
      makeTrigger({
        externalId: 'b1',
        actor: 'dependabot',
        human: false,
        body: 'a dependency bump is waiting',
      }),
    );

    expect(followUp.outcome).toBe('delivered');
    expectAttentionKept(harness, ticketId);
  });

  it('keeps a pending attention when an unlisted human comments in auto mode', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
    const ticketId = await blockedTicket(harness);

    const followUp = await harness.engine.intake(
      makeTrigger({
        externalId: 'm1',
        actor: 'mallory',
        addressed: 'mention',
        body: 'any update on this?',
      }),
    );

    expect(followUp.outcome).toBe('delivered');
    expectAttentionKept(harness, ticketId);
  });

  it('does not deliver an unlisted human comment in observe mode', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = await blockedTicket(harness);

    const followUp = await harness.engine.intake(
      makeTrigger({
        externalId: 'm1',
        actor: 'mallory',
        addressed: 'mention',
        body: 'any update on this?',
      }),
    );

    expect(followUp.outcome).toBe('rejected');
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.status).toBe('pending');
    expect(ticket?.pendingInputs).toBeUndefined();
  });

  it('keeps a pending attention when a listed human comments', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = await blockedTicket(harness);

    const followUp = await harness.engine.intake(
      makeTrigger({ externalId: 'a1', actor: 'alice', body: 'one more thought' }),
    );

    expect(followUp.outcome).toBe('delivered');
    expectAttentionKept(harness, ticketId);
  });

  it('delivers the queued context after the attention is answered', async () => {
    const harness = await startEngine({ policy: makePolicy({ acceptMode: 'auto' }) });
    const ticketId = await blockedTicket(harness);
    await harness.engine.intake(
      makeTrigger({ externalId: 'm1', actor: 'mallory', addressed: 'mention', body: 'ping' }),
    );
    await harness.engine.intake(
      makeTrigger({ externalId: 'a1', actor: 'alice', body: 'and the lexer' }),
    );

    expect(await harness.engine.answerAttention(ticketId, 'Target main')).toBe(true);
    const answered = harness.engine.snapshot().tickets[ticketId];
    expect(answered?.attention?.status).toBe('answered');
    expect(answered?.assignment?.state).toBe('pending');
    expect(answered?.pendingInputs).toBeUndefined();

    await harness.engine.drainEffects(harness.clock.now());
    const resumed = harness.sessions.submittedOf('resume');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.text).toContain('Target main');
    expect(resumed[0]?.text).toContain('ping');
    expect(resumed[0]?.text).toContain('and the lexer');
    expect(harness.sessions.submittedOf('deliver')).toHaveLength(0);
    expect(harness.engine.ticketView(ticketId)?.stage.stage).toBe('working');
  });

  it('expires a replaced watchdog attention and clears its health entry', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.clock.advance(15 * MINUTE);
    const check = await harness.engine.checkHealth(harness.clock.now());
    expect(check.inactiveWorkers).toBe(1);
    const watchdog = harness.engine.snapshot().tickets[ticketId]?.attention;
    if (watchdog === undefined) throw new Error('missing watchdog attention');
    expect(watchdog.status).toBe('pending');
    expect(
      harness.engine
        .healthReport()
        .entries.some((entry) => entry.key === `attention:${watchdog.id}`),
    ).toBe(true);

    const blocked = await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'the target branch is unclear',
      question: 'Ship it?',
    });

    expect(blocked.accepted).toBe(true);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.id).not.toBe(watchdog.id);
    expect(ticket?.attention?.status).toBe('pending');
    expect(ticket?.attention?.question).toBe('Ship it?');
    expect(harness.engine.snapshot().attentions[watchdog.id]?.status).toBe('expired');
    const health = harness.engine.healthReport();
    expect(health.entries.some((entry) => entry.key === `attention:${watchdog.id}`)).toBe(false);
    expect(health.ok).toBe(true);
  });

  it('keeps the first answer and sends a later message as a follow-up', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'need a decision',
      question: 'Ship it?',
    });

    expect(await harness.engine.answerAttention(ticketId, 'yes')).toBe(true);
    expect(await harness.engine.answerAttention(ticketId, 'again')).toBe(true);

    const attention = harness.engine.snapshot().tickets[ticketId]?.attention;
    expect(attention?.status).toBe('answered');
    expect(attention?.answer).toBe('yes');
    expect(attention?.followUps).toEqual(['again']);
  });

  it('expires an attention after the configured ttl', async () => {
    const harness = await startEngine({ policy: makePolicy(), attentionTtlMs: 1_000 });
    const ticketId = await blockedTicket(harness);
    const attention = harness.engine.snapshot().tickets[ticketId]?.attention;

    expect(attention?.expiresAt).toBe((attention?.since ?? 0) + 1_000);
    harness.clock.set((attention?.expiresAt ?? 0) + 1);
    const check = await harness.engine.checkHealth(harness.clock.now());

    expect(check.expiredAttentions).toBe(1);
    expect(harness.engine.snapshot().tickets[ticketId]?.attention?.status).toBe('expired');
  });

  it('delivers the answer even while an older deliver effect is still pending', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger({ externalId: 'e1' })))
      .ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.sessions.submitError = new Error('worker unavailable');
    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'one more thing' }));
    await harness.engine.drainEffects(harness.clock.now());
    const stale = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'deliver',
    );
    expect(stale).toHaveLength(1);

    harness.sessions.submitError = undefined;
    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'need a decision',
      question: 'Ship it?',
    });
    expect(await harness.engine.answerAttention(ticketId, 'yes')).toBe(true);

    harness.clock.advance(60_000);
    await harness.engine.drainEffects(harness.clock.now());

    expect(harness.sessions.submittedOf('resume').length).toBeGreaterThan(0);
  });

  it('delivers a follow-up to a running worker after the question was answered', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'the base is unclear',
      question: 'Which base?',
    });
    expect(await harness.engine.answerAttention(ticketId, 'speak Chinese')).toBe(true);
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.ticketView(ticketId)?.stage.stage).toBe('working');

    expect(await harness.engine.answerAttention(ticketId, 'use base B')).toBe(true);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.status).toBe('answered');
    expect(ticket?.attention?.answer).toBe('speak Chinese');
    expect(ticket?.attention?.followUps).toEqual(['use base B']);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);

    await harness.engine.drainEffects(harness.clock.now());
    const delivered = harness.sessions.submittedOf('deliver');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.text).toContain('use base B');
  });

  it('folds a follow-up into the resume that the answer already queued', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = await blockedTicket(harness);

    expect(await harness.engine.answerAttention(ticketId, 'speak Chinese')).toBe(true);
    expect(await harness.engine.answerAttention(ticketId, 'use base B')).toBe(true);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.attention?.followUps).toEqual(['use base B']);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'resume'),
    ).toHaveLength(1);

    await harness.engine.drainEffects(harness.clock.now());
    const resumed = harness.sessions.submittedOf('resume');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.text).toContain('speak Chinese');
    expect(resumed[0]?.text).toContain('use base B');
  });

  it('settles a pending attention when the ticket ends and hides it from attention listings', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = await blockedTicket(harness);

    expect(
      harness.engine.listTicketViews({ attentionOnly: true }).map((view) => view.ticket.id),
    ).toEqual([ticketId]);

    expect(
      await harness.engine.closeTicket(ticketId, {
        outcome: 'dropped',
        reason: 'the worker handed the ticket back',
      }),
    ).toBe(true);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeDefined();
    expect(ticket?.attention?.status).toBe('expired');
    expect(harness.engine.listTicketViews({ attentionOnly: true })).toHaveLength(0);
  });
});
