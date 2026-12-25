import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  cronJobDeletedSchema,
  cronJobListSchema,
} from '../protocol/rest-cron';
import {
  deleteLiveSessionCronJob,
  listLiveSessionCronJobs,
} from '../services/sessionCron/sessionCronService';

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

export function registerSessionCronRoutes(app: SessionCronRouteHost, core: Parameters<typeof listLiveSessionCronJobs>[0]): void {
  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/cron',
      params: sessionIdParamsSchema,
      success: { data: cronJobListSchema },
      errors: {
        [ErrorCode.SESSION_NOT_FOUND]: {},
      },
      description: 'Scheduled cron jobs of the live session main agent',
      tags: ['sessions'],
    },
    async (req, reply) => {
      const result = listLiveSessionCronJobs(core, req.params.session_id);
      if (!result.ok) {
        reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} is not loaded`, req.id));
        return;
      }
      reply.send(okEnvelope({ jobs: result.jobs }, req.id));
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
      },
      description: 'Delete a scheduled cron job of the live session main agent',
      tags: ['sessions'],
    },
    async (req, reply) => {
      const result = await deleteLiveSessionCronJob(core, req.params.session_id, req.params.job_id);
      if (!result.ok) {
        if (result.reason === 'session_not_found') {
          reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${req.params.session_id} is not loaded`, req.id));
        } else {
          reply.send(errEnvelope(ErrorCode.CRON_JOB_NOT_FOUND, `cron job ${req.params.job_id} does not exist`, req.id));
        }
        return;
      }
      reply.send(okEnvelope({ deleted: true as const }, req.id));
    },
  );
  app.delete(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<SessionCronRouteHost['delete']>[2]);
}
