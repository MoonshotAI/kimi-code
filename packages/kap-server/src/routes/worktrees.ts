import {
  inspectWorktrees,
  listWorkspaceGitBranches,
  listWorktrees,
  lookupWorktree,
  removeWorktree,
  runSessionWorktreeAction,
  visibilityClientKind,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { okEnvelope } from '../envelope';
import { replyWithOperation } from '../lib/kapOperation';
import { callerClientKind } from '../lib/requestClientKind';
import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { workspaceIdParamSchema } from '../protocol/rest-workspace';
import {
  inspectWorktreesRequestSchema,
  inspectWorktreesResponseSchema,
  listWorktreesQuerySchema,
  listWorktreesResponseSchema,
  lookupWorktreeRequestSchema,
  lookupWorktreeResponseSchema,
  removeWorktreeRequestSchema,
  removeWorktreeResponseSchema,
  sessionWorktreeActionSchema,
  sessionWorktreeRetryRequestSchema,
  workspaceGitBranchesResponseSchema,
  worktreeRemoveFailedDetailsSchema,
  type SessionWorktreeAction,
} from '../protocol/rest-worktree';
import { sessionSchema } from '../protocol/session';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { sendMappedError, sessionConflictErrors } from './sessionErrors';

type WorktreeRouteHandler = (
  req: { id: string; query: unknown; body: unknown; params: unknown },
  reply: { send(payload: unknown): unknown },
) => Promise<void> | void;

type WorktreeRouteOptions = { preHandler: unknown[]; schema?: Record<string, unknown> };

interface WorktreeRouteHost {
  get(path: string, options: WorktreeRouteOptions | undefined, handler: WorktreeRouteHandler): unknown;
  post(path: string, options: WorktreeRouteOptions, handler: WorktreeRouteHandler): unknown;
}

const sessionIdParamSchema = z.object({ session_id: z.string().min(1) });

const optionalBody = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => value ?? {}, schema);

const SESSION_WORKTREE_ACTION_DESCRIPTIONS: Readonly<Record<SessionWorktreeAction, string>> = {
  retry: 'Start a fresh worktree setup after a failed or stopped one; the body may override use_remote and include_local_changes',
  cancel: 'Stop the running worktree setup and remove what it created',
  use_local: 'Give up the worktree and keep working in the workspace root',
  recreate: 'Recreate a missing worktree directory from its recorded branch',
};

export function registerWorktreeRoutes(
  app: WorktreeRouteHost,
  core: Scope,
  worktrees: SessionWorktreeService,
): void {
  const context: KapOperationContext = { core, worktrees };
  for (const action of sessionWorktreeActionSchema.options) {
    const actionRoute = defineRoute(
      {
        method: 'POST',
        path: `/sessions/{session_id}/worktree::${action}`,
        params: sessionIdParamSchema,
        body: optionalBody(action === 'retry' ? sessionWorktreeRetryRequestSchema : z.object({})),
        success: { data: sessionSchema },
        errors: {
          [ErrorCode.VALIDATION_FAILED]: {},
          [ErrorCode.SESSION_NOT_FOUND]: {},
          [ErrorCode.SESSION_BUSY]: {},
          [ErrorCode.WORKSPACE_NOT_FOUND]: {},
          [ErrorCode.WORKTREE_STATE_INVALID]: {},
          [ErrorCode.WORKTREE_UNSUPPORTED]: {},
          ...sessionConflictErrors,
        },
        description: `${SESSION_WORKTREE_ACTION_DESCRIPTIONS[action]}. Returns the updated session`,
        tags: ['worktrees'],
        operationId: `runSessionWorktree${action.replaceAll(/(^|_)([a-z])/g, (_match, _sep, letter: string) => letter.toUpperCase())}Action`,
      },
      async (req, reply) => {
        await replyWithOperation(
          req,
          reply,
          async () => {
            const session = await runSessionWorktreeAction(context, req.params, action, req.body);
            requestLog(req)?.info(
              { session_id: req.params.session_id, action: `worktree:${action}` },
              'session action completed',
            );
            return session;
          },
          (error) => sendMappedError(reply, req, error),
        );
      },
    );
    app.post(
      actionRoute.path,
      actionRoute.options,
      actionRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
    );
  }

  const branchesRoute = defineRoute(
    {
      method: 'GET',
      path: '/workspaces/{workspace_id}/git/branches',
      params: workspaceIdParamSchema,
      success: { data: workspaceGitBranchesResponseSchema },
      errors: {
        [ErrorCode.WORKSPACE_NOT_FOUND]: {},
      },
      description:
        'List the local branches of the workspace root, newest commit first, each with the remote branch a worktree would fetch. Never touches the network; is_repo is false when the root is not the root of a git repository',
      tags: ['worktrees'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listWorkspaceGitBranches(context, req.params));
    },
  );
  app.get(
    branchesRoute.path,
    branchesRoute.options,
    branchesRoute.handler as Parameters<WorktreeRouteHost['get']>[2],
  );

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/worktrees',
      querystring: listWorktreesQuerySchema,
      success: { data: listWorktreesResponseSchema },
      description:
        'List the linked git worktrees of every registered workspace: the ones created for sessions (origin "product") and any other (origin "external"), each with the sessions working in it. With size_status=1, size_bytes is computed in the background with bounded concurrency and omitted unless size_status is ready (pending, measuring, ready, or failed), and refresh=sizes schedules background recomputation with bounded concurrency and answers immediately with superseded size_bytes omitted. Without size_status=1, rows omit size_status, ordinary lists keep returning previously warmed size_bytes (and total_size_bytes when every row has one) during a size_status=1 refresh and start missing size measurements (retrying failed ones) concurrently in the background for legacy polling budgets, and refresh=sizes starts recomputation concurrently and waits for it to settle within the legacy request budget before answering; with size_status=1, total_size_bytes is the exact total and is omitted unless every worktree is ready (size-aware clients may sum ready size_bytes as a lower bound)',
      tags: ['worktrees'],
    },
    async (req, reply) => {
      const visibleTo = visibilityClientKind(callerClientKind(core, req.headers));
      reply.send(okEnvelope(await listWorktrees(context, req.query, { visibleTo }), req.id));
    },
  );
  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<WorktreeRouteHost['get']>[2],
  );

  const inspectRoute = defineRoute(
    {
      method: 'POST',
      path: '/worktrees::inspect',
      body: inspectWorktreesRequestSchema,
      success: { data: inspectWorktreesResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description:
        'Report what removing each worktree would lose: uncommitted files and commits that are on no remote, plus the sessions working in it. Paths that are not known worktrees fold into errors',
      tags: ['worktrees'],
    },
    async (req, reply) => {
      const visibleTo = visibilityClientKind(callerClientKind(core, req.headers));
      reply.send(okEnvelope(await inspectWorktrees(context, req.body, { visibleTo }), req.id));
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
      path: '/worktrees::remove',
      body: removeWorktreeRequestSchema,
      success: { data: removeWorktreeResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.WORKTREE_NOT_FOUND]: {},
        [ErrorCode.WORKTREE_REMOVE_FAILED]: { detailsSchema: worktreeRemoveFailedDetailsSchema },
      },
      description:
        'Remove a worktree directory and its git registration, even with uncommitted changes, and optionally its local branch. Refused while a session that uses it is running or still setting it up; sessions that used it then report worktree.missing',
      tags: ['worktrees'],
    },
    async (req, reply) => {
      await replyWithOperation(
        req,
        reply,
        async () => {
          const removed = await removeWorktree(context, req.body);
          requestLog(req)?.info({ path: req.body.path, action: 'worktree:remove' }, 'worktree removed');
          return removed;
        },
        (error) => sendMappedError(reply, req, error),
      );
    },
  );
  app.post(
    removeRoute.path,
    removeRoute.options,
    removeRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
  );

  const lookupRoute = defineRoute(
    {
      method: 'POST',
      path: '/worktrees::lookup',
      body: lookupWorktreeRequestSchema,
      success: { data: lookupWorktreeResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
      },
      description:
        'Tell whether a directory is a linked git worktree, and of which repository, branch and registered workspace. worktree is null for anything else. enclosing_repo_root is the top folder of the git repository the directory sits in when the directory is below that folder, and null otherwise',
      tags: ['worktrees'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await lookupWorktree(context, req.body), req.id));
    },
  );
  app.post(
    lookupRoute.path,
    lookupRoute.options,
    lookupRoute.handler as Parameters<WorktreeRouteHost['post']>[2],
  );
}
