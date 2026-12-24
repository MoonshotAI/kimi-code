import type { ProjectWorktreeForgotten, ProjectWorktreeRecord } from '../projectWorktrees';
import {
  findMoved,
  findRegistration,
  madeByApp,
  operationInProgress,
  readHeadLog,
  repositoryState,
  WORKTREE_LOCK_REASON,
  type WorktreeRegistration,
} from './lossCheck';
import { createBranch, freeBranchName, newBranchName } from './worktreeBranches';
import { checkCommits } from './worktreeCommits';
import {
  claimRecord,
  dropRecord,
  endOperation,
  startOperation,
  updateClaimed,
  type WorktreeHost,
} from './worktreeHost';
import { IN_USE } from './worktreeRemoval';
import { checkSubmodules, exists } from './worktreeSubmodules';

export async function forgetWorktree(
  host: WorktreeHost,
  projectId: string,
  worktreeId: string,
): Promise<ProjectWorktreeForgotten> {
  const operation = startOperation(host, 'remove');
  let claimed: ProjectWorktreeRecord | undefined;
  try {
    claimed = await claimRecord(host, projectId, worktreeId, operation, (record) =>
      record.threadId !== undefined || record.state === 'in_use' || record.state === 'preparing'
        ? new Error(IN_USE)
        : {},
    );
    const report = await host.report(claimed);
    if (!report.folderKnown) throw new Error(`Could not check this worktree. ${report.error ?? ''}`.trim());
    if (report.folder !== 'broken' && report.folder !== 'moved') throw new Error(REFUSALS[report.folder]);
    const repositoryGone = (await repositoryState(claimed.repoRoot)) !== 'present';
    const registration = repositoryGone
      ? undefined
      : report.folder === 'moved'
        ? await findMoved(host.git, claimed)
        : await findRegistration(host.git, claimed);
    const path = registration?.path ?? claimed.path;
    if (await host.usedByOthers({ ...claimed, path })) throw new Error(IN_USE);
    if (registration !== undefined && madeByApp(claimed, registration)) {
      await keepLooseCommits(host, claimed, registration);
      await unlockIfSafe(host, claimed, registration);
    }
    await dropRecord(host, projectId, worktreeId);
    return { worktreeId, forgotten: true, ...((await exists(path)) ? { path } : {}) };
  } catch (error) {
    if (claimed !== undefined) {
      await updateClaimed(host, projectId, claimed, { operation: undefined }).catch(() => {});
    }
    return { worktreeId, forgotten: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    endOperation(operation);
  }
}

const REFUSALS = {
  ok: 'This is a working worktree. Remove it instead.',
  missing: 'The folder of this worktree is gone. Remove it instead.',
  offline: 'The drive or folder that holds this worktree is not available.',
} as const;

async function keepLooseCommits(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  { head, branch, adminDir }: WorktreeRegistration,
): Promise<void> {
  const { abandoned } = await checkCommits(host.git, {
    repoRoot: record.repoRoot,
    head,
    branch: record.branch,
    targetBranch: record.targetBranch,
    baseCommit: record.baseCommit,
    rescuedCommits: record.rescuedCommits,
    headLog: await readHeadLog(adminDir),
  });
  for (const commit of abandoned) {
    await createBranch(host.git, record.repoRoot, await newBranchName(host.git, record.repoRoot), commit);
  }
  if (head === undefined || branch !== undefined) return;
  const { git } = host;
  const { repoRoot } = record;
  const holders = await git.read(
    ['for-each-ref', '--format=%(refname)', `--contains=${head}`, 'refs/heads', 'refs/remotes', 'refs/tags'],
    repoRoot,
  );
  if (holders.trim() !== '') return;
  await createBranch(git, repoRoot, await freeBranchName(git, repoRoot, record.name), head);
}

async function unlockIfSafe(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  registration: WorktreeRegistration,
): Promise<void> {
  if (registration.lockReason !== WORKTREE_LOCK_REASON) return;
  try {
    if (await holdsWorkOfItsOwn(host, registration)) return;
    await host.git.read(['worktree', 'unlock', registration.path], record.repoRoot);
  } catch (error) {
    host.warn(`left the worktree at ${registration.path} locked`, error);
  }
}

async function holdsWorkOfItsOwn(host: WorktreeHost, { adminDir }: WorktreeRegistration): Promise<boolean> {
  if (await operationInProgress(adminDir)) return true;
  const { work } = await checkSubmodules(host.git, undefined, adminDir);
  if (work) return true;
  const staged = await host.git.run(
    ['--git-dir', adminDir, 'diff-index', '--cached', '--quiet', '--ignore-submodules=none', 'HEAD'],
    adminDir,
  );
  return staged.exitCode !== 0;
}
