import { describe, expect, it } from 'bun:test';

import type { SourcePollResult } from '#/features/superAgent/sources/kind';
import type { JournalEvent } from '#/features/superAgent/store/journal';

import { SOURCE, FakeStore, makePolicy, makeTrigger, startEngine } from './fakes';

class HookedStore extends FakeStore {
  onAppend: ((type: string) => void) | undefined;

  override appendEvent(
    type: string,
    payload: Readonly<Record<string, unknown>> = {},
  ): Promise<JournalEvent> {
    this.onAppend?.(type);
    return super.appendEvent(type, payload);
  }
}

describe('superagent engine source polling', () => {
  it('records a source cursor without polling and restores it after a restart', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });

    expect(await harness.engine.noteSourceCursor(SOURCE, { seen: ['om_1'] })).toBe(true);
    expect(harness.sources.polls).toHaveLength(0);
    expect(harness.engine.snapshot().sources[SOURCE]?.cursor).toEqual({ seen: ['om_1'] });
    expect(harness.engine.snapshot().sources[SOURCE]?.lastPolledAt).toBeUndefined();
    expect(harness.engine.snapshot().seenTriggers).toEqual({});
    expect(await harness.engine.noteSourceCursor(SOURCE, { seen: ['om_1'] })).toBe(false);
    expect(await harness.engine.noteSourceCursor('missing', { seen: ['om_2'] })).toBe(false);

    store.restorePreviousSave();
    await harness.engine.stop();
    const restarted = await startEngine({ store, policy: makePolicy() });

    expect(restarted.engine.snapshot().sources[SOURCE]?.cursor).toEqual({ seen: ['om_1'] });
    expect(restarted.sources.polls).toHaveLength(0);
  });

  it('persists the cursor and turns polled triggers into tickets', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.sources.results.push({
      triggers: [makeTrigger({ externalId: 'event-7' })],
      cursor: { seen: ['event-7'] },
      issues: [],
      polledAt: harness.clock.now(),
    });

    const summary = await harness.engine.pollSource(SOURCE);

    expect(summary.outcome).toBe('polled');
    expect(summary.triggers).toBe(1);
    expect(harness.sources.polls[0]?.source.cursor).toBeUndefined();
    expect(harness.engine.snapshot().sources[SOURCE]?.cursor).toEqual({ seen: ['event-7'] });
    expect(harness.engine.snapshot().sources[SOURCE]?.lastPolledAt).toBe(harness.clock.now());
    expect(harness.engine.snapshot().sources[SOURCE]?.failures).toBe(0);
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);

    const second = await harness.engine.pollSource(SOURCE);

    expect(second.triggers).toBe(0);
    expect(harness.sources.polls[1]?.source.cursor).toEqual({ seen: ['event-7'] });
  });

  it('reports issues as health errors and clears them on a clean poll', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.sources.results.push({
      triggers: [],
      cursor: { at: 1 },
      issues: [{ key: 'inbox:malformed:a.json', detail: 'a.json is not valid JSON' }],
      polledAt: harness.clock.now(),
    });

    await harness.engine.pollSource(SOURCE);
    const unhealthy = harness.engine.healthReport();
    expect(unhealthy.ok).toBe(false);
    expect(unhealthy.entries.some((entry) => entry.detail.includes('not valid JSON'))).toBe(true);

    await harness.engine.pollSource(SOURCE);
    const healthy = harness.engine.healthReport();
    expect(healthy.ok).toBe(true);
    expect(
      healthy.entries.filter((entry) => entry.key.startsWith(`source:${SOURCE}`)),
    ).toHaveLength(1);
  });

  it('marks the source unhealthy after three consecutive failures', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.sources.pollError = new Error('network down');

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const summary = await harness.engine.pollSource(SOURCE);
      expect(summary.error).toBe('network down');
    }

    expect(harness.engine.snapshot().sources[SOURCE]?.failures).toBe(3);
    const entry = harness.engine
      .healthReport()
      .entries.find((item) => item.key === `source:${SOURCE}`);
    expect(entry?.state).toBe('error');
    expect(entry?.detail).toContain('3 consecutive failures');

    harness.sources.pollError = undefined;
    await harness.engine.pollSource(SOURCE);

    expect(harness.engine.snapshot().sources[SOURCE]?.failures).toBe(0);
    expect(
      harness.engine
        .healthReport()
        .entries.find((item) => item.key === `source:${SOURCE}`)?.state,
    ).toBe('ready');
  });

  it('skips polls while paused and for unknown sources', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.engine.pause();

    expect((await harness.engine.pollSource(SOURCE)).outcome).toBe('paused');
    expect((await harness.engine.pollSource('missing')).outcome).toBe('unknown');
    expect(harness.sources.polls).toHaveLength(0);
  });

  it('keeps unprocessed triggers when the engine is paused during a poll', async () => {
    const store = new HookedStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    let acks = 0;
    const result = (): SourcePollResult => ({
      triggers: [
        makeTrigger({ externalId: 'event-1' }),
        makeTrigger({ externalId: 'event-2', body: 'and the lexer too' }),
      ],
      cursor: { seen: ['event-1', 'event-2'] },
      issues: [],
      polledAt: harness.clock.now(),
      ack: () => {
        acks += 1;
        return Promise.resolve();
      },
    });

    let paused = false;
    store.onAppend = (type) => {
      if (type !== 'trigger.remembered' || paused) return;
      paused = true;
      harness.engine.pause();
    };
    harness.sources.results.push(result());

    const first = await harness.engine.pollSource(SOURCE);

    expect(first.outcome).toBe('paused');
    expect(first.triggers).toBe(1);
    expect(harness.engine.snapshot().sources[SOURCE]?.cursor).toBeUndefined();
    expect(acks).toBe(0);
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);

    harness.engine.resume();
    store.onAppend = undefined;
    harness.sources.results.push(result());

    const second = await harness.engine.pollSource(SOURCE);

    expect(second.outcome).toBe('polled');
    expect(second.triggers).toBe(1);
    expect(harness.engine.snapshot().sources[SOURCE]?.cursor).toEqual({
      seen: ['event-1', 'event-2'],
    });
    expect(acks).toBe(1);
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'deliver'),
    ).toHaveLength(1);
  });

  it('ends a ready ticket as merged when the merge was observed while it worked', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'issue#1', state: 'merged' }],
    });

    const summary = await harness.engine.pollSource(SOURCE);
    expect(summary.outcome).toBe('polled');
    expect(harness.engine.ticketView(ticketId)?.ticket.ended).toBeUndefined();

    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });

    const view = harness.engine.ticketView(ticketId);
    expect(view?.stage).toEqual({ stage: 'ended' });
    expect(view?.ticket.ended?.outcome).toBe('merged');
    expect(view?.ticket.ended?.reason).toContain('merged');
  });

  it('ends a ready ticket as closed when the pull request closed while it worked', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'issue#1', state: 'closed', reason: 'superseded' }],
    });

    await harness.engine.pollSource(SOURCE);
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });

    const view = harness.engine.ticketView(ticketId);
    expect(view?.ticket.ended?.outcome).toBe('closed');
    expect(view?.ticket.ended?.reason).toContain('superseded');
  });

  it('closes a ready ticket through the pull request thread it reported', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #7 is open',
      pullRequest: { repo: 'acme/widgets', number: 7 },
    });

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'acme/widgets#7', state: 'merged' }],
    });

    await harness.engine.pollSource(SOURCE);

    const view = harness.engine.ticketView(ticketId);
    expect(view?.stage).toEqual({ stage: 'ended' });
    expect(view?.ticket.ended?.outcome).toBe('merged');
    expect(view?.ticket.ended?.reason).toContain('acme/widgets#7');
  });

  it('completes a ready ticket that named no pull request and ignores a later outcome', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
    });
    expect(harness.engine.snapshot().tickets[ticketId]?.subscriptions).toEqual(['issue#1']);
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('completed');

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'acme/widgets#7', state: 'merged' }],
    });
    await harness.engine.pollSource(SOURCE);

    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('completed');
  });

  it('does not close a ticket whose resumed work is unfinished', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'PR #12 is open' });
    await harness.engine.intake(makeTrigger({ externalId: 'e2', body: 'one more thing' }));
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('pending');

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'issue#1', state: 'closed' }],
    });
    await harness.engine.pollSource(SOURCE);

    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();

    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'issue#1', state: 'closed' }],
    });
    await harness.engine.pollSource(SOURCE);

    expect(harness.engine.snapshot().tickets[ticketId]?.ended).toBeUndefined();
  });

  it('acknowledges the poll only after the cursor is committed', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    let ackCalls = 0;
    let cursorAtAck: unknown;
    harness.sources.results.push({
      triggers: [makeTrigger({ externalId: 'event-7' })],
      cursor: { seen: ['event-7'] },
      issues: [],
      polledAt: harness.clock.now(),
      ack: () => {
        ackCalls += 1;
        cursorAtAck = harness.engine.snapshot().sources[SOURCE]?.cursor;
        return Promise.resolve();
      },
    });

    await harness.engine.pollSource(SOURCE);

    expect(ackCalls).toBe(1);
    expect(cursorAtAck).toEqual({ seen: ['event-7'] });
  });

  it('records health when the acknowledgement fails without duplicating the trigger', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    harness.sources.results.push({
      triggers: [makeTrigger({ externalId: 'event-7' })],
      cursor: { seen: ['event-7'] },
      issues: [],
      polledAt: harness.clock.now(),
      ack: () => Promise.reject(new Error('disk is full')),
    });

    const summary = await harness.engine.pollSource(SOURCE);

    expect(summary.triggers).toBe(1);
    const entry = harness.engine
      .healthReport()
      .entries.find((item) => item.key === `source:${SOURCE}:ack`);
    expect(entry?.state).toBe('error');
    expect(entry?.detail).toContain('disk is full');

    harness.sources.results.push({
      triggers: [],
      cursor: { seen: ['event-7'] },
      issues: [],
      polledAt: harness.clock.now(),
    });
    const second = await harness.engine.pollSource(SOURCE);

    expect(second.triggers).toBe(0);
    expect(Object.keys(harness.engine.snapshot().tickets)).toHaveLength(1);
    expect(
      harness.engine
        .healthReport()
        .entries.some((item) => item.key === `source:${SOURCE}:ack`),
    ).toBe(false);
  });
});
