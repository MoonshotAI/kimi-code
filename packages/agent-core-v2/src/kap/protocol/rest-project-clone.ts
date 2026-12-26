import { z } from 'zod';

export const projectCloneFailureReasonSchema = z.enum([
  'access',
  'offline',
  'connection_lost',
  'disk_full',
  'branch_missing',
  'git_missing',
  'failed',
]);
export type ProjectCloneFailureReason = z.infer<typeof projectCloneFailureReasonSchema>;

export const projectCloneFailureSchema = z.object({
  reason: projectCloneFailureReasonSchema,
  message: z.string(),
  command: z.string().optional(),
});
export type ProjectCloneFailure = z.infer<typeof projectCloneFailureSchema>;

export const projectCloneRepositorySchema = z.object({
  address: z.string().min(1),
  host: z.string().min(1),
  path: z.string().min(1),
  name: z.string().min(1),
  ssh: z.boolean(),
});
export type ProjectCloneRepository = z.infer<typeof projectCloneRepositorySchema>;

export const projectCloneTargetSchema = z.object({
  parent: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  renamed: z.boolean(),
});
export type ProjectCloneTarget = z.infer<typeof projectCloneTargetSchema>;

export const checkProjectCloneRequestSchema = z.object({
  address: z.string().min(1).max(4096),
  parent: z.string().min(1).optional(),
  known_folders: z.array(z.string().min(1)).max(200).optional(),
});
export type CheckProjectCloneRequest = z.infer<typeof checkProjectCloneRequestSchema>;

export const projectCloneCheckSchema = z.object({
  status: z.enum(['invalid', 'found', 'failed']),
  repository: projectCloneRepositorySchema.optional(),
  branches: z.array(z.string()),
  default_branch: z.string().optional(),
  branch: z.string().optional(),
  failure: projectCloneFailureSchema.optional(),
  target: projectCloneTargetSchema.optional(),
  existing_folder: z.string().optional(),
});
export type ProjectCloneCheck = z.infer<typeof projectCloneCheckSchema>;

export const startProjectCloneRequestSchema = z.object({
  address: z.string().min(1).max(4096),
  parent: z.string().min(1),
  branch: z.string().min(1).optional(),
});
export type StartProjectCloneRequest = z.infer<typeof startProjectCloneRequestSchema>;

export const projectCloneStateSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['cloning', 'done', 'failed', 'cancelled']),
  phase: z.enum(['connecting', 'downloading', 'writing']),
  percent: z.number().min(0).max(100),
  received_bytes: z.number().int().nonnegative().optional(),
  path: z.string().min(1),
  repository: projectCloneRepositorySchema,
  branch: z.string().optional(),
  failure: projectCloneFailureSchema.optional(),
});
export type ProjectCloneState = z.infer<typeof projectCloneStateSchema>;

export const projectCloneIdParamSchema = z.object({
  clone_id: z.string().min(1),
});
export type ProjectCloneIdParam = z.infer<typeof projectCloneIdParamSchema>;
