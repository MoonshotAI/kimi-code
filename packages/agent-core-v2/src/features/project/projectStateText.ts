import type { ProjectThreadRecord, ProjectWorktreeMode, ThreadModelSwitch, ThreadWaitReason } from './projectTypes';
import { describeRoleLimits } from './roleAccess';
import { percentFull, shorten } from './threadOverview';

export interface CoordinatorState {
  readonly mode: ProjectWorktreeMode;
  readonly canUseWorktrees: boolean;
  readonly continuesAfterLimit?: boolean;
  /** The first model of each role that lists some, by role id. */
  readonly firstModels?: ReadonlyMap<string, string>;
  readonly threads: readonly ProjectThreadRecord[];
  readonly readyToMerge: readonly string[];
}

const MAX_LISTED_THREADS = 20;
const MAX_REASON_CHARS = 160;
const NEARLY_FULL_PERCENT = 80;
const FULLNESS_STEP = 5;
const MAX_LISTED_FULL_THREADS = 10;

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
      thread.workspace?.kind !== 'worktree' &&
      (thread.status === 'working' || thread.status === 'waiting_on_you'),
  );
  const unfinished = threads.flatMap((thread) => {
    const text = unfinishedText(thread, state.continuesAfterLimit === true);
    return text === undefined ? [] : [`- ${nameOf(thread)}: ${text}`];
  });
  const mainFolderNames = inMainFolder.map(
    (thread) => `${nameOf(thread)}${thread.readOnly === true ? ', read-only' : ''}`,
  );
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
  const elsewhere = threads.flatMap((thread) => otherModelText(thread, state.firstModels));
  if (elsewhere.length > 0) {
    lines.push('Threads that use another model than the first of their role:', ...newest(elsewhere, '- '));
  }
  lines.push(...nearlyFullLines(threads));
  const ready = state.readyToMerge.length;
  if (ready > 0) {
    lines.push(
      `${String(ready)} ${ready === 1 ? 'thread is' : 'threads are'} ready to merge: ${newest(state.readyToMerge).join('; ')}. Merging is up to the user.`,
    );
  }
  lines.push('</project_state>');
  return lines.join('\n');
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
      `You work in your own git worktree: ${workspace.path}${branch}. Read and change files there.`,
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
    thread?.readOnly === true
      ? 'You may not change files there: write only to memory/ and outputs/, and run only shell commands that read.'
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
  firstModels: ReadonlyMap<string, string> | undefined,
): readonly string[] {
  const { model, roleModel, role, status } = thread;
  const first = role === undefined ? undefined : firstModels?.get(role);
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
