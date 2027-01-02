import type { Scope } from '@moonshot-ai/agent-core-v2';

import { okEnvelope } from '../envelope';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import {
  clientConfigBatchRequestSchema,
  clientConfigBatchResultSchema,
  clientConfigParamsSchema,
  clientConfigResultSchema,
} from '../protocol/rest-client-configs';
import { createClientConfigsService } from '../services/clientConfigs';

export function registerClientConfigsRoutes(app: GetRouteHost & PostRouteHost, core: Scope): void {
  const service = createClientConfigsService(core);

  const route = defineRoute(
    {
      method: 'GET',
      path: '/client-configs/{name}',
      params: clientConfigParamsSchema,
      success: { data: clientConfigResultSchema },
      description: 'Fetch a named cloud-controlled client configuration',
      tags: ['config'],
      hide: true,
    },
    async (req, reply) => {
      const { name } = req.params;
      reply.send(okEnvelope({ name, config: (await service.get(name)) ?? null }, req.id));
    },
  );
  app.get(route.path, route.options, route.handler as Parameters<GetRouteHost['get']>[2]);

  const batchRoute = defineRoute(
    {
      method: 'POST',
      path: '/client-configs/batch',
      body: clientConfigBatchRequestSchema,
      success: { data: clientConfigBatchResultSchema },
      description: 'Fetch several cloud-controlled client configurations in one request',
      tags: ['config'],
      hide: true,
    },
    async (req, reply) => {
      const values = await service.getMany(req.body.names);
      const configs = Object.fromEntries(req.body.names.map((name) => [name, values[name] ?? null]));
      reply.send(okEnvelope({ configs }, req.id));
    },
  );
  app.post(
    batchRoute.path,
    batchRoute.options,
    batchRoute.handler as Parameters<PostRouteHost['post']>[2],
  );
}
