import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type {
  ApprovedMerge,
  MergeOptions,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectWorktreeRecord,
  ThreadPullRequest,
} from '../projectWorktrees';
import type { SendProjectMessageInput } from '../sessionMessaging';
import type { LossReport } from './lossCheck';
import { conflictMessage, fileList } from './mergeTexts';
import type { ProjectGit } from './projectGit';
import { claimRecord, endOperation, startOperation, updateClaimed, type WorktreeHost } from './worktreeHost';
import { reattachBranch, type RepositoryHead } from './worktreePlacement';
import { isAncestor, settle } from './worktreeSettle';

/** A thread is asked this often to solve a conflict before the approval of the user ends. */
export const MAX_ASKED = 2;

const LOG_LIMIT = 20;
const USER_COMMIT_TIMEOUT_MS = 2 * 60_000;
const MERGE_HOOKS = ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge'];

type PreviewItem = ProjectMergePreview['items'][number];

export interface MergeContext extends RepositoryHead {
  readonly projectId: string;
  readonly mainPath: string;
  readonly isWorking: (threadId: string) => boolean;
  readonly pullRequestOf: (record: ProjectWorktreeRecord, report: LossReport) => Promise<ThreadPullRequest | undefined>;
}

export interface MergeCandidate {
  readonly threadId: string;
  readonly title: string;
  readonly record: ProjectWorktreeRecord;
  readonly finished?: boolean;
  /** Completes a merge that the user approved before. Only this commit, which was checked, is merged. */
  readonly approved?: { readonly commit: string; readonly approval: ApprovedMerge };
}

export interface MergeOutcome {
  /** `withdrawn`: the approval was taken back before the merge began. */
  readonly result: ProjectMergeResult & { readonly withdrawn?: boolean };
  readonly message?: SendProjectMessageInput;
}

interface MainFolderState {
  readonly dirty: readonly string[];
}

export function threadOf(record: ProjectWorktreeRecord): string | undefined {
  return record.threadId ?? record.lastThreadId;
}

export async function previewMerge(
  host: WorktreeHost,
  context: MergeContext,
  candidates: readonly MergeCandidate[],
  onMerged: (record: ProjectWorktreeRecord) => void,
): Promise<ProjectMergePreview> {
  const main = await readMainFolder(host.git, context.mainPath);
  const items: PreviewItem[] = [];
  for (const candidate of candidates) {
    const report = await host.report(candidate.record);
    const onlyUncommitted = candidate.finished === true && report.files.length > 0;
    if (report.checked && report.commits.unmerged === 0 && !onlyUncommitted) {
      onMerged(candidate.record);
      continue;
    }
    const item = await previewItem(host, context, candidate, report, main);
    if (item !== undefined) items.push(item);
  }
  return {
    targetBranch: context.headBranch ?? candidates[0]?.record.targetBranch ?? '',
    mainFolderDirtyFiles: main.dirty,
    items,
    skippedHooks: await mergeHooks(host.git, context.mainPath),
  };
}

async function previewItem(
  host: WorktreeHost,
  context: MergeContext,
  { threadId, title, record, finished }: MergeCandidate,
  report: LossReport,
  main: MainFolderState,
): Promise<PreviewItem | undefined> {
  const { repoRoot } = context;
  const tip = tipOf(report);
  const target = record.targetBranch;
  if (tip === undefined || (await host.git.branchCommit(target, repoRoot)) === undefined) return undefined;
  const commits = Number.parseInt(await host.git.read(['rev-list', '--count', tip, '--not', target], repoRoot), 10);
  const changed = await changedFiles(host.git, repoRoot, target, tip);
  const conflictFiles = await predictConflicts(host.git, repoRoot, `refs/heads/${target}`, tip);
  const pullRequest = await context.pullRequestOf(record, report);
  const blockedBy = blockReason(context, threadId, record, report, main, changed, conflictFiles, pullRequest);
  const dirtyFiles = overlap(changed, main.dirty);
  const finishing = record.approvedMerge?.threadId === threadId;
  const log = await host.git.read(['log', '--reverse', '--format=%h%x00%s', `-${LOG_LIMIT}`, tip, '--not', target], repoRoot);
  return {
    threadId,
    title,
    worktreeId: record.id,
    branch: record.branch ?? '',
    commits,
    filesChanged: finished === true ? new Set([...changed, ...report.files.map((file) => file.path)]).size : changed.length,
    ready: blockedBy === undefined && !finishing,
    ...(blockedBy === undefined ? {} : { blockedBy }),
    ...(conflictFiles.length === 0 ? {} : { conflictFiles }),
    ...(finished === undefined ? {} : { finished }),
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(finishing ? { finishing } : {}),
    targetBranch: target,
    ...(dirtyFiles.length === 0 ? {} : { dirtyFiles }),
    log: log
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [sha = '', subject = ''] = line.split('\0');
        return { sha, subject };
      }),
  };
}

function overlap(changed: readonly string[], dirty: readonly string[]): readonly string[] {
  const own = new Set(dirty);
  return changed.filter((file) => own.has(file));
}

function blockReason(
  context: MergeContext,
  threadId: string,
  record: ProjectWorktreeRecord,
  report: LossReport,
  main: MainFolderState,
  changed: readonly string[],
  conflictFiles: readonly string[],
  pullRequest: ThreadPullRequest | undefined,
): PreviewItem['blockedBy'] {
  if (pullRequest?.state === 'open') return 'pull_request';
  if (record.state === 'in_use' && context.isWorking(threadId)) return 'working';
  if (!report.checked || report.files.length > 0 || report.submoduleWork) {
    return report.mergeInProgress ? 'conflict' : 'uncommitted';
  }
  if (report.mergeInProgress || conflictFiles.length > 0) return 'conflict';
  if (context.headBranch !== record.targetBranch) return 'main_dirty';
  return overlap(changed, main.dirty).length > 0 ? 'main_dirty' : undefined;
}

export async function mergeCandidate(
  host: WorktreeHost,
  context: MergeContext,
  candidate: MergeCandidate,
  options: MergeOptions = {},
): Promise<MergeOutcome> {
  const { projectId } = context;
  const { threadId, approved } = candidate;
  const operation = startOperation(host, 'merge');
  let claimed: ProjectWorktreeRecord | undefined;
  let withdrawn = false;
  try {
    claimed = await claimRecord(host, projectId, candidate.record.id, operation, (record) => {
      withdrawn = approved !== undefined && record.approvedMerge?.at !== approved.approval.at;
      if (withdrawn) return new Error('The approval was taken back.');
      return threadOf(record) === threadId && (record.state === 'in_use' || record.state === 'kept' || record.state === 'spare')
        ? {}
        : new Error('This worktree does not belong to the sub-session any more.');
    });
    const attempt = await mergeClaimed(host, context, claimed, candidate, options);
    claimed = attempt.record;
    await release(host, projectId, claimed, attempt);
    const { status } = attempt.result;
    const branchDeleted =
      status === 'merged' &&
      claimed.branch !== undefined &&
      (await host.git.branchCommit(claimed.branch, context.repoRoot)) === undefined;
    return {
      result: status === 'merged' ? { ...attempt.result, branchDeleted } : attempt.result,
      ...(attempt.message === undefined ? {} : { message: attempt.message }),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const result = { threadId, status: 'failed', error: reason, ...(withdrawn ? { withdrawn } : {}) } as const;
    if (claimed !== undefined) await release(host, projectId, claimed, { result }).catch(() => {});
    return { result };
  } finally {
    endOperation(operation);
  }
}

async function release(
  host: WorktreeHost,
  projectId: string,
  claimed: ProjectWorktreeRecord,
  { result, approvedMerge }: Pick<MergeAttempt, 'result' | 'approvedMerge'>,
): Promise<void> {
  if (claimed.state === 'in_use' && result.status !== 'merged') {
    const keptReason = approvedMerge !== undefined && result.status === 'conflict' ? 'merge_in_progress' : undefined;
    await updateClaimed(host, projectId, claimed, { operation: undefined, keptReason, approvedMerge });
    return;
  }
  const settled = await settle(host, claimed, await host.report(claimed));
  await updateClaimed(host, projectId, claimed, { ...settled, approvedMerge });
}

interface MergeAttempt extends MergeOutcome {
  readonly record: ProjectWorktreeRecord;
  /** The approval that stands after this attempt. */
  readonly approvedMerge?: ApprovedMerge;
}

async function mergeClaimed(
  host: WorktreeHost,
  context: MergeContext,
  claimed: ProjectWorktreeRecord,
  { threadId, approved }: MergeCandidate,
  options: MergeOptions,
): Promise<MergeAttempt> {
  const { git } = host;
  const { repoRoot, mainPath, projectId } = context;
  const target = claimed.targetBranch;
  let record = claimed;
  let committedFiles: readonly string[] | undefined;
  const done = (): Partial<ProjectMergeResult> => (committedFiles === undefined ? {} : { committedFiles });
  const blocked = (blockedBy: string, error: string, more: Partial<ProjectMergeResult> = {}): MergeAttempt => ({
    record,
    result: { threadId, status: 'blocked', blockedBy, error, ...done(), ...more },
    ...(blockedBy === 'working' && record.approvedMerge !== undefined ? { approvedMerge: record.approvedMerge } : {}),
  });
  const conflict = (commit: string, conflictFiles: readonly string[]): MergeAttempt => ({
    record,
    result: { threadId, status: 'conflict', conflictFiles, ...done() },
    message: conflictMessage(threadId, target, conflictFiles),
    approvedMerge: { threadId, commit, conflictFiles, asked: (approved?.approval.asked ?? 0) + 1, at: host.now() },
  });

  const report = await host.report(record);
  if (!report.checked) throw new Error(report.error ?? 'Could not check the worktree.');
  const tip = tipOf(report);
  if (tip === undefined) throw new Error('The worktree has no commit to merge.');
  if (approved !== undefined && tip !== approved.commit) return blocked('working', BLOCK_TEXTS.working);
  const changed = await changedFiles(git, repoRoot, target, tip);
  const pullRequest = report.commits.unmerged === 0 ? undefined : await context.pullRequestOf(record, report);
  const reasonWith = (main: MainFolderState): PreviewItem['blockedBy'] =>
    blockReason(context, threadId, record, report, main, changed, [], pullRequest);
  const main = await readMainFolder(git, mainPath);
  let reason = reasonWith(main);
  const dirtyFiles = overlap(changed, main.dirty);
  const onTarget = context.headBranch === target;
  if (reason === 'main_dirty' && onTarget && options.commitUserFiles !== undefined && dirtyFiles.length > 0) {
    const refused = await commitUserFiles(git, mainPath, dirtyFiles, options.commitUserFiles);
    if (refused !== undefined) return blocked('main_dirty', `The user's own changes could not be committed: ${refused}`, { dirtyFiles });
    committedFiles = dirtyFiles;
    reason = reasonWith(await readMainFolder(git, mainPath));
  }
  if (reason === 'conflict') {
    const merging = await git.commitOf('MERGE_HEAD', record.path);
    if (merging !== undefined && (await isAncestor(git, repoRoot, merging, `refs/heads/${target}`))) {
      return conflict(tip, await predictConflicts(git, repoRoot, tip, merging));
    }
  }
  if (reason === 'pull_request') {
    return blocked(reason, `It has the open pull request ${String(pullRequest!.number)} on GitHub.`, { pullRequest });
  }
  if (reason === 'main_dirty') {
    const text = onTarget
      ? `The user has uncommitted changes of their own in the same files: ${fileList(dirtyFiles)}.`
      : `The main folder is on ${context.headBranch === undefined ? 'no branch' : `the branch ${context.headBranch}`}, not on ${target}.`;
    return blocked(reason, text, onTarget ? { dirtyFiles } : {});
  }
  if (reason !== undefined) return blocked(reason, BLOCK_TEXTS[reason]);
  if (report.commits.unmerged === 0) return { record, result: { threadId, status: 'merged', ...done() } };

  record = await updateClaimed(host, projectId, record, await reattachBranch(host, context, record, report, { hooks: false }));
  const merged = await git.run(
    ['merge', '--no-edit', '--ff', '--commit', '--no-squash', '--no-autostash', '--no-overwrite-ignore', `refs/heads/${target}`],
    record.path,
  );
  if (merged.exitCode !== 0) {
    const conflictFiles = splitNul(
      await git.read(['diff', '--name-only', '--diff-filter=U', '-z'], record.path),
    );
    if (conflictFiles.length > 0 && (approved?.approval.asked ?? 0) < MAX_ASKED) {
      return conflict((await git.commitOf('HEAD', record.path))!, conflictFiles);
    }
    await git.run(['merge', '--abort'], record.path);
    if (conflictFiles.length > 0) return { record, result: { threadId, status: 'conflict', conflictFiles, ...done() } };
    throw new Error(`Could not merge ${target} into ${record.branch ?? 'the branch'}: ${outputOf(merged)}`);
  }

  if ((await git.line(['symbolic-ref', '--quiet', '--short', 'HEAD'], mainPath)) !== target) {
    return blocked('main_dirty', `The main folder is not on ${target} any more.`);
  }
  const head = await git.commitOf('HEAD', record.path);
  const targetBefore = await git.commitOf('HEAD', mainPath);
  const forwarded = await git.run(
    ['merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', head!],
    mainPath,
  );
  if (forwarded.exitCode !== 0 && (await git.commitOf('HEAD', mainPath)) !== head) {
    return blocked('main_dirty', outputOf(forwarded));
  }
  return { record, result: { threadId, status: 'merged', targetBranch: target, targetBefore, ...done() } };
}

/** Commits these files as they are now and nothing else. Returns why not, and then leaves everything as it was. */
async function commitUserFiles(
  git: ProjectGit,
  mainPath: string,
  files: readonly string[],
  message: string,
): Promise<string | undefined> {
  const paths = (names: readonly string[]): readonly string[] => names.map((name) => `:(literal)${name}`);
  const untracked = splitNul(await git.read(['ls-files', '--others', '-z', '--', ...paths(files)], mainPath));
  if (untracked.length > 0) await git.read(['add', '--intent-to-add', '--', ...paths(untracked)], mainPath);
  const committed = await git
    .withHooks()
    .run(['commit', '--quiet', '--only', '-m', message, '--', ...paths(files)], mainPath, { timeoutMs: USER_COMMIT_TIMEOUT_MS });
  if (committed.exitCode === 0) return undefined;
  if (untracked.length > 0) await git.run(['reset', '--quiet', '--', ...paths(untracked)], mainPath);
  return outputOf(committed);
}

const BLOCK_TEXTS = {
  working: 'The sub-session is still working.',
  uncommitted: 'The worktree has uncommitted changes.',
  conflict: 'Another merge, rebase or similar is still in progress in the worktree.',
} as const;

export function tipOf(report: LossReport): string | undefined {
  return report.registration?.head ?? report.commits.branchTip;
}

function outputOf(result: { readonly stdout: string; readonly stderr: string }): string {
  return `${result.stderr.trim()}\n${result.stdout.trim()}`.trim();
}

async function mergeHooks(git: ProjectGit, mainPath: string): Promise<readonly string[]> {
  const directory = await git.withHooks().line(['rev-parse', '--git-path', 'hooks'], mainPath);
  if (directory === undefined) return [];
  const names = await readdir(resolve(mainPath, directory)).catch((): string[] => []);
  return MERGE_HOOKS.filter((name) => names.includes(name));
}

export async function readMainFolder(git: ProjectGit, mainPath: string): Promise<MainFolderState> {
  const status = splitNul(
    await git.read(
      ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      mainPath,
    ),
  );
  return { dirty: status.map((entry) => entry.slice(3)) };
}

async function changedFiles(git: ProjectGit, repoRoot: string, target: string, tip: string): Promise<readonly string[]> {
  const range = `refs/heads/${target}...${tip}`;
  return splitNul(await git.read(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', range], repoRoot));
}

async function predictConflicts(
  git: ProjectGit,
  repoRoot: string,
  ours: string,
  theirs: string,
): Promise<readonly string[]> {
  const merged = await git.run(
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs],
    repoRoot,
  );
  return merged.exitCode === 1 ? [...new Set(splitNul(merged.stdout).slice(1))] : [];
}
