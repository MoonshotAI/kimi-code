import type { ProjectWorktreeRecord } from '../projectWorktrees';
import { findRegistration } from './lossCheck';
import {
  claimRecord,
  endOperation,
  operationAlive,
  startOperation,
  updateClaimed,
  type RecordPatch,
  type WorktreeHost,
} from './worktreeHost';
import { rollBackCreation } from './worktreePlacement';
import { finishRemoval, lockWorktree } from './worktreeRemoval';
import { settle } from './worktreeSettle';

export async function recoverWorktrees(
  host: WorktreeHost,
  projectId: string,
  isOrphan: (record: ProjectWorktreeRecord) => Promise<boolean>,
): Promise<void> {
  for (const record of await host.records.read(projectId)) {
    if (operationAlive(record.operation)) continue;
    try {
      await recoverRecord(host, projectId, record, await isOrphan(record));
    } catch (error) {
      host.warn(`could not recover the worktree at ${record.path}`, error);
    }
  }
}

async function recoverRecord(
  host: WorktreeHost,
  projectId: string,
  record: ProjectWorktreeRecord,
  orphan: boolean,
): Promise<void> {
  const interrupted = record.operation;
  const operation = startOperation(host, interrupted?.kind ?? 'release', {
    ...(interrupted?.removal === undefined ? {} : { removal: interrupted.removal }),
    ...(interrupted?.createdBranch === undefined ? {} : { createdBranch: interrupted.createdBranch }),
    ...(interrupted?.trash === undefined ? {} : { trash: interrupted.trash }),
    ...(interrupted?.discarded === undefined ? {} : { discarded: interrupted.discarded }),
    ...(interrupted?.startCommits === undefined ? {} : { startCommits: interrupted.startCommits }),
  });
  try {
    let changedMeanwhile = false;
    const claimed = await claimRecord(host, projectId, record.id, operation, (current) => {
      changedMeanwhile = current.updatedAt !== record.updatedAt || current.state !== record.state;
      return changedMeanwhile ? { operation: current.operation } : {};
    });
    if (changedMeanwhile) {
      await updateClaimed(host, projectId, claimed, { operation: undefined });
      return;
    }
    if (claimed.state === 'preparing') return await rollBackCreation(host, projectId, claimed);
    if (claimed.state === 'removing') return await finishRemoval(host, projectId, claimed);
    await updateClaimed(host, projectId, claimed, await recoveredState(host, claimed, record, orphan));
    await lockAgain(host, claimed);
  } finally {
    endOperation(operation);
  }
}

async function recoveredState(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  before: ProjectWorktreeRecord,
  orphan: boolean,
): Promise<RecordPatch> {
  const report = await host.report(record);
  const held = record.threadId !== undefined && !orphan && before.operation?.kind !== 'release';
  if (!held) return settle(host, record, report);
  const { updatedAt } = before;
  if (!report.folderKnown) return { operation: undefined, updatedAt };
  if (report.folder === 'ok') return { state: 'in_use', attention: undefined, operation: undefined, updatedAt };
  return { state: 'attention', attention: report.folder, operation: undefined, updatedAt };
}

async function lockAgain(host: WorktreeHost, record: ProjectWorktreeRecord): Promise<void> {
  const registration = await findRegistration(host.git, record);
  if (registration?.marker === record.id && registration.lockReason === undefined) await lockWorktree(host, record);
}
