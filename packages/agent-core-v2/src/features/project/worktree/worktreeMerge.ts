import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type {
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectWorktreeRecord,
} from '../projectWorktrees';
import type { SendProjectMessageInput } from '../sessionMessaging';
import type { LossReport } from './lossCheck';
import type { ProjectGit } from './projectGit';
import { claimRecord, endOperation, startOperation, updateClaimed, type WorktreeHost } from './worktreeHost';
import { reattachBranch, type RepositoryHead } from './worktreePlacement';
import { settle } from './worktreeSettle';

const LOG_LIMIT = 20;
const MERGE_HOOKS = ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge'];

type PreviewItem = ProjectMergePreview['items'][number];

export interface MergeContext extends RepositoryHead {
  readonly projectId: string;
  readonly mainPath: string;
  readonly isWorking: (threadId: string) => boolean;
}

export interface MergeCandidate {
  readonly threadId: string;
  readonly title: string;
  readonly record: ProjectWorktreeRecord;
}

export interface MergeOutcome {
  readonly result: ProjectMergeResult;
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
    if (report.checked && report.commits.unmerged === 0) {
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
  { threadId, title, record }: MergeCandidate,
  report: LossReport,
  main: MainFolderState,
): Promise<PreviewItem | undefined> {
  const { repoRoot } = context;
  const tip = tipOf(report);
  const target = record.targetBranch;
  if (tip === undefined || (await host.git.branchCommit(target, repoRoot)) === undefined) return undefined;
  const commits = Number.parseInt(await host.git.read(['rev-list', '--count', tip, '--not', target], repoRoot), 10);
  const changed = await changedFiles(host.git, repoRoot, target, tip);
  const conflictFiles = await predictConflicts(host.git, repoRoot, target, tip);
  const blockedBy = await blockReason(context, threadId, record, report, main, changed, conflictFiles);
  const log = await host.git.read(['log', '--reverse', '--format=%h%x00%s', `-${LOG_LIMIT}`, tip, '--not', target], repoRoot);
  return {
    threadId,
    title,
    worktreeId: record.id,
    branch: record.branch ?? '',
    commits,
    filesChanged: changed.length,
    ready: blockedBy === undefined,
    ...(blockedBy === undefined ? {} : { blockedBy }),
    ...(conflictFiles.length === 0 ? {} : { conflictFiles }),
    log: log
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [sha = '', subject = ''] = line.split('\0');
        return { sha, subject };
      }),
  };
}

async function blockReason(
  context: MergeContext,
  threadId: string,
  record: ProjectWorktreeRecord,
  report: LossReport,
  main: MainFolderState,
  changed: readonly string[],
  conflictFiles: readonly string[],
): Promise<PreviewItem['blockedBy']> {
  if (record.state === 'in_use' && context.isWorking(threadId)) return 'working';
  if (!report.checked || report.files.length > 0 || report.submoduleWork) {
    return report.mergeInProgress ? 'conflict' : 'uncommitted';
  }
  if (report.mergeInProgress || conflictFiles.length > 0) return 'conflict';
  if (context.headBranch !== record.targetBranch) return 'main_dirty';
  const dirty = new Set(main.dirty);
  return changed.some((file) => dirty.has(file)) ? 'main_dirty' : undefined;
}

export async function mergeCandidate(
  host: WorktreeHost,
  context: MergeContext,
  candidate: MergeCandidate,
): Promise<MergeOutcome> {
  const { projectId } = context;
  const { threadId } = candidate;
  const operation = startOperation(host, 'merge');
  let claimed: ProjectWorktreeRecord | undefined;
  try {
    claimed = await claimRecord(host, projectId, candidate.record.id, operation, (record) =>
      threadOf(record) === threadId && (record.state === 'in_use' || record.state === 'kept' || record.state === 'spare')
        ? {}
        : new Error('This worktree does not belong to the sub-session any more.'),
    );
    const attempt = await mergeClaimed(host, context, claimed, threadId);
    claimed = attempt.record;
    await release(host, projectId, claimed, attempt.result.status);
    const branchDeleted =
      attempt.result.status === 'merged' &&
      claimed.branch !== undefined &&
      (await host.git.branchCommit(claimed.branch, context.repoRoot)) === undefined;
    return {
      result: attempt.result.status === 'merged' ? { ...attempt.result, branchDeleted } : attempt.result,
      ...(attempt.message === undefined ? {} : { message: attempt.message }),
    };
  } catch (error) {
    if (claimed !== undefined) await release(host, projectId, claimed, 'failed').catch(() => {});
    return { result: { threadId, status: 'failed', error: error instanceof Error ? error.message : String(error) } };
  } finally {
    endOperation(operation);
  }
}

async function release(
  host: WorktreeHost,
  projectId: string,
  claimed: ProjectWorktreeRecord,
  status: ProjectMergeResult['status'],
): Promise<void> {
  if (claimed.state === 'in_use' && status !== 'merged') {
    const keptReason = status === 'conflict' ? 'merge_in_progress' : undefined;
    await updateClaimed(host, projectId, claimed, { operation: undefined, keptReason });
    return;
  }
  await updateClaimed(host, projectId, claimed, await settle(host, claimed, await host.report(claimed)));
}

interface MergeAttempt extends MergeOutcome {
  readonly record: ProjectWorktreeRecord;
}

async function mergeClaimed(
  host: WorktreeHost,
  context: MergeContext,
  claimed: ProjectWorktreeRecord,
  threadId: string,
): Promise<MergeAttempt> {
  const { git } = host;
  const { repoRoot, mainPath, projectId } = context;
  const target = claimed.targetBranch;
  let record = claimed;
  const blocked = (blockedBy: string, error?: string): MergeAttempt => ({
    record,
    result: { threadId, status: 'blocked', blockedBy, ...(error === undefined ? {} : { error }) },
  });

  const report = await host.report(record);
  if (!report.checked) throw new Error(report.error ?? 'Could not check the worktree.');
  const tip = tipOf(report);
  if (tip === undefined) throw new Error('The worktree has no commit to merge.');
  const main = await readMainFolder(git, mainPath);
  const reason = await blockReason(
    context,
    threadId,
    record,
    report,
    main,
    await changedFiles(git, repoRoot, target, tip),
    [],
  );
  if (reason !== undefined) return blocked(reason, BLOCK_TEXTS[reason]);
  if (report.commits.unmerged === 0) return { record, result: { threadId, status: 'merged' } };

  record = await updateClaimed(host, projectId, record, await reattachBranch(host, context, record, report, { hooks: false }));
  const merged = await git.run(
    ['merge', '--no-edit', '--ff', '--commit', '--no-squash', '--no-autostash', '--no-overwrite-ignore', `refs/heads/${target}`],
    record.path,
  );
  if (merged.exitCode !== 0) {
    const conflictFiles = splitNul(
      await git.read(['diff', '--name-only', '--diff-filter=U', '-z'], record.path),
    );
    if (conflictFiles.length > 0) {
      return {
        record,
        result: { threadId, status: 'conflict', conflictFiles },
        message: conflictMessage(threadId, target, conflictFiles),
      };
    }
    await git.run(['merge', '--abort'], record.path);
    throw new Error(`Could not merge ${target} into ${record.branch ?? 'the branch'}: ${outputOf(merged)}`);
  }

  if ((await git.line(['symbolic-ref', '--quiet', '--short', 'HEAD'], mainPath)) !== target) {
    return blocked('main_dirty', BLOCK_TEXTS.main_dirty);
  }
  const head = await git.commitOf('HEAD', record.path);
  const forwarded = await git.run(
    ['merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', head!],
    mainPath,
  );
  if (forwarded.exitCode !== 0 && (await git.commitOf('HEAD', mainPath)) !== head) {
    return blocked('main_dirty', outputOf(forwarded));
  }
  return { record, result: { threadId, status: 'merged' } };
}

const BLOCK_TEXTS = {
  working: 'The thread is still working.',
  uncommitted: 'The worktree has uncommitted changes.',
  conflict: 'A merge is already in progress in the worktree.',
  main_dirty: 'The main folder has uncommitted changes in the same files, or is on another branch.',
} as const;

function conflictMessage(
  threadId: string,
  target: string,
  conflictFiles: readonly string[],
): SendProjectMessageInput {
  return {
    fromAgentId: MAIN_AGENT_ID,
    to: threadId,
    summary: `Resolve merge conflicts with ${target}`,
    content: [
      `The user is merging your work into ${target}. Merging ${target} into your branch gave conflicts, and that merge is still in progress in your worktree.`,
      `Files with conflicts:\n${conflictFiles.map((file) => `- ${file}`).join('\n')}`,
      `Resolve them so that both sides keep working, run the checks that matter, then finish the merge with "git add" and "git commit". Do not abort the merge, and do not touch the main folder. Then say that your work is ready to merge again.`,
    ].join('\n\n'),
    delivery: 'turn',
    isSystemFallback: true,
  };
}

function tipOf(report: LossReport): string | undefined {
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

async function readMainFolder(git: ProjectGit, mainPath: string): Promise<MainFolderState> {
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
  target: string,
  tip: string,
): Promise<readonly string[]> {
  const merged = await git.run(
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `refs/heads/${target}`, tip],
    repoRoot,
  );
  return merged.exitCode === 1 ? [...new Set(splitNul(merged.stdout).slice(1))] : [];
}
