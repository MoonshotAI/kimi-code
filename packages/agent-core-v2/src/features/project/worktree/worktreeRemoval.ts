import { writeFile } from 'node:fs/promises';

import { join } from 'pathe';

import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type {
  ProjectWorktreeRecord,
  ProjectWorktreeRemoval,
  WorktreeFileStamp,
  WorktreeRemovalAllowance,
} from '../projectWorktrees';
import {
  findRegistration,
  unmergedCommits,
  WORKTREE_LOCK_REASON,
  type LossReport,
  type WorktreeRegistration,
} from './lossCheck';
import { cleanUp } from './worktreeCleanup';
import { saveCopies } from './savedCopies';
import { createBranch, freeBranchName } from './worktreeBranches';
import {
  claimRecord,
  dropRecord,
  endOperation,
  startOperation,
  updateClaimed,
  type ReportOptions,
  type WorktreeHost,
} from './worktreeHost';
import { deleteMergedBranch, settle } from './worktreeSettle';
import { exists } from './worktreeSubmodules';

export interface RemoveWorktreeRequest {
  readonly projectId: string;
  readonly worktreeId: string;
  readonly allow: WorktreeRemovalAllowance;
  readonly saveCopies: boolean;
  readonly automatic?: boolean;
}

export async function removeWorktree(
  host: WorktreeHost,
  request: RemoveWorktreeRequest,
): Promise<ProjectWorktreeRemoval> {
  const { projectId, worktreeId, allow } = request;
  const operation = startOperation('remove');
  let claimed: ProjectWorktreeRecord | undefined;
  let savedTo: string | undefined;
  try {
    claimed = await claimRecord(host, projectId, worktreeId, operation, (record) =>
      record.state === 'in_use' || record.state === 'preparing' ? new Error(IN_USE) : {},
    );
    const cleanedBefore = claimed.cleanup?.at;
    const first = await host.report(claimed);
    const refusal = (await host.usedByOthers(claimed)) ? IN_USE : refusalOf(claimed, first, allow);
    if (refusal !== undefined) throw new Error(refusal);
    if ((first.files.length > 0 || first.autostash !== undefined) && request.saveCopies) {
      savedTo = await saveCopies(host.git, {
        savedDir: join(host.records.projectsDir, projectId, 'saved'),
        name: claimed.name,
        worktreePath: claimed.path,
        branch: claimed.branch,
        head: first.registration?.head,
        files: first.files,
        ...(first.autostash === undefined ? {} : { autostash: first.autostash }),
        savedAt: host.now(),
      });
    }
    if (first.autostash !== undefined && !request.saveCopies) await keepStash(host, claimed, first.autostash);
    const files = first.files.map(({ path, sha256 }) => ({ path, sha256 }));
    claimed = await updateClaimed(host, projectId, claimed, {
      state: 'removing',
      operation: { ...operation, removal: { allow, files, ...(savedTo === undefined ? {} : { savedTo }) } },
    });
    if (first.folder === 'ok') {
      claimed = await cleanUp(host, claimed, request.automatic === true ? 'automatic' : 'requested');
      if (claimed.cleanup?.status === 'failed' && claimed.cleanup.at !== cleanedBefore) {
        throw new Error('The cleanup script failed, so the worktree was kept.');
      }
    }
    await deleteChecked(host, claimed, { allow, files });
    await dropRecord(host, projectId, worktreeId);
    return { worktreeId, removed: true, ...(savedTo === undefined ? {} : { savedTo }) };
  } catch (error) {
    if (claimed !== undefined) await giveUp(host, projectId, claimed);
    return {
      worktreeId,
      removed: false,
      ...(savedTo === undefined ? {} : { savedTo }),
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    endOperation(operation);
  }
}

export async function finishRemoval(host: WorktreeHost, projectId: string, claimed: ProjectWorktreeRecord): Promise<void> {
  const removal = claimed.operation?.removal;
  try {
    if (removal === undefined) throw new Error('The removal had not started.');
    const registration = await findRegistration(host.git, claimed);
    const present = await exists(claimed.path);
    if (present && registration !== undefined) {
      await restoreGitFile(claimed.path, registration);
      await restoreIgnoreRules(host, claimed.path);
    }
    await deleteChecked(host, claimed, { allow: removal.allow, files: removal.files, ignoreDeletions: true });
    await dropRecord(host, projectId, claimed.id);
  } catch (error) {
    host.warn(`could not finish removing the worktree at ${claimed.path}`, error);
    await giveUp(host, projectId, claimed);
  }
}

export const IN_USE = 'This worktree is in use.';

export function refusalOf(
  record: ProjectWorktreeRecord,
  report: LossReport,
  allow: WorktreeRemovalAllowance,
): string | undefined {
  if (!report.checked) return `Could not check this worktree. ${report.error ?? ''}`.trim();
  if (report.lockedByOthers) return 'This worktree is locked by another program.';
  if (report.submoduleWork) return 'A submodule in this worktree has changes or commits that exist nowhere else.';
  if (allow === 'files') return undefined;
  if (report.mergeInProgress) return 'A merge, rebase or similar is in progress in this worktree.';
  if (report.files.length > 0) return `This worktree has ${report.files.length} uncommitted file(s).`;
  if (allow === 'unmerged') return undefined;
  const unmerged = unmergedCommits(report, record);
  return unmerged > 0 ? `This worktree has ${unmerged} commit(s) that are not merged.` : undefined;
}

export interface AllowedLoss extends ReportOptions {
  readonly allow: WorktreeRemovalAllowance;
  readonly files: readonly WorktreeFileStamp[];
  readonly keepBranch?: boolean;
}

export async function deleteChecked(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  { allow, files: allowedFiles, keepBranch, ...options }: AllowedLoss,
): Promise<void> {
  let report = await host.report(record, options);
  if (report.checked && report.commits.orphaned > 0) {
    const branch = await freeBranchName(host.git, record.repoRoot, record.name);
    await createBranch(host.git, record.repoRoot, branch, report.registration!.head!);
    report = await host.report(record, options);
    if (report.commits.orphaned > 0) throw new Error('Commits were added while the worktree was being removed.');
  }
  const refusal = refusalOf(record, report, allow);
  if (refusal !== undefined) throw new Error(refusal);
  const allowed = new Set(allowedFiles.map((file) => `${file.sha256}\0${file.path}`));
  const surprise = report.files.find((file) => !allowed.has(`${file.sha256}\0${file.path}`));
  if (surprise !== undefined) throw new Error(`${surprise.path} changed while the worktree was being removed.`);
  if (await host.usedByOthers(record)) throw new Error(IN_USE);

  if (report.registration !== undefined) {
    await unlock(host, record, report.registration);
    try {
      await host.worktrees.remove({
        repoRoot: record.repoRoot,
        path: record.path,
        deleteBranch: false,
        discard: { uncommittedFiles: report.gitVisibleChanges, uniqueCommits: Number.MAX_SAFE_INTEGER },
        force: report.gitNeedsForce,
        ownerProjectId: record.projectId,
      });
    } catch (error) {
      await lockWorktree(host, record).catch(() => {});
      throw error;
    }
  }
  if ((await findRegistration(host.git, record)) !== undefined || (await exists(record.path))) {
    throw new Error(`The folder ${record.path} could not be removed completely.`);
  }
  if (keepBranch === true) return;
  await deleteMergedBranch(host.git, record, report).catch((error: unknown) => {
    host.warn(`could not delete the merged branch ${record.branch ?? ''}`, error);
  });
}

export async function lockWorktree(host: WorktreeHost, record: ProjectWorktreeRecord): Promise<void> {
  await host.git.read(['worktree', 'lock', '--reason', WORKTREE_LOCK_REASON, record.path], record.repoRoot);
}

async function unlock(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  registration: WorktreeRegistration,
): Promise<void> {
  if (registration.lockReason !== WORKTREE_LOCK_REASON) return;
  await host.git.read(['worktree', 'unlock', record.path], record.repoRoot);
}

async function giveUp(host: WorktreeHost, projectId: string, claimed: ProjectWorktreeRecord): Promise<void> {
  try {
    if (claimed.state !== 'removing') {
      await updateClaimed(host, projectId, claimed, { operation: undefined });
      return;
    }
    const report = await host.report(claimed);
    if (host.isClosing() || !report.folderKnown) return;
    await updateClaimed(host, projectId, claimed, await settle(host, claimed, report));
  } catch (error) {
    host.warn(`could not restore the record of the worktree at ${claimed.path}`, error);
  }
}

async function keepStash(host: WorktreeHost, record: ProjectWorktreeRecord, commit: string): Promise<void> {
  const message = `kimi: put aside by a rebase in ${record.name}`;
  await host.git.read(['stash', 'store', '-m', message, commit], record.repoRoot);
}

async function restoreGitFile(path: string, registration: WorktreeRegistration): Promise<void> {
  if (await exists(join(path, '.git'))) return;
  await writeFile(join(path, '.git'), `gitdir: ${registration.adminDir}\n`);
}

async function restoreIgnoreRules(host: WorktreeHost, path: string): Promise<void> {
  const deleted = splitNul(await host.git.read(['ls-files', '-d', '-z', '--', ':(glob)**/.gitignore'], path));
  if (deleted.length === 0) return;
  await host.git.read(['checkout', '-q', 'HEAD', '--', ...deleted.map((file) => `:(literal)${file}`)], path);
}
