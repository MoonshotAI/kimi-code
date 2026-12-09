import {
  Error2,
  ErrorCodes,
  IProjectService,
  IWorktreeService,
  type CreatedWorktree,
  type KimiWorktree,
  type Scope,
  type WorktreeListing,
  type WorktreeRemovalCheck,
} from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { workspaceIdParamSchema } from '../protocol/rest-workspace';
import {
  createWorktreeRequestSchema,
  inspectWorktreeRemovalRequestSchema,
  removeWorktreeRequestSchema,
  removeWorktreeResponseSchema,
  worktreeListingSchema,
  createdWorktreeSchema,
  worktreeRemovalCheckSchema,
  type CreatedWorktree as CreatedWorktreeWire,
  type Worktree as WorktreeWire,
  type WorktreeListing as WorktreeListingWire,
  type WorktreeRemovalCheck as WorktreeRemovalCheckWire,
} from '../protocol/rest-worktree';
import { sendMappedError } from './sessionErrors';

interface WorktreeRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> } | undefined,
    handler: (
      req: { id: string; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

function toWireWorktree(worktree: KimiWorktree): WorktreeWire {
  return {
    path: worktree.path,
    name: worktree.name,
    head: worktree.head,
    branch: worktree.branch,
    missing: worktree.missing,
    managed: worktree.managed,
  };
}

function toWireListing(listing: WorktreeListing): WorktreeListingWire {
  return {
    repo_root: listing.repoRoot,
    current_checkout_root: listing.currentCheckoutRoot,
    bare: listing.bare,
    repo_branch: listing.repoBranch,
    repo_head: listing.repoHead,
    worktrees: listing.worktrees.map(toWireWorktree),
  };
}

function toWireCreated(created: CreatedWorktree): CreatedWorktreeWire {
  return {
    worktree: toWireWorktree(created.worktree),
    repo_root: created.repoRoot,
    source_root: created.sourceRoot,
    cwd: created.cwd,
    cwd_fallback: created.cwdFallback,
    copied_files: [...created.copiedFiles],
    source_dirty: created.sourceDirty,
  };
}

function toWireCheck(check: WorktreeRemovalCheck): WorktreeRemovalCheckWire {
  return {
    path: check.path,
    missing: check.missing,
    branch: check.branch,
    uncommitted_files: check.uncommittedFiles,
    unique_commits: check.uniqueCommits,
    open_session_ids: [...check.openSessionIds],
    closed_session_count: check.closedSessionCount,
    has_submodules: check.hasSubmodules,
    locked: check.locked,
  };
}

export function registerWorktreeRoutes(app: WorktreeRouteHost, core: Scope): void {
  const worktreeService = (): IWorktreeService => core.accessor.get(IWorktreeService);
  const registry = (): IProjectService => core.accessor.get(IProjectService);

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces/{workspace_id}/worktrees',
      params: workspaceIdParamSchema,
      success: { data: worktreeListingSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'List the git worktrees of a workspace repository',
      tags: ['workspaces'],
      operationId: 'listWorktrees',
    },
    async (req, reply) => {
      const { workspace_id } = req.params;
      const workspace = await registry().get(workspace_id);
      if (workspace === undefined) {
        reply.send(
          errEnvelope(
            ErrorCode.WORKSPACE_NOT_FOUND,
            `workspace ${workspace_id} does not exist`,
            req.id,
          ),
        );
        return;
      }
      try {
        reply.send(okEnvelope(toWireListing(await worktreeService().list(workspace.root)), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<WorktreeRouteHost['get']>[2],
  );

  const createRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/worktrees',
      params: workspaceIdParamSchema,
      body: createWorktreeRequestSchema,
      success: { data: createdWorktreeSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'Create a git worktree for a workspace repository',
      tags: ['workspaces'],
      operationId: 'createWorktree',
    },
    async (req, reply) => {
      const { workspace_id } = req.params;
      const workspace = await registry().get(workspace_id);
      if (workspace === undefined) {
        reply.send(
          errEnvelope(
            ErrorCode.WORKSPACE_NOT_FOUND,
            `workspace ${workspace_id} does not exist`,
            req.id,
          ),
        );
        return;
      }
      try {
        const created = await worktreeService().create({
          cwd: workspace.root,
          name: req.body.name,
          base: req.body.base,
          branch: req.body.branch,
        });
        reply.send(okEnvelope(toWireCreated(created), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    createRoute.path,
    createRoute.options,
    createRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
  );

  const inspectRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/worktrees::inspect-removal',
      params: workspaceIdParamSchema,
      body: inspectWorktreeRemovalRequestSchema,
      success: { data: worktreeRemovalCheckSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'Inspect what removing a git worktree would discard',
      tags: ['workspaces'],
      operationId: 'inspectWorktreeRemoval',
    },
    async (req, reply) => {
      const { workspace_id } = req.params;
      const workspace = await registry().get(workspace_id);
      if (workspace === undefined) {
        reply.send(
          errEnvelope(
            ErrorCode.WORKSPACE_NOT_FOUND,
            `workspace ${workspace_id} does not exist`,
            req.id,
          ),
        );
        return;
      }
      try {
        const checkout = await worktreeService().resolveCheckout(workspace.root);
        if (checkout === undefined) {
          throw new Error2(
            ErrorCodes.WORKTREE_NOT_GIT_REPO,
            `workspace ${workspace_id} is not a git repository`,
          );
        }
        const check = await worktreeService().inspectRemoval({
          repoRoot: checkout.repoRoot,
          path: req.body.path,
          deleteBranch: req.body.delete_branch ?? false,
          excludeSessionId: req.body.exclude_session_id,
        });
        reply.send(okEnvelope(toWireCheck(check), req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    inspectRoute.path,
    inspectRoute.options,
    inspectRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
  );

  const removeRoute = defineRoute(
    {
      method: 'POST',
      path: '/workspaces/{workspace_id}/worktrees::remove',
      params: workspaceIdParamSchema,
      body: removeWorktreeRequestSchema,
      success: { data: removeWorktreeResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description: 'Remove a git worktree from a workspace repository',
      tags: ['workspaces'],
      operationId: 'removeWorktree',
    },
    async (req, reply) => {
      const { workspace_id } = req.params;
      const workspace = await registry().get(workspace_id);
      if (workspace === undefined) {
        reply.send(
          errEnvelope(
            ErrorCode.WORKSPACE_NOT_FOUND,
            `workspace ${workspace_id} does not exist`,
            req.id,
          ),
        );
        return;
      }
      try {
        const checkout = await worktreeService().resolveCheckout(workspace.root);
        if (checkout === undefined) {
          throw new Error2(
            ErrorCodes.WORKTREE_NOT_GIT_REPO,
            `workspace ${workspace_id} is not a git repository`,
          );
        }
        const discard =
          req.body.discard === 'all'
            ? 'all'
            : {
                uncommittedFiles: req.body.discard.uncommitted_files,
                uniqueCommits: req.body.discard.unique_commits,
              };
        await worktreeService().remove({
          repoRoot: checkout.repoRoot,
          path: req.body.path,
          deleteBranch: req.body.delete_branch ?? false,
          excludeSessionId: req.body.exclude_session_id,
          discard,
          force: req.body.force,
        });
        reply.send(okEnvelope({ deleted: true as const }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.post(
    removeRoute.path,
    removeRoute.options,
    removeRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
  );
}
