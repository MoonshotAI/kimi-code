import {
  CronCommandError, CronHistoryIncompleteError, CronInvalidCursorError, IAgentCronService, IAgentLifecycleService,
  ICronReadModel, IProjectAliases, ISessionContext, ISessionManager, MAIN_AGENT_ID, WORKSPACE_TASK_CENTER_FLAG,
  isVisibleToClient, visibilityClientKind, type CronReadPage, type CronTaskRef, type Scope, type VisibilityClientKind,
} from '@moonshot-ai/agent-core-v2';
import { IFlagService } from '@moonshot-ai/agent-core-v2/app/flag/flag';
import { z } from 'zod';
import { errEnvelope, okEnvelope } from '../envelope';
import { callerClientKind } from '../lib/requestClientKind';
import { defineRoute, registerRouteGroup, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { workspaceIdParamSchema } from '../protocol/rest-workspace';
import { taskPage, taskQuery, workspaceTaskRunSchema, workspaceTaskSchema } from '../protocol/rest-workspace-task';
import { toWireWorkspaceTask, toWireWorkspaceTaskRun } from '../protocol/workspace-task';
import { loadWorkspaceVisibility } from '../services/workspaceVisibility';

class TaskResourceError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly reason?: string) {
    super(message);
  }
}

function errorResponse(error: unknown, id: string) {
  if (error instanceof TaskResourceError) return errEnvelope(error.code, error.message, id, error.reason && { reason: error.reason });
  if (error instanceof CronCommandError) {
    const code = error.reason === 'capability_disabled' ? ErrorCode.CAPABILITY_NOT_FOUND : ErrorCode.SCHEDULED_TASK_CONFLICT;
    return errEnvelope(code, error.message, id, { reason: error.reason });
  }
  if (error instanceof CronInvalidCursorError) return errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, id);
  if (error instanceof CronHistoryIncompleteError) return errEnvelope(ErrorCode.INTERNAL_ERROR, error.message, id);
  return errEnvelope(ErrorCode.INTERNAL_ERROR, 'Scheduled task operation failed', id);
}

function wirePage<T, U>(page: CronReadPage<T>, convert: (item: T) => U, sessionId: (item: T) => string) {
  const incomplete = new Set(page.incompleteSessionIds);
  const items: U[] = [];
  for (const item of page.items) {
    try {
      items.push(convert(item));
    } catch (cause) {
      if (!(cause instanceof CronHistoryIncompleteError)) throw cause;
      incomplete.add(sessionId(item));
    }
  }
  return { items, next_cursor: page.nextCursor, incomplete_session_ids: [...incomplete] };
}

const taskParams = workspaceIdParamSchema.extend({ session_id: z.string().min(1), task_id: z.string().min(1) });

function refOf(params: z.infer<typeof taskParams>): CronTaskRef {
  return { workspaceId: params.workspace_id, sessionId: params.session_id, taskId: params.task_id };
}

export function registerWorkspaceTaskRoutes(app: GetRouteHost & PostRouteHost, core: Scope): void {
  const base = '/workspaces/{workspace_id}/scheduled-tasks';
  const task = base + '/sessions/{session_id}/tasks/{task_id}';
  const action = task + '([a-zA-Z0-9]+)::';
  const model = () => core.accessor.get(ICronReadModel);
  const view = (req: { headers: Record<string, unknown> }) => visibilityClientKind(callerClientKind(core, req.headers));
  const notFound = () => new TaskResourceError(ErrorCode.TASK_NOT_FOUND, 'Scheduled task or execution not found');
  const wrongWorkspace = () => new TaskResourceError(ErrorCode.WORKSPACE_NOT_FOUND, 'Workspace not found');
  const common = {
    tags: ['scheduled-tasks'], querystring: z.strictObject({}), errors: {
      [ErrorCode.WORKSPACE_NOT_FOUND]: {}, [ErrorCode.SESSION_NOT_FOUND]: {}, [ErrorCode.TASK_NOT_FOUND]: {},
      [ErrorCode.CAPABILITY_NOT_FOUND]: {}, [ErrorCode.VALIDATION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {},
    },
  };
  const actions = { ...common, errors: { ...common.errors,
    [ErrorCode.SCHEDULED_TASK_SOURCE_UNAVAILABLE]: { detailsSchema: z.object({ reason: z.literal('source_session_unavailable') }) },
    [ErrorCode.SCHEDULED_TASK_CONFLICT]: { detailsSchema: z.object({ reason: z.enum(['scheduling_disabled', 'plan_ended', 'execution_unresolved']) }) },
  } };
  async function checkWorkspace(id: string, visibility?: VisibilityClientKind) {
    if (!(await loadWorkspaceVisibility(core, visibility)).visibleWorkspaceIds.has(id)) throw wrongWorkspace();
  }
  async function checkSession(ref: CronTaskRef, visibility?: VisibilityClientKind) {
    await checkWorkspace(ref.workspaceId, visibility);
    const summary = await core.accessor.get(ISessionManager).status(ref.sessionId);
    if (!summary || !isVisibleToClient(summary.visibility, visibility)) throw new TaskResourceError(ErrorCode.SESSION_NOT_FOUND, 'Session not found');
    const ids = await core.accessor.get(IProjectAliases).resolveAliasIds(ref.workspaceId);
    if (!ids.includes(summary.workspaceId)) throw wrongWorkspace();
    return ids;
  }
  async function act<T>(ref: CronTaskRef, visibility: VisibilityClientKind | undefined, command: (cron: IAgentCronService) => Promise<T>) {
    const manager = core.accessor.get(ISessionManager);
    return manager.withLifecycleSerialization(ref.sessionId, async () => {
      const ids = await checkSession(ref, visibility);
      if (!await model().getTask(ref, visibility)) throw notFound();
      const session = manager.get(ref.sessionId);
      if (session && !ids.includes(session.accessor.get(ISessionContext).workspaceId)) throw wrongWorkspace();
      const handle = session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (!handle) throw new TaskResourceError(ErrorCode.SCHEDULED_TASK_SOURCE_UNAVAILABLE, 'Original session unavailable', 'source_session_unavailable');
      return command(handle.accessor.get(IAgentCronService));
    });
  }
  const routes = [
    defineRoute({ ...common, method: 'GET', path: base, operationId: 'listWorkspaceTasks',
      params: workspaceIdParamSchema, querystring: taskQuery, success: { data: taskPage(workspaceTaskSchema) } },
    async (req, reply) => {
      const workspaceId = req.params.workspace_id;
      const visibility = view(req);
      await checkWorkspace(workspaceId, visibility);
      reply.send(okEnvelope(wirePage(await model().listTasks({ workspaceId, ...req.query }, visibility), toWireWorkspaceTask, task => task.sessionId), req.id));
    }),
    defineRoute({ ...common, method: 'GET', path: task, operationId: 'getWorkspaceTask', params: taskParams, success: { data: workspaceTaskSchema } },
    async (req, reply) => {
      const ref = refOf(req.params);
      const visibility = view(req);
      await checkSession(ref, visibility);
      const item = await model().getTask(ref, visibility);
      if (!item) throw notFound();
      reply.send(okEnvelope(toWireWorkspaceTask(item), req.id));
    }),
    defineRoute({ ...common, method: 'GET', path: task + '/runs', operationId: 'listWorkspaceTaskRuns',
      params: taskParams, querystring: taskQuery, success: { data: taskPage(workspaceTaskRunSchema) } },
    async (req, reply) => {
      const ref = refOf(req.params);
      const visibility = view(req);
      await checkSession(ref, visibility);
      const page = await model().listExecutions({ ...ref, ...req.query }, visibility);
      if (!page.items.length && !page.incompleteSessionIds.length && !await model().getTask(ref, visibility)) throw notFound();
      reply.send(okEnvelope(wirePage(page, toWireWorkspaceTaskRun, () => ref.sessionId), req.id));
    }),
    defineRoute({ ...common, method: 'GET', path: task + '/runs/{execution_id}', operationId: 'getWorkspaceTaskRun',
      params: taskParams.extend({ execution_id: z.string().min(1) }), success: { data: workspaceTaskRunSchema } },
    async (req, reply) => {
      const ref = { ...refOf(req.params), executionId: req.params.execution_id };
      const visibility = view(req);
      await checkSession(ref, visibility);
      const run = await model().getExecution(ref, visibility);
      if (!run) throw notFound();
      reply.send(okEnvelope(toWireWorkspaceTaskRun(run), req.id));
    }),
    defineRoute({ ...actions, method: 'POST', path: action + 'run', operationId: 'runWorkspaceTask', params: taskParams,
      body: z.strictObject({ idempotency_key: z.string().min(1).refine(key => key.trim().length > 0) }),
      success: { data: z.object({ execution_id: z.string() }) } }, async (req, reply) => {
      const ref = refOf(req.params);
      const accepted = await act(ref, view(req), cron => cron.requestRun(ref.taskId, { idempotencyKey: req.body.idempotency_key }));
      reply.send(okEnvelope({ execution_id: accepted.executionId }, req.id));
    }),
    defineRoute({ ...actions, method: 'POST', path: action + 'cancel', operationId: 'cancelWorkspaceTask', params: taskParams,
      body: z.strictObject({}).optional(), success: { data: z.object({}) } }, async (req, reply) => {
      const ref = refOf(req.params);
      await act(ref, view(req), cron => cron.cancelSchedule(ref.taskId));
      reply.send(okEnvelope({}, req.id));
    }),
  ];
  registerRouteGroup(app, routes, {
    beforeHandle: () => {
      if (!core.accessor.get(IFlagService).enabled(WORKSPACE_TASK_CENTER_FLAG)) {
        throw new TaskResourceError(ErrorCode.CAPABILITY_NOT_FOUND, 'Workspace task center is disabled');
      }
    },
    errorResponse,
  });
}
