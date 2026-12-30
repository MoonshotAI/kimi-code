import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { isError2, ErrorCodes } from '#/errors';

import type { ProjectWorktreeRecord } from '../projectWorktrees';
import type { LossReport } from './lossCheck';
import { newBranchName } from './worktreeBranches';
import { cleanUp } from './worktreeCleanup';
import { stampOf } from './worktreeFiles';
import {
  claimRecord,
  endOperation,
  settingsOf,
  startOperation,
  updateClaimed,
  worktreeBusy,
  type WorktreeHost,
} from './worktreeHost';
import { pathKey } from './worktreePaths';
import {
  holdsBranch,
  ownNewBranch,
  prepareContents,
  rollBackCreation,
  throwIfCancelled,
  type Placement,
  type PlacementContext,
  type StartPoint,
} from './worktreePlacement';
import { refusalOf, removeWorktree } from './worktreeRemoval';
import { rescueAbandoned, settle } from './worktreeSettle';

const DAY_MS = 24 * 60 * 60_000;

export async function reuseSpare(
  host: WorktreeHost,
  context: PlacementContext,
  start: StartPoint,
): Promise<Placement | undefined> {
  if (start.existingBranch === true) return undefined;
  const repoKey = await pathKey(context.repoRoot);
  for (const spare of oldestFirst(await host.records.read(context.input.projectId))) {
    if ((await pathKey(spare.repoRoot)) !== repoKey) continue;
    throwIfCancelled(context.signal);
    try {
      const placement = await takeSpare(host, context, start, spare);
      if (placement !== undefined) return placement;
    } catch (error) {
      if (isError2(error) && error.code === ErrorCodes.WORKTREE_CANCELLED) throw error;
      host.warn(`could not reuse the worktree at ${spare.path}`, error);
    }
  }
  return undefined;
}

export async function trimSpares(host: WorktreeHost, projectId: string): Promise<void> {
  const settings = settingsOf(await host.requireProject(projectId));
  const spares = oldestFirst(await host.records.read(projectId));
  const surplus = Math.max(0, spares.length - settings.maxSpares);
  const expiry = host.now() - settings.spareTtlDays * DAY_MS;
  const expired = spares.filter((spare, index) => index < surplus || finishedAt(spare) < expiry);
  for (const spare of expired) await removeSpare(host, projectId, spare);
}

export async function removeSpare(
  host: WorktreeHost,
  projectId: string,
  spare: ProjectWorktreeRecord,
): Promise<boolean> {
  const { removed, error } = await removeWorktree(host, {
    projectId,
    worktreeId: spare.id,
    allow: 'nothing',
    saveCopies: true,
    automatic: true,
  });
  if (!removed) host.warn(`kept the spare worktree at ${spare.path}`, error);
  return removed;
}

export function oldestFirst(records: readonly ProjectWorktreeRecord[]): readonly ProjectWorktreeRecord[] {
  return records
    .filter((record) => record.state === 'spare')
    .toSorted((a, b) => finishedAt(a) - finishedAt(b));
}

function finishedAt(record: ProjectWorktreeRecord): number {
  return record.releasedAt ?? record.updatedAt;
}

async function takeSpare(
  host: WorktreeHost,
  context: PlacementContext,
  start: StartPoint,
  spare: ProjectWorktreeRecord,
): Promise<Placement | undefined> {
  const { input, repoRoot } = context;
  const { projectId } = input;
  const operation = startOperation(host, 'attach');
  let claimed: ProjectWorktreeRecord | undefined;
  let handedOver = false;
  try {
    claimed = await claimRecord(host, projectId, spare.id, operation, (current) =>
      current.state === 'spare' ? {} : worktreeBusy(current),
    );
    if (!(await reusable(host, claimed, await host.report(claimed)))) {
      await updateClaimed(host, projectId, claimed, await settle(host, claimed, await host.report(claimed)));
      return undefined;
    }
    claimed = await cleanUp(host, claimed, 'automatic');
    const report = await host.report(claimed);
    if (claimed.cleanup?.status === 'failed' || !(await reusable(host, claimed, report))) {
      await updateClaimed(host, projectId, claimed, await settle(host, claimed, report));
      return undefined;
    }
    const branch = start.branch ?? (await newBranchName(host.git, repoRoot));
    if ((await host.git.branchCommit(branch, repoRoot)) !== undefined) throw new Error(`The branch ${branch} exists.`);
    const head = report.registration!.head!;
    context.onStep?.('creating');
    claimed = await updateClaimed(host, projectId, claimed, {
      state: 'preparing',
      operation: { ...operation, startCommits: [start.commit, head] },
      threadId: input.threadId,
      sessionId: input.sessionId,
      lastThreadId: undefined,
      lastThreadTitle: input.threadTitle,
      branch,
      branchCreatedByApp: start.branchCreatedByApp,
      baseRef: start.baseRef,
      baseCommit: start.baseCommit,
      targetBranch: start.targetBranch,
      leftOnBranch: undefined,
      leftCommits: undefined,
      rescuedCommits: [...((await rescueAbandoned(host, claimed, report)) ?? []), ...(claimed.landedCommits ?? [])],
      landedCommits: undefined,
      releasedAt: undefined,
      cleanup: undefined,
      setup: undefined,
      includedFiles: undefined,
      sizeBytes: undefined,
    }, (other) => holdsBranch(other, repoRoot, branch));
    handedOver = true;
    await clearHarmlessFiles(host, claimed.path, report);
    claimed = await ownNewBranch(host, claimed, start.commit);
    await host.git.withHooks().read(['switch', '--no-overwrite-ignore', '--no-guess', branch], claimed.path);
    await host.worktrees.copyIncludedFiles(
      { sourceRoot: context.mainPath, worktreePath: claimed.path },
      context.signal === undefined ? {} : { signal: context.signal },
    );
    const notes = [...start.notes];
    const record = await prepareContents(host, context, start, claimed, notes, true);
    return { record, notes };
  } catch (error) {
    if (claimed !== undefined) {
      if (handedOver) await rollBackCreation(host, projectId, claimed);
      else await updateClaimed(host, projectId, claimed, { operation: undefined }).catch(() => {});
    }
    throw error;
  } finally {
    endOperation(operation);
  }
}

async function reusable(host: WorktreeHost, record: ProjectWorktreeRecord, report: LossReport): Promise<boolean> {
  return (
    report.folder === 'ok' &&
    report.registration?.head !== undefined &&
    !report.submodulesPresent &&
    refusalOf(record, report, 'nothing') === undefined &&
    !(await host.usedByOthers(record))
  );
}

async function clearHarmlessFiles(host: WorktreeHost, path: string, report: LossReport): Promise<void> {
  const tracked: string[] = [];
  for (const file of report.harmlessFiles) {
    if ((await stampOf(path, file.path)) !== file.sha256) {
      throw new Error(`${file.path} changed while the worktree was being reused.`);
    }
    const known = await host.git.run(['ls-files', '--error-unmatch', '--', `:(literal)${file.path}`], path);
    if (known.exitCode === 0) tracked.push(file.path);
    else await rm(join(path, file.path), { recursive: true, force: true });
  }
  if (tracked.length === 0) return;
  await host.git.read(['checkout', '-q', 'HEAD', '--', ...tracked.map((file) => `:(literal)${file}`)], path);
}
