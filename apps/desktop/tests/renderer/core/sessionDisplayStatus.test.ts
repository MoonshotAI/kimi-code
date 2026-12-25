import { describe, expect, it } from 'vitest';
import {
  notificationKindForStatus,
  openTabAttention,
  sessionDisplayStatus,
  sessionPendingCounts,
  sessionStatusEntry,
  summarizeSessionStatuses,
  turnEndAttention,
  type SessionDisplayStatus,
  type SessionDisplayStatusInput,
  type SessionPendingCounts,
  type SessionStatusEntry,
} from '../../../src/renderer/core/lib/sessionDisplayStatus';

function input(over: Partial<SessionDisplayStatusInput> = {}): SessionDisplayStatusInput {
  return {
    busy: false,
    unread: false,
    questionCount: 0,
    approvalCount: 0,
    ...over,
  };
}

function entry(
  over: Partial<Omit<SessionDisplayStatusInput, 'approvalCount' | 'questionCount'>> = {},
  pending?: SessionPendingCounts,
): SessionStatusEntry {
  return sessionStatusEntry({ busy: false, unread: false, ...over }, pending);
}

function summarizeInputs(rows: SessionDisplayStatusInput[]) {
  return summarizeSessionStatuses(
    rows.map((row) =>
      sessionStatusEntry(row, { approvals: row.approvalCount, questions: row.questionCount }),
    ),
  );
}

describe('sessionDisplayStatus — attention pills', () => {
  it('awaiting-question from the count or the list-level fallback', () => {
    expect(sessionDisplayStatus(input({ questionCount: 1 }))).toBe('awaiting-question');
    expect(sessionDisplayStatus(input({ pendingInteraction: 'question' }))).toBe(
      'awaiting-question',
    );
    expect(sessionDisplayStatus(input())).toBe('idle');
  });

  it('awaiting-approval from the count or the list-level fallback', () => {
    expect(sessionDisplayStatus(input({ approvalCount: 2 }))).toBe('awaiting-approval');
    expect(sessionDisplayStatus(input({ pendingInteraction: 'approval' }))).toBe(
      'awaiting-approval',
    );
    expect(sessionDisplayStatus(input({ pendingInteraction: 'none' }))).toBe('idle');
  });

  it('approval wins over question when both pend (server collapse parity)', () => {
    expect(
      sessionDisplayStatus(input({ approvalCount: 1, questionCount: 1 })),
    ).toBe('awaiting-approval');
  });

  it('detailed counts outrank the list-level fallback (a resolved pill must not stick)', () => {
    expect(
      sessionDisplayStatus(input({ pendingInteraction: 'approval', questionCount: 1 })),
    ).toBe('awaiting-question');
    expect(
      sessionDisplayStatus(input({ approvalCount: 1, pendingInteraction: 'question' })),
    ).toBe('awaiting-approval');
  });

  it('falls back to the aggregate only when both pending lists are empty', () => {
    expect(sessionDisplayStatus(input({ pendingInteraction: 'approval' }))).toBe(
      'awaiting-approval',
    );
    expect(sessionDisplayStatus(input({ pendingInteraction: 'question' }))).toBe(
      'awaiting-question',
    );
  });
});

describe('sessionDisplayStatus — running', () => {
  it('is running when busy with no pending interaction', () => {
    expect(sessionDisplayStatus(input({ busy: true }))).toBe('running');
    expect(sessionDisplayStatus(input({ busy: true, unread: true }))).toBe('running');
  });

  it('pending pills own the row — busy yields', () => {
    expect(sessionDisplayStatus(input({ busy: true, pendingInteraction: 'approval' }))).toBe(
      'awaiting-approval',
    );
    expect(sessionDisplayStatus(input({ busy: true, questionCount: 1 }))).toBe(
      'awaiting-question',
    );
  });
});

describe('sessionDisplayStatus — aborted', () => {
  it('is aborted only for a quiet session whose last turn failed', () => {
    expect(sessionDisplayStatus(input({ lastTurnReason: 'failed' }))).toBe('aborted');
    expect(sessionDisplayStatus(input({ lastTurnReason: 'cancelled' }))).toBe('idle');
    expect(sessionDisplayStatus(input({ lastTurnReason: 'completed' }))).toBe('idle');
    expect(sessionDisplayStatus(input({ busy: true, lastTurnReason: 'failed' }))).toBe('running');
    expect(
      sessionDisplayStatus(input({ pendingInteraction: 'question', lastTurnReason: 'failed' })),
    ).toBe('awaiting-question');
  });

  it('aborted wins over unread — the failure is the thing to see', () => {
    expect(sessionDisplayStatus(input({ lastTurnReason: 'failed', unread: true }))).toBe('aborted');
  });
});

describe('sessionDisplayStatus — unread / idle', () => {
  it('is unread for a quiet, finished, unseen session', () => {
    expect(sessionDisplayStatus(input({ unread: true }))).toBe('unread');
    expect(sessionDisplayStatus(input({ unread: true, lastTurnReason: 'completed' }))).toBe(
      'unread',
    );
  });

  it('is idle only when nothing reports', () => {
    expect(sessionDisplayStatus(input())).toBe('idle');
    expect(sessionDisplayStatus(input({ lastTurnReason: 'cancelled' }))).toBe('idle');
  });
});

describe('sessionPendingCounts / sessionStatusEntry', () => {
  it('uses detailed counts whenever any pending item is loaded, else falls back to one for the aggregate', () => {
    expect(sessionPendingCounts(undefined, 'approval')).toEqual({ approvals: 1, questions: 0 });
    expect(sessionPendingCounts(undefined, 'question')).toEqual({ approvals: 0, questions: 1 });
    expect(sessionPendingCounts({ approvals: 0, questions: 0 }, 'approval')).toEqual({ approvals: 1, questions: 0 });
    expect(sessionPendingCounts({ approvals: 0, questions: 2 }, 'approval')).toEqual({ approvals: 0, questions: 2 });
    expect(sessionPendingCounts({ approvals: 3, questions: 0 }, 'question')).toEqual({ approvals: 3, questions: 0 });
    expect(sessionPendingCounts(undefined, 'none')).toEqual({ approvals: 0, questions: 0 });
  });

  it('treats worktree setup (merged into busy) as running above aborted and unread', () => {
    expect(entry({ busy: true, unread: true, lastTurnReason: 'failed' })).toEqual({
      status: 'running',
      approvals: 0,
      questions: 0,
    });
  });
});

describe('summarizeSessionStatuses', () => {
  it('returns zero counts, zero total and idle highest for empty or idle inputs', () => {
    expect(summarizeSessionStatuses([])).toEqual({
      counts: { approvals: 0, questions: 0, unread: 0, running: 0, aborted: 0 },
      total: 0,
      highest: 'idle',
    });
    expect(summarizeSessionStatuses([entry()]).highest).toBe('idle');
  });

  it('counts approvals and questions by pending item, and unread by session', () => {
    const summary = summarizeSessionStatuses([
      entry({ unread: true }),
      entry({}, { approvals: 2, questions: 1 }),
      entry({}, { approvals: 0, questions: 3 }),
      entry({ pendingInteraction: 'approval' }),
    ]);
    expect(summary.counts).toEqual({ approvals: 3, questions: 4, unread: 1, running: 0, aborted: 0 });
    expect(summary.total).toBe(8);
    expect(summary.highest).toBe('awaiting-approval');
  });

  it('never counts a session as both unread and pending interaction', () => {
    const summary = summarizeSessionStatuses([
      entry({ unread: true }, { approvals: 0, questions: 1 }),
      entry({ unread: true }, { approvals: 2, questions: 0 }),
    ]);
    expect(summary.counts.unread).toBe(0);
    expect(summary.counts.approvals).toBe(2);
    expect(summary.counts.questions).toBe(1);
    expect(summary.total).toBe(3);
  });

  it('excludes running and aborted sessions from unread and from the badge total even with stale unread', () => {
    const summary = summarizeSessionStatuses([
      entry({ busy: true, unread: true }),
      entry({ lastTurnReason: 'failed', unread: true }),
      entry({ lastTurnReason: 'cancelled', unread: true }),
    ]);
    expect(summary.counts).toEqual({ approvals: 0, questions: 0, unread: 1, running: 1, aborted: 1 });
    expect(summary.total).toBe(1);
  });

  it('tracks highest in single-session priority order including running', () => {
    expect(summarizeSessionStatuses([entry({ unread: true }), entry({ busy: true })]).highest).toBe('running');
    expect(
      summarizeSessionStatuses([entry({ busy: true }), entry({}, { approvals: 0, questions: 1 })]).highest,
    ).toBe('awaiting-question');
    expect(
      summarizeSessionStatuses([
        entry({}, { approvals: 0, questions: 1 }),
        entry({}, { approvals: 1, questions: 0 }),
      ]).highest,
    ).toBe('awaiting-approval');
  });
});

describe('openTabAttention — status view 进行中 tab aggregation', () => {
  it('is null for an empty list, idle rows, and running-only rows', () => {
    expect(openTabAttention(summarizeInputs([]))).toBeNull();
    expect(openTabAttention(summarizeInputs([input()]))).toBeNull();
    expect(openTabAttention(summarizeInputs([input({ busy: true })]))).toBeNull();
  });

  it('reports unread / aborted / question / approval', () => {
    expect(openTabAttention(summarizeInputs([input({ unread: true })]))).toBe('unread');
    expect(openTabAttention(summarizeInputs([input({ lastTurnReason: 'failed' })]))).toBe('aborted');
    expect(openTabAttention(summarizeInputs([input({ questionCount: 1 })]))).toBe('question');
    expect(openTabAttention(summarizeInputs([input({ approvalCount: 1 })]))).toBe('approval');
  });

  it('priority: approval > question > aborted > unread', () => {
    expect(
      openTabAttention(
        summarizeInputs([
          input({ unread: true }),
          input({ lastTurnReason: 'failed' }),
          input({ questionCount: 1 }),
          input({ approvalCount: 1 }),
        ]),
      ),
    ).toBe('approval');
    expect(
      openTabAttention(summarizeInputs([input({ unread: true }), input({ lastTurnReason: 'failed' })])),
    ).toBe('aborted');
    expect(
      openTabAttention(summarizeInputs([input({ unread: true }), input({ questionCount: 1 })])),
    ).toBe('question');
  });

  it('still lights the tab swatch when a running session coexists with unread or aborted rows', () => {
    expect(openTabAttention(summarizeInputs([input({ busy: true }), input({ unread: true })]))).toBe('unread');
    expect(
      openTabAttention(summarizeInputs([input({ busy: true }), input({ lastTurnReason: 'failed' })])),
    ).toBe('aborted');
  });
});

describe('notificationKindForStatus — OS notification category from the shared status', () => {
  it.each([
    ['awaiting-approval', 'approval'],
    ['awaiting-question', 'question'],
    ['unread', 'turn_complete'],
    ['running', null],
    ['aborted', null],
    ['idle', null],
  ] as const)('maps %s to %s', (status: SessionDisplayStatus, expected) => {
    expect(notificationKindForStatus(status)).toBe(expected);
  });
});

describe('turnEndAttention — unread and completion notification share one decision', () => {
  const base = { status: 'unread' as const, goalActive: false, compactionPending: false };

  it('marks unread and notifies completion together for an unwatched unread turn end', () => {
    expect(turnEndAttention(base)).toEqual({ markUnread: true, notifyCompletion: true });
  });

  it.each(['none', 'background'] as const)('allows continuation %s', (continuation) => {
    expect(turnEndAttention({ ...base, continuation })).toEqual({ markUnread: true, notifyCompletion: true });
  });

  it.each(['idle', 'running', 'aborted', 'awaiting-approval', 'awaiting-question'] as const)(
    'does neither when the resulting status is %s',
    (status) => {
      expect(turnEndAttention({ ...base, status })).toEqual({ markUnread: false, notifyCompletion: false });
    },
  );

  it('does neither while a goal, compaction, or follow-up turn continues', () => {
    expect(turnEndAttention({ ...base, goalActive: true })).toEqual({ markUnread: false, notifyCompletion: false });
    expect(turnEndAttention({ ...base, compactionPending: true })).toEqual({ markUnread: false, notifyCompletion: false });
    expect(turnEndAttention({ ...base, continuation: 'turn' })).toEqual({ markUnread: false, notifyCompletion: false });
  });
});
