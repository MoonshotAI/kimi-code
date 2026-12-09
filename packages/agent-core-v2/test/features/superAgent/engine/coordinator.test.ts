import { describe, expect, it } from 'bun:test';

import { FakeStore, makePolicy, startEngine } from './fakes';

const ACTOR = { source: 'operator', id: 'operator' } as const;
const COORDINATOR = 'coordinator-session';

function request(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Fix the flaky checkout test',
    scope: 'checkout',
    instruction: 'reproduce the failure and fix it',
    actor: ACTOR,
    sessionId: COORDINATOR,
    ...overrides,
  };
}

async function dispatched() {
  const harness = await startEngine({ policy: makePolicy() });
  const result = await harness.engine.dispatch(request());
  if (result.status !== 'dispatched') throw new Error('dispatch was refused');
  await harness.engine.drainEffects(harness.clock.now());
  return { harness, ticketId: result.ticketId };
}

describe('superagent coordinator push channel', () => {
  it('records the dispatching session on the ticket', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const result = await harness.engine.dispatch(request());
    if (result.status !== 'dispatched') throw new Error('dispatch was refused');

    expect(harness.engine.snapshot().tickets[result.ticketId]?.dispatchSessionId).toBe(COORDINATOR);
  });

  it('keeps the ticket without a dispatching session when none was given', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const result = await harness.engine.dispatch(request({ sessionId: undefined }));
    if (result.status !== 'dispatched') throw new Error('dispatch was refused');

    expect(
      harness.engine.snapshot().tickets[result.ticketId]?.dispatchSessionId,
    ).toBeUndefined();
  });

  it('notifies the dispatching session when the worker reports ready', async () => {
    const { harness, ticketId } = await dispatched();

    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'the checkout test is fixed',
    });
    await harness.engine.drainEffects(harness.clock.now());

    const notices = harness.sessions.notifications.filter(
      (entry) => entry.sessionId === COORDINATOR,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain(ticketId);
    expect(notices[0]?.text).toContain('the checkout test is fixed');
  });

  it('notifies the dispatching session when the worker asks a question', async () => {
    const { harness, ticketId } = await dispatched();

    await harness.engine.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'two designs are possible',
      question: 'which one should land?',
    });
    await harness.engine.drainEffects(harness.clock.now());

    const notices = harness.sessions.notifications.filter(
      (entry) => entry.sessionId === COORDINATOR,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain('which one should land?');
  });

  it('notifies the dispatching session when the worker fails', async () => {
    const { harness, ticketId } = await dispatched();

    await harness.engine.reportAssignment(ticketId, {
      state: 'failed',
      summary: 'the reproduction needs credentials',
      question: 'which account should I use?',
    });
    await harness.engine.drainEffects(harness.clock.now());

    expect(
      harness.sessions.notifications.filter((entry) => entry.sessionId === COORDINATOR),
    ).toHaveLength(1);
  });

  it('holds a coordinator notice while the dispatching session is busy', async () => {
    const { harness, ticketId } = await dispatched();
    harness.sessions.busy.add(COORDINATOR);

    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'the checkout test is fixed',
    });
    await harness.engine.drainEffects(harness.clock.now());

    expect(
      harness.sessions.notifications.filter((entry) => entry.sessionId === COORDINATOR),
    ).toHaveLength(0);

    harness.sessions.busy.delete(COORDINATOR);
    harness.clock.advance(60_000);
    await harness.engine.drainEffects(harness.clock.now());

    expect(
      harness.sessions.notifications.filter((entry) => entry.sessionId === COORDINATOR),
    ).toHaveLength(1);
  });

  it('never routes a coordinator notice to the worker session', async () => {
    const { harness, ticketId } = await dispatched();

    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'done',
    });
    await harness.engine.drainEffects(harness.clock.now());

    expect(
      harness.sessions.notifications.filter((entry) => entry.sessionId === `worker-${ticketId}`),
    ).toHaveLength(0);
  });

  it('notifies the dispatching session when the worker could not start', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const result = await harness.engine.dispatch(request());
    if (result.status !== 'dispatched') throw new Error('dispatch was refused');
    harness.sessions.workerError = new Error('no worker session');
    for (let attempt = 0; attempt < 8; attempt += 1) {
      harness.clock.advance(60_000);
      await harness.engine.drainEffects(harness.clock.now());
    }

    expect(
      harness.sessions.notifications.filter((entry) => entry.sessionId === COORDINATOR),
    ).toHaveLength(1);
  });
});

describe('superagent report history', () => {
  it('keeps every report the worker filed', async () => {
    const { harness, ticketId } = await dispatched();

    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'reproduced the failure',
    });
    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'patched the parser',
    });
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'the checkout test is fixed',
    });

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.reportHistory?.map((report) => report.summary)).toEqual([
      'reproduced the failure',
      'patched the parser',
      'the checkout test is fixed',
    ]);
    expect(ticket?.latestReport?.summary).toBe('the checkout test is fixed');
  });

  it('carries the history across a restart', async () => {
    const { harness, ticketId } = await dispatched();
    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'reproduced the failure',
    });
    const snapshot = harness.engine.snapshot();

    const restarted = await startEngine({
      policy: makePolicy(),
      store: new FakeStore(snapshot),
    });

    expect(
      restarted.engine.snapshot().tickets[ticketId]?.reportHistory?.map((r) => r.summary),
    ).toEqual(['reproduced the failure']);
  });
});
