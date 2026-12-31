import { listTools, type Scope } from '@moonshot-ai/agent-core-v2';

import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute, type GetRouteHost } from '../middleware/defineRoute';
import { listToolsQuerySchema, listToolsResponseSchema } from '../protocol/rest-tool';

export function registerToolsRoutes(app: GetRouteHost, core: Scope): void {
  const listToolsRoute = defineRoute(
    {
      method: 'GET',
      path: '/tools',
      querystring: listToolsQuerySchema,
      success: { data: listToolsResponseSchema },
      description: 'List available tools',
      tags: ['tools'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listTools({ core }, req.query));
    },
  );
  app.get(
    listToolsRoute.path,
    listToolsRoute.options,
    listToolsRoute.handler as Parameters<GetRouteHost['get']>[2],
  );
}
