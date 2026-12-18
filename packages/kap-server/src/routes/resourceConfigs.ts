import type { Scope } from '@moonshot-ai/agent-core-v2';

import { okEnvelope } from '../envelope';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import {
  resourceConfigParamsSchema,
  resourceConfigQuerySchema,
  resourceConfigResultSchema,
  resourceConfigShownRequestSchema,
  resourceConfigShownResultSchema,
} from '../protocol/rest-resource-configs';
import { createResourceConfigsService } from '../services/resourceConfigs';

export function registerResourceConfigsRoutes(app: GetRouteHost & PostRouteHost, core: Scope): void {
  const service = createResourceConfigsService(core);

  const selectRoute = defineRoute(
    {
      method: 'GET',
      path: '/resource-configs/{name}',
      params: resourceConfigParamsSchema,
      querystring: resourceConfigQuerySchema,
      success: { data: resourceConfigResultSchema },
      description: 'Select the cloud-controlled resource config item to show on this client',
      tags: ['config'],
      hide: true,
    },
    async (req, reply) => {
      const { name } = req.params;
      reply.send(okEnvelope({ name, item: await service.select(name, req.query.client_version) }, req.id));
    },
  );
  app.get(selectRoute.path, selectRoute.options, selectRoute.handler as Parameters<GetRouteHost['get']>[2]);

  const shownRoute = defineRoute(
    {
      method: 'POST',
      path: '/resource-configs/{name}/shown',
      params: resourceConfigParamsSchema,
      body: resourceConfigShownRequestSchema,
      success: { data: resourceConfigShownResultSchema },
      description: 'Record that a resource config item was shown on this client',
      tags: ['config'],
      hide: true,
    },
    async (req, reply) => {
      reply.send(okEnvelope({ recorded: await service.markShown(req.params.name, req.body.id) }, req.id));
    },
  );
  app.post(shownRoute.path, shownRoute.options, shownRoute.handler as Parameters<PostRouteHost['post']>[2]);
}
