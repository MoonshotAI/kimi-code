import { describe, expect, it } from 'bun:test';

import type { Attention, Evaluation, Ticket } from '#/features/superAgent/core/model';
import { createInitialState } from '#/features/superAgent/store/state';

import { FakeStore, SOURCE, makePolicy, startEngine } from './fakes';

function endedTicket(id: string, at: number): Ticket {
  return {
    id,
    title: id,
    scope: 'issue#1',
    mandate: {
      id: `mandate_${id}`,
      policyVersion: 'policy-1',
      scope: 'issue#1',
      strength: 'explicit',
      rules: [],
      actor: { source: SOURCE, id: 'alice' },
      source: SOURCE,
      basis: { via: 'addressed', addressed: 'direct' },
    },
    createdAt: at,
    updatedAt: at,
    subscriptions: ['issue#1'],
    ended: { at, outcome: 'completed', reason: 'done' },
  };
}

function decidedEvaluation(id: string): Evaluation {
  return {
    id,
    threadKey: 'issue#1',
    triggerIds: [id],
    state: 'decided',
    decision: { kind: 'ignore', reason: 'observed' },
  };
}

function answeredAttention(id: string, since: number): Attention {
  return { id, question: 'ship it?', since, status: 'answered', answer: 'yes' };
}

describe('superagent engine retention', () => {
  it('prunes settled records and old health entries at start', async () => {
    const state = {
      ...createInitialState(),
      tickets: {
        ticket_old: endedTicket('ticket_old', 100),
        ticket_new: endedTicket('ticket_new', 200),
      },
      evaluations: {
        evaluation_old: decidedEvaluation('evaluation_old'),
        evaluation_new: decidedEvaluation('evaluation_new'),
      },
      attentions: {
        attention_old: answeredAttention('attention_old', 10),
        attention_new: answeredAttention('attention_new', 20),
      },
      health: {
        old: { key: 'old', state: 'ready' as const, detail: 'ok', at: 10 },
        recent: { key: 'recent', state: 'ready' as const, detail: 'ok', at: 900 },
      },
    };
    const harness = await startEngine({
      store: new FakeStore(state),
      policy: makePolicy(),
      maxEndedTickets: 1,
      maxDecidedEvaluations: 1,
      maxAttentions: 1,
      maxHealthEntries: 1,
      healthRetentionMs: 60_000,
    });

    const snapshot = harness.engine.snapshot();
    expect(Object.keys(snapshot.tickets)).toEqual(['ticket_new']);
    expect(Object.keys(snapshot.evaluations)).toEqual(['evaluation_new']);
    expect(Object.keys(snapshot.attentions)).toEqual(['attention_new']);
    expect(Object.keys(snapshot.health)).toEqual(['recent']);
  });

  it('prunes health entries older than the retention window during the health sweep', async () => {
    const state = {
      ...createInitialState(),
      health: { old: { key: 'old', state: 'ready' as const, detail: 'ok', at: 1_000 } },
    };
    const harness = await startEngine({
      store: new FakeStore(state),
      policy: makePolicy(),
      healthRetentionMs: 60_000,
    });

    expect(Object.keys(harness.engine.snapshot().health)).toEqual(['old']);

    harness.clock.advance(60_001);
    await harness.engine.checkHealth(harness.clock.now());

    expect(harness.engine.snapshot().health).toEqual({});
  });
});
