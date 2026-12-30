import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { ProcessStamp } from '#/_base/utils/processLiveness';

import type { ThreadWaitReason, ThreadWorkspace } from './projectTypes';

export type ProjectWorktreeState =
  | 'preparing'
  | 'in_use'
  | 'kept'
  | 'spare'
  | 'attention'
  | 'removing';

export type WorktreeKeptReason =
  | 'uncommitted'
  | 'unmerged'
  | 'unchecked'
  | 'merge_in_progress'
  | 'submodule'
  /** Its sub-session moved to another folder and left it as it was. */
  | 'left';

export type WorktreeAttention = 'missing' | 'moved' | 'broken' | 'offline';

export type ProjectWorktreeCapability = 'scripts' | 'reuse' | 'merge' | 'space';

export const WORKTREES_FILE_VERSION = 1;

export const REBUILDABLE_DIRS: readonly string[] = [
  'node_modules',
  '.venv',
  'venv',
  'target',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.gradle',
  'Pods',
];

export interface WorktreeScriptRun {
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly scriptSha256?: string;
  readonly exitCode?: number;
  readonly outputTail?: string;
  readonly at: number;
}

export interface WorktreeFileStamp {
  readonly path: string;
  readonly sha256: string;
}

export type WorktreeRemovalAllowance = 'nothing' | 'unmerged' | 'files';

export interface ProjectWorktreeOperation extends ProcessStamp {
  readonly token: string;
  readonly kind: 'create' | 'attach' | 'release' | 'remove' | 'merge';
  readonly createdBranch?: { readonly name: string; readonly commit: string };
  readonly startCommits?: readonly string[];
  readonly trash?: string;
  readonly discarded?: boolean;
  readonly removal?: {
    readonly allow: WorktreeRemovalAllowance;
    readonly files: readonly WorktreeFileStamp[];
    readonly savedTo?: string;
  };
}

/** The user wants the work of a thread in the target branch, and the thread solves a conflict first. */
export interface ApprovedMerge {
  readonly threadId: string;
  /** The last commit of the work that the user approved. */
  readonly commit: string;
  /** Only these may differ from what Git put together by itself. */
  readonly conflictFiles: readonly string[];
  /** How often the thread was asked to solve the conflict. */
  readonly asked: number;
  readonly at: number;
}

export interface ProjectWorktreeRecord {
  readonly id: string;
  readonly projectId: string;
  readonly path: string;
  readonly repoRoot: string;
  readonly name: string;
  readonly branch?: string;
  readonly branchCreatedByApp: boolean;
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly targetBranch: string;
  readonly state: ProjectWorktreeState;
  readonly sessionId?: string;
  readonly threadId?: string;
  readonly lastThreadId?: string;
  readonly lastThreadTitle?: string;
  readonly keptReason?: WorktreeKeptReason;
  readonly leftOnBranch?: boolean;
  readonly leftCommits?: readonly string[];
  readonly rescuedCommits?: readonly string[];
  readonly landedCommits?: readonly string[];
  readonly approvedMerge?: ApprovedMerge;
  readonly attention?: WorktreeAttention;
  readonly setup?: WorktreeScriptRun;
  readonly cleanup?: WorktreeScriptRun;
  readonly includedFiles?: readonly WorktreeFileStamp[];
  readonly operation?: ProjectWorktreeOperation;
  readonly sizeBytes?: number;
  readonly createdAt: number;
  readonly releasedAt?: number;
  readonly updatedAt: number;
}

export interface WorktreesFileV1 {
  version: typeof WORKTREES_FILE_VERSION;
  worktrees: ProjectWorktreeRecord[];
}

export interface WorktreeLossCheck {
  readonly worktreeId: string;
  readonly checked: boolean;
  readonly error?: string;
  readonly uncommittedFiles: readonly string[];
  readonly unmergedCommits: number;
  readonly mergeInProgress: boolean;
  readonly submoduleWork: boolean;
  readonly inUse: boolean;
}

export type ProjectScriptKind = 'setup' | 'cleanup';

export interface ApprovalsFileV1 {
  version: 1;
  scripts: Partial<Record<ProjectScriptKind, { sha256: string; approvedAt: number }>>;
}

export interface ProjectScriptState {
  readonly kind: ProjectScriptKind;
  readonly content: string;
  readonly sha256?: string;
  readonly approvedSha256?: string;
  readonly approvedAt?: number;
  readonly approvedContent?: string;
  readonly status: 'none' | 'approved' | 'needs_review';
  readonly path: string;
  readonly changedBy?: { readonly threadId: string; readonly title: string };
}

export interface ProjectRepoInfo {
  readonly isRepo: boolean;
  readonly repoRoot?: string;
  readonly headBranch?: string;
  readonly dirtyFiles: number;
  readonly unavailableReason?:
    | 'not_a_repo'
    | 'no_commits'
    | 'nested_in_repo'
    | 'folder_missing'
    | 'git_missing';
}

export interface AcquireWorktreeInput {
  readonly projectId: string;
  readonly sessionId: string;
  readonly threadId: string;
  readonly threadTitle: string;
  /** Its role may neither edit nor run commands; it works in the main folder. */
  readonly changesNothing: boolean;
  readonly request?: boolean;
  readonly base?: string;
  readonly branch?: string;
  readonly includeUncommitted?: boolean;
  readonly reopenOf?: ThreadWorkspace;
  /** A move: always a new worktree, even when the thread holds one already. */
  readonly fresh?: boolean;
}

export interface AcquireWorktreeOptions {
  readonly signal?: AbortSignal;
  readonly onStep?: (step: 'creating' | 'setup') => void;
}

export type AcquireWorktreeResult =
  | {
      readonly kind: 'ready';
      readonly workspace: ThreadWorkspace;
      readonly notes: readonly string[];
    }
  | { readonly kind: 'wait'; readonly reason: ThreadWaitReason };

export interface ProjectWorktreeRemoval {
  readonly worktreeId: string;
  readonly removed: boolean;
  readonly savedTo?: string;
  readonly error?: string;
}

export interface ProjectWorktreeForgotten {
  readonly worktreeId: string;
  readonly forgotten: boolean;
  readonly path?: string;
  readonly error?: string;
}

export interface ThreadPullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: 'open' | 'merged' | 'closed';
}

export interface ProjectMergePreview {
  readonly targetBranch: string;
  readonly mainFolderDirtyFiles: readonly string[];
  readonly skippedHooks?: readonly string[];
  readonly items: readonly {
    readonly threadId: string;
    readonly title: string;
    readonly worktreeId: string;
    readonly branch: string;
    readonly commits: number;
    readonly filesChanged: number;
    readonly ready: boolean;
    readonly blockedBy?: 'working' | 'uncommitted' | 'conflict' | 'main_dirty' | 'pull_request';
    readonly conflictFiles?: readonly string[];
    /** The thread is done, or it ended its last turn with a recap and without a question. */
    readonly finished?: boolean;
    readonly pullRequest?: ThreadPullRequest;
    /** Approved by the user; it is merged by itself once the thread has solved the conflict. */
    readonly finishing?: boolean;
    /** Only for the engine: the branch it goes to, and the user's own uncommitted files that are in the way. */
    readonly targetBranch?: string;
    readonly dirtyFiles?: readonly string[];
    readonly log?: readonly { readonly sha: string; readonly subject: string }[];
  }[];
}

export interface ProjectMergeResult {
  readonly threadId: string;
  readonly status: 'merged' | 'conflict' | 'blocked' | 'failed';
  readonly conflictFiles?: readonly string[];
  readonly blockedBy?: string;
  readonly error?: string;
  readonly branchDeleted?: boolean;
  readonly targetBranch?: string;
  /** The commit of the target branch right before the merge. */
  readonly targetBefore?: string;
  /** The user's own uncommitted files that are in the way. */
  readonly dirtyFiles?: readonly string[];
  /** The user's own files that were committed first, as asked. */
  readonly committedFiles?: readonly string[];
  readonly pullRequest?: ThreadPullRequest;
}

export interface MergeOptions {
  /** Commits the user's own files that are in the way with this message first, instead of leaving the work out. */
  readonly commitUserFiles?: string;
}

/** How the last turn of a thread ended, as far as an approved merge depends on it. */
export interface ApprovedMergeTurn {
  readonly threadId: string;
  /** The thread waits for an answer, so an unsolved conflict is no failure. */
  readonly asks: boolean;
}

export interface ProjectFreeSpacePlan {
  readonly freeBytes: number;
  readonly low: boolean;
  readonly groups: readonly {
    readonly kind: 'nothing' | 'unmerged' | 'files';
    readonly worktreeIds: readonly string[];
    readonly bytes: number;
  }[];
}

export interface MainFolderUse {
  readonly users: readonly { readonly threadId: string; readonly title: string }[];
  readonly others: number;
}

export interface IProjectWorktreeService {
  readonly _serviceBrand: undefined;

  readonly onDidChange: Event<{ projectId: string }>;

  repoInfo(projectId: string): Promise<ProjectRepoInfo>;
  acquire(
    input: AcquireWorktreeInput,
    opts?: AcquireWorktreeOptions,
  ): Promise<AcquireWorktreeResult>;
  release(
    threadId: string,
    opts: { readonly reason: 'done' | 'deleted'; readonly sessionId?: string },
  ): Promise<ProjectWorktreeRecord | undefined>;
  /** A thread that moved away lets go of this worktree; it is kept as it is and never becomes a spare. */
  leave(projectId: string, worktreeId: string): Promise<ProjectWorktreeRecord>;
  /** The files with uncommitted changes in the main folder of the session. */
  uncommittedFiles(projectId: string, sessionId: string): Promise<readonly string[]>;
  list(projectId: string): Promise<readonly ProjectWorktreeRecord[]>;
  ownerOf(
    path: string,
  ): Promise<
    | {
        readonly projectId: string;
        readonly record: ProjectWorktreeRecord;
        readonly deleted?: boolean;
      }
    | undefined
  >;
  inspect(projectId: string, worktreeIds: readonly string[]): Promise<readonly WorktreeLossCheck[]>;
  remove(
    projectId: string,
    worktreeIds: readonly string[],
    opts: { readonly allow: WorktreeRemovalAllowance; readonly saveCopies?: boolean },
  ): Promise<readonly ProjectWorktreeRemoval[]>;
  forget(projectId: string, worktreeIds: readonly string[]): Promise<readonly ProjectWorktreeForgotten[]>;
  leaveOnBranch(projectId: string, worktreeIds: readonly string[]): Promise<void>;
  /** `waitForPullRequests` waits a moment for GitHub; otherwise the answer holds what is known already. */
  mergePreview(
    projectId: string,
    threadIds?: readonly string[],
    opts?: { readonly waitForPullRequests?: boolean },
  ): Promise<ProjectMergePreview>;
  /** The caller has the approval of the user. After a conflict it stands until `finishApprovedMerge` or `cancelMerge`. */
  merge(projectId: string, threadIds: readonly string[], opts?: MergeOptions): Promise<readonly ProjectMergeResult[]>;
  /** Completes a merge the user approved once the thread at rest has solved the conflict. Returns what the coordinator must know. */
  finishApprovedMerge(projectId: string, turn: ApprovedMergeTurn): Promise<string | undefined>;
  /** Takes the approval back; returns the threads that had one. */
  cancelMerge(projectId: string, threadIds: readonly string[]): Promise<readonly string[]>;
  freeSpacePlan(projectId: string): Promise<ProjectFreeSpacePlan>;
  recover(projectId: string): Promise<void>;
  scripts(projectId: string): Promise<readonly ProjectScriptState[]>;
  writeScript(
    projectId: string,
    kind: ProjectScriptKind,
    content: string,
  ): Promise<ProjectScriptState>;
  approveScript(
    projectId: string,
    kind: ProjectScriptKind,
    sha256: string,
  ): Promise<ProjectScriptState>;
  initRepo(projectId: string): Promise<void>;
  capabilities(): readonly ProjectWorktreeCapability[];
  /** The threads that may be changing files of the main folder now, and how many more could later. */
  usersOfMainFolder(sessionId: string): Promise<MainFolderUse>;
}

export const IProjectWorktreeService: ServiceIdentifier<IProjectWorktreeService> =
  createDecorator<IProjectWorktreeService>('projectWorktreeService');
