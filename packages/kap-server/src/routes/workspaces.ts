import {
  IBootstrapService,
  createWorkspace,
  deleteWorkspace,
  getWorkspaceTrust,
  isVisibleToClient,
  listWorkspaces,
  readProjectConfigDirs,
  setWorkspacePrimaryDir,
  trustWorkspace,
  untrustWorkspace,
  updateWorkspace,
  visibilityClientKind,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { z } from 'zod';

import { okEnvelope } from '../envelope';
import { replyWithOperation } from '../lib/kapOperation';
import { requestLog } from '../lib/requestLog';
import { callerClientKind, requestClientKind } from '../lib/requestClientKind';
import {
  defineRoute,
  type DeleteRouteHost,
  type GetRouteHost,
  type PatchRouteHost,
  type PostRouteHost,
} from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  createWorkspaceRequestSchema,
  createWorkspaceResponseSchema,
  deleteWorkspaceResponseSchema,
  listWorkspacesQuerySchema,
  listWorkspacesResponseSchema,
  projectConfigDirsQuerySchema,
  projectConfigDirsResponseSchema,
  setPrimaryRequestSchema,
  setPrimaryResponseSchema,
  updateWorkspaceRequestSchema,
  updateWorkspaceResponseSchema,
  workspaceIdParamSchema,
  workspaceTrustResponseSchema,
} from '../protocol/rest-workspace';
import type { Workspace as WorkspaceWire } from '../protocol/workspace';
import { collectFromHosts, hostProjects, type HostSources } from '../services/hosts/hostFanout';

export { toWireWorkspace } from '@moonshot-ai/agent-core-v2';

type WorkspaceRouteHost = GetRouteHost & PostRouteHost & PatchRouteHost & DeleteRouteHost;

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));
const duplicateDirDetailsSchema = z.array(z.object({ path: z.string(), directory: z.string() }));

export function registerWorkspacesRoutes(app: WorkspaceRouteHost, core: Scope, hosts?: HostSources): void {
  const context: KapOperationContext = { core };
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces',
      querystring: listWorkspacesQuerySchema,
      success: { data: listWorkspacesResponseSchema },
      description:
        'List registered workspaces. hosts=include adds the projects created on each SSH host, tagged with host_id',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      const hostClientKind = core.accessor.get(IBootstrapService).clientKind;
      const clientKind = visibilityClientKind(callerClientKind(core, req.headers));
      const local = await listWorkspaces(context, { visibleTo: clientKind });
      if (req.query.hosts !== 'include' || hosts === undefined) {
        reply.send(okEnvelope(local, req.id));
        return;
      }
      const remote = await collectFromHosts(hosts, (session) => hostProjects<WorkspaceWire>(session, hostClientKind));
      const visibleRemote = remote.items.filter((ws) => isVisibleToClient(ws.visibility, clientKind));
      reply.send(
        okEnvelope({ items: [...local.items, ...visibleRemote] }, req.id),
      );
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<WorkspaceRouteHost['get']>[2]);

  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces',
      body: createWorkspaceRequestSchema,
      success: { data: createWorkspaceResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_DUPLICATE_DIR]: { detailsSchema: duplicateDirDetailsSchema },
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
      },
      description: 'Register a workspace (fresh id per call; retry-safe via idempotency_key)',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () =>
        createWorkspace(context, req.body, { clientKind: requestClientKind(core, req) }),
      );
    },
  );
  app.post(
    createRoute.path,
    createRoute.options,
    createRoute.handler as Parameters<WorkspaceRouteHost['post']>[2],
  );

  const updateRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/workspaces/{workspace_id}',
      params: workspaceIdParamSchema,
      body: updateWorkspaceRequestSchema,
      success: { data: updateWorkspaceResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_DUPLICATE_DIR]: { detailsSchema: duplicateDirDetailsSchema },
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Update a workspace name and/or source folders (full replace)',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => updateWorkspace(context, req.params, req.body));
    },
  );
  app.patch(
    updateRoute.path,
    updateRoute.options,
    updateRoute.handler as Parameters<WorkspaceRouteHost['patch']>[2],
  );

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/workspaces/{workspace_id}',
      params: workspaceIdParamSchema,
      success: { data: deleteWorkspaceResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Unregister a workspace (does not remove on-disk content)',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, async () => {
        const deleted = await deleteWorkspace(context, req.params);
        requestLog(req)?.info({ workspace_id: req.params.workspace_id }, 'workspace deleted');
        return deleted;
      });
    },
  );
  app.delete(
    deleteRoute.path,
    deleteRoute.options,
    deleteRoute.handler as Parameters<WorkspaceRouteHost['delete']>[2],
  );

  const getTrustRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces/{workspace_id}/trust',
      params: workspaceIdParamSchema,
      success: { data: workspaceTrustResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Read the workspace trust state',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => getWorkspaceTrust(context, req.params));
    },
  );
  app.get(
    getTrustRoute.path,
    getTrustRoute.options,
    getTrustRoute.handler as Parameters<WorkspaceRouteHost['get']>[2],
  );

  const trustRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/trust',
      params: workspaceIdParamSchema,
      success: { data: workspaceTrustResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Mark the workspace trusted (project-level MCP config loads)',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => trustWorkspace(context, req.params));
    },
  );
  app.post(
    trustRoute.path,
    trustRoute.options,
    trustRoute.handler as Parameters<WorkspaceRouteHost['post']>[2],
  );

  const untrustRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/untrust',
      params: workspaceIdParamSchema,
      success: { data: workspaceTrustResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description: 'Revoke persisted workspace trust (project-level MCP config unloads unless process or config overrides apply)',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => untrustWorkspace(context, req.params));
    },
  );
  app.post(
    untrustRoute.path,
    untrustRoute.options,
    untrustRoute.handler as Parameters<WorkspaceRouteHost['post']>[2],
  );

  const setPrimaryRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/primary',
      params: workspaceIdParamSchema,
      body: setPrimaryRequestSchema,
      success: { data: setPrimaryResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.FS_PATH_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.WORKSPACE_PRIMARY_IMMUTABLE]: {},
      },
      description:
        'Promote a source folder to the primary directory (atomic swap; id and bucket unchanged). An implicit workspace keeps the directory it was opened from and is rejected with WORKSPACE_PRIMARY_IMMUTABLE',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => setWorkspacePrimaryDir(context, req.params, req.body));
    },
  );
  app.post(
    setPrimaryRoute.path,
    setPrimaryRoute.options,
    setPrimaryRoute.handler as Parameters<WorkspaceRouteHost['post']>[2],
  );

  const projectConfigDirsRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces/project-config-dirs',
      querystring: projectConfigDirsQuerySchema,
      success: { data: projectConfigDirsResponseSchema },
      description: 'Read a project local.toml additional_dir set without mutating anything',
      tags: ['workspaces'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => readProjectConfigDirs(context, req.query));
    },
  );
  app.get(
    projectConfigDirsRoute.path,
    projectConfigDirsRoute.options,
    projectConfigDirsRoute.handler as Parameters<WorkspaceRouteHost['get']>[2],
  );
}
