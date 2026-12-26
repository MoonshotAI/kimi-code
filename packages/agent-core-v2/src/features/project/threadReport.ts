import { join } from 'pathe';

import type {
  ProjectMessageReport,
  ProjectThreadRecord,
  ProjectThreadStatus,
  ThreadTurnEnd,
  TurnProgressItem,
} from './projectTypes';

/** A Markdown link with the file's full path, which the app opens as it is, whoever reads it. */
export function fileLink(text: string, path: string): string {
  return `[${text.replace(/[[\]\\]/g, '\\$&')}](${/[\s()<>]/.test(path) ? `<${path}>` : path})`;
}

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

/** The most of a thread's last answer that goes to the coordinator's model as is. */
export const REPORT_RECAP_LIMIT = 4000;

/** Cuts a long answer at a word and tells the model that it is cut and where the rest is. */
export function recapForModel(recap: string): string {
  if (recap.length <= REPORT_RECAP_LIMIT) return recap;
  const head = recap.slice(0, REPORT_RECAP_LIMIT);
  const space = head.search(/\s\S*$/);
  const kept = (space > REPORT_RECAP_LIMIT - 200 ? head.slice(0, space) : head).trimEnd();
  return [
    `${kept} …`,
    '',
    `[Cut here: the first ${String(kept.length)} of ${String(recap.length)} characters of the thread's last answer. The user can read all of it in the thread and in this report. For the rest, ask the thread with SendMessage, or ask it to put the whole result into Outcome and read it there.]`,
  ].join('\n');
}

export function formatThreadTurnReport(
  thread: ProjectThreadRecord,
  turn: ThreadTurnEnd,
  recap: string | undefined,
  /** Links to what this turn added to Outcome, with their notes. */
  results: readonly string[] = [],
  mainFolder?: string,
  /** What the app did with the work after the turn; only the model reads it here. */
  news?: string,
): { readonly summary: string; readonly content: string; readonly fullContent?: string } {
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
    const files = mainFolder === undefined ? changed : changed.map((file) => join(mainFolder, file));
    lines.push('', `It changed files in the main folder, which it should have left alone: ${files.join(', ')}`);
  }
  // The model reads the results as text; the UI shows them as files below the report instead.
  const forModel = [
    ...lines,
    ...(results.length === 0 ? [] : ['', `Added to Outcome: ${results.join(', ')}`]),
    ...(news === undefined ? [] : ['', news]),
  ];
  const withRecap = (head: readonly string[], text: string): string =>
    recap === undefined || recap.length === 0
      ? head.join('\n')
      : [...head, '', turn.outcome === 'completed' ? text : `Before that: ${text}`].join('\n');
  const content = withRecap(forModel, recap === undefined ? '' : recapForModel(recap));
  const fullContent = withRecap(lines, recap ?? '');
  return {
    summary: result.length > 80 ? `${result.slice(0, 77)}...` : result,
    content,
    ...(fullContent === content ? {} : { fullContent }),
  };
}
