import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { GitWorkTree } from './workTree';

export type { GitWorkTree } from './workTree';

export const READ_ONLY_GIT_ENV: Readonly<Record<string, string>> = { GIT_OPTIONAL_LOCKS: '0' };

export type FsGitStatus =
  | 'clean'
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'ignored'
  | 'conflicted';

export interface FsPullRequest {
  number: number;
  state: 'open' | 'merged' | 'closed' | 'draft';
  url: string;
}

export type FsPullRequestStatus = 'found' | 'none' | 'unavailable' | 'failed';

export interface FsPullRequestLookupStatus {
  pull_request_status: FsPullRequestStatus;
  pull_request_error?: string;
}

export interface PullRequestLookupOptions {
  /** The branch as it is called on GitHub; the one that is checked out when absent. */
  readonly branch?: string;
  /** An answer older than this is asked for again. */
  readonly maxAgeMs?: number;
}

export interface FsPullRequestLookup {
  readonly pullRequest: FsPullRequest | null;
  readonly status: FsPullRequestStatus;
  readonly error?: string;
}

export interface PullRequestDetails {
  readonly number: number;
  readonly url: string;
  readonly title?: string;
  readonly state: 'open' | 'merged' | 'closed' | 'draft';
}

export interface PullRequestDetailsLookup {
  readonly pullRequest: PullRequestDetails | null;
  readonly status: FsPullRequestStatus;
  readonly error?: string;
}

export interface FsGitStatusRequest {
  root?: string;
  paths?: string[];
  include_pull_request?: boolean;
  include_untracked?: boolean;
  include_file_details?: boolean;
  include_repo_operation?: boolean;
  commit_limit?: number;
  include_refs?: boolean;
  revision?: FsGitRevisionRequest;
}

export interface FsPullRequestRequest {
  root?: string;
}

export type GitChangeScope = 'uncommitted' | 'staged' | 'unstaged' | 'commit' | 'branch';

export type GitFileStatusCode =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'untracked'
  | 'conflicted'
  | 'unchanged';

export interface GitLineStats {
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitFileChange {
  path: string;
  index_status: GitFileStatusCode;
  worktree_status: GitFileStatusCode;
  renamed_from?: string;
  staged_stats?: GitLineStats;
  unstaged_stats?: GitLineStats;
  uncommitted_stats?: GitLineStats;
}

export interface GitRepoOperation {
  kind: 'rebase' | 'merge' | 'cherry-pick' | 'revert' | 'bisect';
  step?: number;
  total?: number;
  onto?: string;
}

export interface GitCommitSummary {
  sha: string;
  short_sha: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  local: boolean;
}

export interface GitRefSummary {
  name: string;
  full_name: string;
  kind: 'local' | 'remote';
  sha: string;
  upstream?: string;
  is_head?: boolean;
}

export interface FsGitRevisionRequest {
  scope: 'commit' | 'branch';
  ref?: string;
  base?: string;
}

export interface GitRevisionChangesOptions extends FsGitRevisionRequest {
  pathFilter?: ReadonlySet<string>;
  scopeToCwd?: boolean;
}

export interface FsGitRevisionResponse {
  files: GitFileChange[];
  additions: number;
  deletions: number;
  commit?: GitCommitSummary;
  merge_base?: string;
  base?: string;
}

export interface GitScopedDiffOptions {
  scope: GitChangeScope;
  relPath: string;
  absPath: string;
  ref?: string;
  base?: string;
  contextLines?: number;
  originalPath?: string;
}

export interface GitStatusOptions {
  pathFilter?: ReadonlySet<string>;
  scopeToCwd?: boolean;
  includePullRequest?: boolean;
  includeUntracked?: boolean;
  includeFileDetails?: boolean;
  includeRepoOperation?: boolean;
  commitLimit?: number;
  includeRefs?: boolean;
  includeStats?: boolean;
}

export type GitUnavailableReason = 'not_a_repository' | 'git_failed';

export interface FsGitStatusResponse {
  branch: string;
  ahead: number;
  behind: number;
  entries: Record<string, FsGitStatus>;
  additions: number;
  deletions: number;
  pullRequest: FsPullRequest | null;
  upstream?: string;
  head?: string;
  detached?: boolean;
  stats_error?: string;
  pull_request_status?: FsPullRequestStatus;
  pull_request_error?: string;
  files?: GitFileChange[];
  operation?: GitRepoOperation | null;
  commits?: GitCommitSummary[];
  refs?: GitRefSummary[];
  default_branch?: string;
  revision?: FsGitRevisionResponse;
}

export interface FsBatchError {
  code: number;
  msg: string;
}

export interface FsGitStatusBatchRequest {
  roots: string[];
  include_pull_request?: boolean;
  include_untracked?: boolean;
}

export interface FsGitStatusBatchResponse {
  results: Record<string, FsGitStatusResponse>;
  errors: Record<string, FsBatchError>;
}

export interface FsPullRequestBatchRequest {
  roots: string[];
}

export interface FsPullRequestBatchResponse {
  results: Record<string, FsPullRequest | null>;
  errors: Record<string, FsBatchError>;
  statuses?: Record<string, FsPullRequestLookupStatus>;
}

export interface FsDiffRequest {
  path: string;
  root?: string;
  scope?: GitChangeScope;
  ref?: string;
  base?: string;
  context_lines?: number;
  original_path?: string;
}

export interface FsDiffResponse {
  path: string;
  diff: string;
  truncated: boolean;
  binary?: boolean;
}

export interface IGitService {
  readonly _serviceBrand: undefined;

  status(cwd: string, options?: GitStatusOptions): Promise<FsGitStatusResponse>;
  currentBranch(cwd: string): Promise<string | null>;
  pullRequest(cwd: string): Promise<FsPullRequest | null>;
  pullRequestLookup(cwd: string, options?: PullRequestLookupOptions): Promise<FsPullRequestLookup>;
  /** Looks up a PR by URL/number selector, or the current branch when selector is omitted, with title and draft state. */
  pullRequestDetails?(cwd: string, selector?: string): Promise<PullRequestDetailsLookup>;
  /** Looks up a GitLab MR by its full URL via glab without changing process-wide environment variables. */
  mergeRequestDetails?(cwd: string, url: string): Promise<PullRequestDetailsLookup>;
  diff(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse>;
  revisionChanges?(cwd: string, req: GitRevisionChangesOptions): Promise<FsGitRevisionResponse>;
  scopedDiff?(cwd: string, options: GitScopedDiffOptions): Promise<FsDiffResponse>;
  findWorkTree(cwd: string): Promise<GitWorkTree | null>;
}

export const IGitService: ServiceIdentifier<IGitService> =
  createDecorator<IGitService>('gitService');
