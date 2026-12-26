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
import {
  checkoutOfBranch,
  findRegistration,
  markWorktree,
  WORKTREE_LOCK_REASON,
  type LossReport,
} from './lossCheck';
import { carryUncommitted } from './savedCopies';
import { appBranchName, attachHead, createBranch, deleteBranch, freeBranchName, isAppBranch } from './worktreeBranches';
import { checkCommits } from './worktreeCommits';
import { readChangedFiles } from './worktreeFiles';
import {
  claimRecord,
  dropRecord,
  endOperation,
  startOperation,
  updateClaimed,
  worktreeBusy,
  type WorktreeHost,
} from './worktreeHost';
import { resolveExisting } from './worktreePaths';
import { deleteChecked, finishDiscard, releaseMissingBranch } from './worktreeRemoval';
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
  const holder = await holderOfBranch(host, input.projectId, repoRoot, branch);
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

async function holderOfBranch(
  host: WorktreeHost,
  projectId: string,
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  const holder = await checkoutOfBranch(host.git, repoRoot, branch);
  return holder ?? (await host.records.read(projectId)).find((record) => holdsBranch(record, repoRoot, branch))?.path;
}

export function holdsBranch(record: ProjectWorktreeRecord, repoRoot: string, branch: string): boolean {
  return record.branch === branch && record.repoRoot === repoRoot && HOLDING_STATES.has(record.state);
}

const HOLDING_STATES: ReadonlySet<ProjectWorktreeRecord['state']> = new Set(['preparing', 'in_use']);

async function withOwnBranch(
  host: WorktreeHost,
  context: PlacementContext,
  start: StartPoint,
): Promise<StartPoint> {
  const { projectId } = context.input;
  if (start.branch === undefined) return start;
  const holder = await holderOfBranch(host, projectId, context.repoRoot, start.branch);
  if (holder === undefined) return start;
  const { branch: taken, existingBranch: _existingBranch, ...rest } = start;
  return {
    ...rest,
    branchCreatedByApp: true,
    notes: [
      ...start.notes,
      `The branch ${taken} is already used in ${holder}, so this worktree has a new branch from the same commit.`,
    ],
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
  const branch = start.branch ?? (await appBranchName(host.git, repoRoot, name));
  const operation = startOperation(host, 'create', { startCommits: [start.commit] });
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
  let recorded = false;
  try {
    recorded = await host.records.mutate(input.projectId, (records) => {
      if (records.some((other) => holdsBranch(other, repoRoot, branch))) return { result: false };
      return { records: [...records, record], result: true };
    });
    if (!recorded) return await createWorktree(host, context, await withOwnBranch(host, context, start));
    onStep?.('creating');
    if (start.existingBranch !== true) record = await ownNewBranch(host, record, start.commit);
    await host.worktrees.create(
      { cwd: mainPath, dir: parent, name, base: start.commit, lockReason: WORKTREE_LOCK_REASON },
      { signal },
    );
    await markWorktree(host.git, record);
    if ((await host.git.branchCommit(branch, repoRoot)) !== start.commit) {
      throw new Error(`The branch ${branch} moved while its worktree was being made.`);
    }
    await attachHead(host.git, record.path, branch);
    record = await prepareContents(host, context, start, record, notes, false);
    return { record, notes };
  } catch (error) {
    if (recorded) await rollBackCreation(host, input.projectId, record);
    throw error;
  } finally {
    endOperation(operation);
  }
}

export async function ownNewBranch(
  host: WorktreeHost,
  record: ProjectWorktreeRecord,
  commit: string,
): Promise<ProjectWorktreeRecord> {
  const name = record.branch!;
  await createBranch(host.git, record.repoRoot, name, commit);
  return updateClaimed(host, record.projectId, record, {
    operation: { ...record.operation!, createdBranch: { name, commit } },
  });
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
  let setup: WorktreeScriptRun | undefined;
  try {
    setup = await host.scriptFiles.run(record, 'setup', {
      mainPath,
      reused,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    const includedFiles = await filesFromSetup(host, record.path, carried);
    await updateClaimed(host, input.projectId, record, { includedFiles }).catch(() => {});
    throw error;
  }
  if (setup?.status === 'failed') notes.push(setupFailureNote(setup));
  const includedFiles = await filesFromSetup(host, record.path, carried);
  if (signal?.aborted === true) {
    await updateClaimed(host, input.projectId, record, { includedFiles }).catch(() => {});
  }
  throwIfCancelled(signal);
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
  claimed: ProjectWorktreeRecord,
): Promise<void> {
  if (host.isClosing()) return;
  const { path, repoRoot } = claimed;
  let record = claimed;
  try {
    const stored = (await host.records.read(projectId)).find((candidate) => candidate.id === claimed.id);
    record = stored ?? claimed;
    const discarded = await finishDiscard(host, record);
    const startCommits = record.operation?.startCommits ?? [record.baseCommit];
    const registration = await findRegistration(host.git, record);
    if (registration === undefined) {
      if (await exists(path)) {
        if ((await readdir(path)).length > 0) throw new Error('The folder still holds files.');
        await rmdir(path);
      }
    } else {
      if (registration.head !== undefined && !startCommits.includes(registration.head)) {
        throw new Error('It has commits of its own.');
      }
      await deleteChecked(host, record, { allow: 'unmerged', files: [], keepBranch: true, mainCopiesAreHarmless: true, ignoreDeletions: discarded });
    }
    await deleteCreatedBranch(host, projectId, record);
    await dropRecord(host, projectId, record.id);
  } catch (error) {
    host.warn(`could not undo the unfinished worktree at ${path}`, error);
    if (host.isClosing() || error instanceof EnvironmentError) return;
    await keepUnfinished(host, projectId, record).catch((failure: unknown) => {
      host.warn(`could not keep a record of the worktree at ${path} in ${repoRoot}`, failure);
    });
  }
}

async function keepUnfinished(host: WorktreeHost, projectId: string, record: ProjectWorktreeRecord): Promise<void> {
  await finishDiscard(host, record);
  const settled = await settle(host, record, await host.report(record));
  await updateClaimed(host, projectId, record, settled);
}

async function deleteCreatedBranch(
  host: WorktreeHost,
  projectId: string,
  record: ProjectWorktreeRecord,
): Promise<void> {
  const created = record.operation?.createdBranch;
  if (created === undefined) return;
  const { repoRoot } = record;
  if ((await host.git.branchCommit(created.name, repoRoot)) !== created.commit) return;
  const others = (await host.records.read(projectId)).filter((other) => other.id !== record.id);
  if (others.some((other) => other.repoRoot === repoRoot && other.branch === created.name)) return;
  if ((await checkoutOfBranch(host.git, repoRoot, created.name)) !== undefined) return;
  await deleteBranch(host.git, repoRoot, created.name, created.commit);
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
  const operation = startOperation(host, 'attach');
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
      if (report.registration !== undefined) await releaseMissingBranch(host, claimed, report.registration);
      return undefined;
    }
    if (report.folder !== 'ok') {
      await updateClaimed(host, input.projectId, claimed, await settle(host, claimed, report));
      return undefined;
    }
    const branch = await reattachBranch(host, context, claimed, report, { hooks: true });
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
      leftCommits: undefined,
      rescuedCommits: [...(claimed.rescuedCommits ?? []), ...(claimed.landedCommits ?? [])],
      landedCommits: undefined,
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
  options: { readonly hooks: boolean },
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
    if (await switchTo(host, path, ['-c', fresh, target.commit], options)) {
      return { branch: fresh, branchCreatedByApp: true, baseRef: target.ref, baseCommit: target.commit };
    }
  }
  const tip = report.commits.branchTip;
  if (branch !== undefined && tip !== undefined && (await checkoutOfBranch(git, repoRoot, branch)) === undefined) {
    if (tip === head) {
      await attachHead(git, path, branch);
      return {};
    }
    if (clean && (await switchTo(host, path, [branch], options))) return {};
  }
  const fresh = await freeBranchName(git, repoRoot, record.name);
  await createBranch(git, repoRoot, fresh, head);
  await attachHead(git, path, fresh);
  return { branch: fresh, branchCreatedByApp: true };
}

async function switchTo(
  host: WorktreeHost,
  path: string,
  args: readonly string[],
  options: { readonly hooks: boolean },
): Promise<boolean> {
  const git = options.hooks ? host.git.withHooks() : host.git;
  const switched = await git.run(['switch', '--no-overwrite-ignore', '--no-guess', ...args], path);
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
  const landedCommits = record?.landedCommits ?? [];
  const commits = await checkCommits(git, { repoRoot, branch, targetBranch, baseCommit, landedCommits });
  if (commits.unmerged === 0) return fromTarget(`Your earlier work on ${branch} is merged.`);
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
    if (!needsBranch) return name;
    const branch = await appBranchName(host.git, repoRoot, name);
    if ((await host.git.branchCommit(branch, repoRoot)) === undefined) return name;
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
