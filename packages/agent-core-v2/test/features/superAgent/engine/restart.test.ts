import { describe, expect, it } from 'bun:test';

import { createInitialState, type SuperAgentState } from '#/features/superAgent/store/state';

import { FakeSessions, FakeStore, makePolicy, makeTrigger, startEngine } from './fakes';

describe('superagent engine restart', () => {
  it('replays journal events that state.json lost and requeues pending effects', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    const lastSeq = harness.engine.snapshot().lastEventSeq;

    store.restorePreviousSave();
    await harness.engine.stop();

    const sessions = new FakeSessions();
    const restarted = await startEngine({ store, sessions, policy: makePolicy() });

    expect(Object.keys(restarted.engine.snapshot().tickets)).toEqual([ticketId]);
    expect(restarted.engine.snapshot().lastEventSeq).toBe(lastSeq);
    expect(
      Object.values(restarted.engine.snapshot().effects).filter(
        (effect) => effect.kind === 'launch',
      ),
    ).toHaveLength(1);

    await restarted.engine.drainEffects(restarted.clock.now());
    expect(sessions.submits).toHaveLength(1);
    expect(sessions.submits[0]?.origin.kind).toBe('launch');
  });

  it('turns a running assignment into a recovered resume after a restart', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    const intake = await harness.engine.intake(makeTrigger());
    const ticketId = intake.ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');

    store.restorePreviousSave();
    await harness.engine.stop();

    const sessions = new FakeSessions();
    const restarted = await startEngine({ store, sessions, policy: makePolicy() });

    const recovered = restarted.engine.snapshot().tickets[ticketId];
    expect(recovered?.assignment?.state).toBe('pending');
    const launch = Object.values(restarted.engine.snapshot().effects).find(
      (effect) => effect.kind === 'launch',
    );
    expect(launch?.payload['recovered']).toBe(true);

    await restarted.engine.drainEffects(restarted.clock.now());
    expect(sessions.submits).toHaveLength(1);
    expect(sessions.submits[0]?.text).toContain('restarted');
  });

  it('does not duplicate the recovery launch on a second restart', async () => {
    const store = new FakeStore();
    const harness = await startEngine({ store, policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.stop();

    const first = await startEngine({ store, sessions: new FakeSessions(), policy: makePolicy() });
    expect(first.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('pending');
    await first.engine.stop();

    const second = await startEngine({ store, sessions: new FakeSessions(), policy: makePolicy() });
    expect(
      Object.values(second.engine.snapshot().effects).filter(
        (effect) => effect.kind === 'launch' && effect.payload['ticketId'] === ticketId,
      ),
    ).toHaveLength(1);
  });

  it('never reuses a generated id across a restart', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy(), useDefaultIds: true });
    const firstIntake = await first.engine.intake(
      makeTrigger({ externalId: 'a1', threadKey: 'issue#1' }),
    );
    const firstId = firstIntake.ticketId as string;
    await first.engine.drainEffects(first.clock.now());
    await first.engine.stop();

    const second = await startEngine({ store, policy: makePolicy(), useDefaultIds: true });
    const secondIntake = await second.engine.intake(
      makeTrigger({ externalId: 'b1', threadKey: 'issue#2', body: 'fix the lexer' }),
    );
    const secondId = secondIntake.ticketId as string;

    expect(secondIntake.outcome).toBe('accepted');
    expect(secondId).not.toBe(firstId);
    expect(Object.keys(second.engine.snapshot().tickets).toSorted()).toEqual(
      [firstId, secondId].toSorted(),
    );
    expect(second.engine.snapshot().tickets[firstId]?.title).toBe('please fix the parser');
    expect(second.engine.snapshot().tickets[secondId]?.title).toBe('fix the lexer');

    const effectIds = Object.values(second.engine.snapshot().effects).map((effect) => effect.id);
    expect(new Set(effectIds).size).toBe(effectIds.length);
  });

  it('drops pending effects whose ticket no longer exists', async () => {
    const orphaned: SuperAgentState = {
      ...createInitialState(),
      effects: {
        orphan: {
          id: 'orphan',
          kind: 'launch',
          key: 'ticket:ghost',
          payload: { ticketId: 'ghost', assignmentId: 'assignment_1' },
          attempts: 0,
          dueAt: 0,
        },
      },
    };
    const store = new FakeStore(orphaned);

    const harness = await startEngine({ store, policy: makePolicy() });

    expect(harness.engine.snapshot().effects).toEqual({});
    expect(harness.engine.snapshot().tickets).toEqual({});
  });

  it('never reuses the id of a consumed effect after a restart', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy(), useDefaultIds: true });
    const ticketId = (await first.engine.intake(makeTrigger())).ticketId as string;
    await first.engine.drainEffects(first.clock.now());
    await first.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });
    const consumed = Object.values(first.engine.snapshot().effects).find(
      (effect) => effect.kind === 'reply',
    );
    if (consumed === undefined) throw new Error('missing reply effect');
    const consumedId = consumed.id;
    const consumedKey = consumed.payload['idempotencyKey'];
    if (typeof consumedKey !== 'string') throw new Error('missing idempotency key');

    expect(store.current().effects[consumedId]).toBeDefined();
    await first.engine.drainEffects(first.clock.now());
    expect(store.current().effects[consumedId]).toBeUndefined();
    await first.engine.stop();

    const second = await startEngine({
      store,
      sessions: new FakeSessions(),
      policy: makePolicy(),
      useDefaultIds: true,
    });
    expect(await second.engine.replyTicket(ticketId, 'first reply after restart')).toBe(true);
    await second.engine.drainEffects(second.clock.now());
    expect(await second.engine.replyTicket(ticketId, 'second reply after restart')).toBe(true);
    const next = Object.values(second.engine.snapshot().effects).find(
      (effect) => effect.kind === 'reply',
    );
    if (next === undefined) throw new Error('missing reply effect after restart');
    const nextKey = next.payload['idempotencyKey'];
    if (typeof nextKey !== 'string') throw new Error('missing idempotency key');

    expect(next.id).not.toBe(consumedId);
    expect(nextKey).not.toBe(consumedKey);

    await second.engine.drainEffects(second.clock.now());
    const sentKeys = second.sources.sends.map((send) => send.message.idempotencyKey);
    expect(sentKeys).not.toContain(consumedKey);
    expect(sentKeys.at(-1)).toBe(nextKey);
  });

  it('refuses a recovered assignment once the restarted policy no longer allows its sender', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy({ allowed: ['alice'] }) });
    const ticketId = (await first.engine.intake(makeTrigger())).ticketId as string;
    await first.engine.drainEffects(first.clock.now());
    expect(first.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
    await first.engine.stop();

    const sessions = new FakeSessions();
    const restarted = await startEngine({
      store,
      sessions,
      policy: makePolicy({ allowed: ['bob'] }),
    });

    const recovered = restarted.engine.snapshot().tickets[ticketId];
    expect(recovered?.assignment?.state).toBe('ended');
    expect(
      Object.values(restarted.engine.snapshot().effects).filter((effect) => effect.kind === 'launch'),
    ).toHaveLength(0);
    expect(restarted.engine.ticketView(ticketId)?.stage).not.toEqual({
      stage: 'working',
      action: 'queued',
    });

    const drained = await restarted.engine.drainEffects(restarted.clock.now());
    expect(drained.submitted).toBe(0);
    expect(sessions.submits).toHaveLength(0);
    expect(restarted.engine.snapshot().policy.version).not.toBe(first.engine.policy().version);
    const health = restarted.engine.healthReport();
    expect(health.ok).toBe(false);
    expect(
      health.entries.some(
        (entry) => entry.key.startsWith('effect:launch:') && entry.detail.includes('no longer revalidates'),
      ),
    ).toBe(true);
  });

  it('drops a launch queued before a restart once the restarted policy refuses it', async () => {
    const store = new FakeStore();
    const first = await startEngine({ store, policy: makePolicy({ allowed: ['alice'] }) });
    const ticketId = (await first.engine.intake(makeTrigger())).ticketId as string;
    expect(first.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('pending');
    await first.engine.stop();

    const sessions = new FakeSessions();
    const restarted = await startEngine({
      store,
      sessions,
      policy: makePolicy({ allowed: ['bob'] }),
    });
    await restarted.engine.drainEffects(restarted.clock.now());

    expect(sessions.submits).toHaveLength(0);
    const ticket = restarted.engine.snapshot().tickets[ticketId];
    expect(ticket?.assignment?.state).toBe('ended');
    expect(
      Object.values(restarted.engine.snapshot().effects).filter((effect) => effect.kind === 'launch'),
    ).toHaveLength(0);
    expect(restarted.engine.ticketView(ticketId)?.stage.stage).not.toBe('working');
  });
});
