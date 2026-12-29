import { z } from 'zod';

import { isoDateTimeSchema } from './primitives';
import { sessionSchema } from './session';

export const projectColorSchema = z.enum([
  'blue',
  'indigo',
  'violet',
  'pink',
  'rose',
  'green',
  'teal',
  'grey',
  'red',
  'sky',
  'lime',
  'yellow',
  'amber',
  'orange',
  'brown',
  'slate',
]);
export type ProjectColor = z.infer<typeof projectColorSchema>;

export const projectIconIdSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
export type ProjectIconId = z.infer<typeof projectIconIdSchema>;

export const projectWorktreeModeSchema = z.enum(['never', 'coordinator', 'always']);
export type ProjectWorktreeMode = z.infer<typeof projectWorktreeModeSchema>;

export const projectWorktreeSettingsSchema = z.object({
  mode: projectWorktreeModeSchema,
  dir: z.string().min(1).optional(),
  reuse: z.boolean(),
  max_spares: z.number().int().min(0).max(20),
  spare_ttl_days: z.number().int().min(1).max(90),
});
export type ProjectWorktreeSettings = z.infer<typeof projectWorktreeSettingsSchema>;

export const projectNotificationSettingsSchema = z.object({
  enabled: z.boolean(),
  coordinator: z.boolean(),
  threads: z.enum(['needs_you', 'needs_you_or_finished', 'never']),
});
export type ProjectNotificationSettings = z.infer<typeof projectNotificationSettingsSchema>;

export const projectFileKindSchema = z.enum(['file', 'folder', 'link', 'text']);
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
  missing: z.boolean().optional(),
  child_count: z.number().int().nonnegative().optional(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

export const projectFolderEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string(),
  is_directory: z.boolean(),
  size: z.number().int().nonnegative().optional(),
  mime_type: z.string().optional(),
  child_count: z.number().int().nonnegative().optional(),
  updated_at: isoDateTimeSchema,
});
export type ProjectFolderEntry = z.infer<typeof projectFolderEntrySchema>;

export const projectOutputSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  mime_type: z.string().optional(),
  thread_id: z.string().min(1).optional().describe('The thread that made the file. Absent when that is not known.'),
  updated_at: isoDateTimeSchema,
});
export type ProjectOutput = z.infer<typeof projectOutputSchema>;

export const projectOutcomeEntrySchema = z.object({
  id: z.string().min(1).describe('Its file id: content, folder entries and deletion go through the file routes.'),
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(['file', 'folder']),
  note: z.string().optional(),
  thread_id: z.string().min(1).optional().describe('The thread that added it. Absent for what the coordinator or the user put there.'),
  added_at: isoDateTimeSchema,
  replaced_at: isoDateTimeSchema.optional().describe('When it was last replaced, if it was.'),
  copied_from: z.string().optional().describe('Where the original is: its path in the repository when it is there.'),
  written_as_text: z.boolean().optional().describe('An agent handed it in as a text; there is no original.'),
  file_count: z.number().int().nonnegative().optional().describe('Of a folder: all files in it when it was added. size is their total size then.'),
  size: z.number().int().nonnegative().optional(),
  mime_type: z.string().optional(),
  child_count: z.number().int().nonnegative().optional(),
});
export type ProjectOutcomeEntry = z.infer<typeof projectOutcomeEntrySchema>;

export const projectPinSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1).describe('Where the file is now: in the worktree of the thread, or after its merge in the main folder.'),
  kind: z.enum(['file', 'folder']),
  note: z.string().optional(),
  thread_id: z.string().min(1).describe('The thread that pinned it.'),
  pinned_at: isoDateTimeSchema,
  size: z.number().int().nonnegative().optional(),
  mime_type: z.string().optional(),
  child_count: z.number().int().nonnegative().optional(),
  missing: z.boolean().optional(),
});
export type ProjectPin = z.infer<typeof projectPinSchema>;

export const projectMemoryEntrySchema = z.object({
  file: z.string().min(1),
  is_index: z.boolean(),
  size: z.number().int().nonnegative(),
  updated_at: isoDateTimeSchema,
  content: z.string().optional(),
});
export type ProjectMemoryEntry = z.infer<typeof projectMemoryEntrySchema>;

export const projectRoleModelSchema = z.object({
  model: z.string().min(1),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
});
export type ProjectRoleModel = z.infer<typeof projectRoleModelSchema>;

export const projectToolGroupSchema = z.enum(['read', 'edit', 'commands', 'browser', 'web', 'helpers']);
export type ProjectToolGroup = z.infer<typeof projectToolGroupSchema>;

export const projectRoleAccessSchema = z.object({
  off: z.array(projectToolGroupSchema),
  off_tools: z
    .array(z.string().min(1))
    .optional()
    .describe('Single built-in tools that are off, by tool name, besides the groups in off. Absent when there are none.'),
  servers: z
    .record(z.string(), z.union([z.enum(['all', 'none']), z.array(z.string())]))
    .describe('By MCP server name; a list names the allowed tools.'),
  new_servers: z.boolean().describe('Whether servers that are not named may be used.'),
});
export type ProjectRoleAccess = z.infer<typeof projectRoleAccessSchema>;

export const projectRoleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  file: z.string().min(1),
  description: z.string(),
  when_to_use: z.string().optional(),
  icon: projectIconIdSchema.optional(),
  color: projectColorSchema.optional(),
  tools: z.array(z.string()).optional(),
  disallowed_tools: z.array(z.string()).optional(),
  models: z
    .array(projectRoleModelSchema)
    .describe('Tried in order. Empty means the same model as the project. model and thinking repeat the first entry.'),
  model: z.string().optional(),
  thinking: z.string().optional(),
  access: projectRoleAccessSchema.optional().describe('Absent means everything.'),
  access_unreadable: z
    .boolean()
    .optional()
    .describe('The choice of tools in the role file cannot be read, so access allows nothing.'),
  prompt: z.string(),
  raw: z.string(),
  updated_at: isoDateTimeSchema,
});
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const roleFieldChangeSchema = z.object({
  field: z.enum(['name', 'when_to_use', 'models', 'tools', 'model', 'thinking', 'prompt', 'icon', 'color']),
  before: z.string().optional(),
  after: z.string().optional(),
});
export type RoleFieldChange = z.infer<typeof roleFieldChangeSchema>;

export const projectThreadCountsSchema = z.object({
  waiting_on_you: z.number().int().nonnegative(),
  working: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  idle: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  stopped: z.number().int().nonnegative(),
  interrupted: z.number().int().nonnegative(),
});
export type ProjectThreadCounts = z.infer<typeof projectThreadCountsSchema>;

export const projectPathsSchema = z.object({
  root_dir: z.string().min(1),
  files_dir: z.string().min(1),
  memory_dir: z.string().min(1),
  outcome_dir: z.string().min(1).optional(),
  outputs_dir: z.string().min(1),
  roles_dir: z.string().min(1),
});
export type ProjectPaths = z.infer<typeof projectPathsSchema>;

export const threadWaitReasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('slot') }),
  z.object({
    kind: z.literal('disk'),
    needed_bytes: z.number().int().nonnegative().optional(),
  }),
  z.object({ kind: z.literal('usage_limit'), resume_at: isoDateTimeSchema.optional() }),
  z.object({ kind: z.literal('worktree'), step: z.enum(['creating', 'setup']) }),
  z.object({ kind: z.literal('offline'), retry_at: isoDateTimeSchema.optional() }),
]);
export type ThreadWaitReason = z.infer<typeof threadWaitReasonSchema>;

export const threadModelSwitchSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  reason: z
    .enum(['quota', 'unavailable', 'failed', 'restored'])
    .describe('Why the first model was left; restored: an earlier model of the list can be used again.'),
  at: isoDateTimeSchema,
  resets_at: isoDateTimeSchema.optional().describe('For quota: when the first model may be used again, if known.'),
});
export type ThreadModelSwitch = z.infer<typeof threadModelSwitchSchema>;

export const projectSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  icon: projectIconIdSchema.optional(),
  color: projectColorSchema.optional(),
  workspace_id: z.string().min(1).optional(),
  workspace_path: z.string().optional(),
  coordinator_session_id: z.string().optional(),
  coordinator_models: z
    .array(projectRoleModelSchema)
    .describe("Tried in order. Empty means the app's default model. coordinator_model and coordinator_thinking repeat the first entry."),
  coordinator_model: z.string().optional(),
  coordinator_thinking: z.string().optional(),
  default_thread_models: z
    .array(projectRoleModelSchema)
    .describe('For threads whose role lists no models. Empty means those of the coordinator. default_thread_model and default_thread_thinking repeat the first entry.'),
  default_thread_model: z.string().optional(),
  default_thread_thinking: z.string().optional(),
  model_switches: z
    .array(threadModelSwitchSchema)
    .optional()
    .describe('When the coordinator went on with another model of its list, newest last.'),
  wait_reason: threadWaitReasonSchema.optional().describe('Only while the coordinator waits.'),
  max_concurrent_threads: z.number().int().positive().optional(),
  continue_after_limit_reset: z.boolean().optional(),
  authorized_paths: z.array(z.string()).optional(),
  notifications: projectNotificationSettingsSchema.optional(),
  worktree: projectWorktreeSettingsSchema.optional(),
  archived_at: isoDateTimeSchema.optional(),
  thread_counts: projectThreadCountsSchema.optional(),
  last_activity_at: isoDateTimeSchema,
  folder_missing: z.boolean().optional(),
  recent_finishes: z
    .array(z.object({ thread_id: z.string().min(1), at: isoDateTimeSchema }))
    .describe('The last completed, failed or interrupted turn of each thread, newest first.'),
  files: z.array(projectFileSchema),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectDetailSchema = projectSummarySchema.extend({
  instructions: z.string(),
  memory: z.array(projectMemoryEntrySchema),
  outcome: z
    .array(projectOutcomeEntrySchema)
    .optional()
    .describe('What is in the outcome folder of the project, newest first. Absent in versions without that folder.'),
  outputs: z.array(projectOutputSchema),
  pins: z
    .array(projectPinSchema)
    .describe('The files and folders that threads of earlier versions pinned as their results, newest first; now they are added to outcome. Their content goes through the file routes with the file id "pin:" and the pin id.'),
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

export const listProjectsQuerySchema = z.object({
  archived: z.enum(['true', 'false', 'all']).optional(),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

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
    default_thread_models: z.array(projectRoleModelSchema).max(20).optional(),
    default_thread_model: z.string().min(1).optional(),
    default_thread_thinking: z.string().min(1).optional(),
    max_concurrent_threads: z.number().int().min(1).max(20).optional(),
    coordinator_models: z.array(projectRoleModelSchema).max(20).optional(),
    coordinator_model: z.string().min(1).optional(),
    coordinator_thinking: z.string().min(1).optional(),
    instructions: z.string().optional(),
    locale: z.string().min(1).optional(),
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
  default_thread_models: z.array(projectRoleModelSchema).max(20).optional(),
  default_thread_model: z.string().nullable().optional(),
  default_thread_thinking: z.string().nullable().optional(),
  max_concurrent_threads: z.number().int().min(1).max(20).nullable().optional(),
  icon: projectIconIdSchema.nullable().optional(),
  color: projectColorSchema.nullable().optional(),
  coordinator_models: z.array(projectRoleModelSchema).max(20).optional(),
  coordinator_model: z.string().nullable().optional(),
  coordinator_thinking: z.string().nullable().optional(),
  continue_after_limit_reset: z.boolean().optional(),
  notifications: projectNotificationSettingsSchema.optional(),
  worktree: projectWorktreeSettingsSchema.extend({ dir: z.string() }).partial().optional(),
  archived: z.boolean().optional(),
});
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

export const deleteProjectRequestSchema = z.object({
  worktrees: z.literal('keep').optional(),
});
export type DeleteProjectRequest = z.infer<typeof deleteProjectRequestSchema>;

export const deleteProjectResponseSchema = z.object({
  deleted: z.literal(true),
  project_id: z.string().min(1),
});

export const retryProjectCoordinatorResponseSchema = z.object({
  retried: z.boolean().describe('False when the coordinator was not waiting.'),
});
export type RetryProjectCoordinatorResponse = z.infer<typeof retryProjectCoordinatorResponseSchema>;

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

export const listProjectMemoryResponseSchema = z.object({
  entries: z.array(projectMemoryEntrySchema),
});
export type ListProjectMemoryResponse = z.infer<typeof listProjectMemoryResponseSchema>;

export const putProjectMemoryRequestSchema = z.object({
  content: z.string(),
});
export type PutProjectMemoryRequest = z.infer<typeof putProjectMemoryRequestSchema>;

export const deleteProjectMemoryResponseSchema = z.object({
  deleted: z.literal(true),
  file: z.string().min(1),
});

export const putProjectRoleRequestSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  icon: projectIconIdSchema.optional(),
  color: projectColorSchema.optional(),
  description: z.string().optional(),
  when_to_use: z.string().optional(),
  tools: z.array(z.string().min(1)).optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  models: z.array(projectRoleModelSchema).max(20).optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  access: projectRoleAccessSchema.nullable().optional(),
  prompt: z.string().optional(),
  raw: z.string().min(1).optional(),
});
export type PutProjectRoleRequest = z.infer<typeof putProjectRoleRequestSchema>;

export const putProjectRoleResponseSchema = z.object({
  role: projectRoleSchema,
  created: z.boolean(),
  changes: z.array(roleFieldChangeSchema),
});
export type PutProjectRoleResponse = z.infer<typeof putProjectRoleResponseSchema>;

export const deleteProjectRoleResponseSchema = z.object({
  deleted: z.literal(true),
  role: z.string().min(1),
});

export const projectToolServerSchema = z.object({
  name: z.string().min(1),
  status: z.enum(['connected', 'disconnected', 'needs_auth', 'failed']),
  tools: z.array(z.object({ name: z.string().min(1), description: z.string().optional() })),
});
export type ProjectToolServer = z.infer<typeof projectToolServerSchema>;

export const listProjectToolsResponseSchema = z.object({
  servers: z.array(projectToolServerSchema),
});
export type ListProjectToolsResponse = z.infer<typeof listProjectToolsResponseSchema>;

export const addProjectFileJsonRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: z.string().min(1),
    name: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('folder'),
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
]);
export type AddProjectFileJsonRequest = z.infer<typeof addProjectFileJsonRequestSchema>;

export const updateProjectFileRequestSchema = z.object({
  path: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  note: z.string().optional(),
});
export type UpdateProjectFileRequest = z.infer<typeof updateProjectFileRequestSchema>;

export const projectFileContentQuerySchema = z.object({
  path: z.string().optional(),
  head: z.coerce.number().int().min(1).max(65_536).optional(),
});
export type ProjectFileContentQuery = z.infer<typeof projectFileContentQuerySchema>;

export const listProjectFileEntriesQuerySchema = z.object({
  path: z.string().optional(),
});
export type ListProjectFileEntriesQuery = z.infer<typeof listProjectFileEntriesQuerySchema>;

export const listProjectFileEntriesResponseSchema = z.object({
  file_id: z.string().min(1),
  path: z.string(),
  entries: z.array(projectFolderEntrySchema),
});
export type ListProjectFileEntriesResponse = z.infer<typeof listProjectFileEntriesResponseSchema>;

export const searchProjectFilesQuerySchema = z.object({
  q: z.string(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type SearchProjectFilesQuery = z.infer<typeof searchProjectFilesQuerySchema>;

export const projectFileSearchHitSchema = z.object({
  file_id: z.string().min(1),
  path: z.string().optional(),
  name: z.string().min(1),
  is_directory: z.boolean(),
  size: z.number().int().nonnegative().optional(),
  updated_at: isoDateTimeSchema,
});
export type ProjectFileSearchHit = z.infer<typeof projectFileSearchHitSchema>;

export const searchProjectFilesResponseSchema = z.object({
  items: z.array(projectFileSearchHitSchema),
});
export type SearchProjectFilesResponse = z.infer<typeof searchProjectFilesResponseSchema>;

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

export const revokeProjectPathAccessRequestSchema = z.object({
  path: z.string().min(1),
});
export type RevokeProjectPathAccessRequest = z.infer<typeof revokeProjectPathAccessRequestSchema>;

export const projectPinParamSchema = z.object({
  project_id: z.string().min(1),
  pin_id: z.string().min(1),
});

export const deleteProjectPinResponseSchema = z.object({
  unpinned: z.literal(true),
  pin_id: z.string().min(1),
});
export type DeleteProjectPinResponse = z.infer<typeof deleteProjectPinResponseSchema>;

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

export const projectModelFallbackSchema = z.object({
  setting: z.enum(['coordinator_model', 'default_thread_model', 'role_model']),
  requested: z.string(),
  used: z.string().optional(),
  dropped_thinking: z.string().optional(),
});
export type ProjectModelFallback = z.infer<typeof projectModelFallbackSchema>;

export const projectSessionActionResponseSchema = z.object({
  project: projectSummarySchema,
  session: sessionSchema,
  model_fallback: projectModelFallbackSchema.optional(),
});
export type ProjectSessionActionResponse = z.infer<typeof projectSessionActionResponseSchema>;

export const projectThreadStatusSchema = z.enum([
  'working',
  'waiting_on_you',
  'idle',
  'done',
  'failed',
  'stopped',
  'interrupted',
  'queued',
]);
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

export const threadTurnOutcomeSchema = z.enum([
  'completed',
  'failed',
  'stopped',
  'interrupted',
  'blocked',
]);
export type ThreadTurnOutcome = z.infer<typeof threadTurnOutcomeSchema>;

export const threadTurnEndSchema = z.object({
  outcome: threadTurnOutcomeSchema,
  reason: z.string().optional(),
  by: z.enum(['user', 'coordinator', 'app']).optional(),
  step_index: z.number().int().nonnegative().optional(),
  step_count: z.number().int().nonnegative().optional(),
  at: isoDateTimeSchema,
});
export type ThreadTurnEnd = z.infer<typeof threadTurnEndSchema>;

export const threadWorkspaceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('main'), path: z.string().min(1) }),
  /** A folder outside the project's repository that the coordinator moved the sub-session to. */
  z.object({ kind: z.literal('folder'), path: z.string().min(1) }),
  z.object({
    kind: z.literal('worktree'),
    worktree_id: z.string().min(1),
    path: z.string().min(1),
    branch: z.string().min(1).optional(),
    base_ref: z.string(),
    base_commit: z.string(),
    link: z.enum(['attached', 'released', 'missing']),
  }),
]);
export type ThreadWorkspace = z.infer<typeof threadWorkspaceSchema>;

export const threadUsageSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cache_read: z.number().nonnegative(),
  cache_creation: z.number().nonnegative(),
  turns: z.number().int().nonnegative(),
  updated_at: isoDateTimeSchema,
});
export type ThreadUsage = z.infer<typeof threadUsageSchema>;

export const threadMainFolderChangesSchema = z
  .object({
    files: z.array(z.string()),
    at: isoDateTimeSchema,
  })
  .describe('Files of the main folder that changed during the last turn of a thread that should have left them alone.');
export type ThreadMainFolderChanges = z.infer<typeof threadMainFolderChangesSchema>;

export const threadBrowserStateSchema = z.object({
  browser_id: z.string().min(1),
  url: z.string().optional(),
  activity: z.string().optional(),
  control: z.enum(['thread', 'user']),
});
export type ThreadBrowserState = z.infer<typeof threadBrowserStateSchema>;

export const projectUsageSchema = z.object({
  threads_done: z.number().int().nonnegative(),
  files_made: z.number().int().nonnegative(),
  total: threadUsageSchema,
  coordinator: threadUsageSchema,
  threads: z.array(
    z.object({
      session_id: z.string().min(1),
      thread_id: z.string().min(1),
      title: z.string(),
      role: z.string().optional(),
      role_name: z.string().optional(),
      status: projectThreadStatusSchema,
      usage: threadUsageSchema,
    }),
  ),
  roles: z.array(
    z.object({
      role: z.string().nullable(),
      role_name: z.string().optional(),
      threads: z.number().int().nonnegative(),
      usage: threadUsageSchema,
    }),
  ),
});
export type ProjectUsage = z.infer<typeof projectUsageSchema>;

export const projectDailyUsageQuerySchema = z.object({
  time_zone: z.string().min(1).max(100).optional(),
});
export type ProjectDailyUsageQuery = z.infer<typeof projectDailyUsageQuerySchema>;

export const projectDailyUsageSchema = z.object({
  time_zone: z.string(),
  days: z.array(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cache_read: z.number().nonnegative(),
      cache_creation: z.number().nonnegative(),
    }),
  ),
});
export type ProjectDailyUsage = z.infer<typeof projectDailyUsageSchema>;

export const threadCompactionSchema = z.object({
  id: z.string().min(1),
  state: z.enum(['running', 'done', 'failed']),
  reason: z.string().optional(),
  at: isoDateTimeSchema,
});

export const threadPermissionModeSchema = z.enum(['yolo', 'auto']);
export type ThreadPermissionMode = z.infer<typeof threadPermissionModeSchema>;

export const threadPullRequestSchema = z.object({
  url: z.string(),
  kind: z.enum(['pr', 'mr']),
  number: z.number().int().positive(),
  title: z.string().optional(),
  state: z.enum(['open', 'draft', 'merged', 'closed']).nullable(),
});
export type ThreadPullRequest = z.infer<typeof threadPullRequestSchema>;

export const projectThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  brief: z.string(),
  role: z.string().optional(),
  role_name: z.string().optional(),
  role_prompt: z.string().optional(),
  disallowed_tools: z.array(z.string()).optional(),
  status: projectThreadStatusSchema,
  status_note: z.string().optional(),
  last_summary: z.string().optional(),
  wait_reason: threadWaitReasonSchema.optional(),
  last_turn: threadTurnEndSchema.optional(),
  turn_intro: z.string().optional(),
  turn_progress: z.array(turnProgressItemSchema).optional(),
  wrap_up: threadWrapUpSchema.optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  model_switches: z
    .array(threadModelSwitchSchema)
    .optional()
    .describe('When the thread went on with the next model of its role, newest last.'),
  permission_mode: threadPermissionModeSchema
    .optional()
    .describe('The own choice of the user for this thread. Absent while it follows the project chat.'),
  effective_permission_mode: threadPermissionModeSchema,
  workspace: threadWorkspaceSchema.optional(),
  main_folder_changes: threadMainFolderChangesSchema.optional(),
  usage: threadUsageSchema.optional(),
  browser: threadBrowserStateSchema.optional(),
  pull_requests: z
    .array(threadPullRequestSchema)
    .optional()
    .describe('Pull requests and merge requests linked to this thread, with their latest known state.'),
  compactions: z
    .array(threadCompactionSchema)
    .optional()
    .describe('Compactions that the coordinator started, newest last.'),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
});
export type ProjectThread = z.infer<typeof projectThreadSchema>;

export const createSessionThreadResponseSchema = projectThreadSchema.extend({
  model_fallback: projectModelFallbackSchema.optional(),
});
export type CreateSessionThreadResponse = z.infer<typeof createSessionThreadResponseSchema>;

export const sessionThreadsParamSchema = z.object({
  session_id: z.string().min(1),
});

export const sessionThreadParamSchema = z.object({
  session_id: z.string().min(1),
  thread_id: z.string().min(1),
});

export const sessionMessageActionParamSchema = z.object({
  session_id: z.string().min(1),
  tail: z.string().min(1),
});

export const projectMessageReportSchema = z.object({
  status: projectThreadStatusSchema,
  outcome: threadTurnOutcomeSchema,
  reason: z.string().optional(),
  step_index: z.number().int().nonnegative().optional(),
  step_count: z.number().int().nonnegative().optional(),
  turn_number: z.number().int().nonnegative().optional(),
  branch: z.string().optional(),
  full_content: z.string().optional(),
  pins: z
    .array(z.object({ name: z.string(), path: z.string(), kind: z.enum(['file', 'folder']) }))
    .optional(),
});
export type ProjectMessageReport = z.infer<typeof projectMessageReportSchema>;

export const sendNowResponseSchema = z.object({
  sent: z.literal(true),
});
export type SendNowResponse = z.infer<typeof sendNowResponseSchema>;

export const mainFolderUserSchema = z.object({
  thread_id: z.string().min(1),
  title: z.string(),
});
export type MainFolderUser = z.infer<typeof mainFolderUserSchema>;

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
  report: projectMessageReportSchema.optional(),
  recipients: z.array(z.string().min(1)).optional(),
  created_at: isoDateTimeSchema,
});
export type PendingProjectMessage = z.infer<typeof pendingProjectMessageSchema>;

export const listSessionThreadsResponseSchema = z.object({
  session_id: z.string().min(1),
  threads: z.array(projectThreadSchema),
  pending_messages: z.array(pendingProjectMessageSchema).optional(),
  main_folder_users: z.array(mainFolderUserSchema).optional(),
  main_folder_others: z.number().int().nonnegative().optional(),
});
export type ListSessionThreadsResponse = z.infer<typeof listSessionThreadsResponseSchema>;

export const createSessionThreadRequestSchema = z.object({
  title: z.string().min(1).max(120),
  brief: z.string().min(1),
  model: z.string().min(1).optional(),
  thinking: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  role_prompt: z.string().optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  auto_start: z.boolean().optional(),
  worktree: z.boolean().optional(),
  base: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  include_uncommitted: z.boolean().optional(),
});
export type CreateSessionThreadRequest = z.infer<typeof createSessionThreadRequestSchema>;

export const updateSessionThreadRequestSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  model: z.string().min(1).optional(),
  thinking: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  role_prompt: z.string().optional(),
  disallowed_tools: z.array(z.string().min(1)).optional(),
  status: projectThreadStatusSchema.optional(),
  status_note: z.string().nullable().optional(),
  permission_mode: threadPermissionModeSchema
    .nullable()
    .optional()
    .describe('null, or the mode that the project chat has, lets the thread follow the project chat again.'),
  action: z.enum(['stop', 'retry']).optional(),
  mark_done: z.boolean().optional(),
  reason: z.string().optional(),
  browser: threadBrowserStateSchema.nullable().optional(),
});
export type UpdateSessionThreadRequest = z.infer<typeof updateSessionThreadRequestSchema>;

export const continueSessionThreadsRequestSchema = z.object({
  thread_ids: z.array(z.string().min(1)).optional(),
});
export type ContinueSessionThreadsRequest = z.infer<typeof continueSessionThreadsRequestSchema>;

export const continueSessionThreadsResponseSchema = z.object({
  threads: z.array(projectThreadSchema),
});
export type ContinueSessionThreadsResponse = z.infer<typeof continueSessionThreadsResponseSchema>;

export const projectWorktreeStateSchema = z.enum([
  'preparing',
  'in_use',
  'kept',
  'spare',
  'attention',
  'removing',
]);
export type ProjectWorktreeState = z.infer<typeof projectWorktreeStateSchema>;

export const worktreeKeptReasonSchema = z.enum([
  'uncommitted',
  'unmerged',
  'unchecked',
  'merge_in_progress',
  'submodule',
  'left',
]);
export type WorktreeKeptReason = z.infer<typeof worktreeKeptReasonSchema>;

export const deleteSessionThreadResponseSchema = z.object({
  deleted: z.literal(true),
  thread_id: z.string().min(1),
  worktree: z
    .object({
      id: z.string().min(1),
      state: projectWorktreeStateSchema,
      kept_reason: worktreeKeptReasonSchema.optional(),
    })
    .optional(),
});
export type DeleteSessionThreadResponse = z.infer<typeof deleteSessionThreadResponseSchema>;

export const projectChangeAreaSchema = z.enum([
  'created',
  'meta',
  'instructions',
  'memory',
  'files',
  'outputs',
  'roles',
  'deleted',
  'threads',
  'worktrees',
  'scripts',
  'usage',
]);
export type ProjectChangeArea = z.infer<typeof projectChangeAreaSchema>;
