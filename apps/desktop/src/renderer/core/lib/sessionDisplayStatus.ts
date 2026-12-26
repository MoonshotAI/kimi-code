
export type SessionDisplayStatus =
  | 'awaiting-approval'
  | 'awaiting-question'
  | 'running'
  | 'aborted'
  | 'unread'
  | 'idle';

export interface SessionDisplayStatusInput {
  busy: boolean;
  unread: boolean;
  questionCount: number;
  approvalCount: number;
  pendingInteraction?: 'none' | 'approval' | 'question';
  lastTurnReason?: 'completed' | 'cancelled' | 'failed';
}

export interface SessionPendingCounts {
  approvals: number;
  questions: number;
}

export interface SessionStatusEntry {
  status: SessionDisplayStatus;
  approvals: number;
  questions: number;
}

export interface SessionStatusCounts {
  approvals: number;
  questions: number;
  unread: number;
  running: number;
  aborted: number;
}

export interface SessionStatusSummary {
  counts: SessionStatusCounts;
  total: number;
  highest: SessionDisplayStatus;
}

const STATUS_PRIORITY: Record<SessionDisplayStatus, number> = {
  'awaiting-approval': 5,
  'awaiting-question': 4,
  running: 3,
  aborted: 2,
  unread: 1,
  idle: 0,
};

export function sessionDisplayStatus(input: SessionDisplayStatusInput): SessionDisplayStatus {
  if (input.approvalCount > 0) return 'awaiting-approval';
  if (input.questionCount > 0) return 'awaiting-question';
  if (input.pendingInteraction === 'approval') return 'awaiting-approval';
  if (input.pendingInteraction === 'question') return 'awaiting-question';
  if (input.busy) return 'running';
  if (input.lastTurnReason === 'failed') return 'aborted';
  if (input.unread) return 'unread';
  return 'idle';
}

export function sessionPendingCounts(
  pending: SessionPendingCounts | undefined,
  pendingInteraction?: SessionDisplayStatusInput['pendingInteraction'],
): SessionPendingCounts {
  const approvals = pending?.approvals ?? 0;
  const questions = pending?.questions ?? 0;
  if (approvals > 0 || questions > 0) return { approvals, questions };
  if (pendingInteraction === 'approval') return { approvals: 1, questions: 0 };
  if (pendingInteraction === 'question') return { approvals: 0, questions: 1 };
  return { approvals, questions };
}

export function sessionStatusEntry(
  input: Omit<SessionDisplayStatusInput, 'approvalCount' | 'questionCount'>,
  pending?: SessionPendingCounts,
): SessionStatusEntry {
  const { approvals, questions } = sessionPendingCounts(pending, input.pendingInteraction);
  return {
    status: sessionDisplayStatus({ ...input, approvalCount: approvals, questionCount: questions }),
    approvals,
    questions,
  };
}

export function summarizeSessionStatuses(entries: Iterable<SessionStatusEntry>): SessionStatusSummary {
  const counts: SessionStatusCounts = { approvals: 0, questions: 0, unread: 0, running: 0, aborted: 0 };
  let highest: SessionDisplayStatus = 'idle';
  for (const entry of entries) {
    if (STATUS_PRIORITY[entry.status] > STATUS_PRIORITY[highest]) highest = entry.status;
    switch (entry.status) {
      case 'awaiting-approval':
        counts.approvals += Math.max(1, entry.approvals);
        counts.questions += entry.questions;
        break;
      case 'awaiting-question':
        counts.questions += Math.max(1, entry.questions);
        break;
      case 'running':
        counts.running += 1;
        break;
      case 'aborted':
        counts.aborted += 1;
        break;
      case 'unread':
        counts.unread += 1;
        break;
      case 'idle':
        break;
    }
  }
  return { counts, total: counts.approvals + counts.questions + counts.unread, highest };
}

export type OpenTabAttention = 'approval' | 'question' | 'aborted' | 'unread' | null;

export function openTabAttention(summary: SessionStatusSummary): OpenTabAttention {
  if (summary.counts.approvals > 0) return 'approval';
  if (summary.counts.questions > 0) return 'question';
  if (summary.counts.aborted > 0) return 'aborted';
  if (summary.counts.unread > 0) return 'unread';
  return null;
}

export type SessionAttentionNotificationKind = 'turn_complete' | 'question' | 'approval';

export function notificationKindForStatus(status: SessionDisplayStatus): SessionAttentionNotificationKind | null {
  if (status === 'awaiting-approval') return 'approval';
  if (status === 'awaiting-question') return 'question';
  if (status === 'unread') return 'turn_complete';
  return null;
}

export interface TurnEndAttentionInput {
  status: SessionDisplayStatus;
  goalActive: boolean;
  compactionPending: boolean;
  continuation?: 'turn' | 'background' | 'none';
}

export interface TurnEndAttention {
  markUnread: boolean;
  notifyCompletion: boolean;
}

export function turnEndAttention(input: TurnEndAttentionInput): TurnEndAttention {
  if (input.goalActive || input.compactionPending || input.continuation === 'turn') {
    return { markUnread: false, notifyCompletion: false };
  }
  if (notificationKindForStatus(input.status) !== 'turn_complete') {
    return { markUnread: false, notifyCompletion: false };
  }
  return { markUnread: true, notifyCompletion: true };
}
