import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type { ApprovedMerge, ApprovedMergeTurn, ProjectWorktreeRecord } from '../projectWorktrees';
import type { SendProjectMessageInput } from '../sessionMessaging';
import type { ProjectGit } from './projectGit';
import { MERGE_NEWS, unfinishedMergeMessage } from './mergeTexts';
import { patchRecord, type WorktreeHost } from './worktreeHost';
import { MAX_ASKED, mergeCandidate, tipOf, type MergeCandidate, type MergeContext } from './worktreeMerge';
import { isAncestor } from './worktreeSettle';

export interface ApprovedMergeStep {
  /** For the coordinator. */
  readonly news?: string;
  /** For the thread. */
  readonly message?: SendProjectMessageInput;
}

export function approvalOf(record: ProjectWorktreeRecord): ApprovedMerge | undefined {
  const { approvedMerge } = record;
  return approvedMerge?.threadId === (record.threadId ?? record.lastThreadId) ? approvedMerge : undefined;
}

/** Looks at a thread that came to rest: completes the merge, asks the thread once more, or ends the approval. */
export async function goOnWithApprovedMerge(
  host: WorktreeHost,
  context: MergeContext,
  candidate: MergeCandidate,
  { threadId, asks }: ApprovedMergeTurn,
): Promise<ApprovedMergeStep> {
  const { record } = candidate;
  const approval = approvalOf(record);
  if (approval === undefined || context.isWorking(threadId)) return {};
  const target = record.targetBranch;
  const end = async (news?: string): Promise<ApprovedMergeStep> => {
    const ended = await changeApproval(host, context.projectId, record.id, approval, undefined);
    return ended && news !== undefined ? { news } : {};
  };

  const report = await host.report(record);
  if (!report.checked) throw new Error(report.error ?? 'Could not check the worktree.');
  const commit = tipOf(report);
  const uncommitted = report.mergeInProgress || report.files.length > 0 || report.submoduleWork;
  if (!uncommitted && report.commits.unmerged === 0) return end();
  if (uncommitted) {
    if (asks) return {};
    if (approval.asked >= MAX_ASKED) return end(MERGE_NEWS.gaveUp(target));
    const asked = { ...approval, asked: approval.asked + 1 };
    if (!(await changeApproval(host, context.projectId, record.id, approval, asked))) return {};
    return { message: unfinishedMergeMessage(threadId, target, report.files.map((file) => file.path)) };
  }
  if (commit === undefined) return end(MERGE_NEWS.gaveUp(target));
  if (commit !== approval.commit) {
    const others = await otherWork(host.git, context.repoRoot, target, approval, commit);
    if (others !== undefined) return end(MERGE_NEWS.otherWork(target, others));
  } else if (asks) {
    return {};
  }

  const { result, message } = await mergeCandidate(host, context, { ...candidate, approved: { commit, approval } });
  if (message !== undefined) return { message };
  if (result.status === 'merged') return { news: MERGE_NEWS.merged(result, approval.conflictFiles) };
  if (result.status === 'conflict') return { news: MERGE_NEWS.gaveUp(target) };
  if (result.withdrawn === true || result.blockedBy === 'working') return {};
  return { news: MERGE_NEWS.blocked(target, result) };
}

/**
 * The files that differ from the approved work put together with the target, apart from those with conflicts.
 * Undefined when there are none: then the commit is the approved work and the solution of the conflict, and no more.
 */
async function otherWork(
  git: ProjectGit,
  repoRoot: string,
  target: string,
  approval: ApprovedMerge,
  commit: string,
): Promise<readonly string[] | undefined> {
  const [, first, second, ...rest] = (await git.read(['rev-list', '--parents', '-n', '1', commit], repoRoot)).trim().split(' ');
  const isTheMerge =
    first === approval.commit &&
    second !== undefined &&
    rest.length === 0 &&
    (await isAncestor(git, repoRoot, second, `refs/heads/${target}`));
  if (!isTheMerge) return [];
  const merged = await git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', first, second], repoRoot);
  const [tree, ...conflicts] = splitNul(merged.stdout);
  if (merged.exitCode > 1 || merged.exitCode < 0 || tree === undefined) return [];
  const changed = splitNul(await git.read(['diff-tree', '-r', '--name-only', '--no-renames', '-z', tree, `${commit}^{tree}`], repoRoot));
  const solved = new Set([...conflicts, ...approval.conflictFiles]);
  const others = changed.filter((file) => !solved.has(file));
  return others.length === 0 ? undefined : others;
}

/** False when the approval was taken back or changed meanwhile. */
export async function changeApproval(
  host: WorktreeHost,
  projectId: string,
  worktreeId: string,
  from: ApprovedMerge,
  to: ApprovedMerge | undefined,
): Promise<boolean> {
  return host.records.mutate(projectId, (records) => {
    const record = records.find((candidate) => candidate.id === worktreeId);
    const { approvedMerge } = record ?? {};
    if (record === undefined || approvedMerge?.at !== from.at || approvedMerge.asked !== from.asked) return { result: false };
    const next = patchRecord(record, { approvedMerge: to }, host.now());
    return { records: records.map((candidate) => (candidate === record ? next : candidate)), result: true };
  });
}
