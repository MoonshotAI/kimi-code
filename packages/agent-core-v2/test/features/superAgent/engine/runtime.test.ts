import { describe, expect, it } from 'bun:test';

import { SuperAgentRuntime } from '#/features/superAgent/engine/runtime';
import type { SourceKind } from '#/features/superAgent/sources/kind';

import {
  FakeClock,
  FakeIds,
  FakeSessions,
  FakeStore,
  SOURCE,
  WORKSPACE,
  makePolicy,
  makeTrigger,
} from './fakes';

function fakeKind(): SourceKind {
  return {
    type: 'fake',
    title: 'Fake',
    parseConfig: (raw: unknown) => (raw === null || typeof raw !== 'object' ? {} : { ...raw }),
    poll: (context) =>
      Promise.resolve({
        triggers: [makeTrigger({ externalId: `poll-${String(context.now)}` })],
        cursor: { at: context.now },
        issues: [],
        polledAt: context.now,
      }),
  };
}

describe('superagent runtime', () => {
  it('starts, polls, exposes the facade and stops', async () => {
    const store = new FakeStore();
    const sessions = new FakeSessions();
    const runtime = new SuperAgentRuntime({
      workspaceId: WORKSPACE,
      store,
      sessions,
      kinds: [fakeKind()],
      sources: [{ id: SOURCE, kind: 'fake', config: {} }],
      clock: new FakeClock(),
      ids: new FakeIds(),
      policy: makePolicy(),
      pollIntervalMs: 60_000,
      drainIntervalMs: 60_000,
    });

    await runtime.start();
    const started = runtime.status();
    expect(started.started).toBe(true);
    expect(started.paused).toBe(false);
    expect(started.sources).toBe(1);
    expect(started.workspaceId).toBe(WORKSPACE);
    expect(runtime.engine.settingsSnapshot().sourceStaleMs).toBe(180_000);

    const summary = await runtime.pollSource(SOURCE);
    expect(summary.outcome).toBe('polled');
    expect(summary.triggers).toBe(1);

    const tickets = runtime.listTickets();
    expect(tickets).toHaveLength(1);
    const ticketId = tickets[0]?.ticket.id as string;
    expect(runtime.getTicket(ticketId)?.stage.stage).toBe('working');
    expect(runtime.sources()).toHaveLength(1);

    const drained = await runtime.drain();
    expect(drained.submitted).toBe(1);
    expect(sessions.submits).toHaveLength(1);

    await runtime.pause();
    expect(runtime.status().paused).toBe(true);
    expect((await runtime.pollSource(SOURCE)).outcome).toBe('paused');
    await runtime.resume();
    expect(runtime.status().paused).toBe(false);

    const change = await runtime.updatePolicy(makePolicy({ allowed: [] }));
    expect(change.version).toBe(runtime.policy().version);
    expect(change.version.length).toBeGreaterThan(0);

    expect(runtime.status().tickets.open).toBe(1);
    await runtime.stop();
    expect(store.closed).toBe(true);
  });

  it('records a source cursor through the facade', async () => {
    const runtime = new SuperAgentRuntime({
      workspaceId: WORKSPACE,
      store: new FakeStore(),
      sessions: new FakeSessions(),
      kinds: [],
      sources: [{ id: SOURCE, kind: 'fake', config: {} }],
      clock: new FakeClock(),
      ids: new FakeIds(),
      policy: makePolicy(),
      pollIntervalMs: 60_000,
      drainIntervalMs: 60_000,
    });
    await runtime.start();

    expect(await runtime.recordSourceCursor(SOURCE, { seen: ['om_9'] })).toBe(true);
    expect(runtime.sources()[0]?.cursor).toEqual({ seen: ['om_9'] });
    expect(await runtime.recordSourceCursor(SOURCE, { seen: ['om_9'] })).toBe(false);
    await runtime.stop();
  });

  it('answers an attention through the facade', async () => {
    const sessions = new FakeSessions();
    const runtime = new SuperAgentRuntime({
      workspaceId: WORKSPACE,
      store: new FakeStore(),
      sessions,
      kinds: [],
      sources: [{ id: SOURCE, kind: 'fake', config: {} }],
      clock: new FakeClock(),
      ids: new FakeIds(),
      policy: makePolicy(),
      pollIntervalMs: 60_000,
      drainIntervalMs: 60_000,
    });
    await runtime.start();
    const intake = await runtime.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    await runtime.drain();
    await runtime.reportAssignment(ticketId, {
      state: 'blocked',
      summary: 'need a decision',
      question: 'Ship it?',
    });

    expect(runtime.status().tickets.attention).toBe(1);
    expect(runtime.health().ok).toBe(true);
    expect(await runtime.answerAttention(ticketId, 'yes, ship it')).toBe(true);
    await runtime.drain();

    expect(sessions.submittedOf('resume')).toHaveLength(1);
    expect(await runtime.stopTicket(ticketId)).toBe(true);
    expect(runtime.getTicket(ticketId)?.stage.stage).toBe('ended');
    await runtime.stop();
  });

  it('runs the health sweep on its own timer', async () => {
    const clock = new FakeClock();
    const sessions = new FakeSessions();
    const runtime = new SuperAgentRuntime({
      workspaceId: WORKSPACE,
      store: new FakeStore(),
      sessions,
      kinds: [],
      sources: [{ id: SOURCE, kind: 'fake', config: {} }],
      clock,
      ids: new FakeIds(),
      policy: makePolicy(),
      pollIntervalMs: 60_000,
      drainIntervalMs: 60_000,
      healthIntervalMs: 50,
    });
    await runtime.start();
    const intake = await runtime.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    await runtime.drain();
    expect(runtime.getTicket(ticketId)?.ticket.assignment?.state).toBe('running');

    clock.advance(16 * 60_000);
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      if (runtime.getTicket(ticketId)?.ticket.attention?.status === 'pending') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect(runtime.getTicket(ticketId)?.ticket.attention?.status).toBe('pending');
    await runtime.stop();
  });
});
