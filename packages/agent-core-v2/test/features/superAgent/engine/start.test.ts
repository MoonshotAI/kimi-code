import { describe, expect, it } from 'bun:test';

import type { Policy, Ticket } from '#/features/superAgent/core/model';
import { SuperAgentEngineError } from '#/features/superAgent/engine/engine';
import { createInitialState } from '#/features/superAgent/store/state';

import { FakeStore, SOURCE, makePolicy, makeTrigger, startEngine } from './fakes';

function runningTicket(policy: Policy): Ticket {
  return {
    id: 'ticket_1',
    title: 'please fix the parser',
    scope: 'issue#1',
    mandate: {
      id: 'mandate_1',
      policyVersion: policy.version,
      scope: 'issue#1',
      strength: 'explicit',
      rules: [],
      actor: { source: SOURCE, id: 'alice', name: 'alice' },
      source: SOURCE,
      basis: { via: 'addressed', addressed: 'direct' },
    },
    createdAt: 1_000,
    updatedAt: 1_000,
    subscriptions: ['issue#1'],
    assignment: {
      id: 'assignment_1',
      workerSessionId: 'worker-ticket_1',
      state: 'running',
      startedAt: 1_000,
    },
    lastHumanInputAt: 1_000,
  };
}

describe('superagent engine start', () => {
  it('stays unstarted when the first commit fails and re-runs recovery once on retry', async () => {
    const policy = makePolicy();
    const ticket = runningTicket(policy);
    const store = new FakeStore({
      ...createInitialState(policy),
      tickets: { [ticket.id]: ticket },
    });
    store.failSaves = 1;
    const harness = await startEngine({ store, policy, autoStart: false });

    let startError: unknown;
    try {
      await harness.engine.start();
    } catch (error) {
      startError = error;
    }
    expect(startError).toBeInstanceOf(Error);
    expect((startError as Error).message).toContain('state write failed');

    const rejected = await harness.engine.intake(makeTrigger()).catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(SuperAgentEngineError);
    expect((rejected as SuperAgentEngineError).code).toBe('superagent.not_started');

    await harness.engine.start();

    expect(harness.engine.snapshot().tickets[ticket.id]?.assignment?.state).toBe('pending');
    const launches = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'launch',
    );
    expect(launches).toHaveLength(1);
    expect(launches[0]?.payload['recovered']).toBe(true);
    expect(store.journal.filter((event) => event.type === 'ticket.updated')).toHaveLength(1);

    await harness.engine.start();
    expect(
      Object.values(harness.engine.snapshot().effects).filter((effect) => effect.kind === 'launch'),
    ).toHaveLength(1);
    expect(store.journal.filter((event) => event.type === 'ticket.updated')).toHaveLength(1);
  });
});
