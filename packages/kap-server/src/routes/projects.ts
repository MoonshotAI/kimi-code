import { stat } from 'node:fs/promises';

import {
  Error2,
  ErrorCodes,
  IEventService,
  IProjectService,
  IProjectStoreService,
  IProjectWorktreeService,
  ISessionContext,
  ISessionManager,
  ISessionMessagingService,
  ISessionMetadata,
  ISessionProjectService,
  ISessionThreadsService,
  LOCAL_ENVIRONMENT_ID,
  SessionCreated,
  fixedLevelOf,
  isError2,
  listMadeFolder,
  listPins,
  OUTCOME_FILE_ID_PREFIX,
  resolveProjectModel,
  resumeSessionById,
  thinkingWithin,
  unpinByUser,
  usableRoleModels,
  type BindAgentInput,
  type ConfigureProjectThreadInput,
  type ISessionScopeHandle,
  type KimiProjectMeta,
  type ProjectFileEntry,
  type ProjectModelFallback,
  type ProjectRoleEntry,
  type ProjectThreadRecord,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { z } from 'zod';

import { okEnvelope } from '../envelope';
import { buildContentDisposition } from '../lib/contentDisposition';
import { sendRawError } from '../lib/rawError';
import { requestClientKind } from '../lib/requestClientKind';
import { requestLog } from '../lib/requestLog';
import {
  defineRoute,
  httpErrorSchema,
  type DeleteRouteHost,
  type GetRouteHost,
  type PatchRouteHost,
  type PostRouteHost,
  type PutRouteHost,
} from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  addProjectFileJsonRequestSchema,
  attachProjectSessionRequestSchema,
  checkProjectPathAccessRequestSchema,
  checkProjectPathAccessResponseSchema,
  continueSessionThreadsRequestSchema,
  continueSessionThreadsResponseSchema,
  createProjectRequestSchema,
  createProjectSessionRequestSchema,
  createSessionThreadRequestSchema,
  createSessionThreadResponseSchema,
  deleteProjectFileResponseSchema,
  deleteProjectMemoryResponseSchema,
  deleteProjectPinResponseSchema,
  deleteProjectRequestSchema,
  deleteProjectResponseSchema,
  deleteProjectRoleResponseSchema,
  deleteSessionThreadResponseSchema,
  getProjectMemoryResponseSchema,
  grantProjectPathAccessRequestSchema,
  listProjectFileEntriesQuerySchema,
  listProjectFileEntriesResponseSchema,
  listProjectMemoryResponseSchema,
  listProjectToolsResponseSchema,
  listProjectsQuerySchema,
  listProjectsResponseSchema,
  listSessionThreadsResponseSchema,
  projectDetailSchema,
  projectFileContentQuerySchema,
  projectFileParamSchema,
  projectFileSchema,
  projectIdParamSchema,
  projectMemoryEntrySchema,
  projectMemoryParamSchema,
  projectPinParamSchema,
  projectRoleParamSchema,
  projectRoleSchema,
  projectSessionActionResponseSchema,
  projectSummarySchema,
  projectThreadSchema,
  projectUsageSchema,
  projectDailyUsageQuerySchema,
  projectDailyUsageSchema,
  putProjectMemoryRequestSchema,
  putProjectRoleRequestSchema,
  putProjectRoleResponseSchema,
  retryProjectCoordinatorResponseSchema,
  revokeProjectPathAccessRequestSchema,
  searchProjectFilesQuerySchema,
  searchProjectFilesResponseSchema,
  sendNowResponseSchema,
  sessionMessageActionParamSchema,
  sessionThreadParamSchema,
  sessionThreadsParamSchema,
  updateProjectFileRequestSchema,
  updateProjectInstructionsRequestSchema,
  updateProjectInstructionsResponseSchema,
  updateProjectRequestSchema,
  updateSessionThreadRequestSchema,
  type AddProjectFileJsonRequest,
  type DeleteSessionThreadResponse,
  type ListSessionThreadsResponse,
  type ProjectSummary,
  type UpdateSessionThreadRequest,
} from '../protocol/rest-project';
import {
  folderSubPath,
  matchesEtag,
  openProjectFileContent,
  requireProjectFile,
  requireProjectFolder,
  searchProjectFiles,
  sortFolderEntries,
} from '../services/projects/projectFiles';
import {
  fromWireBrowserState,
  fromWireRoleAccess,
  toWireModelFallback,
  toWirePendingProjectMessage,
  toWireProjectDetail,
  toWireProjectFile,
  toWireProjectFolderEntry,
  toWireProjectMemory,
  toWireProjectRole,
  toWireProjectSummary,
  toWireProjectThread,
  toWireProjectUsage,
  toWireProjectDailyUsage,
  toWireRoleFieldChange,
  type ProjectSummaryFacts,
} from '../services/projects/projectWire';
import { projectToolServers } from '../services/projects/projectTools';
import { workspaceRootOf } from '../services/workspaceVisibility';
import { ProtocolError } from '../transport/errors';
import { resolveActionTarget, runAction, type ActionTable } from './action-dispatch';
import { creationMainAgentBinding } from './sessionAgentConfig';
import { sendMappedError, sessionConflictErrors } from './sessionErrors';
import { resolveSessionFacts, toWireSession } from './sessions';

type ProjectsRouteHost = GetRouteHost & PostRouteHost & PutRouteHost & PatchRouteHost & DeleteRouteHost;

interface Request {
  readonly id: string;
}

interface Reply {
  send(payload: unknown): unknown;
}

interface MultipartFileLike {
  readonly type: 'file';
  readonly file: NodeJS.ReadableStream;
  readonly filename: string;
  readonly mimetype: string;
  readonly fields: Record<string, unknown>;
}

type MultipartPartLike = MultipartFileLike | { readonly type: 'field' };

interface MultipartRequestLike {
  readonly body: unknown;
  isMultipart?: () => boolean;
  parts?: (opts?: unknown) => AsyncIterable<MultipartPartLike>;
}

interface StreamReplyLike {
  code(status: number): StreamReplyLike;
  type(mime: string): StreamReplyLike;
  header(name: string, value: string | number): StreamReplyLike;
  send(payload?: unknown): unknown;
}

const NEW_ROLE = 'new';
const OUTPUT_FILE_ID_PREFIX = 'output:';
const DEFAULT_SEARCH_LIMIT = 200;
export const PROJECT_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
const ACTIVE_CONTENT_TYPES = /^(text\/html|image\/svg\+xml|application\/xml|application\/xhtml\+xml)\b/;
const SANDBOXED_CONTENT_POLICY =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

const projectErrors = {
  [ErrorCode.VALIDATION_FAILED]: {},
  [ErrorCode.PROJECT_NOT_FOUND]: {},
  [ErrorCode.PROJECT_STATE_INVALID]: {},
} as const;

const fileErrors = { ...projectErrors, [ErrorCode.FILE_NOT_FOUND]: {} } as const;

const contentErrorResponses = errorResponsesByStatus([
  ErrorCode.VALIDATION_FAILED,
  ErrorCode.FS_PERMISSION_DENIED,
  ErrorCode.FILE_NOT_FOUND,
  ErrorCode.PROJECT_NOT_FOUND,
  ErrorCode.FS_IS_DIRECTORY,
  ErrorCode.PROJECT_STATE_INVALID,
  ErrorCode.FS_PATH_ESCAPES_SESSION,
  ErrorCode.INTERNAL_ERROR,
]);

const sessionErrors = {
  [ErrorCode.VALIDATION_FAILED]: {},
  [ErrorCode.SESSION_NOT_FOUND]: {},
  [ErrorCode.PROJECT_STATE_INVALID]: {},
  ...sessionConflictErrors,
} as const;

const threadErrors = { ...sessionErrors, [ErrorCode.THREAD_NOT_FOUND]: {} } as const;

export function registerProjectsRoutes(app: ProjectsRouteHost, core: Scope): void {
  registerProjectRoutes(app, core);
  registerInstructionAndMemoryRoutes(app, core);
  registerRoleRoutes(app, core);
  registerToolRoutes(app, core);
  registerFileRoutes(app, core);
  registerAccessRoutes(app, core);
  registerProjectSessionRoutes(app, core);
  registerThreadRoutes(app, core);
}

function errorResponsesByStatus(codes: readonly ErrorCode[]): Record<number, Record<string, unknown>> {
  const statuses = new Map<number, Record<string, unknown>[]>();
  for (const code of codes) {
    const status = Math.floor(code / 100);
    statuses.set(status, [...(statuses.get(status) ?? []), httpErrorSchema(code)]);
  }
  return Object.fromEntries(
    [...statuses].map(([status, schemas]) => [status, schemas.length === 1 ? schemas[0]! : { oneOf: schemas }]),
  );
}

function rawErrorReply(reply: Reply): Reply {
  const raw = reply as unknown as Parameters<typeof sendRawError>[0];
  return { send: (payload) => sendRawError(raw, payload as { code: number }) };
}

async function answer<T>(req: Request, reply: Reply, run: () => Promise<T>): Promise<void> {
  try {
    reply.send(okEnvelope(await run(), req.id));
  } catch (error) {
    sendMappedError(reply, req, error);
  }
}

function registerProjectRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects',
      querystring: listProjectsQuerySchema,
      success: { data: listProjectsResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description:
        'List Projects. archived selects active Projects ("false", the default), archived ones ("true") or both ("all")',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const archived = req.query.archived ?? 'false';
        const projects = (await store().list()).filter(
          (meta) => archived === 'all' || (meta.archivedAt !== undefined) === (archived === 'true'),
        );
        return { projects: await Promise.all(projects.map((meta) => summaryOf(store(), meta, req))) };
      }),
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects',
      body: createProjectRequestSchema,
      success: { data: projectDetailSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.WORKSPACE_NOT_FOUND]: {} },
      description:
        'Create a new Project with its default roles. locale selects the language of the default roles',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const workspace =
          req.body.workspace_id === undefined
            ? undefined
            : await requireWorkspace(core, req.body.workspace_id);
        const workspacePath = req.body.workspace_path?.trim() || workspace?.root;
        if (workspacePath === undefined) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            'Either workspace_id or workspace_path is required',
          );
        }
        const created = await store().create({
          name: req.body.name,
          description: req.body.description,
          workspaceId: workspace?.id,
          workspacePath,
          defaultThreadModels: req.body.default_thread_models,
          defaultThreadModel: req.body.default_thread_model,
          defaultThreadThinking: req.body.default_thread_thinking,
          maxConcurrentThreads: req.body.max_concurrent_threads,
          coordinatorModels: req.body.coordinator_models,
          coordinatorModel: req.body.coordinator_model,
          coordinatorThinking: req.body.coordinator_thinking,
          instructions: req.body.instructions,
          locale: req.body.locale,
        });
        return detailOf(store(), created.id, req);
      }),
  );
  app.post(createRoute.path, createRoute.options, createRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      success: { data: projectDetailSchema },
      errors: projectErrors,
      description: 'Get full Project details including instructions, memory, files, outputs, and roles',
      tags: ['projects'],
    },
    (req, reply) => answer(req, reply, () => detailOf(store(), req.params.project_id, req)),
  );
  app.get(getRoute.path, getRoute.options, getRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const updateRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      body: updateProjectRequestSchema,
      success: { data: projectSummarySchema },
      errors: { ...projectErrors, [ErrorCode.WORKSPACE_NOT_FOUND]: {}, [ErrorCode.SESSION_BUSY]: {} },
      description:
        'Update Project settings. Absent fields stay as they are, and null or an empty list clears a field. A single model or thinking level replaces the list by one entry. The main folder cannot change while a thread is working. archived hides the Project from the default list',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const { body } = req;
        const project = await requireProject(store(), req.params.project_id);
        const workspaceId = body.workspace_id?.trim() || undefined;
        const workspace =
          workspaceId === undefined ? undefined : await requireWorkspace(core, workspaceId);
        const workspacePath = body.workspace_path ?? workspace?.root;
        if (workspacePath !== undefined && workspacePath !== project.workspacePath) {
          await assertNoWorkingThread(core, project.id);
        }
        const updated = await store().update(project.id, {
          name: body.name,
          description: body.description,
          workspaceId: body.workspace_id,
          workspacePath,
          coordinatorSessionId: body.coordinator_session_id,
          defaultThreadModels: body.default_thread_models,
          defaultThreadModel: body.default_thread_model,
          defaultThreadThinking: body.default_thread_thinking,
          maxConcurrentThreads: body.max_concurrent_threads,
          icon: body.icon,
          color: body.color,
          coordinatorModels: body.coordinator_models,
          coordinatorModel: body.coordinator_model,
          coordinatorThinking: body.coordinator_thinking,
          continueAfterLimitReset: body.continue_after_limit_reset,
          notifications: body.notifications,
          worktree:
            body.worktree === undefined
              ? undefined
              : withoutUndefined({
                  mode: body.worktree.mode,
                  dir: body.worktree.dir,
                  reuse: body.worktree.reuse,
                  maxSpares: body.worktree.max_spares,
                  spareTtlDays: body.worktree.spare_ttl_days,
                }),
          archived: body.archived,
        });
        return summaryOf(store(), updated, req);
      }),
  );
  app.patch(updateRoute.path, updateRoute.options, updateRoute.handler as Parameters<PatchRouteHost['patch']>[2]);

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      querystring: deleteProjectRequestSchema,
      body: deleteProjectRequestSchema.nullish(),
      success: { data: deleteProjectResponseSchema },
      errors: projectErrors,
      description:
        'Delete a Project and its managed files. The main folder, the coordinator session and the worktrees of its threads stay; "keep" is the only value of worktrees',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        await store().delete(project.id);
        return { deleted: true as const, project_id: project.id };
      }),
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);

  const usageRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/usage',
      params: projectIdParamSchema,
      success: { data: projectUsageSchema },
      errors: projectErrors,
      description: 'Token usage of a Project in total, for the coordinator, for each thread and for each role',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return toWireProjectUsage(await store().usage(project.id));
      }),
  );
  app.get(usageRoute.path, usageRoute.options, usageRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const dailyUsageRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/usage/daily',
      params: projectIdParamSchema,
      querystring: projectDailyUsageQuerySchema,
      success: { data: projectDailyUsageSchema },
      errors: projectErrors,
      description:
        'Token usage of a Project by local day, worked out from the logs of its sessions; the days add up to the total of the usage',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return toWireProjectDailyUsage(await store().dailyUsage(project.id, req.query.time_zone));
      }),
  );
  app.get(dailyUsageRoute.path, dailyUsageRoute.options, dailyUsageRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const retryRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/retry',
      params: projectIdParamSchema,
      success: { data: retryProjectCoordinatorResponseSchema },
      errors: projectErrors,
      description:
        'Let the coordinator of a Project try again now while it waits for a connection (wait_reason of the Project). Does nothing when it is not waiting',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const sessionId = project.coordinatorSessionId;
        const session = sessionId === undefined ? undefined : core.accessor.get(ISessionManager).get(sessionId);
        return { retried: session?.accessor.get(ISessionThreadsService).retryCoordinator() === true };
      }),
  );
  app.post(retryRoute.path, retryRoute.options, retryRoute.handler as Parameters<PostRouteHost['post']>[2]);
}

function registerInstructionAndMemoryRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);

  const putInstructionsRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/instructions',
      params: projectIdParamSchema,
      body: updateProjectInstructionsRequestSchema,
      success: { data: updateProjectInstructionsResponseSchema },
      errors: projectErrors,
      description: 'Write Project instructions.md directly',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        await store().writeInstructions(project.id, req.body.content);
        return { project_id: project.id, content: req.body.content };
      }),
  );
  app.put(putInstructionsRoute.path, putInstructionsRoute.options, putInstructionsRoute.handler as Parameters<PutRouteHost['put']>[2]);

  const listMemoryRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/memory',
      params: projectIdParamSchema,
      success: { data: listProjectMemoryResponseSchema },
      errors: projectErrors,
      description: 'List the memory files of a Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return { entries: (await store().listMemory(project.id)).map(toWireProjectMemory) };
      }),
  );
  app.get(listMemoryRoute.path, listMemoryRoute.options, listMemoryRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const getMemoryRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      success: { data: getProjectMemoryResponseSchema },
      errors: projectErrors,
      description: 'Read a Project memory markdown file',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const memory = await store().readMemory(project.id, req.params.file);
        return {
          file: memory.file,
          content: memory.content,
          is_index: memory.isIndex,
          updated_at: new Date(memory.updatedAt).toISOString(),
        };
      }),
  );
  app.get(getMemoryRoute.path, getMemoryRoute.options, getMemoryRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const putMemoryRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      body: putProjectMemoryRequestSchema,
      success: { data: projectMemoryEntrySchema },
      errors: projectErrors,
      description: 'Write or create a Project memory markdown file',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return toWireProjectMemory(
          await store().writeMemory(project.id, req.params.file, req.body.content),
        );
      }),
  );
  app.put(putMemoryRoute.path, putMemoryRoute.options, putMemoryRoute.handler as Parameters<PutRouteHost['put']>[2]);

  const deleteMemoryRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      success: { data: deleteProjectMemoryResponseSchema },
      errors: projectErrors,
      description: 'Delete a Project topic memory file (MEMORY.md is protected)',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        await store().deleteMemory(project.id, req.params.file);
        return { deleted: true as const, file: req.params.file };
      }),
  );
  app.delete(deleteMemoryRoute.path, deleteMemoryRoute.options, deleteMemoryRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);
}

function registerRoleRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);
  const roleErrors = { ...projectErrors, [ErrorCode.PROJECT_ROLE_NOT_FOUND]: {} } as const;

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      success: { data: projectRoleSchema },
      errors: roleErrors,
      description: 'Read a role of a Project by its id',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return toWireProjectRole(await requireRole(store(), project.id, req.params.role));
      }),
  );
  app.get(getRoute.path, getRoute.options, getRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const putRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      body: putProjectRoleRequestSchema,
      success: { data: putProjectRoleResponseSchema },
      errors: roleErrors,
      description:
        'Change the role with this id, or create one when role is "new". Absent fields stay as they are, an empty string or list clears a field, and access: null allows everything. model and thinking replace models by one entry. changes lists what differs from before',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const roleId =
          req.params.role === NEW_ROLE
            ? undefined
            : (await requireRole(store(), project.id, req.params.role)).id;
        const saved = await store().writeRole(project.id, roleId, {
          name: req.body.name,
          icon: req.body.icon,
          color: req.body.color,
          description: req.body.description,
          whenToUse: req.body.when_to_use,
          tools: req.body.tools,
          disallowedTools: req.body.disallowed_tools,
          models: req.body.models,
          model: req.body.model,
          thinking: req.body.thinking,
          access: req.body.access && fromWireRoleAccess(req.body.access),
          prompt: req.body.prompt,
          raw: req.body.raw,
        });
        return {
          role: toWireProjectRole(saved.role),
          created: saved.created,
          changes: saved.changes.map(toWireRoleFieldChange),
        };
      }),
  );
  app.put(putRoute.path, putRoute.options, putRoute.handler as Parameters<PutRouteHost['put']>[2]);

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      success: { data: deleteProjectRoleResponseSchema },
      errors: roleErrors,
      description: 'Delete a role of a Project by its id',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const role = await requireRole(store(), project.id, req.params.role);
        await store().deleteRole(project.id, role.id);
        return { deleted: true as const, role: role.id };
      }),
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);
}

function registerToolRoutes(app: ProjectsRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/tools',
      params: projectIdParamSchema,
      success: { data: listProjectToolsResponseSchema },
      errors: projectErrors,
      description:
        'List the MCP servers of a Project and their tools, to choose what a role may use. Without an open coordinator session every server is disconnected and without tools. The built-in browser is not a server',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => ({
        servers: await projectToolServers(
          core,
          await requireProject(core.accessor.get(IProjectStoreService), req.params.project_id),
        ),
      })),
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<GetRouteHost['get']>[2]);
}

function registerFileRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);

  const addRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/files',
      params: projectIdParamSchema,
      success: { data: projectFileSchema },
      consumes: ['multipart/form-data', 'application/json'],
      errors: {
        ...projectErrors,
        [ErrorCode.FILE_TOO_LARGE]: { detailsSchema: z.object({ limit_bytes: z.number().int() }) },
      },
      description:
        'Add to the files of a Project: a file or folder on this computer by path, a link, or a text snippet as JSON, or an uploaded file of at most 100 MB as multipart, which is stored unchanged',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const request = req as unknown as MultipartRequestLike;
        const entry =
          request.isMultipart?.() === true
            ? await addUpload(store(), project.id, request)
            : await addReference(store(), project.id, parseAddFileRequest(request.body));
        return toWireProjectFile(entry);
      }),
  );
  app.post(addRoute.path, addRoute.options, addRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const searchRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/files::search',
      params: projectIdParamSchema,
      querystring: searchProjectFilesQuerySchema,
      success: { data: searchProjectFilesResponseSchema },
      errors: projectErrors,
      description:
        'Find files and folders of a Project by name, looking up to six levels into its folders. path is set for items inside a folder',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const hits = await searchProjectFiles(
          store(),
          project,
          req.query.q,
          req.query.limit ?? DEFAULT_SEARCH_LIMIT,
        );
        return {
          items: hits.map((hit) => ({
            file_id: hit.fileId,
            path: hit.path,
            name: hit.name,
            is_directory: hit.isDirectory,
            size: hit.size,
            updated_at: new Date(hit.updatedAt).toISOString(),
          })),
        };
      }),
  );
  app.get(searchRoute.path, searchRoute.options, searchRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const updateRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/projects/{project_id}/files/{file_id}',
      params: projectFileParamSchema,
      body: updateProjectFileRequestSchema,
      success: { data: projectFileSchema },
      errors: fileErrors,
      description: 'Point a file or folder of a Project at a new path, rename it or change its note',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const { path, name, note } = req.body;
        const project = await requireProject(store(), req.params.project_id);
        let entry = requireProjectFile(project, req.params.file_id);
        if (path !== undefined) entry = await store().relocateFile(project.id, entry.id, path);
        if (name !== undefined || note !== undefined) {
          entry = await store().updateFile(project.id, entry.id, { name, note });
        }
        return toWireProjectFile(entry);
      }),
  );
  app.patch(updateRoute.path, updateRoute.options, updateRoute.handler as Parameters<PatchRouteHost['patch']>[2]);

  const entriesRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/files/{file_id}/entries',
      params: projectFileParamSchema,
      querystring: listProjectFileEntriesQuerySchema,
      success: { data: listProjectFileEntriesResponseSchema },
      errors: { ...fileErrors, [ErrorCode.FS_PATH_ESCAPES_SESSION]: {} },
      description:
        'List what a folder of a Project holds, folders first. path is relative to that folder and may not leave it',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const path = folderSubPath(req.query.path);
        const fileId = req.params.file_id;
        const made = await listMadeFolder(store(), project.id, fileId, path);
        const entries = made ?? (await store().listFileEntries(project.id, requireProjectFolder(project, fileId).id, path));
        return {
          file_id: fileId,
          path: path ?? '',
          entries: sortFolderEntries(entries).map(toWireProjectFolderEntry),
        };
      }),
  );
  app.get(entriesRoute.path, entriesRoute.options, entriesRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const contentRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/files/{file_id}/content',
      params: projectFileParamSchema,
      querystring: projectFileContentQuerySchema,
      rawResponse: {
        200: { type: 'string', format: 'binary' },
        304: { type: 'null', description: 'The content still matches If-None-Match' },
        ...contentErrorResponses,
      },
      rawErrorStatus: true,
      description:
        'Read the raw content of a Project file or output file. path selects a file inside a folder and may not leave it; head returns only the first bytes. The ETag changes with the content. Errors carry the usual envelope with the HTTP status their code starts with',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const project = await requireProject(store(), req.params.project_id);
        const content = await openProjectFileContent(store(), project, req.params.file_id, req.query);
        const raw = reply as unknown as StreamReplyLike;
        raw.header('etag', content.etag).header('cache-control', 'private, no-cache');
        if (matchesEtag(req.headers['if-none-match'], content.etag)) {
          await content.discard();
          return raw.code(304).send() as void;
        }
        if (ACTIVE_CONTENT_TYPES.test(content.mimeType)) {
          raw.header('content-security-policy', SANDBOXED_CONTENT_POLICY);
        }
        raw
          .type(content.mimeType)
          .header('content-length', content.size)
          .header('content-disposition', buildContentDisposition(content.name, content.mimeType));
        return raw.send(content.body()) as void;
      } catch (error) {
        sendMappedError(rawErrorReply(reply), req, error);
      }
    },
  );
  app.get(contentRoute.path, contentRoute.options, contentRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/files/{file_id}',
      params: projectFileParamSchema,
      success: { data: deleteProjectFileResponseSchema },
      errors: fileErrors,
      description: 'Delete an uploaded or output file, or unlink a file, folder or link from a Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const fileId = req.params.file_id;
        if (![OUTPUT_FILE_ID_PREFIX, OUTCOME_FILE_ID_PREFIX].some((prefix) => fileId.startsWith(prefix))) requireProjectFile(project, fileId);
        await store().deleteFile(project.id, fileId);
        return { deleted: true as const, file_id: fileId };
      }),
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);

  const unpinRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/pins/{pin_id}',
      params: projectPinParamSchema,
      success: { data: deleteProjectPinResponseSchema },
      errors: fileErrors,
      description:
        'Take away a pin that a thread set. The file stays, and that thread cannot pin it again by itself',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        if (!(await unpinByUser(store(), project.id, req.params.pin_id))) {
          throw new Error2(ErrorCodes.FILE_NOT_FOUND, `Pin "${req.params.pin_id}" not found`);
        }
        return { unpinned: true as const, pin_id: req.params.pin_id };
      }),
  );
  app.delete(unpinRoute.path, unpinRoute.options, unpinRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);
}

function registerAccessRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);

  const checkRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/access/check',
      params: projectIdParamSchema,
      body: checkProjectPathAccessRequestSchema,
      success: { data: checkProjectPathAccessResponseSchema },
      errors: projectErrors,
      description: 'Inspect whether a local file path is readable and authorized for this Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const workspace =
          project.workspaceId === undefined
            ? undefined
            : await core.accessor.get(IProjectService).get(project.workspaceId);
        const inspection = await store().inspectPathAccess(
          project.id,
          req.body.path,
          workspace?.additionalDirs,
        );
        return { status: inspection.status, resolved_path: inspection.path };
      }),
  );
  app.post(checkRoute.path, checkRoute.options, checkRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const grantRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/access/grant',
      params: projectIdParamSchema,
      body: grantProjectPathAccessRequestSchema,
      success: { data: projectSummarySchema },
      errors: projectErrors,
      description: 'Grant read access to an external local file path for this Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return summaryOf(store(), await store().grantPathAccess(project.id, req.body.path), req);
      }),
  );
  app.post(grantRoute.path, grantRoute.options, grantRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const revokeRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/access/revoke',
      params: projectIdParamSchema,
      body: revokeProjectPathAccessRequestSchema,
      success: { data: projectSummarySchema },
      errors: projectErrors,
      description: 'Take back read access to a path granted to this Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        return summaryOf(store(), await store().revokeAuthorizedPath(project.id, req.body.path), req);
      }),
  );
  app.post(revokeRoute.path, revokeRoute.options, revokeRoute.handler as Parameters<PostRouteHost['post']>[2]);
}

function registerProjectSessionRoutes(app: ProjectsRouteHost, core: Scope): void {
  const store = (): IProjectStoreService => core.accessor.get(IProjectStoreService);

  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/sessions',
      params: projectIdParamSchema,
      body: createProjectSessionRequestSchema,
      success: { data: projectSessionActionResponseSchema },
      errors: {
        ...projectErrors,
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.AUTH_MODEL_NOT_RESOLVED]: {},
      },
      description:
        "Create a new Coordinator session linked to this Project, with the Project's coordinator model and thinking level and a short welcome. When that model or level is no longer available the app's default is used, the setting stays, and model_fallback says so",
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const requestedWorkspaceId = req.body.workspace_id?.trim() || undefined;
        const registry = core.accessor.get(IProjectService);
        const workspace =
          requestedWorkspaceId === undefined
            ? project.workspaceId === undefined
              ? undefined
              : await registry.get(project.workspaceId)
            : await requireWorkspace(core, requestedWorkspaceId);
        if (workspace !== undefined) await registry.touch(workspace.id);
        const workDir =
          req.body.workspace_root?.trim() || workspace?.root || project.workspacePath?.trim();
        if (!workDir) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            'Project requires a local workspace directory before starting a session',
          );
        }
        const { binding, fallback } = await coordinatorBinding(core, project);
        const handle = await core.accessor.get(ISessionManager).create({
          workspaceId: workspace?.id,
          workDir,
          environmentId: LOCAL_ENVIRONMENT_ID,
          mainAgentBinding: binding,
          kimiProjectId: project.id,
          ensureMainAgent: true,
          clientKind: requestClientKind(core, req),
        });
        await handle.accessor.get(ISessionMetadata).update(
          { title: req.body.title ?? project.name, titleKind: 'custom' },
          { touchUpdatedAt: false },
        );
        await handle.accessor.get(ISessionProjectService).seedCoordinatorOpeningMessage({
          locale: req.body.locale,
        });

        const primary =
          req.body.set_as_primary !== false || project.coordinatorSessionId === undefined;
        const updated = primary
          ? await store().update(project.id, { coordinatorSessionId: handle.id })
          : project;
        const session = await sessionOf(core, handle);
        core.accessor.get(IEventService).publish(
          new SessionCreated({ payload: { agentId: 'main', sessionId: session.id, session } }),
        );
        return {
          project: await summaryOf(store(), updated, req),
          session,
          model_fallback: fallback === undefined ? undefined : toWireModelFallback(fallback),
        };
      }),
  );
  app.post(createRoute.path, createRoute.options, createRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const attachRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/sessions::attach',
      params: projectIdParamSchema,
      body: attachProjectSessionRequestSchema,
      success: { data: projectSessionActionResponseSchema },
      errors: { ...projectErrors, [ErrorCode.SESSION_NOT_FOUND]: {}, ...sessionConflictErrors },
      description: 'Attach an existing session into this Project',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const project = await requireProject(store(), req.params.project_id);
        const handle = await requireSession(core, req.body.session_id);
        await handle.accessor.get(ISessionProjectService).bindProject(project.id);
        const primary = req.body.set_as_primary === true || project.coordinatorSessionId === undefined;
        const updated = primary
          ? await store().update(project.id, { coordinatorSessionId: handle.id })
          : project;
        return {
          project: await summaryOf(store(), updated, req),
          session: await sessionOf(core, handle),
        };
      }),
  );
  app.post(attachRoute.path, attachRoute.options, attachRoute.handler as Parameters<PostRouteHost['post']>[2]);
}

function registerThreadRoutes(app: ProjectsRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/threads',
      params: sessionThreadsParamSchema,
      success: { data: listSessionThreadsResponseSchema },
      errors: sessionErrors,
      description:
        'List all Project Threads in a session, the messages waiting for an agent, and the threads that work in the main folder now',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const session = await requireSession(core, req.params.session_id);
        const service = session.accessor.get(ISessionThreadsService);
        const threads = await service.list();
        service.refreshPullRequests?.();
        const pending = session.accessor.get(ISessionMessagingService).listPendingMessages();
        return {
          session_id: req.params.session_id,
          threads: threads.map((thread) => wireThread(service, thread)),
          pending_messages: pending.map(toWirePendingProjectMessage),
          ...(await mainFolderUsers(core, session.id, req)),
        };
      }),
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/threads',
      params: sessionThreadsParamSchema,
      body: createSessionThreadRequestSchema,
      success: { data: createSessionThreadResponseSchema },
      errors: sessionErrors,
      description:
        'Create and optionally start a Project Thread in a session. worktree asks for a worktree of its own; base, branch and include_uncommitted say how that worktree starts. When the stored model of the role or the Project is no longer available the app\'s default is used and model_fallback says so',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const session = await requireSession(core, req.params.session_id);
        const service = session.accessor.get(ISessionThreadsService);
        const created = await service.create({
          title: req.body.title,
          brief: req.body.brief,
          model: req.body.model,
          thinking: req.body.thinking,
          role: req.body.role,
          rolePrompt: req.body.role_prompt,
          disallowedTools: req.body.disallowed_tools,
          autoStart: req.body.auto_start,
          worktree: req.body.worktree,
          base: req.body.base,
          branch: req.body.branch,
          includeUncommitted: req.body.include_uncommitted,
        });
        return {
          ...wireThread(service, created),
          model_fallback:
            created.modelFallback === undefined ? undefined : toWireModelFallback(created.modelFallback),
        };
      }),
  );
  app.post(createRoute.path, createRoute.options, createRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const continueRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/threads::continue',
      params: sessionThreadsParamSchema,
      body: continueSessionThreadsRequestSchema,
      success: { data: continueSessionThreadsResponseSchema },
      errors: threadErrors,
      description: 'Continue interrupted Project Threads: those in thread_ids, or all of them without it',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const session = await requireSession(core, req.params.session_id);
        const service = session.accessor.get(ISessionThreadsService);
        for (const threadId of req.body.thread_ids ?? []) await requireThread(service, threadId);
        const threads = await service.continueInterrupted(req.body.thread_ids);
        return { threads: threads.map((thread) => wireThread(service, thread)) };
      }),
  );
  app.post(continueRoute.path, continueRoute.options, continueRoute.handler as Parameters<PostRouteHost['post']>[2]);

  const updateRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/sessions/{session_id}/threads/{thread_id}',
      params: sessionThreadParamSchema,
      body: updateSessionThreadRequestSchema,
      success: { data: projectThreadSchema },
      errors: threadErrors,
      description:
        'Configure a Project Thread, then stop it or try it again when action is set. browser reports the browser page the thread uses, or null when it has none',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const session = await requireSession(core, req.params.session_id);
        const service = session.accessor.get(ISessionThreadsService);
        const threadId = req.params.thread_id;
        await requireThread(service, threadId);
        const patch = threadPatchOf(req.body);
        if (Object.keys(patch).length > 0) await service.configure(threadId, patch);
        if (req.body.browser !== undefined) {
          await service.setBrowserState(
            threadId,
            req.body.browser === null ? undefined : fromWireBrowserState(req.body.browser),
          );
        }
        if (req.body.action === 'stop') {
          await service.stop(threadId, {
            reason: req.body.reason,
            markDone: req.body.mark_done,
            by: 'user',
          });
        } else if (req.body.action === 'retry') {
          await service.retry(threadId);
        }
        return wireThread(service, await requireThread(service, threadId));
      }),
  );
  app.patch(updateRoute.path, updateRoute.options, updateRoute.handler as Parameters<PatchRouteHost['patch']>[2]);

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/sessions/{session_id}/threads/{thread_id}',
      params: sessionThreadParamSchema,
      success: { data: deleteSessionThreadResponseSchema },
      errors: threadErrors,
      description:
        'Stop and delete a Project Thread. Its worktree is released without losing work; worktree says what became of it',
      tags: ['projects'],
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const session = await requireSession(core, req.params.session_id);
        const service = session.accessor.get(ISessionThreadsService);
        const thread = await requireThread(service, req.params.thread_id);
        await service.delete(thread.id);
        return {
          deleted: true as const,
          thread_id: thread.id,
          worktree: await releasedWorktree(core, session, thread, req),
        };
      }),
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<DeleteRouteHost['delete']>[2]);

  const messageActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/messages/{tail}',
      params: sessionMessageActionParamSchema,
      success: { data: sendNowResponseSchema },
      errors: { ...sessionErrors, [ErrorCode.PROMPT_NOT_FOUND]: {}, [ErrorCode.SESSION_BUSY]: {} },
      description:
        'Act on a message between the agents of a Project that waits in a queue: {message_id}:send_now hands it to the running turn of its receiver. Without a running turn the message stays queued and the call fails',
      tags: ['projects'],
      operationId: 'projectMessageAction',
    },
    (req, reply) =>
      answer(req, reply, async () => {
        const target = resolveActionTarget({
          tail: req.params.tail,
          actions: messageActions,
          resourceLabel: 'message',
        });
        if ('message' in target) throw new Error2(ErrorCodes.VALIDATION_FAILED, target.message);
        await runAction({
          action: target.action,
          id: target.id,
          actions: messageActions,
          extra: { session: await requireSession(core, req.params.session_id) },
        });
        return { sent: true as const };
      }),
  );
  app.post(messageActionRoute.path, messageActionRoute.options, messageActionRoute.handler as Parameters<PostRouteHost['post']>[2]);
}

const messageActions: ActionTable<'send_now', { readonly session: ISessionScopeHandle }> = {
  send_now: {
    async handle({ session, id }) {
      const messaging = session.accessor.get(ISessionMessagingService);
      if (!messaging.listPendingMessages().some((message) => message.id === id)) {
        throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `message ${id} is not queued`);
      }
      try {
        await messaging.sendNow(id);
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.TURN_NOT_FOUND) {
          throw new Error2(ErrorCodes.SESSION_BUSY, 'the receiver has no running turn');
        }
        throw error;
      }
    },
  },
};

async function coordinatorBinding(
  core: Scope,
  project: KimiProjectMeta,
): Promise<{ readonly binding: BindAgentInput | undefined; readonly fallback?: ProjectModelFallback }> {
  const catalog = core.accessor.get(IProviderCatalogService);
  await catalog.ready;
  const [chosen] = await usableRoleModels(catalog, project.coordinatorModels).catch(() => []);
  const fixed = chosen === undefined ? project.coordinatorThinking : fixedLevelOf(chosen.entry);
  const { modelId, thinking, fallback } = await resolveProjectModel(catalog, {
    model: chosen?.item.model ?? project.coordinatorModel ?? catalog.getDefaultModelId(),
    modelSetting: 'coordinator_model',
    thinking: fixed,
    thinkingIsStored: true,
    mayHaveNoModel: true,
  });
  if (modelId === undefined) return { binding: await creationMainAgentBinding(core, {}), fallback };
  const keepsFixed = fixed !== undefined && fallback?.droppedThinking === undefined;
  const hasRange = chosen !== undefined && chosen.entry.from !== chosen.entry.to;
  const binding = await creationMainAgentBinding(core, {
    model: modelId,
    thinking: keepsFixed ? thinking : hasRange ? thinkingWithin(chosen, undefined).thinking : undefined,
  });
  return { binding: binding === undefined ? undefined : { ...binding, strictThinking: false }, fallback };
}

async function requireProject(store: IProjectStoreService, projectId: string): Promise<KimiProjectMeta> {
  const project = await store.get(projectId);
  if (project === undefined) {
    throw new Error2(ErrorCodes.PROJECT_NOT_FOUND, `Project "${projectId}" not found`);
  }
  return project;
}

async function requireRole(
  store: IProjectStoreService,
  projectId: string,
  roleId: string,
): Promise<ProjectRoleEntry> {
  const role = (await store.listRoles(projectId)).find((candidate) => candidate.id === roleId);
  if (role === undefined) {
    throw new Error2(ErrorCodes.PROJECT_ROLE_NOT_FOUND, `Role "${roleId}" not found`);
  }
  return role;
}

async function requireWorkspace(core: Scope, workspaceId: string) {
  const workspace = await core.accessor.get(IProjectService).get(workspaceId);
  if (workspace === undefined) {
    throw new ProtocolError(ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${workspaceId} does not exist`);
  }
  return workspace;
}

async function requireSession(core: Scope, sessionId: string): Promise<ISessionScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  return session;
}

async function requireThread(
  service: ISessionThreadsService,
  threadId: string,
): Promise<ProjectThreadRecord> {
  const thread = await service.get(threadId);
  if (thread === undefined) {
    throw new Error2(ErrorCodes.THREAD_NOT_FOUND, `Thread "${threadId}" not found`);
  }
  return thread;
}

async function assertNoWorkingThread(core: Scope, projectId: string): Promise<void> {
  for (const session of core.accessor.get(ISessionManager).list()) {
    if (session.accessor.get(ISessionProjectService).projectId !== projectId) continue;
    const threads = await session.accessor.get(ISessionThreadsService).list();
    if (threads.some((thread) => thread.status === 'working')) {
      throw new Error2(
        ErrorCodes.SESSION_BUSY,
        'The project folder cannot change while a thread is working',
      );
    }
  }
}

async function summaryFactsOf(
  store: IProjectStoreService,
  meta: KimiProjectMeta,
  req: Request,
): Promise<ProjectSummaryFacts> {
  const [activity, folderMissing] = await Promise.all([
    store.activity(meta.id).catch((error: unknown) => {
      requestLog(req)?.warn({ project_id: meta.id, err: error }, 'project activity unavailable');
      return undefined;
    }),
    isFolderMissing(meta.workspacePath),
  ]);
  return { activity, folderMissing };
}

async function isFolderMissing(folder: string | undefined): Promise<boolean> {
  if (folder === undefined) return false;
  try {
    return !(await stat(folder)).isDirectory();
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
  }
}

async function summaryOf(
  store: IProjectStoreService,
  meta: KimiProjectMeta,
  req: Request,
): Promise<ProjectSummary> {
  return toWireProjectSummary(meta, await summaryFactsOf(store, meta, req));
}

async function detailOf(store: IProjectStoreService, projectId: string, req: Request) {
  const snapshot = await store.getSnapshot(projectId);
  if (snapshot === undefined) {
    throw new Error2(ErrorCodes.PROJECT_NOT_FOUND, `Project "${projectId}" not found`);
  }
  const pins = await listPins(store, projectId).catch(() => []);
  return toWireProjectDetail(snapshot, await summaryFactsOf(store, snapshot.meta, req), pins);
}

async function sessionOf(core: Scope, handle: ISessionScopeHandle) {
  const metadata = handle.accessor.get(ISessionMetadata);
  const meta = await metadata.read();
  const { workspaceId } = handle.accessor.get(ISessionContext);
  return toWireSession(
    { ...meta, projectId: workspaceId, workspaceRoot: await workspaceRootOf(core, workspaceId) },
    metadata.effectiveCwd,
    resolveSessionFacts(core, meta.id),
  );
}

async function mainFolderUsers(
  core: Scope,
  sessionId: string,
  req: Request,
): Promise<Pick<ListSessionThreadsResponse, 'main_folder_users' | 'main_folder_others'>> {
  try {
    const { users, others } = await core.accessor.get(IProjectWorktreeService).usersOfMainFolder(sessionId);
    return {
      main_folder_users: users.map((user) => ({ thread_id: user.threadId, title: user.title })),
      main_folder_others: others,
    };
  } catch (error) {
    requestLog(req)?.warn({ session_id: sessionId, err: error }, 'main folder users unavailable');
    return {};
  }
}

async function releasedWorktree(
  core: Scope,
  session: ISessionScopeHandle,
  thread: ProjectThreadRecord,
  req: Request,
): Promise<DeleteSessionThreadResponse['worktree']> {
  const projectId = session.accessor.get(ISessionProjectService).projectId;
  if (projectId === undefined || thread.workspace?.kind !== 'worktree') return undefined;
  const { worktreeId } = thread.workspace;
  try {
    const records = await core.accessor.get(IProjectWorktreeService).list(projectId);
    const record = records.find((candidate) => candidate.id === worktreeId);
    return record === undefined
      ? undefined
      : { id: record.id, state: record.state, kept_reason: record.keptReason };
  } catch (error) {
    requestLog(req)?.warn({ worktree_id: worktreeId, err: error }, 'released worktree unavailable');
    return undefined;
  }
}

function wireThread(service: ISessionThreadsService, thread: ProjectThreadRecord) {
  return toWireProjectThread(
    thread,
    service.permissionModeOf(thread.id),
    service.pullRequestsOf?.(thread.id),
  );
}

function threadPatchOf(body: UpdateSessionThreadRequest): ConfigureProjectThreadInput {
  return withoutUndefined({
    title: body.title,
    model: body.model,
    thinking: body.thinking,
    role: body.role,
    rolePrompt: body.role_prompt,
    disallowedTools: body.disallowed_tools,
    status: body.status,
    statusNote: body.status_note,
    permissionMode: body.permission_mode,
  });
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function parseAddFileRequest(body: unknown): AddProjectFileJsonRequest {
  const parsed = addProjectFileJsonRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      parsed.error.issues[0]?.message ?? 'Invalid project file request',
    );
  }
  return parsed.data;
}

function addReference(
  store: IProjectStoreService,
  projectId: string,
  input: AddProjectFileJsonRequest,
): Promise<ProjectFileEntry> {
  const { name, note } = input;
  switch (input.kind) {
    case 'file':
    case 'folder':
      return store.addContextItem(projectId, { kind: input.kind, path: input.path, name, note });
    case 'link':
      return store.addContextItem(projectId, { kind: 'link', path: input.url, name, note });
    case 'text':
      return store.addContextItem(projectId, { kind: 'text', content: input.content, name, note });
  }
}

async function addUpload(
  store: IProjectStoreService,
  projectId: string,
  request: MultipartRequestLike,
): Promise<ProjectFileEntry> {
  let upload: { readonly part: MultipartFileLike; readonly bytes: Buffer } | undefined;
  for await (const part of request.parts?.({ limits: { fileSize: PROJECT_UPLOAD_MAX_BYTES + 1 } }) ?? []) {
    if (part.type !== 'file') continue;
    if (upload === undefined) upload = { part, bytes: await readUpload(part.file) };
    else part.file.resume();
  }
  if (upload === undefined) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, 'missing `file` field');
  }
  const { part, bytes } = upload;
  return store.addUploadedFile(projectId, {
    name: uploadName(readMultipartField(part.fields['name']) ?? part.filename),
    bytes,
    mimeType: part.mimetype === 'application/octet-stream' ? undefined : part.mimetype,
    note: readMultipartField(part.fields['note']),
  });
}

function uploadName(raw: string): string {
  const name = raw.split(/[\\/]/).at(-1)?.trim() ?? '';
  return name === '' || name === '.' || name === '..' ? 'file' : name;
}

function readMultipartField(field: unknown): string | undefined {
  const candidate: unknown = Array.isArray(field) ? (field as unknown[])[0] : field;
  const value = (candidate as { readonly value?: unknown } | null | undefined)?.value;
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? undefined : text;
}

async function readUpload(stream: NodeJS.ReadableStream): Promise<Buffer> {
  let chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > PROJECT_UPLOAD_MAX_BYTES) chunks = [];
    else chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  if (size > PROJECT_UPLOAD_MAX_BYTES) {
    throw new ProtocolError(
      ErrorCode.FILE_TOO_LARGE,
      'Uploads are limited to 100 MB. Add a larger file by its path instead; files and folders added by path have no size limit',
      { limit_bytes: PROJECT_UPLOAD_MAX_BYTES },
    );
  }
  return Buffer.concat(chunks);
}
