import type { ProjectWorktreeRecord } from '../projectWorktrees';
import type { LossReport } from './lossCheck';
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
  for (const listed of await host.records.read(projectId)) {
    let record: ProjectWorktreeRecord | undefined = listed;
    for (let attempt = 0; record !== undefined && attempt < RECOVERY_ATTEMPTS_PER_RECORD; attempt++) {
      if (operationAlive(record.operation)) break;
      if (record.state === 'spare' && record.operation === undefined && (await host.looksIntact(record))) break;
      try {
        if (!(await recoverRecord(host, projectId, record, await isOrphan(record)))) break;
      } catch (error) {
        host.warn(`could not recover the worktree at ${record.path}`, error);
        break;
      }
      record = (await host.records.read(projectId)).find((candidate) => candidate.id === listed.id);
    }
  }
}

const RECOVERY_ATTEMPTS_PER_RECORD = 3;

async function recoverRecord(
  host: WorktreeHost,
  projectId: string,
  record: ProjectWorktreeRecord,
  orphan: boolean,
): Promise<boolean> {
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
    let stored = undefined as ProjectWorktreeRecord | undefined;
    const claimed = await claimRecord(host, projectId, record.id, operation, (current) => {
      changedMeanwhile = current.updatedAt !== record.updatedAt || current.state !== record.state;
      stored = current;
      return {};
    });
    if (changedMeanwhile) {
      await updateClaimed(host, projectId, claimed, { operation: stored?.operation, updatedAt: stored?.updatedAt });
      return true;
    }
    if (claimed.state === 'preparing') {
      await rollBackCreation(host, projectId, claimed);
      return false;
    }
    if (claimed.state === 'removing') {
      await finishRemoval(host, projectId, claimed);
      return false;
    }
    const report = await host.report(claimed);
    await updateClaimed(host, projectId, claimed, await recoveredState(host, claimed, report, record, orphan));
    const { registration } = report;
    if (registration?.marker === claimed.id && registration.lockReason === undefined) await lockWorktree(host, claimed);
    return false;
  } finally {
    endOperation(operation);
  }
}

async function recoveredState(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  report: LossReport,
  before: ProjectWorktreeRecord,
  orphan: boolean,
): Promise<RecordPatch> {
  const held = record.threadId !== undefined && !orphan && before.operation?.kind !== 'release';
  if (!held) return settle(host, record, report);
  const { updatedAt } = before;
  if (!report.folderKnown) return { operation: undefined, updatedAt };
  if (report.folder === 'ok') return { state: 'in_use', attention: undefined, operation: undefined, updatedAt };
  return { state: 'attention', attention: report.folder, operation: undefined, updatedAt };
}
