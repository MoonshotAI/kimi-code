import { describe, expect, it } from 'bun:test';

import type { Ticket } from '#/features/superAgent/core/model';
import { ticketStage } from '#/features/superAgent/core/stage';
import type { SuperAgentTicketView } from '#/features/superAgent/engine/ports';
import { superAgentSessionIsRetained } from '#/features/superAgent/execution/superAgentService';

function viewOf(overrides: Partial<Ticket> = {}): SuperAgentTicketView {
  const ticket: Ticket = {
    id: 'ticket_1',
    title: 'Fix the parser',
    scope: 'issue#1',
    mandate: {
      id: 'mandate_1',
      policyVersion: 'policy-1',
      scope: 'issue#1',
      strength: 'explicit',
      rules: [],
      actor: { source: 'inbox', id: 'alice' },
      source: 'inbox',
      basis: { via: 'addressed' },
    },
    createdAt: 0,
    updatedAt: 0,
    subscriptions: ['issue#1'],
    assignment: {
      id: 'assignment_1',
      workerSessionId: 'superagent-worker-ticket_1',
      state: 'running',
    },
    ...overrides,
  };
  return { ticket, stage: ticketStage(ticket) };
}

describe('superAgentSessionIsRetained', () => {
  it('retains the worker session of a running ticket', () => {
    expect(superAgentSessionIsRetained([viewOf()], 'superagent-worker-ticket_1')).toBe(true);
  });

  it('does not retain a session no live ticket is bound to', () => {
    expect(superAgentSessionIsRetained([viewOf()], 'superagent-worker-ticket_2')).toBe(false);
  });

  it('does not retain the session of an ended ticket', () => {
    const view = viewOf({ ended: { at: 1, outcome: 'completed', reason: 'done' } });

    expect(superAgentSessionIsRetained([view], 'superagent-worker-ticket_1')).toBe(false);
  });

  it('does not retain the session of a ticket whose assignment ended', () => {
    const view = viewOf({
      assignment: {
        id: 'assignment_1',
        workerSessionId: 'superagent-worker-ticket_1',
        state: 'ended',
      },
    });

    expect(superAgentSessionIsRetained([view], 'superagent-worker-ticket_1')).toBe(false);
  });

  it('never retains an empty session id', () => {
    expect(superAgentSessionIsRetained([viewOf()], '')).toBe(false);
  });
});
