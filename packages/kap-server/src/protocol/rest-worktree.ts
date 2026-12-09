import { z } from 'zod';

export const worktreeSchema = z.object({
  path: z.string().min(1),
  name: z.string(),
  head: z.string().optional(),
  branch: z.string().optional(),
  missing: z.boolean(),
  managed: z.boolean(),
});
export type Worktree = z.infer<typeof worktreeSchema>;

export const worktreeListingSchema = z.object({
  repo_root: z.string().min(1),
  current_checkout_root: z.string().min(1),
  bare: z.boolean(),
  repo_branch: z.string().optional(),
  repo_head: z.string().optional(),
  worktrees: z.array(worktreeSchema),
});
export type WorktreeListing = z.infer<typeof worktreeListingSchema>;

export const createWorktreeRequestSchema = z
  .object({
    name: z.string().min(1).optional(),
    base: z.string().min(1).optional(),
    branch: z.string().min(1).optional(),
  })
  .strict();
export type CreateWorktreeRequest = z.infer<typeof createWorktreeRequestSchema>;

export const createdWorktreeSchema = z.object({
  worktree: worktreeSchema,
  repo_root: z.string().min(1),
  source_root: z.string().min(1),
  cwd: z.string().min(1),
  cwd_fallback: z.boolean(),
  copied_files: z.array(z.string()),
  source_dirty: z.boolean(),
});
export type CreatedWorktree = z.infer<typeof createdWorktreeSchema>;

export const inspectWorktreeRemovalRequestSchema = z
  .object({
    path: z.string().min(1),
    delete_branch: z.boolean().optional(),
    exclude_session_id: z.string().min(1).optional(),
  })
  .strict();
export type InspectWorktreeRemovalRequest = z.infer<typeof inspectWorktreeRemovalRequestSchema>;

export const worktreeRemovalCheckSchema = z.object({
  path: z.string().min(1),
  missing: z.boolean(),
  branch: z.string().optional(),
  uncommitted_files: z.number().int().nonnegative(),
  unique_commits: z.number().int().nonnegative(),
  open_session_ids: z.array(z.string()),
  closed_session_count: z.number().int().nonnegative(),
  has_submodules: z.boolean().optional(),
  locked: z.boolean().optional(),
});
export type WorktreeRemovalCheck = z.infer<typeof worktreeRemovalCheckSchema>;

const discardCountsSchema = z
  .object({
    uncommitted_files: z.number().int().nonnegative(),
    unique_commits: z.number().int().nonnegative(),
  })
  .strict();

export const removeWorktreeRequestSchema = z
  .object({
    path: z.string().min(1),
    delete_branch: z.boolean().optional(),
    exclude_session_id: z.string().min(1).optional(),
    discard: z.union([z.literal('all'), discardCountsSchema]),
    force: z.boolean().optional(),
  })
  .strict();
export type RemoveWorktreeRequest = z.infer<typeof removeWorktreeRequestSchema>;

export const removeWorktreeResponseSchema = z.object({
  deleted: z.literal(true),
});
export type RemoveWorktreeResponse = z.infer<typeof removeWorktreeResponseSchema>;
