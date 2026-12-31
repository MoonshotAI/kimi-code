import {
  archiveSessions,
  importSessions,
  isKapError,
  listImportableSessions,
  listSessions,
  restoreSessions,
  visibilityClientKind,
  type KapOperationContext,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { replyWithOperation } from '../lib/kapOperation';
import { callerClientKind } from '../lib/requestClientKind';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  batchSessionsRequestSchema,
  batchSessionsResponseSchema,
  importableSessionsQuerySchema,
  importableSessionsResponseSchema,
  importSessionsRequestSchema,
  listSessionsQuerySchema,
  listSessionsResponseSchema,
  type ListSessionsQuery,
} from '../protocol/rest-session';
import type { HostSources } from '../services/hosts/hostFanout';
import type { SessionWorktreeService } from '../services/worktrees/sessionWorktreeService';
import { sessionWorktreeFacts } from './operationContext';
import { listAllSessionsAcrossHosts, listSessionsAcrossHosts, type SessionsListOutcome } from './sessionsAcrossHosts';

export { mapSessionActivity } from '@moonshot-ai/agent-core-v2';

type SessionListRouteHost = GetRouteHost & PostRouteHost;

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export function registerSessionListAndBatchRoutes(
  app: SessionListRouteHost,
  core: Scope,
  worktrees: Pick<SessionWorktreeService, 'refreshFacts'>,
  hosts?: HostSources,
): void {
  const context: KapOperationContext = { core, sessionWorktrees: sessionWorktreeFacts(worktrees) };
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions',
      querystring: listSessionsQuerySchema,
      success: { data: listSessionsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.PAGE_TOKEN_MISMATCH]: {},
        [ErrorCode.HOST_UNAVAILABLE]: {},
      },
      description:
        "List sessions with filtering (query matches title or last prompt as a case-insensitive substring, or an exact session id), sorting, optional workspace grouping (view=by_workspace), optional git branch/PR metadata (include=git), or lightweight id projection (fields=id,archived; page_size ceiling relaxed to 10000). Paginate with page_token, 1-based page, or flat before_id/after_id cursors. hosts=include merges sessions from the app-created projects on every SSH host.",
      tags: ['sessions'],
    },
    async (req, reply) => {
      const raw = req.query;
      const { hosts: includeHosts, ...query } = raw;
      const hostClientKind = callerClientKind(core, req.headers);
      const view = visibilityClientKind(hostClientKind);
      const local = async (next: Omit<ListSessionsQuery, 'hosts'>): Promise<SessionsListOutcome> => {
        try {
          return { ok: true, data: await listSessions(context, next, { clientKind: view }) };
        } catch (error) {
          if (isKapError(error)) return { ok: false, code: error.code, message: error.message };
          throw error;
        }
      };
      const outcome = includeHosts === 'include' && hosts !== undefined
        ? raw.view !== 'by_workspace' && raw.page_size === undefined && raw.page_token === undefined && raw.page === undefined && raw.before_id === undefined && raw.after_id === undefined
          ? await listAllSessionsAcrossHosts(query, hosts, local, hostClientKind)
          : await listSessionsAcrossHosts(raw, hosts, local, hostClientKind)
        : await local(query);
      reply.send(outcome.ok ? okEnvelope(outcome.data, req.id) : errEnvelope(outcome.code, outcome.message, req.id));
    },
  );

  app.get(
    listRoute.path,
    listRoute.options,
    listRoute.handler as Parameters<SessionListRouteHost['get']>[2],
  );

  const importableRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions::importable',
      querystring: importableSessionsQuerySchema,
      success: { data: importableSessionsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.PAGE_TOKEN_MISMATCH]: {},
      },
      description:
        'Search sessions created by client_kinds (default: every importable kind) that are hidden from the target client and have a prompt, including archived ones, grouped by working directory on the server and paginated by cursor. q matches title, directory, or session id; session_id matches an exact session.',
      tags: ['sessions'],
      operationId: 'listImportableSessions',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listImportableSessions(context, req.query));
    },
  );

  app.get(
    importableRoute.path,
    importableRoute.options,
    importableRoute.handler as Parameters<SessionListRouteHost['get']>[2],
  );

  const importRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions::import',
      body: importSessionsRequestSchema,
      success: { data: batchSessionsResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
      },
      description:
        'Batch-import sessions into the target client by adding it to their visibility and to their project visibility, without materializing cold sessions. Sessions already visible to the target succeed unchanged.',
      tags: ['sessions'],
      operationId: 'importSessions',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => importSessions(context, req.body));
    },
  );

  app.post(
    importRoute.path,
    importRoute.options,
    importRoute.handler as Parameters<SessionListRouteHost['post']>[2],
  );

  for (const action of ['archive', 'restore'] as const) {
    const batchRoute = defineRoute(
      {
        method: 'POST',
        path: `/sessions::${action}`,
        body: batchSessionsRequestSchema,
        success: { data: batchSessionsResponseSchema },
        errors: {
          [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        },
        description: `Batch-${action} sessions by id ({ ids }, <= 5000 unique). Per-item results — a missing session folds into its own item; cold sessions are patched without materialization.`,
        tags: ['sessions'],
      },
      async (req, reply) => {
        await replyWithOperation(req, reply, () =>
          action === 'archive' ? archiveSessions(context, req.body) : restoreSessions(context, req.body),
        );
      },
    );
    app.post(
      batchRoute.path,
      batchRoute.options,
      batchRoute.handler as Parameters<SessionListRouteHost['post']>[2],
    );
  }
}
