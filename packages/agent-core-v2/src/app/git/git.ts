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

export interface FsPullRequestLookup {
  readonly pullRequest: FsPullRequest | null;
  readonly status: FsPullRequestStatus;
  readonly error?: string;
}

export interface FsGitStatusRequest {
  root?: string;
  paths?: string[];
  include_pull_request?: boolean;
  include_untracked?: boolean;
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
  indexStatus: GitFileStatusCode;
  worktreeStatus: GitFileStatusCode;
  renamedFrom?: string;
  stagedStats?: GitLineStats;
  unstagedStats?: GitLineStats;
}

export interface GitRepoOperation {
  kind: 'rebase' | 'merge' | 'cherry-pick' | 'revert' | 'bisect';
  step?: number;
  total?: number;
  onto?: string;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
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
  fullName: string;
  kind: 'local' | 'remote';
  sha: string;
  upstream?: string;
  isHead?: boolean;
}

export interface GitRevisionChangesRequest {
  scope: 'commit' | 'branch';
  ref?: string;
  base?: string;
  pathFilter?: ReadonlySet<string>;
  scopeToCwd?: boolean;
}

export interface GitRevisionChangesResponse {
  files: GitFileChange[];
  additions: number;
  deletions: number;
  commit?: GitCommitSummary;
  mergeBase?: string;
  base?: string;
}

export interface GitScopedDiffOptions {
  scope: GitChangeScope;
  relPath: string;
  absPath: string;
  ref?: string;
  base?: string;
  contextLines?: number;
}

export interface FsScopedDiffResponse extends FsDiffResponse {
  binary?: boolean;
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
}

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
  defaultBranch?: string;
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
}

export interface FsDiffResponse {
  path: string;
  diff: string;
  truncated: boolean;
}

export interface IGitService {
  readonly _serviceBrand: undefined;

  status(cwd: string, options?: GitStatusOptions): Promise<FsGitStatusResponse>;
  pullRequest(cwd: string): Promise<FsPullRequest | null>;
  pullRequestLookup(cwd: string): Promise<FsPullRequestLookup>;
  diff(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse>;
  revisionChanges?(cwd: string, req: GitRevisionChangesRequest): Promise<GitRevisionChangesResponse>;
  scopedDiff?(cwd: string, options: GitScopedDiffOptions): Promise<FsScopedDiffResponse>;
  findWorkTree(cwd: string): Promise<GitWorkTree | null>;
}

export const IGitService: ServiceIdentifier<IGitService> =
  createDecorator<IGitService>('gitService');
