import { describe, expect, it } from 'bun:test';

import type {
  Assignment,
  AssignmentState,
  Attention,
  Mandate,
  Report,
  ReportState,
  Ticket,
} from '#/features/superAgent/core/model';
import { canRetry, ticketStage, type TicketStage } from '#/features/superAgent/core/stage';

function makeMandate(): Mandate {
  return {
    id: 'mandate-1',
    policyVersion: 'v1',
    scope: 'issue',
    strength: 'explicit',
    rules: ['fix-parser'],
    actor: { source: 'github', id: 'alice' },
    source: 'github',
    basis: { via: 'addressed', addressed: 'mention' },
  };
}

function makeTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'ticket-1',
    title: 'Fix the parser',
    scope: 'issue',
    mandate: makeMandate(),
    createdAt: 0,
    updatedAt: 0,
    subscriptions: ['issue#1'],
    ...overrides,
  };
}

function makeAssignment(state: AssignmentState): Assignment {
  return { id: 'assignment-1', workerSessionId: 'session-1', state, startedAt: 1 };
}

function makeReport(state: ReportState, at: number): Report {
  return { state, summary: `${state} report`, at };
}

function makeAttention(status: Attention['status']): Attention {
  return { id: 'attention-1', question: 'which branch?', since: 3, status };
}

interface StageCase {
  readonly name: string;
  readonly ticket: Ticket;
  readonly expected: TicketStage;
}

const stageCases: readonly StageCase[] = [
  {
    name: 'reports an ended ticket first',
    ticket: makeTicket({
      ended: { at: 9, outcome: 'completed', reason: 'PR merged' },
      deliveryError: 'session gone',
      attention: makeAttention('pending'),
    }),
    expected: { stage: 'ended' },
  },
  {
    name: 'reports a delivery failure',
    ticket: makeTicket({ deliveryError: 'session gone' }),
    expected: { stage: 'person', action: 'delivery' },
  },
  {
    name: 'reports a pending attention',
    ticket: makeTicket({ attention: makeAttention('pending') }),
    expected: { stage: 'person', action: 'answer' },
  },
  {
    name: 'falls through an answered attention',
    ticket: makeTicket({
      attention: makeAttention('answered'),
      latestReport: makeReport('ready', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'person', action: 'review' },
  },
  {
    name: 'reports a ready report for review',
    ticket: makeTicket({
      latestReport: makeReport('ready', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'person', action: 'review' },
  },
  {
    name: 'reports a blocked report',
    ticket: makeTicket({
      latestReport: makeReport('blocked', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'person', action: 'blocked' },
  },
  {
    name: 'keeps a blocked report waiting when the human message predates it',
    ticket: makeTicket({
      latestReport: makeReport('blocked', 5),
      lastHumanInputAt: 5,
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'person', action: 'blocked' },
  },
  {
    name: 'leaves blocked after a newer human message',
    ticket: makeTicket({
      latestReport: makeReport('blocked', 5),
      lastHumanInputAt: 6,
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'working' },
  },
  {
    name: 'goes idle when a human message follows a blocked report on an ended assignment',
    ticket: makeTicket({
      latestReport: makeReport('blocked', 5),
      lastHumanInputAt: 6,
      assignment: makeAssignment('ended'),
    }),
    expected: { stage: 'idle' },
  },
  {
    name: 'reports a failed report',
    ticket: makeTicket({
      latestReport: makeReport('failed', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'person', action: 'failed' },
  },
  {
    name: 'leaves failed after a newer human message',
    ticket: makeTicket({
      latestReport: makeReport('failed', 5),
      lastHumanInputAt: 6,
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'working' },
  },
  {
    name: 'queues a ticket without an assignment',
    ticket: makeTicket(),
    expected: { stage: 'working', action: 'queued' },
  },
  {
    name: 'queues a ticket with a pending assignment',
    ticket: makeTicket({ assignment: makeAssignment('pending') }),
    expected: { stage: 'working', action: 'queued' },
  },
  {
    name: 'goes idle while the latest report is waiting',
    ticket: makeTicket({
      latestReport: makeReport('waiting', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'idle' },
  },
  {
    name: 'goes idle after the assignment ended',
    ticket: makeTicket({ assignment: makeAssignment('ended') }),
    expected: { stage: 'idle' },
  },
  {
    name: 'works while an assignment runs',
    ticket: makeTicket({ assignment: makeAssignment('running') }),
    expected: { stage: 'working' },
  },
  {
    name: 'works while a progress report arrives',
    ticket: makeTicket({
      latestReport: makeReport('progress', 5),
      assignment: makeAssignment('running'),
    }),
    expected: { stage: 'working' },
  },
];

describe('ticketStage', () => {
  for (const testCase of stageCases) {
    it(testCase.name, () => {
      expect(ticketStage(testCase.ticket)).toEqual(testCase.expected);
    });
  }
});

interface RetryCase {
  readonly name: string;
  readonly ticket: Ticket;
  readonly expected: boolean;
}

const retryCases: readonly RetryCase[] = [
  {
    name: 'does not retry an ended ticket',
    ticket: makeTicket({
      ended: { at: 9, outcome: 'stopped', reason: 'human stop' },
      latestReport: makeReport('blocked', 5),
    }),
    expected: false,
  },
  {
    name: 'retries a delivery failure',
    ticket: makeTicket({ deliveryError: 'session gone' }),
    expected: true,
  },
  {
    name: 'retries a blocked report waiting for the human',
    ticket: makeTicket({ latestReport: makeReport('blocked', 5) }),
    expected: true,
  },
  {
    name: 'retries a failed report waiting for the human',
    ticket: makeTicket({ latestReport: makeReport('failed', 5) }),
    expected: true,
  },
  {
    name: 'does not retry a blocked report after a newer human message',
    ticket: makeTicket({ latestReport: makeReport('blocked', 5), lastHumanInputAt: 6 }),
    expected: false,
  },
  {
    name: 'does not retry a ready report',
    ticket: makeTicket({ latestReport: makeReport('ready', 5) }),
    expected: false,
  },
  {
    name: 'does not retry a working ticket',
    ticket: makeTicket({
      latestReport: makeReport('progress', 5),
      assignment: makeAssignment('running'),
    }),
    expected: false,
  },
];

describe('canRetry', () => {
  for (const testCase of retryCases) {
    it(testCase.name, () => {
      expect(canRetry(testCase.ticket)).toBe(testCase.expected);
    });
  }
});
