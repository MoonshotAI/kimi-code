import { rateSession, type Scope } from '@moonshot-ai/agent-core-v2';
import type { SessionRatingHost } from '@moonshot-ai/kimi-code-product/session-rating/node';
import { z } from 'zod';

import { okEnvelope } from '../envelope';
import { defineRoute, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  sessionRatingRequestSchema,
  sessionRatingResultSchema,
} from '../protocol/rest-session-rating';
import type { ConversationService } from '../services/conversation/conversationService';

export function registerSessionRatingRoutes(
  app: PostRouteHost,
  core: Scope,
  sessionRating: SessionRatingHost,
  conversations: ConversationService,
): void {
  const route = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/rating',
      params: z.object({ session_id: z.string().min(1) }),
      body: sessionRatingRequestSchema,
      success: { data: sessionRatingResultSchema.nullable() },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {
          detailsSchema: z.array(z.object({ path: z.string(), message: z.string() })),
        },
        [ErrorCode.WIRE_VERSION_TOO_LOW]: {},
      },
      description:
        'Evaluate the latest completed transcript turn, or report a displayed rating and its final answer',
      tags: ['sessions'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await rateSession({ core, conversations }, req.params, req.body, sessionRating), req.id));
    },
  );
  app.post(
    route.path,
    route.options,
    route.handler as Parameters<PostRouteHost['post']>[2],
  );
}
