import { createReadStream } from 'node:fs';

import {
  Error2,
  ErrorCodes,
  IEventService,
  IProjectService,
  IProjectStoreService,
  ISessionContext,
  ISessionManager,
  ISessionMessagingService,
  ISessionMetadata,
  ISessionProjectService,
  ISessionThreadsService,
  LOCAL_ENVIRONMENT_ID,
  SessionCreated,
  resumeSessionById,
  type KimiProjectMeta,
  type PendingProjectMessage as CorePendingProjectMessage,
  type ProjectFileEntry,
  type ProjectMemoryEntry,
  type ProjectOutputEntry,
  type ProjectRoleEntry,
  type ProjectSnapshot,
  type ProjectThreadRecord,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';
import { buildContentDisposition } from '../lib/contentDisposition';
import { requestClientKind } from '../lib/requestClientKind';
import { creationMainAgentBinding } from './sessionAgentConfig';
import {
  defineRoute,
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
  createProjectRequestSchema,
  createProjectSessionRequestSchema,
  createSessionThreadRequestSchema,
  deleteProjectFileResponseSchema,
  deleteProjectMemoryResponseSchema,
  deleteProjectResponseSchema,
  deleteProjectRoleResponseSchema,
  deleteSessionThreadResponseSchema,
  getProjectMemoryResponseSchema,
  grantProjectPathAccessRequestSchema,
  listProjectsResponseSchema,
  listSessionThreadsResponseSchema,
  projectDetailSchema,
  projectFileParamSchema,
  projectFileSchema,
  projectIdParamSchema,
  projectMemoryEntrySchema,
  projectMemoryParamSchema,
  projectRoleParamSchema,
  projectRoleSchema,
  projectSessionActionResponseSchema,
  projectSummarySchema,
  projectThreadSchema,
  putProjectMemoryRequestSchema,
  putProjectRoleRequestSchema,
  sessionThreadParamSchema,
  sessionThreadsParamSchema,
  updateProjectInstructionsRequestSchema,
  updateProjectInstructionsResponseSchema,
  updateProjectRequestSchema,
  updateSessionThreadRequestSchema,
  type PendingProjectMessage,
  type ProjectDetail,
  type ProjectFile,
  type ProjectMemoryEntry as WireProjectMemoryEntry,
  type ProjectOutput,
  type ProjectRole,
  type ProjectSummary,
  type ProjectThread,
} from '../protocol/rest-project';
import { workspaceRootOf } from '../services/workspaceVisibility';
import { mapError } from '../transport/errors';
import { resolveSessionFacts, toWireSession } from './sessions';

type ProjectsRouteHost = GetRouteHost & PostRouteHost & PutRouteHost & PatchRouteHost & DeleteRouteHost;

interface MultipartFileLike {
  readonly file: NodeJS.ReadableStream;
  readonly filename: string;
  readonly mimetype: string;
  readonly fields: Record<string, unknown>;
}

interface MultipartRequestLike {
  readonly id: string;
  readonly body: unknown;
  isMultipart?: () => boolean;
  file?: (opts?: unknown) => Promise<MultipartFileLike | undefined>;
}

interface StreamReplyLike {
  type(mime: string): StreamReplyLike;
  header(name: string, value: string | number): StreamReplyLike;
  send(payload: unknown): unknown;
}

export function registerProjectsRoutes(app: ProjectsRouteHost, core: Scope): void {
  const listProjectsRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects',
      success: { data: listProjectsResponseSchema },
      description: 'List all Projects',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const projects = await store.list();
        reply.send(okEnvelope({ projects: projects.map(toWireProjectSummary) }, req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    listProjectsRoute.path,
    listProjectsRoute.options,
    listProjectsRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const createProjectRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects',
      body: createProjectRequestSchema,
      success: { data: projectDetailSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.WORKSPACE_NOT_FOUND]: {} },
      description: 'Create a new Project',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        let workspaceId: string | undefined;
        let workspacePath = req.body.workspace_path?.trim();
        if (req.body.workspace_id !== undefined) {
          const workspace = await core.accessor.get(IProjectService).get(req.body.workspace_id);
          if (workspace === undefined) {
            reply.send(
              errEnvelope(
                ErrorCode.WORKSPACE_NOT_FOUND,
                `workspace ${req.body.workspace_id} does not exist`,
                req.id,
              ),
            );
            return;
          }
          workspaceId = workspace.id;
          workspacePath = workspacePath && workspacePath.length > 0 ? workspacePath : workspace.root;
        }
        if (!workspacePath) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              'Either workspace_id or workspace_path is required',
              req.id,
            ),
          );
          return;
        }
        const created = await store.create({
          name: req.body.name,
          description: req.body.description,
          workspaceId,
          workspacePath,
          defaultThreadModel: req.body.default_thread_model,
          defaultThreadThinking: req.body.default_thread_thinking,
          maxConcurrentThreads: req.body.max_concurrent_threads,
          instructions: req.body.instructions,
        });
        const snapshot = await store.getSnapshot(created.id);
        if (snapshot === undefined) {
          throw new Error2(ErrorCodes.INTERNAL, 'Failed to read newly created project');
        }
        reply.send(okEnvelope(toWireProjectDetail(snapshot), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    createProjectRoute.path,
    createProjectRoute.options,
    createProjectRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const getProjectRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      success: { data: projectDetailSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Get full Project details including instructions, memory, files, outputs, and roles',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const snapshot = await store.getSnapshot(req.params.project_id);
        if (snapshot === undefined) {
          reply.send(errEnvelope(ErrorCode.PROJECT_NOT_FOUND, `Project "${req.params.project_id}" not found`, req.id));
          return;
        }
        reply.send(okEnvelope(toWireProjectDetail(snapshot), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    getProjectRoute.path,
    getProjectRoute.options,
    getProjectRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const updateProjectRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      body: updateProjectRequestSchema,
      success: { data: projectSummarySchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROJECT_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Update Project metadata directly',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        let workspacePath = req.body.workspace_path;
        if (typeof req.body.workspace_id === 'string' && req.body.workspace_id.trim().length > 0) {
          const workspace = await core.accessor.get(IProjectService).get(req.body.workspace_id);
          if (workspace === undefined) {
            reply.send(
              errEnvelope(
                ErrorCode.WORKSPACE_NOT_FOUND,
                `workspace ${req.body.workspace_id} does not exist`,
                req.id,
              ),
            );
            return;
          }
          workspacePath = workspacePath ?? workspace.root;
        }
        const updated = await store.update(req.params.project_id, {
          name: req.body.name,
          description: req.body.description,
          workspaceId: req.body.workspace_id,
          workspacePath,
          coordinatorSessionId: req.body.coordinator_session_id,
          defaultThreadModel: req.body.default_thread_model,
          defaultThreadThinking: req.body.default_thread_thinking,
          maxConcurrentThreads: req.body.max_concurrent_threads,
        });
        reply.send(okEnvelope(toWireProjectSummary(updated), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.patch(
    updateProjectRoute.path,
    updateProjectRoute.options,
    updateProjectRoute.handler as Parameters<ProjectsRouteHost['patch']>[2],
  );

  const deleteProjectRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}',
      params: projectIdParamSchema,
      success: { data: deleteProjectResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Delete a Project and its managed files',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        await store.delete(req.params.project_id);
        reply.send(okEnvelope({ deleted: true as const, project_id: req.params.project_id }, req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.delete(
    deleteProjectRoute.path,
    deleteProjectRoute.options,
    deleteProjectRoute.handler as Parameters<ProjectsRouteHost['delete']>[2],
  );

  const putInstructionsRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/instructions',
      params: projectIdParamSchema,
      body: updateProjectInstructionsRequestSchema,
      success: { data: updateProjectInstructionsResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Write Project instructions.md directly',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        await store.writeInstructions(req.params.project_id, req.body.content);
        reply.send(
          okEnvelope({ project_id: req.params.project_id, content: req.body.content }, req.id),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.put(
    putInstructionsRoute.path,
    putInstructionsRoute.options,
    putInstructionsRoute.handler as Parameters<ProjectsRouteHost['put']>[2],
  );

  const getMemoryRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      success: { data: getProjectMemoryResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Read a Project memory markdown file',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const mem = await store.readMemory(req.params.project_id, req.params.file);
        reply.send(
          okEnvelope(
            {
              file: mem.file,
              content: mem.content,
              is_index: mem.isIndex,
              updated_at: new Date(mem.updatedAt).toISOString(),
            },
            req.id,
          ),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    getMemoryRoute.path,
    getMemoryRoute.options,
    getMemoryRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const putMemoryRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      body: putProjectMemoryRequestSchema,
      success: { data: projectMemoryEntrySchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Write or create a Project memory markdown file',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const entry = await store.writeMemory(
          req.params.project_id,
          req.params.file,
          req.body.content,
        );
        reply.send(okEnvelope(toWireProjectMemory(entry), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.put(
    putMemoryRoute.path,
    putMemoryRoute.options,
    putMemoryRoute.handler as Parameters<ProjectsRouteHost['put']>[2],
  );

  const deleteMemoryRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/memory/{file}',
      params: projectMemoryParamSchema,
      success: { data: deleteProjectMemoryResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Delete a Project topic memory file (MEMORY.md is protected)',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        await store.deleteMemory(req.params.project_id, req.params.file);
        reply.send(okEnvelope({ deleted: true as const, file: req.params.file }, req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.delete(
    deleteMemoryRoute.path,
    deleteMemoryRoute.options,
    deleteMemoryRoute.handler as Parameters<ProjectsRouteHost['delete']>[2],
  );

  const getRoleRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      success: { data: projectRoleSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Read a Project custom role preset',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const role = await store.readRole(req.params.project_id, req.params.role);
        if (role === undefined) {
          reply.send(errEnvelope(ErrorCode.PROJECT_NOT_FOUND, `Role "${req.params.role}" not found`, req.id));
          return;
        }
        reply.send(okEnvelope(toWireProjectRole(role), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    getRoleRoute.path,
    getRoleRoute.options,
    getRoleRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const putRoleRoute = defineRoute(
    {
      method: 'PUT',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      body: putProjectRoleRequestSchema,
      success: { data: projectRoleSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Create or update a Project custom role preset',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const saved = await store.writeRole(req.params.project_id, req.params.role, {
          description: req.body.description,
          whenToUse: req.body.when_to_use,
          tools: req.body.tools,
          disallowedTools: req.body.disallowed_tools,
          model: req.body.model,
          thinking: req.body.thinking,
          prompt: req.body.prompt,
          raw: req.body.raw,
        });
        reply.send(okEnvelope(toWireProjectRole(saved.role), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.put(
    putRoleRoute.path,
    putRoleRoute.options,
    putRoleRoute.handler as Parameters<ProjectsRouteHost['put']>[2],
  );

  const deleteRoleRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/roles/{role}',
      params: projectRoleParamSchema,
      success: { data: deleteProjectRoleResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Delete a Project custom role preset',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        await store.deleteRole(req.params.project_id, req.params.role);
        reply.send(okEnvelope({ deleted: true as const, role: req.params.role }, req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.delete(
    deleteRoleRoute.path,
    deleteRoleRoute.options,
    deleteRoleRoute.handler as Parameters<ProjectsRouteHost['delete']>[2],
  );

  const addFileRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/files',
      params: projectIdParamSchema,
      success: { data: projectFileSchema },
      consumes: ['multipart/form-data', 'application/json'],
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Pin a file path, link, or inline text snippet to Project shared context',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const fastifyReq = req as unknown as MultipartRequestLike;
        if (fastifyReq.isMultipart?.() === true && fastifyReq.file !== undefined) {
          const part = await fastifyReq.file();
          if (part === undefined) {
            reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'missing `file` field', req.id));
            return;
          }
          const bytes = await streamToBuffer(part.file);
          const nameOverride = readMultipartField(part.fields['name']);
          const note = readMultipartField(part.fields['note']);
          const entry = await store.addContextItem(req.params.project_id, {
            kind: 'text',
            name: nameOverride ?? part.filename,
            content: bytes.toString('utf8'),
            note,
          });
          reply.send(okEnvelope(toWireProjectFile(entry), req.id));
          return;
        }

        const parsed = addProjectFileJsonRequestSchema.safeParse(fastifyReq.body);
        if (!parsed.success) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              parsed.error.issues[0]?.message ?? 'Invalid project file request',
              req.id,
            ),
          );
          return;
        }
        let entry: ProjectFileEntry;
        switch (parsed.data.kind) {
          case 'file':
          case 'workspace':
            entry = await store.addContextItem(req.params.project_id, {
              kind: 'file',
              path: parsed.data.path,
              name: parsed.data.name,
              note: parsed.data.note,
            });
            break;
          case 'folder':
            entry = await store.addContextItem(req.params.project_id, {
              kind: 'folder',
              path: parsed.data.path,
              name: parsed.data.name,
              note: parsed.data.note,
            });
            break;
          case 'link':
            entry = await store.addContextItem(req.params.project_id, {
              kind: 'link',
              path: parsed.data.url,
              name: parsed.data.name,
              note: parsed.data.note,
            });
            break;
          case 'text':
            entry = await store.addContextItem(req.params.project_id, {
              kind: 'text',
              content: parsed.data.content,
              name: parsed.data.name,
              note: parsed.data.note,
            });
            break;
          case 'uploaded':
            entry = await store.addContextItem(req.params.project_id, {
              kind: 'text',
              name: parsed.data.name,
              content: parsed.data.content,
              note: parsed.data.note,
            });
            break;
        }
        reply.send(okEnvelope(toWireProjectFile(entry), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    addFileRoute.path,
    addFileRoute.options,
    addFileRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const checkFileAccessRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/access/check',
      params: projectIdParamSchema,
      body: checkProjectPathAccessRequestSchema,
      success: { data: checkProjectPathAccessResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Inspect whether a local file path is readable and authorized for this Project',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const project = await store.get(req.params.project_id);
        if (project === undefined) {
          reply.send(
            errEnvelope(ErrorCode.PROJECT_NOT_FOUND, `Project "${req.params.project_id}" not found`, req.id),
          );
          return;
        }
        const workspace =
          project.workspaceId !== undefined
            ? await core.accessor.get(IProjectService).get(project.workspaceId)
            : undefined;
        const inspection = await store.inspectPathAccess(
          project.id,
          req.body.path,
          workspace?.additionalDirs,
        );
        reply.send(
          okEnvelope(
            {
              status: inspection.status,
              resolved_path: inspection.path,
            },
            req.id,
          ),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    checkFileAccessRoute.path,
    checkFileAccessRoute.options,
    checkFileAccessRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const grantFileAccessRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/access/grant',
      params: projectIdParamSchema,
      body: grantProjectPathAccessRequestSchema,
      success: { data: projectSummarySchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Grant read access to an external local file path for this Project',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const updated = await store.grantPathAccess(req.params.project_id, req.body.path);
        reply.send(okEnvelope(toWireProjectSummary(updated), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    grantFileAccessRoute.path,
    grantFileAccessRoute.options,
    grantFileAccessRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const getFileContentRoute = defineRoute(
    {
      method: 'GET',
      path: '/projects/{project_id}/files/{file_id}/content',
      params: projectFileParamSchema,
      rawResponse: {
        200: { type: 'string', format: 'binary' },
      },
      errors: { [ErrorCode.FILE_NOT_FOUND]: {} },
      description: 'Read raw content of a Project reference file or output file for preview',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const decodedId = decodeURIComponent(req.params.file_id);
        const resolved = await store.resolveFileContent(req.params.project_id, decodedId);
        if (resolved === undefined) {
          reply.send(errEnvelope(ErrorCode.FILE_NOT_FOUND, `Project file "${decodedId}" not found`, req.id));
          return;
        }
        const streamReply = reply as unknown as StreamReplyLike;
        streamReply
          .type(resolved.mimeType)
          .header('content-length', resolved.size)
          .header('content-disposition', buildContentDisposition(resolved.name, resolved.mimeType));
        if (resolved.textContent !== undefined) {
          return streamReply.send(Buffer.from(resolved.textContent, 'utf8')) as unknown as void;
        }
        if (resolved.absolutePath === undefined) {
          reply.send(errEnvelope(ErrorCode.FILE_NOT_FOUND, `Project file "${decodedId}" not found`, req.id));
          return;
        }
        return streamReply.send(createReadStream(resolved.absolutePath)) as unknown as void;
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    getFileContentRoute.path,
    getFileContentRoute.options,
    getFileContentRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const deleteFileRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/projects/{project_id}/files/{file_id}',
      params: projectFileParamSchema,
      success: { data: deleteProjectFileResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.PROJECT_NOT_FOUND]: {} },
      description: 'Delete an uploaded file, output file, or unlink a workspace reference',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const decodedId = decodeURIComponent(req.params.file_id);
        await store.deleteFile(req.params.project_id, decodedId);
        reply.send(okEnvelope({ deleted: true as const, file_id: decodedId }, req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.delete(
    deleteFileRoute.path,
    deleteFileRoute.options,
    deleteFileRoute.handler as Parameters<ProjectsRouteHost['delete']>[2],
  );

  const createProjectSessionRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/sessions',
      params: projectIdParamSchema,
      body: createProjectSessionRequestSchema,
      success: { data: projectSessionActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROJECT_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Create a new Coordinator session linked to this Project',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const project = await store.get(req.params.project_id);
        if (project === undefined) {
          reply.send(errEnvelope(ErrorCode.PROJECT_NOT_FOUND, `Project "${req.params.project_id}" not found`, req.id));
          return;
        }
        const registry = core.accessor.get(IProjectService);
        const requestedWorkspaceId = req.body.workspace_id?.trim() || undefined;
        let effectiveWorkspaceId = requestedWorkspaceId ?? project.workspaceId;
        const resolvedWorkspace =
          effectiveWorkspaceId !== undefined ? await registry.get(effectiveWorkspaceId) : undefined;
        if (requestedWorkspaceId !== undefined && resolvedWorkspace === undefined) {
          reply.send(
            errEnvelope(
              ErrorCode.WORKSPACE_NOT_FOUND,
              `workspace ${requestedWorkspaceId} does not exist`,
              req.id,
            ),
          );
          return;
        }
        if (resolvedWorkspace === undefined) {
          effectiveWorkspaceId = undefined;
        } else {
          await registry.touch(resolvedWorkspace.id);
        }
        const workDir =
          req.body.workspace_root?.trim() || resolvedWorkspace?.root || project.workspacePath?.trim();
        if (!workDir) {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              'Project requires a local workspace directory before starting a session',
              req.id,
            ),
          );
          return;
        }
        const clientKind = requestClientKind(core, req);
        const mainAgentBinding = await creationMainAgentBinding(core, {});
        const handle = await core.accessor.get(ISessionManager).create({
          workspaceId: effectiveWorkspaceId,
          workDir,
          environmentId: LOCAL_ENVIRONMENT_ID,
          mainAgentBinding,
          kimiProjectId: project.id,
          ensureMainAgent: true,
          clientKind,
        });
        const title = req.body.title ?? project.name;
        await handle.accessor.get(ISessionMetadata).update(
          { title, titleKind: 'custom' },
          { touchUpdatedAt: false },
        );
        await handle.accessor.get(ISessionProjectService).seedCoordinatorOpeningMessage({
          locale: req.body.locale,
        });

        const shouldSetPrimary =
          req.body.set_as_primary !== false || project.coordinatorSessionId === undefined;
        const updatedProject = shouldSetPrimary
          ? await store.update(project.id, { coordinatorSessionId: handle.id })
          : project;

        const meta = await handle.accessor.get(ISessionMetadata).read();
        const { workspaceId } = handle.accessor.get(ISessionContext);
        const workspaceRoot = await workspaceRootOf(core, workspaceId);
        const session = toWireSession(
          { ...meta, projectId: workspaceId, workspaceRoot },
          handle.accessor.get(ISessionMetadata).effectiveCwd,
          resolveSessionFacts(core, meta.id),
        );
        core.accessor.get(IEventService).publish(
          new SessionCreated({ payload: { agentId: 'main', sessionId: session.id, session } }),
        );
        reply.send(
          okEnvelope({ project: toWireProjectSummary(updatedProject), session }, req.id),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    createProjectSessionRoute.path,
    createProjectSessionRoute.options,
    createProjectSessionRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const attachProjectSessionRoute = defineRoute(
    {
      method: 'POST',
      path: '/projects/{project_id}/sessions:attach',
      params: projectIdParamSchema,
      body: attachProjectSessionRequestSchema,
      success: { data: projectSessionActionResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.PROJECT_NOT_FOUND]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
      },
      description: 'Attach an existing session into this Project',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const store = core.accessor.get(IProjectStoreService);
        const project = await store.get(req.params.project_id);
        if (project === undefined) {
          reply.send(errEnvelope(ErrorCode.PROJECT_NOT_FOUND, `Project "${req.params.project_id}" not found`, req.id));
          return;
        }
        const handle = await resumeSessionById(core.accessor, req.body.session_id);
        if (handle === undefined) {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.body.session_id} does not exist`, req.id));
          return;
        }
        await handle.accessor.get(ISessionProjectService).bindProject(project.id);
        const shouldSetPrimary =
          req.body.set_as_primary === true || project.coordinatorSessionId === undefined;
        const updatedProject = shouldSetPrimary
          ? await store.update(project.id, { coordinatorSessionId: handle.id })
          : project;
        const meta = await handle.accessor.get(ISessionMetadata).read();
        const { workspaceId } = handle.accessor.get(ISessionContext);
        const workspaceRoot = await workspaceRootOf(core, workspaceId);
        const session = toWireSession(
          { ...meta, projectId: workspaceId, workspaceRoot },
          handle.accessor.get(ISessionMetadata).effectiveCwd,
          resolveSessionFacts(core, meta.id),
        );
        reply.send(
          okEnvelope({ project: toWireProjectSummary(updatedProject), session }, req.id),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    attachProjectSessionRoute.path,
    attachProjectSessionRoute.options,
    attachProjectSessionRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const listThreadsRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/threads',
      params: sessionThreadsParamSchema,
      success: { data: listSessionThreadsResponseSchema },
      errors: { [ErrorCode.SESSION_NOT_FOUND]: {} },
      description: 'List all Project Threads in a session',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} does not exist`, req.id));
          return;
        }
        const threads = await session.accessor.get(ISessionThreadsService).list();
        let pendingMessages: PendingProjectMessage[] = [];
        try {
          pendingMessages = session.accessor
            .get(ISessionMessagingService)
            .listPendingMessages()
            .map(toWirePendingProjectMessage);
        } catch {
        }
        reply.send(
          okEnvelope(
            {
              session_id: req.params.session_id,
              threads: threads.map(toWireProjectThread),
              pending_messages: pendingMessages,
            },
            req.id,
          ),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.get(
    listThreadsRoute.path,
    listThreadsRoute.options,
    listThreadsRoute.handler as Parameters<ProjectsRouteHost['get']>[2],
  );

  const createThreadRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/threads',
      params: sessionThreadsParamSchema,
      body: createSessionThreadRequestSchema,
      success: { data: projectThreadSchema },
      errors: { [ErrorCode.SESSION_NOT_FOUND]: {}, [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Create and optionally start a Project Thread in a session',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} does not exist`, req.id));
          return;
        }
        const created = await session.accessor.get(ISessionThreadsService).create({
          title: req.body.title,
          brief: req.body.brief,
          model: req.body.model,
          thinking: req.body.thinking,
          role: req.body.role,
          rolePrompt: req.body.role_prompt,
          readOnly: req.body.read_only,
          disallowedTools: req.body.disallowed_tools,
          autoStart: req.body.auto_start,
        });
        reply.send(okEnvelope(toWireProjectThread(created), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.post(
    createThreadRoute.path,
    createThreadRoute.options,
    createThreadRoute.handler as Parameters<ProjectsRouteHost['post']>[2],
  );

  const updateThreadRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/sessions/{session_id}/threads/{thread_id}',
      params: sessionThreadParamSchema,
      body: updateSessionThreadRequestSchema,
      success: { data: projectThreadSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.THREAD_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'Configure or stop a Project Thread directly',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} does not exist`, req.id));
          return;
        }
        const svc = session.accessor.get(ISessionThreadsService);
        const updated =
          req.body.action === 'stop'
            ? await svc.stop(req.params.thread_id, {
                reason: req.body.reason,
                markDone: req.body.mark_done,
              })
            : await svc.configure(req.params.thread_id, {
                title: req.body.title,
                model: req.body.model,
                thinking: req.body.thinking,
                rolePrompt: req.body.role_prompt,
                readOnly: req.body.read_only,
                disallowedTools: req.body.disallowed_tools,
                status: req.body.status,
                statusNote: req.body.status_note,
              });
        reply.send(okEnvelope(toWireProjectThread(updated), req.id));
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.patch(
    updateThreadRoute.path,
    updateThreadRoute.options,
    updateThreadRoute.handler as Parameters<ProjectsRouteHost['patch']>[2],
  );

  const deleteThreadRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/sessions/{session_id}/threads/{thread_id}',
      params: sessionThreadParamSchema,
      success: { data: deleteSessionThreadResponseSchema },
      errors: { [ErrorCode.SESSION_NOT_FOUND]: {}, [ErrorCode.THREAD_NOT_FOUND]: {} },
      description: 'Stop and delete a Project Thread',
      tags: ['projects'],
    },
    async (req, reply) => {
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} does not exist`, req.id));
          return;
        }
        await session.accessor.get(ISessionThreadsService).delete(req.params.thread_id);
        reply.send(
          okEnvelope({ deleted: true as const, thread_id: req.params.thread_id }, req.id),
        );
      } catch (error) {
        sendProjectError(reply, req.id, error);
      }
    },
  );
  app.delete(
    deleteThreadRoute.path,
    deleteThreadRoute.options,
    deleteThreadRoute.handler as Parameters<ProjectsRouteHost['delete']>[2],
  );
}

function toWireProjectFile(file: ProjectFileEntry): ProjectFile {
  return {
    id: file.id,
    kind: file.kind,
    name: file.name,
    path: file.path,
    ...(file.content === undefined ? {} : { content: file.content }),
    ...(file.size === undefined ? {} : { size: file.size }),
    ...(file.mimeType === undefined ? {} : { mime_type: file.mimeType }),
    ...(file.note === undefined ? {} : { note: file.note }),
    created_at: new Date(file.createdAt).toISOString(),
    updated_at: new Date(file.updatedAt).toISOString(),
  };
}

function toWireProjectOutput(output: ProjectOutputEntry): ProjectOutput {
  return {
    id: output.id,
    name: output.name,
    path: output.path,
    size: output.size,
    ...(output.mimeType === undefined ? {} : { mime_type: output.mimeType }),
    updated_at: new Date(output.updatedAt).toISOString(),
  };
}

function toWireProjectMemory(entry: ProjectMemoryEntry): WireProjectMemoryEntry {
  return {
    file: entry.file,
    is_index: entry.isIndex,
    size: entry.size,
    updated_at: new Date(entry.updatedAt).toISOString(),
    ...(entry.content === undefined ? {} : { content: entry.content }),
  };
}

function toWireProjectRole(role: ProjectRoleEntry): ProjectRole {
  return {
    id: role.id,
    name: role.name,
    file: role.file,
    description: role.description,
    ...(role.whenToUse === undefined ? {} : { when_to_use: role.whenToUse }),
    ...(role.tools === undefined ? {} : { tools: [...role.tools] }),
    ...(role.disallowedTools === undefined ? {} : { disallowed_tools: [...role.disallowedTools] }),
    ...(role.model === undefined ? {} : { model: role.model }),
    ...(role.thinking === undefined ? {} : { thinking: role.thinking }),
    prompt: role.prompt,
    raw: role.raw,
    updated_at: new Date(role.updatedAt).toISOString(),
  };
}

export function toWireProjectSummary(meta: KimiProjectMeta): ProjectSummary {
  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    ...(meta.workspaceId === undefined ? {} : { workspace_id: meta.workspaceId }),
    ...(meta.workspacePath === undefined ? {} : { workspace_path: meta.workspacePath }),
    ...(meta.coordinatorSessionId === undefined
      ? {}
      : { coordinator_session_id: meta.coordinatorSessionId }),
    ...(meta.defaultThreadModel === undefined
      ? {}
      : { default_thread_model: meta.defaultThreadModel }),
    ...(meta.defaultThreadThinking === undefined
      ? {}
      : { default_thread_thinking: meta.defaultThreadThinking }),
    ...(meta.maxConcurrentThreads === undefined
      ? {}
      : { max_concurrent_threads: meta.maxConcurrentThreads }),
    ...(meta.authorizedPaths === undefined || meta.authorizedPaths.length === 0
      ? {}
      : { authorized_paths: [...meta.authorizedPaths] }),
    files: meta.files.map(toWireProjectFile),
    created_at: new Date(meta.createdAt).toISOString(),
    updated_at: new Date(meta.updatedAt).toISOString(),
  };
}

function toWireProjectDetail(snapshot: ProjectSnapshot): ProjectDetail {
  return {
    ...toWireProjectSummary(snapshot.meta),
    instructions: snapshot.instructions,
    memory: snapshot.memory.map(toWireProjectMemory),
    outputs: snapshot.outputs.map(toWireProjectOutput),
    roles: snapshot.roles.map(toWireProjectRole),
    paths: {
      root_dir: snapshot.paths.rootDir,
      files_dir: snapshot.paths.filesDir,
      memory_dir: snapshot.paths.memoryDir,
      outputs_dir: snapshot.paths.outputsDir,
      roles_dir: snapshot.paths.rolesDir,
    },
  };
}

function toWireProjectThread(thread: ProjectThreadRecord): ProjectThread {
  return {
    id: thread.id,
    title: thread.title,
    brief: thread.brief,
    ...(thread.role === undefined ? {} : { role: thread.role }),
    ...(thread.rolePrompt === undefined ? {} : { role_prompt: thread.rolePrompt }),
    ...(thread.readOnly === undefined ? {} : { read_only: thread.readOnly }),
    ...(thread.disallowedTools === undefined
      ? {}
      : { disallowed_tools: [...thread.disallowedTools] }),
    status: thread.status,
    ...(thread.statusNote === undefined ? {} : { status_note: thread.statusNote }),
    ...(thread.lastSummary === undefined ? {} : { last_summary: thread.lastSummary }),
    ...(thread.turnProgress === undefined
      ? {}
      : { turn_progress: thread.turnProgress.map((item) => ({ ...item })) }),
    ...(thread.wrapUp === undefined
      ? {}
      : {
          wrap_up: {
            recap: thread.wrapUp.recap,
            ...(thread.wrapUp.ask === undefined ? {} : { ask: thread.wrapUp.ask }),
            updated_at: new Date(thread.wrapUp.updatedAt).toISOString(),
          },
        }),
    ...(thread.model === undefined ? {} : { model: thread.model }),
    ...(thread.thinking === undefined ? {} : { thinking: thread.thinking }),
    created_at: new Date(thread.createdAt).toISOString(),
    updated_at: new Date(thread.updatedAt).toISOString(),
  };
}

function toWirePendingProjectMessage(msg: CorePendingProjectMessage): PendingProjectMessage {
  return {
    id: msg.id,
    from: msg.from,
    from_label: msg.fromLabel,
    to: msg.to,
    target_label: msg.targetLabel,
    summary: msg.summary,
    content: msg.content,
    delivery: msg.delivery,
    ...(msg.forwarded === true ? { forwarded: true } : {}),
    ...(msg.note === undefined ? {} : { note: msg.note }),
    created_at: new Date(msg.createdAt).toISOString(),
  };
}

function sendProjectError(
  reply: { send(payload: unknown): unknown },
  requestId: string,
  error: unknown,
): void {
  reply.send(mapError(error, requestId));
}

function readMultipartField(field: unknown): string | undefined {
  if (field === undefined || field === null) return undefined;
  const candidate: unknown = Array.isArray(field) ? (field as unknown[])[0] : field;
  if (
    candidate !== null &&
    typeof candidate === 'object' &&
    'value' in candidate &&
    typeof (candidate as { value: unknown }).value === 'string'
  ) {
    const trimmed = (candidate as { value: string }).value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
