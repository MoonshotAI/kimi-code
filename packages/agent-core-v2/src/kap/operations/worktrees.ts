import type { VisibilityClientKind } from '#/app/clientKind/clientKind';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import type {
  InspectWorktreesRequest,
  InspectWorktreesResponse,
  ListWorktreesQuery,
  ListWorktreesResponse,
  LookupWorktreeRequest,
  LookupWorktreeResponse,
  RemoveWorktreeRequest,
  RemoveWorktreeResponse,
  SessionWorktreeAction,
  SessionWorktreeRetryRequest,
} from '../protocol/rest-worktree';
import type { Session } from '../protocol/session';
import { readWireSession } from '../sessions/sessionWire';
import { loadWorkspaceVisibility } from '../sessions/workspaceVisibility';
import { sessionWorktreeFacts } from '../worktrees/sessionWorktreeFacts';
import type { SessionWorktreeService } from '../worktrees/sessionWorktreeService';
import type { KapOperationContext } from './context';
import { toWireWorkspace } from './workspaces';

export interface WorktreeListOptions {
  /** Whose view to list: worktrees of workspaces hidden from this kind of client are left out. */
  readonly visibleTo?: VisibilityClientKind;
}

function worktreesOf(context: KapOperationContext): SessionWorktreeService {
  if (context.worktrees === undefined) {
    throw new KapError(ErrorCode.WORKTREE_UNSUPPORTED, 'worktrees are not available here');
  }
  return context.worktrees;
}

/** Runs retry, cancel, use_local or recreate on the session's worktree and returns the updated session. */
export async function runSessionWorktreeAction(
  context: KapOperationContext,
  { session_id }: { readonly session_id: string },
  action: SessionWorktreeAction,
  body?: SessionWorktreeRetryRequest,
): Promise<Session> {
  const worktrees = worktreesOf(context);
  await worktrees.act(session_id, action, body);
  const session = await readWireSession(context.core, session_id, sessionWorktreeFacts(worktrees));
  if (session === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
  }
  return session;
}

export async function listWorktrees(
  context: KapOperationContext,
  query: ListWorktreesQuery,
  options: WorktreeListOptions = {},
): Promise<ListWorktreesResponse> {
  const clientKind = options.visibleTo;
  const { visibleWorkspaceIds } = await loadWorkspaceVisibility(context.core, clientKind);
  return worktreesOf(context).inventory.list(
    query.refresh === 'sizes',
    { clientKind, visibleWorkspaceIds },
    query.size_status === '1',
  );
}

/** What removing each worktree would lose. Paths that are not known worktrees fold into errors. */
export async function inspectWorktrees(
  context: KapOperationContext,
  body: InspectWorktreesRequest,
  options: WorktreeListOptions = {},
): Promise<InspectWorktreesResponse> {
  const clientKind = options.visibleTo;
  const { visibleWorkspaceIds } = await loadWorkspaceVisibility(context.core, clientKind);
  return worktreesOf(context).inventory.inspect(body.paths, { clientKind, visibleWorkspaceIds });
}

export async function removeWorktree(
  context: KapOperationContext,
  body: RemoveWorktreeRequest,
): Promise<RemoveWorktreeResponse> {
  return worktreesOf(context).inventory.remove(body.path, body.delete_branch === true, body.batch_count);
}

export async function lookupWorktree(
  context: KapOperationContext,
  body: LookupWorktreeRequest,
): Promise<LookupWorktreeResponse> {
  const { inventory } = worktreesOf(context);
  const [found, enclosing] = await Promise.all([inventory.lookup(body.path), inventory.enclosingRepoRoot(body.path)]);
  return {
    worktree:
      found === undefined
        ? null
        : {
            repo_root: found.repoRoot,
            branch: found.branch,
            workspace:
              found.workspace === undefined ? undefined : await toWireWorkspace(context.core, found.workspace),
            session_count: found.sessionCount,
          },
    enclosing_repo_root: enclosing ?? null,
  };
}
