import { ownFolderOf, type ProjectThreadRecord, type ProjectWorktreeMode, type ThreadModelSwitch, type ThreadWaitReason } from './projectTypes';
import { describeRoleLimits } from './roleAccess';
import type { ProjectMergePreview } from './projectWorktrees';
import { changesNothing, percentFull, shorten } from './threadOverview';

export interface CoordinatorState {
  readonly mode: ProjectWorktreeMode;
  readonly canUseWorktrees: boolean;
  readonly continuesAfterLimit?: boolean;
  /** The first model of the list that threads with this role follow. */
  readonly firstModelOf?: (role: string | undefined) => string | undefined;
  readonly threads: readonly ProjectThreadRecord[];
  /** What is not in its target branch yet. Only finished work is told, and what is about to be merged. */
  readonly merge?: ProjectMergePreview;
}

const MAX_LISTED_THREADS = 20;
const MAX_REASON_CHARS = 160;
const NEARLY_FULL_PERCENT = 80;
const FULLNESS_STEP = 5;
const MAX_LISTED_FULL_THREADS = 10;
const MAX_LISTED_FILES = 8;

const MODE_TEXT: Readonly<Record<ProjectWorktreeMode, string>> = {
  never: 'off. Every thread works in the main folder.',
  coordinator:
    'you decide. Pass worktree: true to ThreadCreate when a thread changes files that another thread may change at the same time; without it the thread works in the main folder.',
  always: 'on. Every thread that may change files gets its own worktree.',
};

export function formatCoordinatorState(state: CoordinatorState): string {
  const threads = state.threads.toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const inMainFolder = threads.filter(
    (thread) =>
      ownFolderOf(thread.workspace) === undefined &&
      (thread.status === 'working' || thread.status === 'waiting_on_you'),
  );
  const unfinished = threads.flatMap((thread) => {
    const text = unfinishedText(thread, state.continuesAfterLimit === true);
    return text === undefined ? [] : [`- ${nameOf(thread)}: ${text}`];
  });
  const mainFolderNames = inMainFolder.map(nameOf);
  const lines = [
    '<project_state>',
    `Worktrees: ${
      state.canUseWorktrees
        ? MODE_TEXT[state.mode]
        : 'not available in the project folder. Every thread works in the main folder.'
    }`,
    `Working in the main folder: ${
      inMainFolder.length === 0
        ? 'nobody'
        : newest(mainFolderNames).join('; ')
    }`,
  ];
  if (unfinished.length > 0) {
    lines.push('Threads that did not finish or wait:', ...newest(unfinished, '- '));
  }
  const elsewhere = threads.flatMap((thread) => otherModelText(thread, state.firstModelOf));
  if (elsewhere.length > 0) {
    lines.push('Threads that use another model than the first of their list:', ...newest(elsewhere, '- '));
  }
  lines.push(...nearlyFullLines(threads));
  lines.push(...finishedWorkLines(state.merge), '</project_state>');
  return lines.join('\n');
}

function finishedWorkLines(merge: ProjectMergePreview | undefined): readonly string[] {
  const waiting = merge?.items.filter((item) => item.finished === true || item.finishing === true) ?? [];
  if (waiting.length === 0) return [];
  const branch = (item: MergeItem): string => item.targetBranch ?? merge!.targetBranch;
  return [
    'Finished work that is not on this computer\'s target branch yet:',
    ...newest(
      waiting.map((item) => {
        const files = `${String(item.filesChanged)} ${item.filesChanged === 1 ? 'file' : 'files'}`;
        return `- ${item.title} (${item.threadId}): ${files}, for ${branch(item)}${finishedWorkNote(item, merge!.targetBranch)}`;
      }),
      '- ',
    ),
  ];
}

type MergeItem = ProjectMergePreview['items'][number];

function finishedWorkNote(item: MergeItem, mainFolderBranch: string): string {
  const { pullRequest, dirtyFiles = [], conflictFiles = [], targetBranch } = item;
  if (item.finishing === true) {
    return '. The user approved it; the thread solves a conflict first, then it is added by itself. Do not ask about it.';
  }
  if (pullRequest?.state === 'open') return `. It has the open pull request ${String(pullRequest.number)} on GitHub (${pullRequest.url}).`;
  const notes: string[] = [];
  if (pullRequest?.state === 'merged') {
    notes.push(`Its pull request ${String(pullRequest.number)} is merged on GitHub, so do not ask about it; ${targetBranch ?? 'the branch'} on this computer does not have it yet.`);
  }
  if (item.blockedBy === 'uncommitted') notes.push('Some of it is not committed: have the thread commit it before you ask.');
  if (item.blockedBy === 'conflict' && conflictFiles.length === 0) notes.push('A merge that the thread began is not finished.');
  if (targetBranch !== undefined && targetBranch !== mainFolderBranch) {
    notes.push(`The main folder is on ${mainFolderBranch === '' ? 'no branch' : mainFolderBranch} now, so it cannot be added there.`);
  } else if (dirtyFiles.length > 0) {
    notes.push(`The user's own uncommitted changes are in the way: ${listed(dirtyFiles)}.`);
  }
  if (conflictFiles.length > 0) notes.push(`Also changed there since: ${listed(conflictFiles)}; the thread solves that after the user approves.`);
  return notes.length === 0 ? '' : `. ${notes.join(' ')}`;
}

function listed(files: readonly string[]): string {
  const more = files.length - MAX_LISTED_FILES;
  return `${files.slice(0, MAX_LISTED_FILES).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
}

export function formatThreadState(
  thread: ProjectThreadRecord | undefined,
  mainFolder: string | undefined,
): string {
  const workspace = thread?.workspace;
  const lines = ['<project_state>'];
  if (workspace?.kind === 'worktree') {
    const branch = workspace.branch === undefined ? '' : ` on the branch ${workspace.branch}`;
    lines.push(
      `You work in your own git worktree: ${workspace.path}${branch}. Read and change files there, and commit your work there when it is finished: only committed work can be added to the user's branch.`,
    );
    if (mainFolder !== undefined) {
      lines.push(`Do not change files in the project's main folder: ${mainFolder}`);
    }
  } else if (workspace?.kind === 'folder') {
    lines.push(
      `You work directly in the folder ${workspace.path}, outside the project's repository. Read and change files there; nothing there is added to the user's branch.`,
    );
    if (mainFolder !== undefined) {
      lines.push(`Do not change files in the project's main folder: ${mainFolder}`);
    }
  } else {
    lines.push(
      `You work in the project's main folder${mainFolder === undefined ? '' : `: ${mainFolder}`}. Other threads may work there at the same time.`,
    );
  }
  lines.push(
    thread !== undefined && changesNothing(thread)
      ? 'Your role may not change files there: write notes to the memory folder, and put a finished result into Outcome with AddToOutcome, as a file name and its text.'
      : 'You may change files there.',
    ...describeRoleLimits(thread?.roleLimits?.access),
    '</project_state>',
  );
  return lines.join('\n');
}

function unfinishedText(thread: ProjectThreadRecord, continuesAfterLimit: boolean): string | undefined {
  const reason = thread.lastTurn?.reason;
  switch (thread.status) {
    case 'failed':
      return `failed${reasonText(reason)}`;
    case 'stopped': {
      const by = thread.lastTurn?.by;
      return `stopped${by === undefined ? '' : ` by the ${by}`}${reasonText(reason)}`;
    }
    case 'interrupted':
      return 'interrupted when the app closed';
    case 'queued':
      if (thread.waitReason?.kind === 'usage_limit' && !continuesAfterLimit) {
        return 'reached a usage limit and does not go on by itself';
      }
      return `waits ${waitText(thread.waitReason)}`;
    case 'working':
    case 'waiting_on_you':
    case 'idle':
    case 'done':
      return undefined;
  }
}

const SWITCH_TEXT: Readonly<Record<ThreadModelSwitch['reason'], string | undefined>> = {
  quota: 'is out of quota',
  unavailable: 'is not available',
  failed: 'did not answer',
  restored: undefined,
};

function otherModelText(
  thread: ProjectThreadRecord,
  firstModelOf: CoordinatorState['firstModelOf'],
): readonly string[] {
  const { model, roleModel, role, status } = thread;
  const first = firstModelOf?.(role);
  if (status === 'done' || typeof roleModel !== 'string' || first === undefined || roleModel === first) return [];
  const last = thread.modelSwitches?.at(-1);
  const reason = last?.to === model ? SWITCH_TEXT[last!.reason] : undefined;
  const why = reason === undefined ? '' : ` (${last!.from} ${reason})`;
  return [`- ${nameOf(thread)}: ${model ?? roleModel}${why}`];
}

/** In steps, so that the text does not change with every turn. */
function nearlyFullLines(threads: readonly ProjectThreadRecord[]): readonly string[] {
  const full = threads
    .flatMap((thread) => {
      const percent = percentFull(thread.context) ?? 0;
      const step = Math.floor(percent / FULLNESS_STEP) * FULLNESS_STEP;
      return percent < NEARLY_FULL_PERCENT ? [] : [{ thread, step }];
    })
    .toSorted((a, b) => Number(a.thread.status === 'done') - Number(b.thread.status === 'done') || b.step - a.step);
  if (full.length === 0) return [];
  const hidden = full.length - MAX_LISTED_FULL_THREADS;
  return [
    'Threads whose context is nearly full (see ThreadCompact):',
    ...full.slice(0, MAX_LISTED_FULL_THREADS).map(({ thread, step }) => `- ${nameOf(thread)}: ${String(step)}% full`),
    ...(hidden > 0 ? [`- ${String(hidden)} more, see ThreadList`] : []),
  ];
}

/** The last entries of a list ordered by age. The rest is counted roughly, so that the text seldom changes. */
function newest(entries: readonly string[], prefix = ''): readonly string[] {
  const hidden = entries.length - MAX_LISTED_THREADS;
  if (hidden <= 0) return entries;
  const step = hidden < 10 ? 1 : hidden < 100 ? 10 : 100;
  const count = Math.floor(hidden / step) * step;
  const amount = step === 1 ? String(count) : `at least ${String(count)}`;
  return [`${prefix}${amount} older ones, see ThreadList`, ...entries.slice(-MAX_LISTED_THREADS)];
}

function reasonText(reason: string | undefined): string {
  if (reason === undefined) return '';
  return ` (${shorten(reason, MAX_REASON_CHARS)})`;
}

function waitText(reason: ThreadWaitReason | undefined): string {
  switch (reason?.kind) {
    case 'slot':
      return 'for a free place, because the limit of threads at once is reached';
    case 'disk':
      return 'for free disk space';
    case 'usage_limit':
      return `until the usage limit resets${
        reason.resumeAt === undefined ? '' : ` at ${new Date(reason.resumeAt).toISOString()}`
      }`;
    case 'worktree':
      return 'until its folder is ready';
    case 'offline':
      return 'for a connection to its models, and goes on by itself';
    case undefined:
      return 'to start';
  }
}

function nameOf(thread: ProjectThreadRecord): string {
  return `${thread.title} (${thread.id})`;
}
