import type {
  AppProjectRole,
  AppProjectThread,
  AppProjectThreadStatus,
  AppProjectWorktree,
  AppThreadWaitReason,
} from '../../core/api';

export type ThreadTranslator = (key: string, params?: Record<string, unknown>, plural?: number) => string;

export const THREAD_GROUPS = ['waitingOnYou', 'working', 'idle', 'done'] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];
export type ThreadListFold = Record<string, boolean>;

export const GROUP_PREVIEW = 8;

const GROUP_OF_STATUS: Record<AppProjectThreadStatus, ThreadGroup> = {
  waiting_on_you: 'waitingOnYou',
  working: 'working',
  queued: 'working',
  idle: 'idle',
  failed: 'idle',
  stopped: 'idle',
  interrupted: 'idle',
  done: 'done',
};

const STATUS_KEY: Record<AppProjectThreadStatus, string> = {
  waiting_on_you: 'projects.status.waitingOnYou',
  working: 'projects.status.working',
  queued: 'projects.status.queued',
  idle: 'projects.status.idle',
  failed: 'projects.status.failed',
  stopped: 'projects.status.stopped',
  interrupted: 'projects.status.interrupted',
  done: 'projects.status.done',
};

export function threadGroupOf(status: AppProjectThreadStatus): ThreadGroup {
  return GROUP_OF_STATUS[status] ?? 'idle';
}

export function threadMark(thread: Pick<AppProjectThread, 'status'>, news: boolean): AppProjectThreadStatus | 'news' {
  return news && thread.status === 'idle' ? 'news' : thread.status;
}

export function threadStatusLabel(t: ThreadTranslator, status: AppProjectThreadStatus): string {
  return t(STATUS_KEY[status] ?? STATUS_KEY.idle);
}

function byRecent(a: AppProjectThread, b: AppProjectThread): number {
  return a.updatedAt === b.updatedAt ? 0 : a.updatedAt < b.updatedAt ? 1 : -1;
}

export function groupThreads(threads: readonly AppProjectThread[]): Record<ThreadGroup, AppProjectThread[]> {
  const groups: Record<ThreadGroup, AppProjectThread[]> = { waitingOnYou: [], working: [], idle: [], done: [] };
  for (const thread of threads) groups[threadGroupOf(thread.status)].push(thread);
  for (const group of THREAD_GROUPS) groups[group].sort(byRecent);
  return groups;
}

function roleSlug(name: string): string {
  return name.trim().toLowerCase().replaceAll(/[\s_]+/g, '-');
}

export function threadRole(
  thread: Pick<AppProjectThread, 'role' | 'roleName'>,
  roles: readonly AppProjectRole[],
): AppProjectRole | undefined {
  const { role } = thread;
  if (!role) return undefined;
  const slug = roleSlug(role);
  return roles.find((item) => item.id === role) ?? roles.find((item) => item.name === role || roleSlug(item.name) === slug);
}

export function threadRoleName(
  thread: Pick<AppProjectThread, 'role' | 'roleName'>,
  roles: readonly AppProjectRole[],
): string {
  return threadRole(thread, roles)?.name ?? thread.roleName ?? thread.role ?? '';
}

export function searchThreads(
  threads: readonly AppProjectThread[],
  roles: readonly AppProjectRole[],
  query: string,
): AppProjectThread[] {
  const needle = query.trim().toLowerCase();
  const matching = needle === ''
    ? threads
    : threads.filter((thread) =>
        thread.title.toLowerCase().includes(needle) || threadRoleName(thread, roles).toLowerCase().includes(needle));
  const groups = groupThreads(matching);
  return THREAD_GROUPS.flatMap((group) => groups[group]);
}

export interface TextPart {
  text: string;
  match: boolean;
}

export function matchParts(text: string, query: string): TextPart[] {
  const needle = query.trim().toLowerCase();
  const at = needle === '' ? -1 : text.toLowerCase().indexOf(needle);
  if (at < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, at), match: false },
    { text: text.slice(at, at + needle.length), match: true },
    { text: text.slice(at + needle.length), match: false },
  ].filter((part) => part.text !== '');
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, kind: 'date' | 'time' | 'dateTime'): Intl.DateTimeFormat {
  const key = `${kind}:${locale}`;
  let found = formatters.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat(locale, {
      ...(kind === 'time' ? {} : { month: 'short', day: 'numeric' }),
      ...(kind === 'date' ? {} : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    });
    formatters.set(key, found);
  }
  return found;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function threadTime(t: ThreadTranslator, locale: string, iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const age = now - at;
  if (age < MINUTE) return t('sessions.justNow');
  if (age < HOUR) return t('projects.time.minutes', { n: Math.floor(age / MINUTE) });
  if (age < DAY) return t('projects.time.hours', { n: Math.floor(age / HOUR) });
  if (age < 7 * DAY) return t('projects.time.days', { n: Math.floor(age / DAY) });
  return formatter(locale, 'date').format(at);
}

export function clockTime(locale: string, iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  return formatter(locale, today ? 'time' : 'dateTime').format(at);
}

export interface ThreadNote {
  text: string;
  tone: 'quiet' | 'warning';
}

export interface RetryableWait {
  title: string;
  text?: string;
  action: string;
  icon: 'tower-waiting-for-network' | 'tower-usage-limit';
}

export function retryableWait(t: ThreadTranslator, locale: string, reason: AppThreadWaitReason | undefined, limitContinues = true): RetryableWait | undefined {
  if (reason?.kind === 'offline') {
    return { title: t('projects.wait.offlineTitle'), text: t('projects.wait.offlineBody'), action: t('projects.wait.retryNow'), icon: 'tower-waiting-for-network' };
  }
  if (reason?.kind !== 'usage_limit') return undefined;
  const continuesAt = limitContinues ? reason.resumeAt : undefined;
  return {
    title: t('projects.wait.usageLimit'),
    ...(continuesAt === undefined ? {} : { text: t('projects.wait.usageLimitAt', { time: clockTime(locale, continuesAt) }) }),
    action: t('projects.thread.retry'),
    icon: 'tower-usage-limit',
  };
}

export function canRetryWait(thread: AppProjectThread): boolean {
  return thread.status === 'queued' && (thread.waitReason?.kind === 'usage_limit' || thread.waitReason?.kind === 'offline');
}

export type WaitReasonIcon =
  | 'tower-waiting-its-turn' | 'tower-needs-disk-space' | 'tower-usage-limit' | 'tower-waiting-for-network' | 'tower-new-worktree' | 'tower-setting-up';

export function waitReasonIcon(thread: AppProjectThread): WaitReasonIcon {
  const reason = thread.waitReason;
  switch (reason?.kind) {
    case 'disk': return 'tower-needs-disk-space';
    case 'usage_limit': return 'tower-usage-limit';
    case 'offline': return 'tower-waiting-for-network';
    case 'worktree': return reason.step === 'setup' ? 'tower-setting-up' : 'tower-new-worktree';
    case 'slot':
    case undefined:
    default:
      return 'tower-waiting-its-turn';
  }
}

export function waitReasonText(t: ThreadTranslator, locale: string, thread: AppProjectThread, limitContinues = true): string {
  const reason = thread.waitReason;
  switch (reason?.kind) {
    case 'slot':
      return t('projects.wait.slot');
    case 'disk':
      return t('projects.wait.disk');
    case 'usage_limit':
      return reason.resumeAt === undefined || !limitContinues
        ? t('projects.wait.usageLimit')
        : t('projects.wait.usageLimitAt', { time: clockTime(locale, reason.resumeAt) });
    case 'offline':
      return t('projects.wait.offline');
    case 'worktree':
      return t(reason.step === 'setup' ? 'projects.wait.worktreeSetup' : 'projects.wait.worktreeCreating');
    case undefined:
    default:
      return t('projects.status.queued');
  }
}

function worktreeProblem(t: ThreadTranslator, thread: AppProjectThread, worktree: AppProjectWorktree | undefined): string | undefined {
  if (thread.workspace?.kind !== 'worktree') return undefined;
  if (thread.workspace.link === 'missing' || worktree?.attention === 'missing') return t('projects.place.folderDeleted');
  switch (worktree?.attention) {
    case 'moved':
      return t('projects.place.folderMoved');
    case 'offline':
      return t('projects.place.offline');
    case 'broken':
      return t('projects.place.broken');
    case undefined:
    default:
      return undefined;
  }
}

export function threadNote(
  t: ThreadTranslator,
  locale: string,
  thread: AppProjectThread,
  worktree?: AppProjectWorktree,
  limitContinues?: boolean,
): ThreadNote | undefined {
  if (thread.status === 'queued') {
    return { text: waitReasonText(t, locale, thread, limitContinues), tone: thread.waitReason?.kind === 'disk' ? 'warning' : 'quiet' };
  }
  const problem = worktreeProblem(t, thread, worktree);
  if (problem !== undefined) return { text: problem, tone: 'warning' };
  if (thread.status === 'failed') return { text: t('projects.status.failed'), tone: 'warning' };
  if (thread.status === 'interrupted') return { text: t('projects.status.interrupted'), tone: 'warning' };
  if (thread.status === 'stopped') return { text: t('projects.status.stopped'), tone: 'quiet' };
  if (worktree?.setup?.status === 'failed') return { text: t('projects.place.setupFailed'), tone: 'warning' };
  if (worktree?.state === 'kept' && worktree.leftOnBranch !== true) {
    const files = worktree.loss?.uncommittedFiles.length ?? 0;
    if (worktree.keptReason === 'uncommitted') {
      const text = files > 0 ? t('projects.place.filesLeft', { n: files }, files) : t('projects.place.someFilesLeft');
      return { text, tone: 'warning' };
    }
    if (worktree.keptReason === 'unmerged') return { text: t('projects.place.notMerged'), tone: 'warning' };
  }
  return undefined;
}

export interface ThreadPlace {
  icon: 'tower-worktree' | WaitReasonIcon | 'folder-closed' | 'eye';
  text: string;
  detail?: string;
  tone: 'quiet' | 'warning';
}

export function threadPlace(
  t: ThreadTranslator,
  locale: string,
  thread: AppProjectThread,
  context: { worktree?: AppProjectWorktree; mainFolderUsers?: readonly { threadId: string; title: string }[] } = {},
): ThreadPlace {
  const { workspace } = thread;
  if (thread.waitReason?.kind === 'worktree' || thread.waitReason?.kind === 'disk') {
    const disk = thread.waitReason.kind === 'disk';
    return { icon: waitReasonIcon(thread), text: waitReasonText(t, locale, thread), tone: disk ? 'warning' : 'quiet' };
  }
  if (workspace?.kind === 'worktree') {
    const problem = worktreeProblem(t, thread, context.worktree);
    if (problem !== undefined) return { icon: 'tower-worktree', text: problem, detail: workspace.path, tone: 'warning' };
    const branch = workspace.branch ?? t('projects.place.worktree');
    return { icon: 'tower-worktree', text: branch, detail: workspace.path, tone: 'quiet' };
  }
  if (workspace?.kind === 'folder') {
    const name = workspace.path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || workspace.path;
    return { icon: 'folder-closed', text: name, detail: `${t('projects.place.otherFolder')}\n${workspace.path}`, tone: 'quiet' };
  }
  const users = context.mainFolderUsers ?? [];
  const others = users.filter((user) => user.threadId !== thread.id);
  if (others.length === 0 || others.length === users.length) {
    return { icon: 'folder-closed', text: t('projects.place.mainFolder'), detail: workspace?.path, tone: 'quiet' };
  }
  return {
    icon: 'folder-closed',
    text: t('projects.place.sharedWith', { n: users.length }),
    detail: t('projects.place.sharedWithNames', { names: new Intl.ListFormat(locale).format(others.map((user) => user.title)) }),
    tone: 'quiet',
  };
}
