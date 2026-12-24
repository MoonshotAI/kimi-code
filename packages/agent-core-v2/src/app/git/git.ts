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

export interface GitStatusOptions {
  pathFilter?: ReadonlySet<string>;
  scopeToCwd?: boolean;
  includePullRequest?: boolean;
  includeUntracked?: boolean;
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
  currentBranch(cwd: string): Promise<string | null>;
  pullRequest(cwd: string): Promise<FsPullRequest | null>;
  pullRequestLookup(cwd: string): Promise<FsPullRequestLookup>;
  diff(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse>;
  findWorkTree(cwd: string): Promise<GitWorkTree | null>;
}

export const IGitService: ServiceIdentifier<IGitService> =
  createDecorator<IGitService>('gitService');
