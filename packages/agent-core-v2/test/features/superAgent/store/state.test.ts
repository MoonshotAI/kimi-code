import { describe, expect, it } from 'bun:test';

import type { Attention, Evaluation, Ticket } from '#/features/superAgent/core/model';
import {
  SUPERAGENT_SCHEMA_VERSION,
  SuperAgentStateError,
  createInitialState,
  parseState,
  rememberSeenTriggers,
} from '#/features/superAgent/store/state';

function validTicket(): Ticket {
  return {
    id: 'ticket_1',
    title: 'please fix the parser',
    scope: 'issue#1',
    mandate: {
      id: 'mandate_1',
      policyVersion: 'policy-1',
      scope: 'issue#1',
      strength: 'explicit',
      rules: [],
      actor: { source: 'inbox', id: 'alice', name: 'alice' },
      source: 'inbox',
      basis: { via: 'addressed', addressed: 'direct' },
    },
    createdAt: 10,
    updatedAt: 20,
    subscriptions: ['issue#1'],
    assignment: {
      id: 'assignment_1',
      workerSessionId: 'worker-ticket_1',
      state: 'running',
      startedAt: 20,
    },
    latestReport: { state: 'progress', summary: 'half done', at: 20 },
    attention: validAttention(),
    ended: { at: 40, outcome: 'completed', reason: 'done' },
  };
}

function validAttention(): Attention {
  return {
    id: 'attention_1',
    question: 'ship it?',
    since: 20,
    status: 'pending',
    expiresAt: 30,
  };
}

function validEvaluation(): Evaluation {
  return {
    id: 'evaluation_1',
    threadKey: 'issue#1',
    triggerIds: ['inbox:event-1'],
    state: 'decided',
    decision: { kind: 'accept', title: 'fix the parser', scope: 'issue#1', reason: 'asked', rules: [] },
  };
}

function corruptOf(build: () => unknown): SuperAgentStateError {
  try {
    build();
  } catch (error) {
    if (error instanceof SuperAgentStateError) return error;
    throw error;
  }
  throw new Error('expected parseState to throw, but it returned');
}

describe('SuperAgentState deep validation', () => {
  it('round-trips well-formed records', () => {
    const state = {
      ...createInitialState(),
      tickets: { ticket_1: validTicket() },
      evaluations: { evaluation_1: validEvaluation() },
      attentions: { attention_1: validAttention() },
      effects: {
        effect_1: {
          id: 'effect_1',
          kind: 'launch' as const,
          key: 'ticket:ticket_1',
          payload: { ticketId: 'ticket_1' },
          attempts: 0,
          dueAt: 10,
        },
      },
      health: {
        router: { key: 'router', state: 'ready' as const, detail: 'ok', at: 10 },
      },
    };

    const parsed = parseState(JSON.parse(JSON.stringify(state)));

    expect(parsed).toEqual({ ...state, schemaVersion: SUPERAGENT_SCHEMA_VERSION });
  });

  it('round-trips the durable seen trigger index and bounds it', () => {
    const state = {
      ...createInitialState(),
      seenTriggers: { 'inbox\u0000event-1': { at: 10 } },
    };

    const parsed = parseState(JSON.parse(JSON.stringify(state)));

    expect(parsed.seenTriggers).toEqual({ 'inbox\u0000event-1': { at: 10 } });
    const bounded = rememberSeenTriggers({ a: { at: 1 }, b: { at: 2 } }, [{ key: 'c', at: 3 }], 2);
    expect(bounded).toEqual({ b: { at: 2 }, c: { at: 3 } });
  });

  it('rejects a malformed seen trigger entry', () => {
    const state = {
      ...createInitialState(),
      seenTriggers: { 'inbox\u0000event-1': { at: 'soon' } },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.message).toContain('seenTriggers.inbox\u0000event-1.at');
  });

  it('round-trips a persisted pull request outcome', () => {
    const state = {
      ...createInitialState(),
      pullRequestOutcomes: {
        ticket_1: {
          state: 'merged' as const,
          at: 30,
          reason: 'merged by a maintainer',
          pullRequest: { repo: 'acme/widgets', number: 7 },
        },
      },
    };

    const parsed = parseState(JSON.parse(JSON.stringify(state)));

    expect(parsed.pullRequestOutcomes).toEqual(state.pullRequestOutcomes);
  });

  it('rejects a malformed pull request outcome', () => {
    const state = {
      ...createInitialState(),
      pullRequestOutcomes: {
        ticket_1: { state: 'open', at: 30 },
      },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.message).toContain('pullRequestOutcomes.ticket_1.state');
  });

  it('round-trips a working state entry', () => {
    const entry = {
      id: 'state_1',
      kind: 'constraint' as const,
      scope: { kind: 'thread' as const, threadKey: 'issue#1' },
      text: 'Keep the CLI stable.',
      status: 'active' as const,
      createdAt: 10,
      updatedAt: 20,
      expiresAt: 30,
    };
    const state = {
      ...createInitialState(),
      workingState: { state_1: entry },
    };

    const parsed = parseState(JSON.parse(JSON.stringify(state)));

    expect(parsed.workingState).toEqual(state.workingState);
  });

  it('round-trips a space, its ticket binding and a space-scoped working state', () => {
    const space = {
      id: 'space_1',
      name: 'Research',
      goal: 'map the parser',
      projects: ['packages/parser'],
      context: 'use the RFCs in docs/',
      createdAt: 10,
      updatedAt: 20,
    };
    const state = {
      ...createInitialState(),
      spaces: { space_1: space },
      tickets: { ticket_1: { ...validTicket(), spaceId: 'space_1' } },
      workingState: {
        state_1: {
          id: 'state_1',
          kind: 'constraint' as const,
          scope: { kind: 'space' as const, spaceId: 'space_1' },
          text: 'Use tabs.',
          status: 'active' as const,
          createdAt: 10,
          updatedAt: 20,
        },
      },
    };

    const parsed = parseState(JSON.parse(JSON.stringify(state)));

    expect(parsed.spaces).toEqual(state.spaces);
    expect(parsed.tickets['ticket_1']?.spaceId).toBe('space_1');
    expect(parsed.workingState).toEqual(state.workingState);
  });

  it('defaults a state file without spaces to none', () => {
    const parsed = parseState({ schemaVersion: 2 });

    expect(parsed.spaces).toEqual({});
  });

  it('defaults a state file without a working state to an empty ledger', () => {
    const state = createInitialState();
    const raw = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
    delete raw['workingState'];

    const parsed = parseState(raw);

    expect(parsed.workingState).toEqual({});
  });

  it('rejects a malformed working state scope', () => {
    const state = {
      ...createInitialState(),
      workingState: {
        state_1: {
          id: 'state_1',
          kind: 'constraint',
          scope: { kind: 'thread' },
          text: 'Keep the CLI stable.',
          status: 'active',
          createdAt: 10,
          updatedAt: 20,
        },
      },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.message).toContain('workingState.state_1.scope.threadKey');
  });

  it('rejects a ticket whose subscriptions are not an array', () => {
    const state = {
      ...createInitialState(),
      tickets: { ticket_1: { ...validTicket(), subscriptions: 'issue#1' } },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('tickets.ticket_1.subscriptions must be an array');
  });

  it('rejects a ticket whose mandate is incomplete', () => {
    const state = {
      ...createInitialState(),
      tickets: { ticket_1: { ...validTicket(), mandate: { id: 'mandate_1' } } },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('tickets.ticket_1.mandate.policyVersion');
  });

  it('rejects a ticket whose assignment state is unknown', () => {
    const ticket = validTicket();
    const state = {
      ...createInitialState(),
      tickets: {
        ticket_1: {
          ...ticket,
          assignment: { ...ticket.assignment, id: 'assignment_1', state: 'paused' },
        },
      },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('tickets.ticket_1.assignment.state must be one of');
  });

  it('rejects a malformed attention on a ticket', () => {
    const state = {
      ...createInitialState(),
      tickets: {
        ticket_1: { ...validTicket(), attention: { ...validAttention(), status: 'open' } },
      },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('tickets.ticket_1.attention.status must be one of');
  });

  it('rejects a malformed attention record', () => {
    const state = {
      ...createInitialState(),
      attentions: { attention_1: { id: 'attention_1', question: 7, since: 1, status: 'pending' } },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('attentions.attention_1.question must be a string');
  });

  it('rejects a record that is not keyed by its id', () => {
    const state = {
      ...createInitialState(),
      tickets: { other: validTicket() },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('tickets.other must be keyed by its id ticket_1');
  });

  it('rejects an effect with an unknown kind or a negative attempt count', () => {
    const base = {
      id: 'effect_1',
      kind: 'launch',
      key: 'ticket:ticket_1',
      payload: { ticketId: 'ticket_1' },
      attempts: 0,
      dueAt: 10,
    };
    const unknownKind = corruptOf(() =>
      parseState({
        ...createInitialState(),
        effects: { effect_1: { ...base, kind: 'spawn' } },
      }),
    );
    expect(unknownKind.message).toContain('effects.effect_1.kind must be one of');

    const negativeAttempts = corruptOf(() =>
      parseState({
        ...createInitialState(),
        effects: { effect_1: { ...base, attempts: -1 } },
      }),
    );
    expect(negativeAttempts.message).toContain('effects.effect_1.attempts');
  });

  it('rejects a policy source whose allowlist is malformed', () => {
    const state = {
      ...createInitialState(),
      policy: {
        version: 'policy-1',
        acceptMode: 'observe',
        rules: [],
        sources: { inbox: { allowed: 'alice', bots: [], admission: {} } },
      },
    };

    const error = corruptOf(() => parseState(state));

    expect(error.code).toBe('corrupt');
    expect(error.message).toContain('policy.sources.inbox.allowed must be an array');
  });

  it('marks a newer schema as incompatible instead of corrupt', () => {
    const error = corruptOf(() =>
      parseState({ ...createInitialState(), schemaVersion: SUPERAGENT_SCHEMA_VERSION + 1 }),
    );

    expect(error.code).toBe('incompatible');
  });
});
