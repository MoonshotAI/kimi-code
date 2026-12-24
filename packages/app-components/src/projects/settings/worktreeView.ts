import type {
  AppProjectThread,
  AppProjectWorktree,
  AppWorktreeLossCheck,
} from '@moonshot-ai/app-core/api';

type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

export type WorktreeGroup = 'attention' | 'use' | 'spare';
export type WorktreeRowLink = 'openThread' | 'openFolder' | 'viewLog';

export interface WorktreeStatus {
  text: string;
  group: WorktreeGroup;
  waiting: boolean;
  busy: boolean;
  order: number;
  link?: WorktreeRowLink;
}

const DAY_MS = 86_400_000;

export interface WorktreeStatusContext {
  now: number;
  spareTtlDays: number;
  thread?: AppProjectThread;
  merging?: boolean;
}

export function worktreeTitle(worktree: AppProjectWorktree, t: Translate): string {
  if (worktree.state === 'spare') return t('projectWorktrees.list.spare');
  return worktree.threadTitle ?? worktree.lastThreadTitle ?? worktree.name;
}

export function threadOf(worktree: AppProjectWorktree): string | undefined {
  return worktree.threadId ?? worktree.lastThreadId;
}

export function canMerge(worktree: AppProjectWorktree): boolean {
  return worktree.state === 'kept' && worktree.keptReason === 'unmerged' && threadOf(worktree) !== undefined;
}

export function canStopTracking(worktree: AppProjectWorktree): boolean {
  return (worktree.attention === 'broken' || worktree.attention === 'moved') && worktree.threadId === undefined;
}

function idleDays(context: WorktreeStatusContext): number {
  const { thread, now } = context;
  if (thread === undefined || thread.status === 'working' || thread.status === 'queued') return 0;
  return Math.floor((now - Date.parse(thread.updatedAt)) / DAY_MS);
}

export function worktreeStatus(
  worktree: AppProjectWorktree,
  context: WorktreeStatusContext,
  t: Translate,
): WorktreeStatus {
  const status = (
    text: string,
    group: WorktreeGroup,
    order: number,
    rest: Partial<WorktreeStatus> = {},
  ): WorktreeStatus => ({ text, group, order, waiting: false, busy: false, ...rest });
  const waiting = { waiting: true };

  if (worktree.state === 'removing') return status(t('projectWorktrees.state.removing'), 'use', 3, { busy: true });
  if (context.merging === true) {
    return status(t('projectWorktrees.state.merging', { branch: worktree.targetBranch }), 'use', 4, { busy: true });
  }
  if (worktree.attention !== undefined) {
    const text = t(`projectWorktrees.attention.${worktree.attention}`);
    if (worktree.attention === 'offline') return status(text, 'use', 5);
    if (worktree.attention === 'missing') {
      return status(text, 'attention', 0, {
        ...waiting,
        ...(threadOf(worktree) === undefined ? {} : { link: 'openThread' }),
      });
    }
    if (worktree.attention === 'moved') return status(text, 'attention', 3, waiting);
    return status(text, 'attention', 4, { ...waiting, link: 'openFolder' });
  }
  if (worktree.state === 'attention') return status(t('projectWorktrees.state.attention'), 'attention', 4, waiting);
  if (worktree.state === 'preparing') return status(t('projectWorktrees.state.preparing'), 'use', 1, { busy: true });
  if (worktree.state === 'kept') {
    const files = worktree.loss?.uncommittedFiles.length ?? 0;
    const commits = worktree.loss?.unmergedCommits ?? 0;
    if (worktree.cleanup?.status === 'failed' && files === 0 && commits === 0) {
      return status(t('projectWorktrees.state.cleanupFailed'), 'attention', 5, { ...waiting, link: 'viewLog' });
    }
    const reason = worktree.keptReason ?? 'unchecked';
    if (reason === 'uncommitted') {
      const text = files > 0 ? t('projectWorktrees.kept.uncommittedN', { n: files }, files) : t('projectWorktrees.kept.uncommitted');
      return status(text, 'attention', 1, waiting);
    }
    if (reason === 'unmerged') {
      const text = commits > 0 ? t('projectWorktrees.kept.unmergedN', { n: commits }, commits) : t('projectWorktrees.kept.unmerged');
      return status(text, 'attention', 2, waiting);
    }
    return status(t(`projectWorktrees.kept.${reason}`), 'attention', 4, {
      ...waiting,
      ...(reason === 'unchecked' ? { link: 'openFolder' } : {}),
    });
  }
  if (worktree.state === 'spare') {
    if (worktree.releasedAt === undefined) return status(t('projectWorktrees.state.spareKept'), 'spare', 0);
    const left = Math.ceil((Date.parse(worktree.releasedAt) + context.spareTtlDays * DAY_MS - context.now) / DAY_MS);
    const text = left > 0 ? t('projectWorktrees.state.spare', { n: left }, left) : t('projectWorktrees.state.spareSoon');
    return status(text, 'spare', 0);
  }
  if (worktree.setup?.status === 'failed') {
    return status(t('projectWorktrees.state.setupFailed'), 'use', 0, { link: 'viewLog' });
  }
  const idle = idleDays(context);
  return status(idle > 0 ? t('projectWorktrees.state.idle', { n: idle }, idle) : t('projectWorktrees.state.in_use'), 'use', 2);
}

export type LossKind = 'nothing' | 'unmerged' | 'files';
export type LossBlock = 'inUse' | 'unchecked' | 'merge' | 'submodule' | 'noBranch';

export function lossBlock(check: AppWorktreeLossCheck, branch: string | undefined): LossBlock | undefined {
  if (check.inUse) return 'inUse';
  if (check.mergeInProgress) return 'merge';
  if (check.submoduleWork) return 'submodule';
  if (!check.checked) return 'unchecked';
  return check.unmergedCommits > 0 && branch === undefined ? 'noBranch' : undefined;
}

export function lossKind(check: AppWorktreeLossCheck): LossKind {
  if (check.uncommittedFiles.length > 0) return 'files';
  return check.unmergedCommits > 0 ? 'unmerged' : 'nothing';
}

export function sameLoss(a: AppWorktreeLossCheck, b: AppWorktreeLossCheck): boolean {
  return (
    a.checked === b.checked &&
    a.inUse === b.inUse &&
    a.mergeInProgress === b.mergeInProgress &&
    a.submoduleWork === b.submoduleWork &&
    a.unmergedCommits === b.unmergedCommits &&
    a.uncommittedFiles.length === b.uncommittedFiles.length &&
    a.uncommittedFiles.every((file, index) => file === b.uncommittedFiles[index])
  );
}
