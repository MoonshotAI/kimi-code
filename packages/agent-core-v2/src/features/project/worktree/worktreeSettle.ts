import type { ProjectWorktreeRecord, WorktreeKeptReason } from '../projectWorktrees';
import { checkoutOfBranch, unmergedCommits, type LossReport } from './lossCheck';
import type { ProjectGit } from './projectGit';
import { createBranch, deleteBranch, detachHead, freeBranchName, newBranchName } from './worktreeBranches';
import type { RecordPatch, WorktreeHost } from './worktreeHost';

type BranchState = Pick<ProjectWorktreeRecord, 'branch' | 'branchCreatedByApp'>;

export async function settle(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  report: LossReport,
  opts: { readonly keep?: boolean } = {},
): Promise<RecordPatch> {
  const rescuedCommits = report.folder === 'ok' ? await rescueAbandoned(host, record, report) : record.rescuedCommits;
  const landedCommits = [...new Set([...(record.landedCommits ?? []), ...report.commits.landed])];
  const released: RecordPatch = {
    rescuedCommits,
    landedCommits: landedCommits.length === 0 ? undefined : landedCommits,
    threadId: undefined,
    sessionId: undefined,
    operation: undefined,
    attention: undefined,
    keptReason: undefined,
    lastThreadId: record.threadId ?? record.lastThreadId,
    releasedAt: record.releasedAt ?? host.now(),
  };
  if (report.folder !== 'ok') return { ...released, state: 'attention', attention: report.folder };
  if (!report.checked) return { ...released, state: 'kept', keptReason: 'unchecked' };
  if (report.mergeInProgress) return { ...released, state: 'kept', keptReason: 'merge_in_progress' };

  const branch = await letGoOfBranch(host.git, record, report);
  const keptReason = reasonToKeep(record, report);
  if (keptReason !== undefined) return { ...released, ...branch, state: 'kept', keptReason };
  if (opts.keep === true) return { ...released, ...branch, state: 'kept', keptReason: 'left' };
  const idle = record.cleanup?.status === 'failed' ? 'kept' : 'spare';
  const sameBranch = branch.branch === record.branch;
  if (sameBranch && (await deleteMergedBranch(host.git, { ...record, ...branch }, report))) {
    return { ...released, approvedMerge: undefined, state: idle, branch: undefined, branchCreatedByApp: false };
  }
  return { ...released, ...branch, approvedMerge: undefined, state: idle };
}

function reasonToKeep(record: ProjectWorktreeRecord, report: LossReport): WorktreeKeptReason | undefined {
  if (report.submoduleWork) return 'submodule';
  if (report.files.length > 0) return 'uncommitted';
  const orphansAreOnBranchNow = record.leftOnBranch === true && report.commits.orphaned > 0;
  const unmerged = orphansAreOnBranchNow ? report.commits.unmergedSinceLeft : unmergedCommits(report, record);
  if (unmerged > 0) return 'unmerged';
  return undefined;
}

export async function rescueAbandoned(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  report: LossReport,
): Promise<readonly string[] | undefined> {
  const { git } = host;
  const { abandoned } = report.commits;
  if (abandoned.length === 0) return record.rescuedCommits;
  const branches: string[] = [];
  for (const commit of abandoned) {
    let held = false;
    for (const branch of branches) held ||= await isAncestor(git, record.repoRoot, commit, `refs/heads/${branch}`);
    if (held) continue;
    const branch = await newBranchName(git, record.repoRoot);
    await createBranch(git, record.repoRoot, branch, commit);
    branches.push(branch);
  }
  host.warn(`commits on no branch in ${record.path} are now on ${branches.join(', ')}`, 'kept');
  return [...(record.rescuedCommits ?? []), ...abandoned];
}

async function letGoOfBranch(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
  report: LossReport,
): Promise<BranchState> {
  const head = report.registration?.head;
  const current = report.registration?.branch;
  const recorded: BranchState = {
    branch: report.commits.branchTip === undefined ? undefined : record.branch,
    branchCreatedByApp: record.branchCreatedByApp,
  };
  if (head === undefined) return recorded;
  let result = recorded;
  if (report.commits.orphaned > 0) {
    const branch = await freeBranchName(git, record.repoRoot, record.name);
    await createBranch(git, record.repoRoot, branch, head);
    result = { branch, branchCreatedByApp: true };
  } else if (current !== undefined && current !== record.branch) {
    result = { branch: current, branchCreatedByApp: false };
  }
  if (result !== recorded && recorded.branch !== undefined) {
    if (!(await isAncestor(git, record.repoRoot, report.commits.branchTip!, head))) result = recorded;
    else await deleteAppBranch(git, record.repoRoot, recorded, report.commits.branchTip!);
  }
  if (current !== undefined) await detachHead(git, record.path, head);
  return result;
}

export async function deleteMergedBranch(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
  report: LossReport,
): Promise<boolean> {
  const { branchTip, branchMerged } = report.commits;
  if (record.branch === undefined || branchTip === undefined || !branchMerged) return false;
  return deleteAppBranch(git, record.repoRoot, record, branchTip);
}

async function deleteAppBranch(
  git: ProjectGit,
  repoRoot: string,
  { branch, branchCreatedByApp }: BranchState,
  tip: string,
): Promise<boolean> {
  if (branch === undefined || !branchCreatedByApp) return false;
  const holder = await checkoutOfBranch(git, repoRoot, branch);
  if (holder !== undefined) return false;
  await deleteBranch(git, repoRoot, branch, tip);
  return true;
}

export async function isAncestor(
  git: ProjectGit,
  repoRoot: string,
  ancestor: string,
  commit: string,
): Promise<boolean> {
  return (await git.run(['merge-base', '--is-ancestor', ancestor, commit], repoRoot)).exitCode === 0;
}
