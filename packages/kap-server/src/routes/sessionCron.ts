import {
  CRON_SECTION,
  DEFAULT_CRON_CONFIG,
  IAgentLifecycleService,
  IConfigService,
  MAIN_AGENT_ID,
  deleteSessionCronTask,
  getLiveSessionById,
  isCronTaskStale,
  listSessionCronTasks,
  nextCronTaskFireAt,
  type CronConfig,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import {
  cronJobDeletedSchema,
  cronJobListSchema,
  type CronJobState,
} from '../protocol/rest-cron';
import { ErrorCode } from '../protocol/error-codes';
import { readCronJobs } from '../transport/ws/v1/agentState';
import { sendMappedError, sessionConflictErrors } from './sessionErrors';

interface SessionCronRouteHost extends GetRouteHost {
  delete: GetRouteHost['get'];
}

const CRON_JOB_ID_REGEX = /^(?:[0-9a-f]{8}|[0-9A-HJKMNP-TV-Z]{26})$/i;

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

const sessionIdParamsSchema = z.object({
  session_id: z.string().min(1),
});

const jobParamsSchema = sessionIdParamsSchema.extend({
  job_id: z.string().regex(CRON_JOB_ID_REGEX),
});

async function readColdCronJobs(core: Scope, sessionId: string): Promise<CronJobState[]> {
  const config = core.accessor.get(IConfigService);
  await config.ready;
  const cronConfig = config.get<CronConfig>(CRON_SECTION) ?? DEFAULT_CRON_CONFIG;
  const tasks = await listSessionCronTasks(core.accessor, sessionId);
  const now = Date.now();
  return tasks.map((task) => {
    let nextFireAt: number | null = null;
    try {
      nextFireAt = nextCronTaskFireAt(task, now, cronConfig.noJitter);
    } catch {
      nextFireAt = null;
    }
    return {
      id: task.id,
      cron: task.cron,
      prompt: task.prompt,
      recurring: task.recurring !== false,
      created_at: new Date(task.createdAt).toISOString(),
      last_fired_at: task.lastFiredAt === undefined ? null : new Date(task.lastFiredAt).toISOString(),
      next_fire_at: nextFireAt === null ? null : new Date(nextFireAt).toISOString(),
      stale: isCronTaskStale(task, now, cronConfig.noStale),
    };
  });
}

export function registerSessionCronRoutes(app: SessionCronRouteHost, core: Scope): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/cron',
      params: sessionIdParamsSchema,
      success: { data: cronJobListSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description: 'Scheduled cron jobs of the session main agent',
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const sessionId = req.params.session_id;
        const liveAgent = getLiveSessionById(core.accessor, sessionId)
          ?.accessor.get(IAgentLifecycleService)
          .handleOf(MAIN_AGENT_ID);
        const jobs =
          liveAgent !== undefined
            ? readCronJobs(liveAgent)
            : await readColdCronJobs(core, sessionId);
        reply.send(okEnvelope({ jobs }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const deleteRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/sessions/{session_id}/cron/{job_id}',
      params: jobParamsSchema,
      success: { data: cronJobDeletedSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.CRON_JOB_NOT_FOUND]: {},
        ...sessionConflictErrors,
      },
      description: 'Delete a scheduled cron job of the session',
      tags: ['sessions'],
    },
    async (req, reply) => {
      try {
        const outcome = await deleteSessionCronTask(core.accessor, req.params.session_id, req.params.job_id);
        if (outcome === 'job_not_found') {
          reply.send(errEnvelope(ErrorCode.CRON_JOB_NOT_FOUND, `cron job ${req.params.job_id} does not exist`, req.id));
          return;
        }
        reply.send(okEnvelope({ deleted: true as const }, req.id));
      } catch (error) {
        sendMappedError(reply, req, error);
      }
    },
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<SessionCronRouteHost['delete']>[2]);
}
