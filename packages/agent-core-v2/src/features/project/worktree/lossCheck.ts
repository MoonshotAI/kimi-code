import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';

import { dirname, isAbsolute, join, resolve } from 'pathe';

import { parseWorktreeList } from '#/features/worktree/app/worktreePorcelain';

import type { ProjectWorktreeRecord, WorktreeAttention, WorktreeLossCheck } from '../projectWorktrees';
import type { ProjectGit } from './projectGit';
import { checkCommits, type CommitCheck } from './worktreeCommits';
import { DELETED_FILE, readChangedFiles, stampOf, type ChangedFile } from './worktreeFiles';
import { comparablePath, isMissingError, pathKey } from './worktreePaths';
import { checkSubmodules, exists } from './worktreeSubmodules';

export const WORKTREE_LOCK_REASON = 'Kimi Code project worktree';

const MARKER_FILE = 'kimi-project-worktree';

const IN_PROGRESS_ENTRIES = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
];

export type WorktreeFolder = 'ok' | WorktreeAttention;

export interface WorktreeRegistration {
  readonly path: string;
  readonly adminDir: string;
  readonly head?: string;
  readonly branch?: string;
  readonly lockReason?: string;
  readonly marker?: string;
}

export interface LossReport {
  readonly worktreeId: string;
  readonly folder: WorktreeFolder;
  readonly folderKnown: boolean;
  readonly checked: boolean;
  readonly error?: string;
  readonly files: readonly ChangedFile[];
  readonly harmlessFiles: readonly ChangedFile[];
  readonly submodulesPresent: boolean;
  readonly commits: CommitCheck;
  readonly mergeInProgress: boolean;
  readonly autostash?: string;
  readonly submoduleWork: boolean;
  readonly gitNeedsForce: boolean;
  readonly gitVisibleChanges: number;
  readonly lockedByOthers: boolean;
  readonly registration?: WorktreeRegistration;
}

export interface LossCheckOptions {
  readonly mainPath?: string;
  readonly homeDir: string;
  readonly ignoreDeletions?: boolean;
  readonly mainCopiesAreHarmless?: boolean;
  readonly at?: string;
}

const NO_COMMITS: CommitCheck = {
  unmerged: 0,
  unmergedSinceLeft: 0,
  landed: [],
  orphaned: 0,
  abandoned: [],
  branchMerged: false,
};

export async function checkLoss(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
  options: LossCheckOptions,
): Promise<LossReport> {
  const location = options.at ?? record.path;
  let folder: WorktreeFolder | undefined;
  let registration: WorktreeRegistration | undefined;
  const unchecked = (error: string): LossReport => ({
    worktreeId: record.id,
    folder: folder ?? 'ok',
    folderKnown: folder !== undefined,
    checked: false,
    error,
    files: [],
    harmlessFiles: [],
    submodulesPresent: false,
    commits: NO_COMMITS,
    mergeInProgress: false,
    submoduleWork: false,
    gitNeedsForce: false,
    gitVisibleChanges: 0,
    lockedByOthers: false,
    ...(registration === undefined ? {} : { registration }),
  });
  try {
    const repository = await repositoryState(record.repoRoot);
    if (repository !== 'present') {
      folder = repository === 'gone' ? 'broken' : 'offline';
      return unchecked(repository === 'gone' ? REPOSITORY_GONE : FOLDER_ERRORS.offline);
    }
    registration = await findRegistration(git, record);
    folder = await probeFolder(git, { ...record, path: location }, registration, options.homeDir);
    if (registration !== undefined && (folder === 'ok' || folder === 'missing') && !madeByApp(record, registration)) {
      folder = 'broken';
      return unchecked('The app did not make this worktree.');
    }
    if (folder !== 'ok' && folder !== 'missing') return unchecked(FOLDER_ERRORS[folder]);
    const present = folder === 'ok';
    const moved = location !== record.path;
    const adminDir = registration?.adminDir;
    const headLog = adminDir === undefined ? undefined : await readHeadLog(adminDir);
    const index = present ? await git.read(['ls-files', '-v', '-s', '-z'], location) : '';
    const [changed, submodules, commits] = await Promise.all([
      present ? readChangedFiles(git, location, { skipSubmodules: moved, index }) : [],
      adminDir === undefined
        ? { present: false, work: false }
        : checkSubmodules(git, present ? { root: location, index } : undefined, adminDir),
      checkCommits(git, {
        repoRoot: record.repoRoot,
        head: registration?.head,
        branch: record.branch,
        targetBranch: record.targetBranch,
        baseCommit: record.baseCommit,
        leftCommits: record.leftCommits,
        rescuedCommits: record.rescuedCommits,
        landedCommits: record.landedCommits,
        ...(headLog === undefined ? {} : { headLog }),
      }),
    ]);
    const files = await filesAtRisk(record, changed, options);
    const lockReason = registration?.lockReason;
    const autostash = registration === undefined ? undefined : await readAutostash(registration.adminDir);
    const gitVisibleChanges = changed.filter((file) => !file.ignored).length;
    return {
      worktreeId: record.id,
      folder,
      folderKnown: true,
      checked: true,
      files,
      harmlessFiles: changed.filter((file) => !files.includes(file)),
      submodulesPresent: submodules.present,
      commits,
      mergeInProgress: present && (await operationInProgress(registration!.adminDir)),
      ...(autostash === undefined ? {} : { autostash }),
      submoduleWork: submodules.work,
      gitNeedsForce: !present || submodules.present || gitVisibleChanges > 0,
      gitVisibleChanges,
      lockedByOthers: lockReason !== undefined && lockReason !== WORKTREE_LOCK_REASON,
      ...(registration === undefined ? {} : { registration }),
    };
  } catch (error) {
    return unchecked(error instanceof Error ? error.message : String(error));
  }
}

const REPOSITORY_GONE = 'The main repository of this worktree is gone.';

const FOLDER_ERRORS: Readonly<Record<Exclude<WorktreeFolder, 'ok' | 'missing'>, string>> = {
  offline: 'The drive or folder that holds this worktree is not available.',
  moved: 'This worktree was moved to another folder.',
  broken: 'This folder is no longer a working Git worktree.',
};

export function toWorktreeLossCheck(
  report: LossReport,
  record: ProjectWorktreeRecord,
  inUse: boolean,
): WorktreeLossCheck {
  return {
    worktreeId: report.worktreeId,
    checked: report.checked,
    ...(report.error === undefined ? {} : { error: report.error }),
    uncommittedFiles: report.files.map((file) => file.path),
    unmergedCommits: unmergedCommits(report, record),
    mergeInProgress: report.mergeInProgress,
    submoduleWork: report.submoduleWork,
    inUse: inUse || report.lockedByOthers,
  };
}

export function unmergedCommits(report: LossReport, record: ProjectWorktreeRecord): number {
  const left = record.leftOnBranch === true && report.commits.orphaned === 0;
  return left ? report.commits.unmergedSinceLeft : report.commits.unmerged;
}

export async function findRegistration(
  git: ProjectGit,
  record: Pick<ProjectWorktreeRecord, 'path' | 'repoRoot' | 'branch'>,
): Promise<WorktreeRegistration | undefined> {
  const { repoRoot } = record;
  const entries = parseWorktreeList(await git.read(['worktree', 'list', '--porcelain'], repoRoot)).slice(1);
  const wanted = await pathKey(record.path);
  const adminDirs = await adminDirectories(git, repoRoot);
  for (const [key, adminDir] of adminDirs) {
    if (key !== wanted) continue;
    for (const entry of entries) {
      if ((await pathKey(entry.path)) !== key) continue;
      const lockReason = await readOptional(join(adminDir, 'locked'));
      const marker = (await readOptional(join(adminDir, MARKER_FILE)))?.trim();
      return {
        path: entry.path,
        adminDir,
        ...(entry.head === undefined ? {} : { head: entry.head }),
        ...(entry.branch === undefined ? {} : { branch: entry.branch }),
        ...(lockReason === undefined ? {} : { lockReason: lockReason.trim() }),
        ...(marker === undefined ? {} : { marker }),
      };
    }
  }
  return undefined;
}

export function madeByApp(record: ProjectWorktreeRecord, registration: WorktreeRegistration): boolean {
  const { marker, lockReason } = registration;
  return marker === undefined ? lockReason === WORKTREE_LOCK_REASON : marker === record.id;
}

export async function markWorktree(git: ProjectGit, record: ProjectWorktreeRecord): Promise<void> {
  const registration = await findRegistration(git, record);
  if (registration === undefined) throw new Error(`Git does not know the worktree at ${record.path}.`);
  await writeFile(join(registration.adminDir, MARKER_FILE), `${record.id}\n`);
}

export async function checkoutOfBranch(
  git: ProjectGit,
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  const entries = parseWorktreeList(await git.read(['worktree', 'list', '--porcelain'], repoRoot));
  return entries.find((entry) => entry.branch === branch)?.path;
}

export async function repositoryState(repoRoot: string): Promise<'present' | 'gone' | 'offline'> {
  if ((await exists(join(repoRoot, '.git'))) || (await exists(join(repoRoot, 'HEAD')))) return 'present';
  if (await exists(repoRoot)) return 'gone';
  return readdir(dirname(repoRoot)).then(
    () => 'gone' as const,
    () => 'offline' as const,
  );
}

export async function glanceAtFolder(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
  homeDir: string,
): Promise<WorktreeFolder> {
  const repository = await repositoryState(record.repoRoot);
  if (repository !== 'present') return repository === 'gone' ? 'broken' : 'offline';
  if (!(await exists(record.path))) {
    return probeFolder(git, record, await findRegistration(git, record), homeDir);
  }
  const pointer = await readFile(join(record.path, '.git'), 'utf8').catch(() => '');
  const adminDir = /^gitdir: (.+)$/m.exec(pointer)?.[1]?.trim();
  if (adminDir === undefined) return 'broken';
  return (await exists(resolve(record.path, adminDir))) ? 'ok' : 'broken';
}

export async function probeFolder(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
  registration: WorktreeRegistration | undefined,
  homeDir: string,
): Promise<WorktreeFolder> {
  const { path } = record;
  const stat = await lstat(path).catch((error: unknown) => {
    if (isMissingError(error)) return undefined;
    throw error;
  });
  if (stat === undefined) {
    if (registration === undefined && (await findMoved(git, record)) !== undefined) return 'moved';
    const reachable = path.startsWith(`${homeDir}/`) || (await exists(dirname(path)));
    return reachable ? 'missing' : 'offline';
  }
  if (!stat.isDirectory() || registration === undefined) return 'broken';
  const located = await git.line(['rev-parse', '--show-toplevel', '--absolute-git-dir'], path);
  const [topLevel, adminDir] = located?.split('\n') ?? [];
  if (topLevel === undefined || adminDir === undefined) return 'broken';
  const intact =
    (await pathKey(topLevel)) === (await pathKey(path)) &&
    (await pathKey(adminDir)) === (await pathKey(registration.adminDir));
  return intact ? 'ok' : 'broken';
}

export async function findMoved(
  git: ProjectGit,
  record: ProjectWorktreeRecord,
): Promise<WorktreeRegistration | undefined> {
  if (record.branch === undefined) return undefined;
  const path = await checkoutOfBranch(git, record.repoRoot, record.branch);
  const moved = path === undefined ? undefined : await findRegistration(git, { ...record, path });
  return moved?.marker === record.id ? moved : undefined;
}

async function adminDirectories(git: ProjectGit, repoRoot: string): Promise<ReadonlyMap<string, string>> {
  const directory = join(await git.commonDir(repoRoot), 'worktrees');
  const names = await readdir(directory).catch((error: unknown) => {
    if (isMissingError(error)) return [];
    throw error;
  });
  const found = new Map<string, string>();
  for (const name of names) {
    const adminDir = join(directory, name);
    const gitFile = (await readOptional(join(adminDir, 'gitdir')))?.trim();
    if (gitFile === undefined) continue;
    const absolute = isAbsolute(gitFile) ? gitFile : resolve(adminDir, gitFile);
    found.set(await pathKey(dirname(absolute)), adminDir);
  }
  return found;
}

export async function filesAtRisk(
  record: ProjectWorktreeRecord,
  changed: readonly ChangedFile[],
  options: Omit<LossCheckOptions, 'homeDir' | 'at'>,
): Promise<readonly ChangedFile[]> {
  const known = new Map(record.includedFiles?.map((file) => [file.path, file.sha256]));
  const { mainPath } = options;
  const separateMain =
    mainPath !== undefined && comparablePath(mainPath) !== comparablePath(record.path) ? mainPath : undefined;
  const atRisk: ChangedFile[] = [];
  for (const file of changed) {
    if (!file.staged && known.get(file.path) === file.sha256) continue;
    if (options.ignoreDeletions === true && file.sha256 === DELETED_FILE) continue;
    if (
      (file.ignored || options.mainCopiesAreHarmless === true) &&
      !file.staged &&
      file.sha256 !== DELETED_FILE &&
      !file.path.endsWith('/') &&
      separateMain !== undefined &&
      (await stampOf(separateMain, file.path)) === file.sha256
    ) {
      continue;
    }
    atRisk.push(file);
  }
  return atRisk;
}

export async function operationInProgress(adminDir: string): Promise<boolean> {
  for (const entry of IN_PROGRESS_ENTRIES) {
    if (await exists(join(adminDir, entry))) return true;
  }
  return false;
}

export async function readHeadLog(adminDir: string): Promise<string> {
  return (await readOptional(join(adminDir, 'logs', 'HEAD'))) ?? '';
}

async function readAutostash(adminDir: string): Promise<string | undefined> {
  for (const file of ['rebase-merge/autostash', 'rebase-apply/autostash', 'MERGE_AUTOSTASH']) {
    const commit = (await readOptional(join(adminDir, file)))?.trim();
    if (commit !== undefined && commit !== '') return commit;
  }
  return undefined;
}

async function readOptional(path: string): Promise<string | undefined> {
  return readFile(path, 'utf8').catch((error: unknown) => {
    if (isMissingError(error)) return undefined;
    throw error;
  });
}
