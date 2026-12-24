import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rmdir } from 'node:fs/promises';

import { isAbsolute, join } from 'pathe';

import { EnvironmentError } from '#/environment/environmentRegistry';
import { Error2, ErrorCodes } from '#/errors';
import { generateWorktreeName } from '#/features/worktree/app/worktreeName';

import type { ThreadWaitReason, ThreadWorkspace } from '../projectTypes';
import type {
  AcquireWorktreeInput,
  AcquireWorktreeOptions,
  ProjectWorktreeRecord,
  WorktreeFileStamp,
  WorktreeScriptRun,
} from '../projectWorktrees';
import { checkoutOfBranch, findRegistration, type LossReport } from './lossCheck';
import { carryUncommitted } from './savedCopies';
import { attachHead, createBranch, deleteBranch, freeBranchName, isAppBranch } from './worktreeBranches';
import { checkCommits } from './worktreeCommits';
import { readChangedFiles } from './worktreeFiles';
import {
  claimRecord,
  dropRecord,
  endOperation,
  patchRecord,
  startOperation,
  updateClaimed,
  worktreeBusy,
  type WorktreeHost,
} from './worktreeHost';
import { resolveExisting } from './worktreePaths';
import { lockWorktree, removeWorktree } from './worktreeRemoval';
import { settle } from './worktreeSettle';
import { exists } from './worktreeSubmodules';

const NAME_ATTEMPTS = 20;

type WorktreeWorkspace = Extract<ThreadWorkspace, { readonly kind: 'worktree' }>;

export interface PlacementContext {
  readonly input: AcquireWorktreeInput;
  readonly mainPath: string;
  readonly repoRoot: string;
  readonly headBranch?: string;
  readonly headCommit: string;
  readonly dirtyFiles: number;
  readonly dir: string;
  readonly signal?: AbortSignal;
  readonly onStep?: AcquireWorktreeOptions['onStep'];
}

export type RepositoryHead = Pick<PlacementContext, 'repoRoot' | 'headBranch' | 'headCommit'>;

export interface Placement {
  readonly record: ProjectWorktreeRecord;
  readonly notes: readonly string[];
}

export interface StartPoint {
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly targetBranch: string;
  readonly commit: string;
  readonly branch?: string;
  readonly existingBranch?: boolean;
  readonly branchCreatedByApp: boolean;
  readonly carry: boolean;
  readonly notes: readonly string[];
}

export function workspaceOf(record: ProjectWorktreeRecord): WorktreeWorkspace {
  return {
    kind: 'worktree',
    worktreeId: record.id,
    path: record.path,
    ...(record.branch === undefined ? {} : { branch: record.branch }),
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    link: 'attached',
  };
}

export async function newStartPoint(host: WorktreeHost, context: PlacementContext): Promise<StartPoint> {
  const { input, mainPath, repoRoot, headBranch, headCommit, dirtyFiles } = context;
  const base = input.base?.trim();
  const baseCommit = base === undefined || base === '' ? headCommit : await host.git.commitOf(base, mainPath);
  if (baseCommit === undefined) {
    throw new Error2(ErrorCodes.WORKTREE_BASE_NOT_FOUND, `"${base}" is not a commit, branch or tag in this repository.`, {
      details: { base },
    });
  }
  const baseRef = base === undefined || base === '' ? (headBranch ?? 'HEAD') : base;
  const carry = input.includeUncommitted === true && dirtyFiles > 0;
  const notes =
    dirtyFiles > 0 && !carry
      ? [
          `This worktree starts from ${baseRef} at ${baseCommit.slice(0, 7)}. The ${files(dirtyFiles)} with uncommitted changes in the main folder ${dirtyFiles === 1 ? 'is' : 'are'} not included.`,
        ]
      : [];
  const start = { baseRef, baseCommit, targetBranch: headBranch ?? '', carry, notes };
  const branch = input.branch?.trim();
  if (branch === undefined || branch === '') return { ...start, commit: baseCommit, branchCreatedByApp: true };

  await requireValidBranch(host, branch, mainPath);
  const tip = await host.git.branchCommit(branch, repoRoot);
  if (tip === undefined) return { ...start, commit: baseCommit, branch, branchCreatedByApp: false };
  const holder = await checkoutOfBranch(host.git, repoRoot, branch);
  const existing = { ...start, commit: tip, carry: false };
  if (holder === undefined) {
    return {
      ...existing,
      branch,
      existingBranch: true,
      branchCreatedByApp: false,
      notes: [`The branch ${branch} existed already, so this worktree continues it at ${tip.slice(0, 7)}.`],
    };
  }
  return {
    ...existing,
    branchCreatedByApp: true,
    notes: [`The branch ${branch} is open in ${holder}, so this worktree has a new branch from the same commit.`],
  };
}

export async function createWorktree(
  host: WorktreeHost,
  context: PlacementContext,
  start: StartPoint,
): Promise<Placement> {
  const { input, repoRoot, mainPath, signal, onStep } = context;
  throwIfCancelled(signal);
  const parent = await prepareParent(context.dir);
  const name = await freeName(host, repoRoot, parent, start.branch === undefined);
  const branch = start.branch ?? `kimi/${name}`;
  const operation = startOperation('create', {
    startCommits: [start.commit],
    ...(start.existingBranch === true ? { keepBranch: true } : {}),
  });
  const now = host.now();
  let record: ProjectWorktreeRecord = {
    id: `wt-${randomBytes(4).toString('hex')}`,
    projectId: input.projectId,
    path: join(parent, name),
    repoRoot,
    name,
    branch,
    branchCreatedByApp: start.branchCreatedByApp,
    baseRef: start.baseRef,
    baseCommit: start.baseCommit,
    targetBranch: start.targetBranch,
    state: 'preparing',
    sessionId: input.sessionId,
    threadId: input.threadId,
    lastThreadTitle: input.threadTitle,
    operation,
    createdAt: now,
    updatedAt: now,
  };
  const notes = [...start.notes];
  try {
    await host.records.mutate(input.projectId, (records) => ({ records: [...records, record], result: undefined }));
    onStep?.('creating');
    await host.worktrees.create(
      {
        cwd: mainPath,
        dir: parent,
        name,
        base: start.commit,
        ...(start.existingBranch === true ? {} : { branch }),
      },
      { signal },
    );
    if (start.existingBranch === true) {
      if ((await host.git.branchCommit(branch, repoRoot)) !== start.commit) {
        throw new Error(`The branch ${branch} moved while its worktree was being made.`);
      }
      await attachHead(host.git, record.path, branch);
    }
    await lockWorktree(host, record);
    record = await prepareContents(host, context, start, record, notes, false);
    return { record, notes };
  } catch (error) {
    await rollBackCreation(host, input.projectId, record);
    throw error;
  } finally {
    endOperation(operation);
  }
}

export async function prepareContents(
  host: WorktreeHost,
  context: PlacementContext,
  start: StartPoint,
  record: ProjectWorktreeRecord,
  notes: string[],
  reused: boolean,
): Promise<ProjectWorktreeRecord> {
  const { mainPath, signal, onStep, input } = context;
  let carried: readonly string[] = [];
  if (start.carry) {
    const outcome = await carryUncommitted(host.git, mainPath, record.path);
    carried = outcome.files;
    notes.push(
      outcome.applied
        ? `The main folder's uncommitted changes (${files(outcome.files.length)}) were copied into this worktree. The main folder still has them too.`
        : `The main folder's uncommitted changes do not fit on ${start.baseRef} at ${start.baseCommit.slice(0, 7)} and were not copied.`,
    );
  }
  if ((await host.scriptFiles.approved(input.projectId, 'setup')).status === 'approved') onStep?.('setup');
  const setup = await host.scriptFiles.run(record, 'setup', {
    mainPath,
    reused,
    ...(signal === undefined ? {} : { signal }),
  });
  if (setup?.status === 'failed') notes.push(setupFailureNote(setup));
  throwIfCancelled(signal);
  const includedFiles = await filesFromSetup(host, record.path, carried);
  return updateClaimed(host, input.projectId, record, {
    state: 'in_use',
    operation: undefined,
    includedFiles,
    setup,
  });
}

function setupFailureNote(setup: WorktreeScriptRun): string {
  const code = setup.exitCode === undefined ? '' : ` (exit code ${setup.exitCode})`;
  return `The project's setup script failed in this worktree${code}. The end of its output:\n${setup.outputTail ?? '(none)'}`;
}

export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error2(ErrorCodes.WORKTREE_CANCELLED, 'Worktree operation cancelled.');
}

async function filesFromSetup(
  host: WorktreeHost,
  path: string,
  carried: readonly string[],
): Promise<readonly WorktreeFileStamp[] | undefined> {
  const work = new Set(carried);
  try {
    const present = await readChangedFiles(host.git, path);
    return present.filter((file) => !work.has(file.path)).map(({ path: file, sha256 }) => ({ path: file, sha256 }));
  } catch (error) {
    host.warn(`could not list the prepared files in ${path}`, error);
    return undefined;
  }
}

export async function rollBackCreation(
  host: WorktreeHost,
  projectId: string,
  record: ProjectWorktreeRecord,
): Promise<void> {
  const { repoRoot, path, branch } = record;
  const startCommits = record.operation?.startCommits ?? [record.baseCommit];
  try {
    const registration = await findRegistration(host.git, record);
    if (registration !== undefined) {
      if (registration.head !== undefined && !startCommits.includes(registration.head)) {
        throw new Error('It has commits of its own.');
      }
      await host.git.run(['worktree', 'unlock', path], repoRoot);
      await host.git.read(['worktree', 'remove', '--force', '--force', path], repoRoot);
    }
    if (await exists(path)) {
      if ((await readdir(path)).length > 0) throw new Error('The folder still holds files.');
      await rmdir(path);
    }
    if (branch !== undefined && record.operation?.keepBranch !== true) {
      const tip = await host.git.branchCommit(branch, repoRoot);
      if (tip !== undefined && startCommits.includes(tip)) await deleteBranch(host.git, repoRoot, branch, tip);
    }
    await dropRecord(host, projectId, record.id);
  } catch (error) {
    host.warn(`could not undo the unfinished worktree at ${path}`, error);
    if (host.isClosing() || error instanceof EnvironmentError) return;
    await host.records
      .mutate(projectId, (records) => ({
        records: records.map((candidate) =>
          candidate.id === record.id
            ? patchRecord(
                candidate,
                { state: 'attention', attention: 'broken', operation: undefined, threadId: undefined, sessionId: undefined },
                host.now(),
              )
            : candidate,
        ),
        result: undefined,
      }))
      .catch(() => {});
  }
}

export async function reopenWorktree(
  host: WorktreeHost,
  context: PlacementContext,
  previous: WorktreeWorkspace,
  makeRoom: () => Promise<ThreadWaitReason | undefined>,
): Promise<Placement | ThreadWaitReason> {
  const { input } = context;
  const records = await host.records.read(input.projectId);
  const record = records.find((candidate) => candidate.id === previous.worktreeId && belongsTo(candidate, input));
  if (record !== undefined) {
    const continued = await continueInPlace(host, context, record);
    if (continued !== undefined) return continued;
  }
  const wait = await makeRoom();
  return wait ?? createWorktree(host, context, await reopenedStartPoint(host, context, previous, record));
}

function belongsTo(record: ProjectWorktreeRecord, input: AcquireWorktreeInput): boolean {
  if (record.threadId !== undefined) return record.threadId === input.threadId && record.sessionId === input.sessionId;
  return record.lastThreadId === input.threadId;
}

async function continueInPlace(
  host: WorktreeHost,
  context: PlacementContext,
  record: ProjectWorktreeRecord,
): Promise<Placement | undefined> {
  const { input } = context;
  const operation = startOperation('attach');
  let claimed: ProjectWorktreeRecord | undefined;
  try {
    claimed = await claimRecord(host, input.projectId, record.id, operation, (current) =>
      belongsTo(current, input) ? {} : worktreeBusy(current),
    );
    const report = await host.report(claimed);
    if (report.folder === 'offline' || !report.folderKnown) {
      throw new Error2(ErrorCodes.WORKTREE_GIT_FAILED, `The folder ${claimed.path} is not available right now.`, {
        details: { path: claimed.path },
      });
    }
    if (report.folder === 'missing') {
      await updateClaimed(host, input.projectId, claimed, await settle(host, claimed, report));
      await removeWorktree(host, {
        projectId: input.projectId,
        worktreeId: claimed.id,
        allow: 'unmerged',
        saveCopies: false,
      });
      return undefined;
    }
    if (report.folder !== 'ok') {
      await updateClaimed(host, input.projectId, claimed, await settle(host, claimed, report));
      return undefined;
    }
    const branch = await reattachBranch(host, context, claimed, report);
    const attached = await updateClaimed(host, input.projectId, claimed, {
      ...branch,
      state: 'in_use',
      operation: undefined,
      threadId: input.threadId,
      sessionId: input.sessionId,
      lastThreadTitle: input.threadTitle,
      keptReason: undefined,
      attention: undefined,
      leftOnBranch: undefined,
      releasedAt: undefined,
    });
    return { record: attached, notes: [] };
  } catch (error) {
    if (claimed !== undefined) {
      await updateClaimed(host, input.projectId, claimed, { operation: undefined }).catch(() => {});
    }
    throw error;
  } finally {
    endOperation(operation);
  }
}

export type BranchPatch = Partial<
  Pick<ProjectWorktreeRecord, 'branch' | 'branchCreatedByApp' | 'baseRef' | 'baseCommit'>
>;

export async function reattachBranch(
  host: WorktreeHost,
  context: RepositoryHead,
  record: ProjectWorktreeRecord,
  report: LossReport,
): Promise<BranchPatch> {
  const { git } = host;
  const { repoRoot, path, branch } = record;
  const head = report.registration?.head;
  const current = report.registration?.branch;
  if (report.mergeInProgress || head === undefined || !report.checked) return {};
  if (current !== undefined) return current === branch ? {} : { branch: current, branchCreatedByApp: false };

  const clean = report.files.length === 0;
  if (clean && report.commits.unmerged === 0) {
    const target = await targetOf(host, context, record.targetBranch);
    const fresh = await freeBranchName(git, repoRoot, record.name);
    if (await switchTo(host, path, ['-c', fresh, target.commit])) {
      return { branch: fresh, branchCreatedByApp: true, baseRef: target.ref, baseCommit: target.commit };
    }
  }
  const tip = report.commits.branchTip;
  if (branch !== undefined && tip !== undefined && (await checkoutOfBranch(git, repoRoot, branch)) === undefined) {
    if (tip === head) {
      await attachHead(git, path, branch);
      return {};
    }
    if (clean && (await switchTo(host, path, [branch]))) return {};
  }
  const fresh = await freeBranchName(git, repoRoot, record.name);
  await createBranch(git, repoRoot, fresh, head);
  await attachHead(git, path, fresh);
  return { branch: fresh, branchCreatedByApp: true };
}

async function switchTo(host: WorktreeHost, path: string, args: readonly string[]): Promise<boolean> {
  const switched = await host.git.run(['switch', '--no-overwrite-ignore', '--no-guess', ...args], path);
  return switched.exitCode === 0;
}

async function reopenedStartPoint(
  host: WorktreeHost,
  context: PlacementContext,
  previous: WorktreeWorkspace,
  record: ProjectWorktreeRecord | undefined,
): Promise<StartPoint> {
  const { git } = host;
  const { repoRoot, headBranch } = context;
  const targetBranch = record?.targetBranch ?? headBranch ?? '';
  const branch = record?.branch ?? previous.branch;
  const tip = branch === undefined ? undefined : await git.branchCommit(branch, repoRoot);
  const fromTarget = async (note: string): Promise<StartPoint> => {
    const target = await targetOf(host, context, targetBranch);
    return {
      baseRef: target.ref,
      baseCommit: target.commit,
      targetBranch,
      commit: target.commit,
      branchCreatedByApp: true,
      carry: false,
      notes: [`${note} You work in a new worktree that starts from ${target.ref} at ${target.commit.slice(0, 7)}.`],
    };
  };
  if (branch === undefined || tip === undefined) {
    return fromTarget('Your earlier worktree and its branch are gone; its commits were merged, or the branch was deleted.');
  }
  const { baseRef, baseCommit } = previous;
  const commits = await checkCommits(git, { repoRoot, branch, targetBranch, baseCommit });
  if (commits.branchMerged) return fromTarget(`Your earlier work on ${branch} is merged.`);
  const kept = { baseRef, baseCommit, targetBranch, commit: tip, carry: false };
  const holder = await checkoutOfBranch(git, repoRoot, branch);
  if (holder === undefined) {
    return {
      ...kept,
      branch,
      existingBranch: true,
      branchCreatedByApp: record?.branchCreatedByApp ?? isAppBranch(branch),
      notes: [`Your earlier worktree was removed. This new one continues your branch ${branch}; only committed work is in it.`],
    };
  }
  return {
    ...kept,
    branchCreatedByApp: true,
    notes: [
      `Your earlier worktree was removed and its branch ${branch} is now open in ${holder}. This new worktree has a new branch from the same commit.`,
    ],
  };
}

async function targetOf(
  host: WorktreeHost,
  context: RepositoryHead,
  targetBranch: string,
): Promise<{ readonly ref: string; readonly commit: string }> {
  const commit = targetBranch === '' ? undefined : await host.git.branchCommit(targetBranch, context.repoRoot);
  if (commit !== undefined) return { ref: targetBranch, commit };
  return { ref: context.headBranch ?? 'HEAD', commit: context.headCommit };
}

async function prepareParent(dir: string): Promise<string> {
  if (!isAbsolute(dir)) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `The worktrees folder must be an absolute path: ${dir}`);
  }
  await mkdir(dir, { recursive: true });
  return (await resolveExisting(dir)).path;
}

async function freeName(
  host: WorktreeHost,
  repoRoot: string,
  parent: string,
  needsBranch: boolean,
): Promise<string> {
  for (let attempt = 0; attempt < NAME_ATTEMPTS; attempt++) {
    const name = generateWorktreeName(new Date(host.now()));
    if (await exists(join(parent, name))) continue;
    if (needsBranch && (await host.git.branchCommit(`kimi/${name}`, repoRoot)) !== undefined) continue;
    return name;
  }
  throw new Error2(ErrorCodes.WORKTREE_ALREADY_EXISTS, `Could not find a free name for a worktree in ${parent}.`);
}

async function requireValidBranch(host: WorktreeHost, branch: string, cwd: string): Promise<void> {
  const checked = await host.git.run(['check-ref-format', '--branch', branch], cwd);
  if (checked.exitCode === 0 && !branch.startsWith('-') && !branch.startsWith('@{')) return;
  throw new Error2(ErrorCodes.REQUEST_INVALID, `"${branch}" is not a valid branch name.`, { details: { branch } });
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}
