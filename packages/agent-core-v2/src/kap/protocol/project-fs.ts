import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';

export const fsGitStatusSchema = z.enum([
  'clean',
  'modified',
  'added',
  'deleted',
  'renamed',
  'untracked',
  'ignored',
  'conflicted',
]);
export type FsGitStatus = z.infer<typeof fsGitStatusSchema>;

export const fsPullRequestSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(['open', 'merged', 'closed', 'draft']),
  url: z.url(),
});
export type FsPullRequest = z.infer<typeof fsPullRequestSchema>;

export const fsPullRequestStatusSchema = z.enum(['found', 'none', 'unavailable', 'failed']);
export type FsPullRequestStatus = z.infer<typeof fsPullRequestStatusSchema>;

export const fsPullRequestLookupStatusSchema = z.object({
  pull_request_status: fsPullRequestStatusSchema,
  pull_request_error: z.string().optional(),
});
export type FsPullRequestLookupStatus = z.infer<typeof fsPullRequestLookupStatusSchema>;

export const fsGitChangeScopeSchema = z.enum(['uncommitted', 'staged', 'unstaged', 'commit', 'branch']);
export type FsGitChangeScope = z.infer<typeof fsGitChangeScopeSchema>;

export const fsGitFileStatusCodeSchema = z.enum([
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typechange',
  'untracked',
  'conflicted',
  'unchanged',
]);
export type FsGitFileStatusCode = z.infer<typeof fsGitFileStatusCodeSchema>;

export const fsGitLineStatsSchema = z.object({
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  binary: z.boolean().optional(),
});
export type FsGitLineStats = z.infer<typeof fsGitLineStatsSchema>;

export const fsGitFileChangeSchema = z.object({
  path: z.string(),
  index_status: fsGitFileStatusCodeSchema,
  worktree_status: fsGitFileStatusCodeSchema,
  renamed_from: z.string().optional(),
  staged_stats: fsGitLineStatsSchema.optional(),
  unstaged_stats: fsGitLineStatsSchema.optional(),
  uncommitted_stats: fsGitLineStatsSchema.optional(),
});
export type FsGitFileChange = z.infer<typeof fsGitFileChangeSchema>;

export const fsGitRepoOperationSchema = z.object({
  kind: z.enum(['rebase', 'merge', 'cherry-pick', 'revert', 'bisect']),
  step: z.number().int().positive().optional(),
  total: z.number().int().positive().optional(),
  onto: z.string().optional(),
});
export type FsGitRepoOperation = z.infer<typeof fsGitRepoOperationSchema>;

export const fsGitCommitSummarySchema = z.object({
  sha: z.string(),
  short_sha: z.string(),
  parents: z.array(z.string()),
  author: z.string(),
  email: z.string(),
  date: z.string(),
  subject: z.string(),
  body: z.string(),
  local: z.boolean(),
});
export type FsGitCommitSummary = z.infer<typeof fsGitCommitSummarySchema>;

export const fsGitRefSummarySchema = z.object({
  name: z.string(),
  full_name: z.string(),
  kind: z.enum(['local', 'remote']),
  sha: z.string(),
  upstream: z.string().optional(),
  is_head: z.boolean().optional(),
});
export type FsGitRefSummary = z.infer<typeof fsGitRefSummarySchema>;

export const fsGitRevisionRequestSchema = z.object({
  scope: z.enum(['commit', 'branch']),
  ref: z.string().min(1).optional(),
  base: z.string().min(1).optional(),
});
export type FsGitRevisionRequest = z.infer<typeof fsGitRevisionRequestSchema>;

export const fsGitRevisionResponseSchema = z.object({
  files: z.array(fsGitFileChangeSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  commit: fsGitCommitSummarySchema.optional(),
  merge_base: z.string().optional(),
  base: z.string().optional(),
});
export type FsGitRevisionResponse = z.infer<typeof fsGitRevisionResponseSchema>;

export const fsGitStatusRequestSchema = z.object({
  root: z.string().min(1).optional(),
  agent_id: z.string().min(1).optional(),
  paths: z.array(z.string().min(1)).optional(),
  include_pull_request: z.boolean().optional(),
  include_untracked: z.boolean().optional(),
  include_file_details: z.boolean().optional(),
  include_repo_operation: z.boolean().optional(),
  commit_limit: z.number().int().min(1).max(200).optional(),
  include_refs: z.boolean().optional(),
  revision: fsGitRevisionRequestSchema.optional(),
});
export type FsGitStatusRequest = z.infer<typeof fsGitStatusRequestSchema>;

export const fsPullRequestRequestSchema = z.object({
  root: z.string().min(1).optional(),
});
export type FsPullRequestRequest = z.infer<typeof fsPullRequestRequestSchema>;

export const fsGitStatusResponseSchema = z.object({
  branch: z.string(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  entries: z.record(z.string(), fsGitStatusSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  pullRequest: fsPullRequestSchema.nullable(),
  upstream: z.string().optional(),
  head: z.string().optional(),
  detached: z.boolean().optional(),
  stats_error: z.string().optional(),
  pull_request_status: fsPullRequestStatusSchema.optional(),
  pull_request_error: z.string().optional(),
  files: z.array(fsGitFileChangeSchema).optional(),
  operation: fsGitRepoOperationSchema.nullable().optional(),
  commits: z.array(fsGitCommitSummarySchema).optional(),
  refs: z.array(fsGitRefSummarySchema).optional(),
  default_branch: z.string().optional(),
  revision: fsGitRevisionResponseSchema.optional(),
});
export type FsGitStatusResponse = z.infer<typeof fsGitStatusResponseSchema>;

export const fsBatchErrorSchema = z.object({
  code: z.number().int(),
  msg: z.string(),
});
export type FsBatchError = z.infer<typeof fsBatchErrorSchema>;

export const fsGitStatusBatchRequestSchema = z.object({
  roots: z.array(z.string().min(1)).min(1).max(32),
  agent_id: z.string().min(1).optional(),
  include_pull_request: z.boolean().optional(),
  include_untracked: z.boolean().optional(),
});
export type FsGitStatusBatchRequest = z.infer<typeof fsGitStatusBatchRequestSchema>;

export const fsGitStatusBatchResponseSchema = z.object({
  results: z.record(z.string(), fsGitStatusResponseSchema),
  errors: z.record(z.string(), fsBatchErrorSchema),
});
export type FsGitStatusBatchResponse = z.infer<typeof fsGitStatusBatchResponseSchema>;

export const fsPullRequestBatchRequestSchema = z.object({
  roots: z.array(z.string().min(1)).min(1).max(32),
});
export type FsPullRequestBatchRequest = z.infer<typeof fsPullRequestBatchRequestSchema>;

export const fsPullRequestBatchResponseSchema = z.object({
  results: z.record(z.string(), fsPullRequestSchema.nullable()),
  errors: z.record(z.string(), fsBatchErrorSchema),
  statuses: z.record(z.string(), fsPullRequestLookupStatusSchema).optional(),
});
export type FsPullRequestBatchResponse = z.infer<typeof fsPullRequestBatchResponseSchema>;

export const fsDiffRequestSchema = z.object({
  path: z.string().min(1),
  root: z.string().min(1).optional(),
  scope: fsGitChangeScopeSchema.optional(),
  ref: z.string().min(1).optional(),
  base: z.string().min(1).optional(),
  context_lines: z.number().int().min(0).max(2000).optional(),
  original_path: z.string().min(1).optional(),
  agent_id: z.string().min(1).optional(),
});
export type FsDiffRequest = z.infer<typeof fsDiffRequestSchema>;

export const fsDiffResponseSchema = z.object({
  path: z.string(),
  diff: z.string(),
  truncated: z.boolean(),
  binary: z.boolean().optional(),
});
export type FsDiffResponse = z.infer<typeof fsDiffResponseSchema>;

export const fsKindSchema = z.enum(['file', 'directory', 'symlink']);
export type FsKind = z.infer<typeof fsKindSchema>;

export const fsEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: fsKindSchema,
  size: z.number().int().nonnegative().optional(),
  modified_at: isoDateTimeSchema,
  etag: z.string().optional(),
  mime: z.string().optional(),
  language_id: z.string().optional(),
  is_binary: z.boolean().optional(),
  is_directory: z.boolean().optional(),
  is_symlink_to: z.string().optional(),
  git_status: fsGitStatusSchema.optional(),
  child_count: z.number().int().nonnegative().optional(),
});
export type FsEntry = z.infer<typeof fsEntrySchema>;

export const fsSearchHitSchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: fsKindSchema,
  score: z.number().min(0).max(1),
  match_positions: z.array(z.number().int().nonnegative()),
});
export type FsSearchHit = z.infer<typeof fsSearchHitSchema>;

export const fsGrepMatchSchema = z.object({
  line: z.number().int().positive(),
  col: z.number().int().positive(),
  text: z.string(),
  before: z.array(z.string()),
  after: z.array(z.string()),
});
export type FsGrepMatch = z.infer<typeof fsGrepMatchSchema>;

export const fsGrepFileHitSchema = z.object({
  path: z.string(),
  matches: z.array(fsGrepMatchSchema),
});
export type FsGrepFileHit = z.infer<typeof fsGrepFileHitSchema>;

export const fsListSortSchema = z.enum([
  'type_first',
  'name_asc',
  'name_desc',
  'mtime_desc',
  'size_desc',
]);
export type FsListSort = z.infer<typeof fsListSortSchema>;

export const fsListRequestSchema = z.object({
  path: z.string().default('.'),
  depth: z.number().int().min(1).max(10).default(1),
  limit: z.number().int().min(1).max(1000).default(200),
  show_hidden: z.boolean().default(false),
  follow_gitignore: z.boolean().default(true),
  exclude_globs: z.array(z.string()).optional(),
  allow_ignored_globs: z.array(z.string()).optional(),
  allow_external_symlinks: z.boolean().optional(),
  sort: fsListSortSchema.default('type_first'),
  include_git_status: z.boolean().default(false),
});
export type FsListRequest = z.infer<typeof fsListRequestSchema>;

export const fsListResponseSchema = z.object({
  items: z.array(fsEntrySchema),
  children_by_path: z.record(z.string(), z.array(fsEntrySchema)).optional(),
  truncated: z.boolean(),
});
export type FsListResponse = z.infer<typeof fsListResponseSchema>;

export const fsReadEncodingRequestSchema = z.enum(['auto', 'utf-8', 'base64']);
export const fsReadEncodingResponseSchema = z.enum(['utf-8', 'base64']);
export type FsReadEncoding = z.infer<typeof fsReadEncodingResponseSchema>;

export const fsReadRequestSchema = z.object({
  path: z.string().min(1),
  offset: z.number().int().nonnegative().default(0),
  length: z.number().int().min(1).max(10_485_760).default(1_048_576),
  encoding: fsReadEncodingRequestSchema.default('auto'),
  allow_external_symlinks: z.boolean().optional(),
});
export type FsReadRequest = z.infer<typeof fsReadRequestSchema>;

export const fsReadResponseSchema = z.object({
  path: z.string(),
  content: z.string(),
  encoding: fsReadEncodingResponseSchema,
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  etag: z.string(),
  mime: z.string(),
  language_id: z.string().optional(),
  line_count: z.number().int().nonnegative().optional(),
  is_binary: z.boolean(),
});
export type FsReadResponse = z.infer<typeof fsReadResponseSchema>;

export const fsMkdirRequestSchema = z.object({
  path: z.string().min(1),
  recursive: z.boolean().default(false),
});
export type FsMkdirRequest = z.infer<typeof fsMkdirRequestSchema>;

export const fsMkdirResponseSchema = fsEntrySchema;
export type FsMkdirResponse = z.infer<typeof fsMkdirResponseSchema>;

export const fsListManyRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1).max(100),
  depth: z.number().int().min(1).max(10).default(1),
  limit: z.number().int().min(1).max(1000).default(200),
  show_hidden: z.boolean().default(false),
  follow_gitignore: z.boolean().default(true),
  exclude_globs: z.array(z.string()).optional(),
  sort: fsListSortSchema.default('type_first'),
  include_git_status: z.boolean().default(false),
});
export type FsListManyRequest = z.infer<typeof fsListManyRequestSchema>;

export const fsListManyPartialErrorSchema = z.object({
  code: z.number().int(),
  msg: z.string(),
});
export type FsListManyPartialError = z.infer<typeof fsListManyPartialErrorSchema>;

export const fsListManyResponseSchema = z.object({
  results: z.record(z.string(), z.array(fsEntrySchema)),
  truncated_paths: z.array(z.string()).optional(),
  partial_errors: z.record(z.string(), fsListManyPartialErrorSchema).optional(),
});
export type FsListManyResponse = z.infer<typeof fsListManyResponseSchema>;

export const fsStatRequestSchema = z.object({
  path: z.string().min(1),
});
export type FsStatRequest = z.infer<typeof fsStatRequestSchema>;

export const fsStatResponseSchema = fsEntrySchema;
export type FsStatResponse = z.infer<typeof fsStatResponseSchema>;

export const fsStatManyRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1).max(1000),
});
export type FsStatManyRequest = z.infer<typeof fsStatManyRequestSchema>;

export const fsStatManyResponseSchema = z.object({
  entries: z.record(z.string(), fsEntrySchema.nullable()),
});
export type FsStatManyResponse = z.infer<typeof fsStatManyResponseSchema>;

export const fsSearchRequestSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(200).default(50),
  include_globs: z.array(z.string()).optional(),
  exclude_globs: z.array(z.string()).optional(),
  follow_gitignore: z.boolean().default(false),
});
export type FsSearchRequest = z.infer<typeof fsSearchRequestSchema>;

export const fsSearchResponseSchema = z.object({
  items: z.array(fsSearchHitSchema),
  truncated: z.boolean(),
});
export type FsSearchResponse = z.infer<typeof fsSearchResponseSchema>;

export const fsSuggestItemSchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: fsKindSchema,
  score: z.number().min(0).max(1),
  match_positions: z.array(z.number().int().nonnegative()),
});
export type FsSuggestItem = z.infer<typeof fsSuggestItemSchema>;

export const fsSuggestRequestSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(200).default(50),
  follow_gitignore: z.boolean().default(false),
  show_hidden: z.boolean().default(false),
  include_globs: z.array(z.string()).optional(),
  exclude_globs: z.array(z.string()).optional(),
});
export type FsSuggestRequest = z.infer<typeof fsSuggestRequestSchema>;

export const fsSuggestResponseSchema = z.object({
  items: z.array(fsSuggestItemSchema),
  truncated: z.boolean(),
});
export type FsSuggestResponse = z.infer<typeof fsSuggestResponseSchema>;

export const fsSuggestStreamDataSchema = z.object({
  phase: z.enum(['preview', 'final']),
  items: z.array(fsSuggestItemSchema),
  truncated: z.boolean(),
});
export type FsSuggestStreamData = z.infer<typeof fsSuggestStreamDataSchema>;

export const fsGrepRequestSchema = z.object({
  pattern: z.string().min(1),
  regex: z.boolean().default(false),
  case_sensitive: z.boolean().default(true),
  include_globs: z.array(z.string()).optional(),
  exclude_globs: z.array(z.string()).optional(),
  follow_gitignore: z.boolean().default(true),
  max_files: z.number().int().min(1).max(10_000).default(200),
  max_matches_per_file: z.number().int().min(1).max(10_000).default(50),
  max_total_matches: z.number().int().min(1).max(100_000).default(5000),
  context_lines: z.number().int().min(0).max(10).default(2),
});
export type FsGrepRequest = z.infer<typeof fsGrepRequestSchema>;

export const fsGrepResponseSchema = z.object({
  files: z.array(fsGrepFileHitSchema),
  files_scanned: z.number().int().nonnegative(),
  truncated: z.boolean(),
  elapsed_ms: z.number().int().nonnegative(),
});
export type FsGrepResponse = z.infer<typeof fsGrepResponseSchema>;
