import type {
  ProjectMessageReport,
  ProjectThreadRecord,
  ProjectThreadStatus,
  ThreadTurnEnd,
  TurnProgressItem,
} from './projectTypes';

/**
 * First line of the auto-report a thread sends the coordinator when its turn ends.
 * The model reads this English text as is; the UI reads the structured `report` of the message.
 */
export function formatThreadTurnReportHeadline(thread: {
  readonly title: string;
  readonly id: string;
  readonly status: ProjectThreadStatus;
}): string {
  return `Thread "${thread.title}" (${thread.id}) finished its turn (status: ${thread.status}).`;
}

export function turnStepOf(
  progress: readonly TurnProgressItem[] | undefined,
): { readonly stepIndex?: number; readonly stepCount?: number } {
  if (progress === undefined || progress.length === 0) return {};
  const current = progress.findIndex((item) => item.status === 'in_progress');
  const next = progress.findIndex((item) => item.status !== 'completed');
  const index = current !== -1 ? current : next !== -1 ? next : progress.length - 1;
  return { stepIndex: index + 1, stepCount: progress.length };
}

export function threadReportOf(thread: ProjectThreadRecord, turn: ThreadTurnEnd): ProjectMessageReport {
  const branch = thread.workspace?.kind === 'worktree' ? thread.workspace.branch : undefined;
  return {
    status: thread.status,
    outcome: turn.outcome,
    ...(turn.reason === undefined ? {} : { reason: turn.reason }),
    ...(turn.stepIndex === undefined ? {} : { stepIndex: turn.stepIndex }),
    ...(turn.stepCount === undefined ? {} : { stepCount: turn.stepCount }),
    ...(turn.turnNumber === undefined ? {} : { turnNumber: turn.turnNumber }),
    ...(branch === undefined ? {} : { branch }),
  };
}

export function formatThreadTurnReport(
  thread: ProjectThreadRecord,
  turn: ThreadTurnEnd,
  recap: string | undefined,
  pinned: readonly string[] = [],
): { readonly summary: string; readonly content: string } {
  const step =
    turn.stepIndex === undefined || turn.stepCount === undefined
      ? ''
      : ` at step ${String(turn.stepIndex)} of ${String(turn.stepCount)}`;
  const reason = turn.reason === undefined ? '' : `: ${turn.reason}`;
  const lines = [formatThreadTurnReportHeadline(thread)];
  let result = recap ?? `${thread.title} finished its turn`;
  if (turn.outcome === 'failed') {
    result = `It could not finish${step}${reason}`;
    lines.push(result);
    if (thread.waitReason?.kind === 'usage_limit') {
      lines.push('It reached a usage limit and waits. It goes on when the user starts it again or sends it a message, or when you message it after the limit has reset.');
    }
  } else if (turn.outcome === 'stopped') {
    result = `It was stopped${turn.by === 'user' ? ' by the user' : ''}${step}${reason}`;
    lines.push(result);
  }
  const changed = thread.mainFolderChanges?.files ?? [];
  if (changed.length > 0) {
    lines.push('', `It changed files in the main folder, which it should have left alone: ${changed.join(', ')}`);
  }
  if (recap !== undefined && recap.length > 0) {
    lines.push('', turn.outcome === 'completed' ? recap : `Before that: ${recap}`);
  }
  if (pinned.length > 0) lines.push('', `Pinned files: ${pinned.join(', ')}`);
  return {
    summary: result.length > 80 ? `${result.slice(0, 77)}...` : result,
    content: lines.join('\n'),
  };
}
