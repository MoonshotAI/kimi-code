import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type {
  FsDiffRequest,
  FsDiffResponse,
  FsGitRevisionRequest,
  FsGitRevisionResponse,
  FsGitStatusRequest,
  FsGitStatusResponse,
  FsGitStatusBatchRequest,
  FsGitStatusBatchResponse,
  FsBatchError,
  FsGitStatus,
  FsPullRequest,
  FsPullRequestLookup,
  FsPullRequestRequest,
  FsPullRequestBatchRequest,
  FsPullRequestBatchResponse,
  GitChangeScope,
} from '#/app/git/git';

export type {
  FsDiffRequest,
  FsDiffResponse,
  FsGitRevisionRequest,
  FsGitRevisionResponse,
  FsGitStatusRequest,
  FsGitStatusResponse,
  FsGitStatusBatchRequest,
  FsGitStatusBatchResponse,
  FsBatchError,
  FsGitStatus,
  FsPullRequest,
  FsPullRequestLookup,
  FsPullRequestRequest,
  FsPullRequestBatchRequest,
  FsPullRequestBatchResponse,
  GitChangeScope,
};

export type FsKind = 'file' | 'directory' | 'symlink';

export interface FsEntry {
  path: string;
  name: string;
  kind: FsKind;
  size?: number;
  modified_at: string;
  etag?: string;
  mime?: string;
  language_id?: string;
  is_binary?: boolean;
  is_directory?: boolean;
  is_symlink_to?: string;
  git_status?: FsGitStatus;
  child_count?: number;
}

export interface FsSearchHit {
  path: string;
  name: string;
  kind: FsKind;
  score: number;
  match_positions: number[];
}

export interface FsGrepMatch {
  line: number;
  col: number;
  text: string;
  before: string[];
  after: string[];
}

export interface FsGrepFileHit {
  path: string;
  matches: FsGrepMatch[];
}

export type FsListSort =
  | 'type_first'
  | 'name_asc'
  | 'name_desc'
  | 'mtime_desc'
  | 'size_desc';

export interface FsListRequest {
  path: string;
  depth: number;
  limit: number;
  show_hidden: boolean;
  follow_gitignore: boolean;
  exclude_globs?: string[];
  allow_ignored_globs?: string[];
  allow_external_symlinks?: boolean;
  sort: FsListSort;
  include_git_status: boolean;
}

export interface FsListResponse {
  items: FsEntry[];
  children_by_path?: Record<string, FsEntry[]>;
  truncated: boolean;
}

export type FsReadEncodingRequest = 'auto' | 'utf-8' | 'base64';
export type FsReadEncoding = 'utf-8' | 'base64';

export interface FsReadRequest {
  path: string;
  offset: number;
  length: number;
  encoding: FsReadEncodingRequest;
  allow_external_symlinks?: boolean;
}

export interface FsReadResponse {
  path: string;
  content: string;
  encoding: FsReadEncoding;
  size: number;
  truncated: boolean;
  etag: string;
  mime: string;
  language_id?: string;
  line_count?: number;
  is_binary: boolean;
}

export interface FsMkdirRequest {
  path: string;
  recursive: boolean;
}

export type FsMkdirResponse = FsEntry;

export interface FsListManyRequest {
  paths: string[];
  depth: number;
  limit: number;
  show_hidden: boolean;
  follow_gitignore: boolean;
  exclude_globs?: string[];
  sort: FsListSort;
  include_git_status: boolean;
}

export interface FsListManyPartialError {
  code: number;
  msg: string;
}

export interface FsListManyResponse {
  results: Record<string, FsEntry[]>;
  truncated_paths?: string[];
  partial_errors?: Record<string, FsListManyPartialError>;
}

export interface FsStatRequest {
  path: string;
}

export type FsStatResponse = FsEntry;

export interface FsStatManyRequest {
  paths: string[];
}

export interface FsStatManyResponse {
  entries: Record<string, FsEntry | null>;
}

export interface FsSearchRequest {
  query: string;
  limit: number;
  include_globs?: string[];
  exclude_globs?: string[];
  follow_gitignore: boolean;
}

export interface FsSearchResponse {
  items: FsSearchHit[];
  truncated: boolean;
}

export interface FsSuggestItem {
  path: string;
  name: string;
  kind: FsKind;
  score: number;
  match_positions: number[];
}

export interface FsSuggestRequest {
  query: string;
  limit: number;
  follow_gitignore: boolean;
  show_hidden: boolean;
  include_globs?: string[];
  exclude_globs?: string[];
}

export interface FsSuggestResponse {
  items: FsSuggestItem[];
  truncated: boolean;
}

export interface FsSuggestStreamEvent {
  readonly phase: 'preview' | 'final';
  readonly response: FsSuggestResponse;
}

export interface FsGrepRequest {
  pattern: string;
  regex: boolean;
  case_sensitive: boolean;
  include_globs?: string[];
  exclude_globs?: string[];
  follow_gitignore: boolean;
  max_files: number;
  max_matches_per_file: number;
  max_total_matches: number;
  context_lines: number;
}

export interface FsGrepResponse {
  files: FsGrepFileHit[];
  files_scanned: number;
  truncated: boolean;
  elapsed_ms: number;
}

export interface FsPathResolved {
  readonly absolute: string;
  readonly relative: string;
  readonly isDirectory: boolean;
}

export interface FsDownloadResolved {
  readonly absolute: string;
  readonly relative: string;
  readonly size: number;
  readonly etag: string;
  readonly mime: string;
  readonly modifiedAt: Date;
}

export interface IProjectFsService {
  readonly _serviceBrand: undefined;

  list(req: FsListRequest): Promise<FsListResponse>;
  read(req: FsReadRequest): Promise<FsReadResponse>;
  listMany(req: FsListManyRequest): Promise<FsListManyResponse>;
  stat(req: FsStatRequest): Promise<FsStatResponse>;
  statMany(req: FsStatManyRequest): Promise<FsStatManyResponse>;
  mkdir(req: FsMkdirRequest): Promise<FsMkdirResponse>;
  search(req: FsSearchRequest): Promise<FsSearchResponse>;
  suggest(req: FsSuggestRequest): Promise<FsSuggestResponse>;
  suggestStream?(req: FsSuggestRequest, signal?: AbortSignal): AsyncIterable<FsSuggestStreamEvent>;
  grep(req: FsGrepRequest): Promise<FsGrepResponse>;
  gitStatus(req: FsGitStatusRequest): Promise<FsGitStatusResponse>;
  gitStatusBatch(req: FsGitStatusBatchRequest): Promise<FsGitStatusBatchResponse>;
  pullRequest(req: FsPullRequestRequest): Promise<FsPullRequest | null>;
  pullRequestLookup(req: FsPullRequestRequest): Promise<FsPullRequestLookup>;
  pullRequestBatch(req: FsPullRequestBatchRequest): Promise<FsPullRequestBatchResponse>;
  diff(req: FsDiffRequest): Promise<FsDiffResponse>;
  resolvePath(relPath: string): Promise<FsPathResolved>;
  resolveDownload(relPath: string, allowExternalSymlinks?: boolean): Promise<FsDownloadResolved>;
}

export const IProjectFsService: ServiceIdentifier<IProjectFsService> =
  createDecorator<IProjectFsService>('workspaceFsService');
