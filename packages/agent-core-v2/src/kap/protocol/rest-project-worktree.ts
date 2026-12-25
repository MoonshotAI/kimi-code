import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';
import {
  projectWorktreeSettingsSchema,
  projectWorktreeStateSchema,
  worktreeKeptReasonSchema,
} from './rest-project';

export const worktreeAttentionSchema = z.enum(['missing', 'moved', 'broken', 'offline']);
export type WorktreeAttention = z.infer<typeof worktreeAttentionSchema>;

export const projectWorktreeCapabilitySchema = z.enum(['scripts', 'reuse', 'merge', 'space']);
export type ProjectWorktreeCapability = z.infer<typeof projectWorktreeCapabilitySchema>;

export const worktreeLossCheckSchema = z.object({
  worktree_id: z.string().min(1),
  checked: z.boolean(),
  error: z.string().optional(),
  uncommitted_files: z.array(z.string()),
  unmerged_commits: z.number().int().nonnegative(),
  merge_in_progress: z.boolean(),
  submodule_work: z.boolean(),
  in_use: z.boolean(),
});
export type WorktreeLossCheck = z.infer<typeof worktreeLossCheckSchema>;

export const projectWorktreeSetupSchema = z.object({
  status: z.enum(['ok', 'failed', 'skipped']),
  script_sha256: z.string().optional(),
  exit_code: z.number().int().optional(),
  output_tail: z.string().optional(),
  at: isoDateTimeSchema,
});
export type ProjectWorktreeSetup = z.infer<typeof projectWorktreeSetupSchema>;

export const projectWorktreeCleanupSchema = z.object({
  status: z.enum(['ok', 'failed']),
  exit_code: z.number().int().optional(),
  output_tail: z.string().optional(),
  at: isoDateTimeSchema,
});
export type ProjectWorktreeCleanup = z.infer<typeof projectWorktreeCleanupSchema>;

export const projectWorktreeSchema = z.object({
  id: z.string().min(1),
  project_id: z.string().min(1),
  path: z.string().min(1),
  repo_root: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().min(1).optional(),
  branch_created_by_app: z.boolean(),
  base_ref: z.string(),
  base_commit: z.string(),
  target_branch: z.string(),
  state: projectWorktreeStateSchema,
  session_id: z.string().min(1).optional(),
  thread_id: z.string().min(1).optional(),
  thread_title: z.string().optional(),
  last_thread_id: z.string().min(1).optional(),
  last_thread_title: z.string().optional(),
  kept_reason: worktreeKeptReasonSchema.optional(),
  left_on_branch: z.boolean().optional(),
  attention: worktreeAttentionSchema.optional(),
  setup: projectWorktreeSetupSchema.optional(),
  cleanup: projectWorktreeCleanupSchema.optional(),
  included_files: z.array(z.object({ path: z.string().min(1), sha256: z.string() })).optional(),
  size_bytes: z.number().int().nonnegative().optional(),
  loss: worktreeLossCheckSchema.optional(),
  created_at: isoDateTimeSchema,
  released_at: isoDateTimeSchema.optional(),
  updated_at: isoDateTimeSchema,
});
export type ProjectWorktree = z.infer<typeof projectWorktreeSchema>;

export const projectRepoInfoSchema = z.object({
  is_repo: z.boolean(),
  repo_root: z.string().min(1).optional(),
  head_branch: z.string().min(1).optional(),
  dirty_files: z.number().int().nonnegative(),
  unavailable_reason: z
    .enum(['not_a_repo', 'no_commits', 'nested_in_repo', 'folder_missing', 'git_missing'])
    .optional(),
});
export type ProjectRepoInfo = z.infer<typeof projectRepoInfoSchema>;

export const projectWorktreesResponseSchema = z.object({
  repo: projectRepoInfoSchema,
  settings: projectWorktreeSettingsSchema,
  default_dir: z.string().min(1).optional(),
  items: z.array(projectWorktreeSchema),
  free_bytes: z.number().int().nonnegative().optional(),
  low_disk: z.boolean(),
  waiting_threads: z.number().int().nonnegative(),
  ready_to_merge: z.number().int().nonnegative(),
  capabilities: z.array(projectWorktreeCapabilitySchema),
});
export type ProjectWorktreesResponse = z.infer<typeof projectWorktreesResponseSchema>;

const worktreeIdsSchema = z.array(z.string().min(1)).min(1).max(256);

export const inspectProjectWorktreesRequestSchema = z.object({
  worktree_ids: worktreeIdsSchema,
});
export type InspectProjectWorktreesRequest = z.infer<typeof inspectProjectWorktreesRequestSchema>;

export const inspectProjectWorktreesResponseSchema = z.object({
  items: z.array(worktreeLossCheckSchema),
});
export type InspectProjectWorktreesResponse = z.infer<typeof inspectProjectWorktreesResponseSchema>;

export const removeProjectWorktreesRequestSchema = z.object({
  worktree_ids: worktreeIdsSchema,
  allow: z.enum(['nothing', 'unmerged', 'files']),
  save_copies: z.boolean().optional(),
});
export type RemoveProjectWorktreesRequest = z.infer<typeof removeProjectWorktreesRequestSchema>;

export const projectWorktreeRemovalSchema = z.object({
  worktree_id: z.string().min(1),
  removed: z.boolean(),
  saved_to: z.string().optional(),
  error: z.string().optional(),
});
export type ProjectWorktreeRemoval = z.infer<typeof projectWorktreeRemovalSchema>;

export const removeProjectWorktreesResponseSchema = z.object({
  results: z.array(projectWorktreeRemovalSchema),
});
export type RemoveProjectWorktreesResponse = z.infer<typeof removeProjectWorktreesResponseSchema>;

export const forgetProjectWorktreesRequestSchema = z.object({
  worktree_ids: worktreeIdsSchema,
});
export type ForgetProjectWorktreesRequest = z.infer<typeof forgetProjectWorktreesRequestSchema>;

export const projectWorktreeForgottenSchema = z.object({
  worktree_id: z.string().min(1),
  forgotten: z.boolean(),
  path: z.string().min(1).optional(),
  error: z.string().optional(),
});
export type ProjectWorktreeForgotten = z.infer<typeof projectWorktreeForgottenSchema>;

export const forgetProjectWorktreesResponseSchema = z.object({
  results: z.array(projectWorktreeForgottenSchema),
});
export type ForgetProjectWorktreesResponse = z.infer<typeof forgetProjectWorktreesResponseSchema>;

export const leaveProjectWorktreesOnBranchRequestSchema = z.object({
  worktree_ids: worktreeIdsSchema,
});
export type LeaveProjectWorktreesOnBranchRequest = z.infer<
  typeof leaveProjectWorktreesOnBranchRequestSchema
>;

export const leaveProjectWorktreesOnBranchResponseSchema = z.object({
  items: z.array(projectWorktreeSchema),
});
export type LeaveProjectWorktreesOnBranchResponse = z.infer<
  typeof leaveProjectWorktreesOnBranchResponseSchema
>;

export const projectMergePreviewQuerySchema = z.object({
  thread_ids: z.string().optional(),
});
export type ProjectMergePreviewQuery = z.infer<typeof projectMergePreviewQuerySchema>;

export const projectMergePreviewSchema = z.object({
  target_branch: z.string(),
  main_folder_dirty_files: z.array(z.string()),
  skipped_hooks: z.array(z.string()).optional(),
  items: z.array(
    z.object({
      thread_id: z.string().min(1),
      title: z.string(),
      worktree_id: z.string().min(1),
      branch: z.string(),
      commits: z.number().int().nonnegative(),
      files_changed: z.number().int().nonnegative(),
      ready: z.boolean(),
      blocked_by: z.enum(['working', 'uncommitted', 'conflict', 'main_dirty', 'pull_request']).optional(),
      conflict_files: z.array(z.string()).optional(),
      finished: z.boolean().optional(),
      pull_request: z
        .object({
          number: z.number().int().positive(),
          url: z.string(),
          state: z.enum(['open', 'merged', 'closed']),
        })
        .optional(),
      finishing: z.boolean().optional(),
      log: z.array(z.object({ sha: z.string().min(1), subject: z.string() })).max(20).optional(),
    }),
  ),
});
export type ProjectMergePreview = z.infer<typeof projectMergePreviewSchema>;

export const mergeProjectThreadsRequestSchema = z.object({
  thread_ids: z.array(z.string().min(1)).min(1).max(64),
});
export type MergeProjectThreadsRequest = z.infer<typeof mergeProjectThreadsRequestSchema>;

export const projectMergeResultSchema = z.object({
  thread_id: z.string().min(1),
  status: z.enum(['merged', 'conflict', 'blocked', 'failed']),
  conflict_files: z.array(z.string()).optional(),
  blocked_by: z.string().optional(),
  error: z.string().optional(),
  branch_deleted: z.boolean().optional(),
});
export type ProjectMergeResult = z.infer<typeof projectMergeResultSchema>;

export const mergeProjectThreadsResponseSchema = z.object({
  results: z.array(projectMergeResultSchema),
});
export type MergeProjectThreadsResponse = z.infer<typeof mergeProjectThreadsResponseSchema>;

export const initProjectRepoRequestSchema = z.object({});
export type InitProjectRepoRequest = z.infer<typeof initProjectRepoRequestSchema>;

export const projectFreeSpacePlanSchema = z.object({
  free_bytes: z.number().int().nonnegative(),
  low: z.boolean(),
  groups: z.array(
    z.object({
      kind: z.enum(['nothing', 'unmerged', 'files']),
      worktree_ids: z.array(z.string().min(1)),
      bytes: z.number().int().nonnegative(),
    }),
  ),
});
export type ProjectFreeSpacePlan = z.infer<typeof projectFreeSpacePlanSchema>;

export const projectScriptKindSchema = z.enum(['setup', 'cleanup']);
export type ProjectScriptKind = z.infer<typeof projectScriptKindSchema>;

export const projectScriptParamSchema = z.object({
  project_id: z.string().min(1),
  kind: projectScriptKindSchema,
});

export const projectScriptStateSchema = z.object({
  kind: projectScriptKindSchema,
  content: z.string(),
  sha256: z.string().optional(),
  approved_sha256: z.string().optional(),
  approved_at: isoDateTimeSchema.optional(),
  approved_content: z.string().optional(),
  status: z.enum(['none', 'approved', 'needs_review']),
  path: z.string().min(1),
  changed_at: isoDateTimeSchema.optional(),
  changed_by: z.object({ thread_id: z.string().min(1), title: z.string() }).optional(),
});
export type ProjectScriptState = z.infer<typeof projectScriptStateSchema>;

export const listProjectScriptsResponseSchema = z.object({
  scripts: z.array(projectScriptStateSchema),
});
export type ListProjectScriptsResponse = z.infer<typeof listProjectScriptsResponseSchema>;

export const putProjectScriptRequestSchema = z.object({
  content: z.string(),
});
export type PutProjectScriptRequest = z.infer<typeof putProjectScriptRequestSchema>;

export const approveProjectScriptRequestSchema = z.object({
  sha256: z.string().min(1),
});
export type ApproveProjectScriptRequest = z.infer<typeof approveProjectScriptRequestSchema>;
