import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';
import { sessionSchema } from './session';

export const projectFileKindSchema = z.enum(['file', 'link', 'text']);
export type ProjectFileKind = z.infer<typeof projectFileKindSchema>;

export const projectFileSchema = z.object({
  id: z.string().min(1),
  kind: projectFileKindSchema,
  name: z.string().min(1),
  path: z.string(),
  content: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
  mime_type: z.string().optional(),
  note: z.string().optional(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

export const projectOutputSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  mime_type: z.string().optional(),
  updated_at: isoDateTimeSchema,
});
export type ProjectOutput = z.infer<typeof projectOutputSchema>;

export const projectMemoryEntrySchema = z.object({
  file: z.string().min(1),
  is_index: z.boolean(),
  size: z.number().int().nonnegative(),
  updated_at: isoDateTimeSchema,
  content: z.string().optional(),
});
export type ProjectMemoryEntry = z.infer<typeof projectMemoryEntrySchema>;

export const projectRoleSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1),
  description: z.string(),
  when_to_use: z.string().optional(),
  tools: z.array(z.string()).optional(),
  disallowed_tools: z.array(z.string()).optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  prompt: z.string(),
  raw: z.string(),
  updated_at: isoDateTimeSchema,
});
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const projectPathsSchema = z.object({
  root_dir: z.string().min(1),
  files_dir: z.string().min(1),
  memory_dir: z.string().min(1),
  outputs_dir: z.string().min(1),
  roles_dir: z.string().min(1),
});
export type ProjectPaths = z.infer<typeof projectPathsSchema>;

export const projectSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  workspace_id: z.string().min(1).optional(),
  workspace_path: z.string().optional(),
  coordinator_session_id: z.string().optional(),
  default_thread_model: z.string().optional(),
  default_thread_thinking: z.string().optional(),
  max_concurrent_threads: z.number().int().positive().optional(),
  authorized_paths: z.array(z.string()).optional(),
  files: z.array(projectFileSchema),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectDetailSchema = projectSummarySchema.extend({
  instructions: z.string(),
  memory: z.array(projectMemoryEntrySchema),
  outputs: z.array(projectOutputSchema),
  roles: z.array(projectRoleSchema),
  paths: projectPathsSchema,
});
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const projectIdParamSchema = z.object({
  project_id: z.string().min(1),
});

export const projectMemoryParamSchema = z.object({
  project_id: z.string().min(1),
  file: z.string().min(1),
});

export const projectRoleParamSchema = z.object({
  project_id: z.string().min(1),
  role: z.string().min(1),
});

export const projectFileParamSchema = z.object({
  project_id: z.string().min(1),
  file_id: z.string().min(1),
});

export const listProjectsResponseSchema = z.object({
  projects: z.array(projectSummarySchema),
});
export type ListProjectsResponse = z.infer<typeof listProjectsResponseSchema>;

export const createProjectRequestSchema = z
  .object({
    name: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    workspace_id: z.string().min(1).optional(),
    workspace_path: z.string().min(1).optional(),
    default_thread_model: z.string().min(1).optional(),
    default_thread_thinking: z.string().min(1).optional(),
    max_concurrent_threads: z.number().int().min(1).max(20).optional(),
    instructions: z.string().optional(),
  })
  .refine(
    (value) => value.workspace_id !== undefined || value.workspace_path !== undefined,
    { error: 'Either workspace_id or workspace_path is required', path: ['workspace_path'] },
  );
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  description: z.string().max(2000).optional(),
  workspace_id: z.string().nullable().optional(),
  workspace_path: z.string().min(1).optional(),
  coordinator_session_id: z.string().nullable().optional(),
  default_thread_model: z.string().nullable().optional(),
  default_thread_thinking: z.string().nullable().optional(),
  max_concurrent_threads: z.number().int().min(1).max(20).nullable().optional(),
});
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

export const deleteProjectResponseSchema = z.object({
  deleted: z.literal(true),
  project_id: z.string().min(1),
});

export const updateProjectInstructionsRequestSchema = z.object({
  content: z.string(),
});
export type UpdateProjectInstructionsRequest = z.infer<typeof updateProjectInstructionsRequestSchema>;

export const updateProjectInstructionsResponseSchema = z.object({
  project_id: z.string().min(1),
  content: z.string(),
});

export const getProjectMemoryResponseSchema = z.object({
  file: z.string().min(1),
  content: z.string(),
  is_index: z.boolean(),
  updated_at: isoDateTimeSchema,
});
export type GetProjectMemoryResponse = z.infer<typeof getProjectMemoryResponseSchema>;

export const putProjectMemoryRequestSchema = z.object({
  content: z.string(),
});
export type PutProjectMemoryRequest = z.infer<typeof putProjectMemoryRequestSchema>;

export const deleteProjectMemoryResponseSchema = z.object({
  deleted: z.literal(true),
  file: z.string().min(1),
});

export const putProjectRoleRequestSchema = z.object({
  description: z.string().min(1).optional(),
  when_to_use: z.string().optional(),
  tools: z.array(z.string().min(1)).optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  model: z.string().min(1).optional(),
  thinking: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  raw: z.string().min(1).optional(),
});
export type PutProjectRoleRequest = z.infer<typeof putProjectRoleRequestSchema>;

export const deleteProjectRoleResponseSchema = z.object({
  deleted: z.literal(true),
  role: z.string().min(1),
});

export const addProjectFileJsonRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: z.string().min(1),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('link'),
    url: z.string().min(1),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('text'),
    content: z.string().min(1),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('uploaded'),
    name: z.string().min(1),
    content: z.string(),
    mime_type: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('workspace'),
    path: z.string().min(1),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
]);
export type AddProjectFileJsonRequest = z.infer<typeof addProjectFileJsonRequestSchema>;

export const projectPathAccessStatusSchema = z.enum([
  'granted',
  'outside_workspace',
  'os_permission_denied',
  'not_found',
]);
export type ProjectPathAccessStatus = z.infer<typeof projectPathAccessStatusSchema>;

export const checkProjectPathAccessRequestSchema = z.object({
  path: z.string().min(1),
});
export type CheckProjectPathAccessRequest = z.infer<typeof checkProjectPathAccessRequestSchema>;

export const checkProjectPathAccessResponseSchema = z.object({
  status: projectPathAccessStatusSchema,
  resolved_path: z.string().min(1),
  is_directory: z.boolean().optional(),
  reason: z.string().optional(),
});
export type CheckProjectPathAccessResponse = z.infer<typeof checkProjectPathAccessResponseSchema>;

export const grantProjectPathAccessRequestSchema = z.object({
  path: z.string().min(1),
});
export type GrantProjectPathAccessRequest = z.infer<typeof grantProjectPathAccessRequestSchema>;

export const deleteProjectFileResponseSchema = z.object({
  deleted: z.literal(true),
  file_id: z.string().min(1),
});

export const createProjectSessionRequestSchema = z.object({
  title: z.string().min(1).optional(),
  workspace_id: z.string().min(1).optional(),
  workspace_root: z.string().min(1).optional(),
  set_as_primary: z.boolean().optional(),
  locale: z.string().min(1).optional(),
});
export type CreateProjectSessionRequest = z.infer<typeof createProjectSessionRequestSchema>;

export const attachProjectSessionRequestSchema = z.object({
  session_id: z.string().min(1),
  set_as_primary: z.boolean().optional(),
});
export type AttachProjectSessionRequest = z.infer<typeof attachProjectSessionRequestSchema>;

export const projectSessionActionResponseSchema = z.object({
  project: projectSummarySchema,
  session: sessionSchema,
});
export type ProjectSessionActionResponse = z.infer<typeof projectSessionActionResponseSchema>;

export const projectThreadStatusSchema = z.enum(['working', 'waiting_on_you', 'idle', 'done']);
export type ProjectThreadStatus = z.infer<typeof projectThreadStatusSchema>;

export const turnProgressItemSchema = z.object({
  content: z.string().min(1),
  status: z.enum(['pending', 'in_progress', 'completed']),
});
export type TurnProgressItem = z.infer<typeof turnProgressItemSchema>;

export const threadWrapUpSchema = z.object({
  recap: z.string().min(1),
  ask: z.string().optional(),
  updated_at: isoDateTimeSchema,
});
export type ThreadWrapUp = z.infer<typeof threadWrapUpSchema>;

export const projectThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  brief: z.string(),
  role: z.string().optional(),
  role_prompt: z.string().optional(),
  read_only: z.boolean().optional(),
  disallowed_tools: z.array(z.string()).optional(),
  status: projectThreadStatusSchema,
  status_note: z.string().optional(),
  last_summary: z.string().optional(),
  turn_progress: z.array(turnProgressItemSchema).optional(),
  wrap_up: threadWrapUpSchema.optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectThread = z.infer<typeof projectThreadSchema>;

export const sessionThreadsParamSchema = z.object({
  session_id: z.string().min(1),
});

export const sessionThreadParamSchema = z.object({
  session_id: z.string().min(1),
  thread_id: z.string().min(1),
});

export const pendingProjectMessageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  from_label: z.string().min(1),
  to: z.string().min(1),
  target_label: z.string().min(1),
  summary: z.string().min(1),
  content: z.string(),
  delivery: z.enum(['turn', 'steer']),
  forwarded: z.boolean().optional(),
  note: z.string().optional(),
  created_at: isoDateTimeSchema,
});
export type PendingProjectMessage = z.infer<typeof pendingProjectMessageSchema>;

export const listSessionThreadsResponseSchema = z.object({
  session_id: z.string().min(1),
  threads: z.array(projectThreadSchema),
  pending_messages: z.array(pendingProjectMessageSchema).optional(),
});
export type ListSessionThreadsResponse = z.infer<typeof listSessionThreadsResponseSchema>;

export const createSessionThreadRequestSchema = z.object({
  title: z.string().min(1).max(120),
  brief: z.string().min(1),
  model: z.string().min(1).optional(),
  thinking: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  role_prompt: z.string().optional(),
  read_only: z.boolean().optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  auto_start: z.boolean().optional(),
});
export type CreateSessionThreadRequest = z.infer<typeof createSessionThreadRequestSchema>;

export const updateSessionThreadRequestSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  model: z.string().min(1).optional(),
  thinking: z.string().min(1).optional(),
  role_prompt: z.string().optional(),
  read_only: z.boolean().optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  status: projectThreadStatusSchema.optional(),
  status_note: z.string().nullable().optional(),
  action: z.enum(['stop']).optional(),
  mark_done: z.boolean().optional(),
  reason: z.string().optional(),
});
export type UpdateSessionThreadRequest = z.infer<typeof updateSessionThreadRequestSchema>;

export const deleteSessionThreadResponseSchema = z.object({
  deleted: z.literal(true),
  thread_id: z.string().min(1),
});

export const projectChangeAreaSchema = z.enum([
  'created',
  'meta',
  'instructions',
  'memory',
  'files',
  'outputs',
  'roles',
  'deleted',
]);
export type ProjectChangeArea = z.infer<typeof projectChangeAreaSchema>;
