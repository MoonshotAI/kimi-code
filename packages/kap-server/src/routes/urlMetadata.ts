import { fetchUrlMetadata } from '@moonshot-ai/agent-core-v2';

import { errEnvelope, okEnvelope } from '../envelope';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { urlMetadataQuerySchema, urlMetadataResponseSchema, type UrlMetadataQuery, type UrlMetadataResponse } from '../protocol/rest-url-metadata';

interface UrlMetadataRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: UrlMetadataQuery },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void>,
  ): unknown;
}

export function registerUrlMetadataRoutes(app: UrlMetadataRouteHost): void {
  const route = defineRoute(
    {
      method: 'GET',
      path: '/url-metadata',
      querystring: urlMetadataQuerySchema,
      success: { data: urlMetadataResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Fetch page title metadata for an http(s) URL',
      tags: ['url-metadata'],
      operationId: 'getUrlMetadata',
    },
    async (req, reply) => {
      let parsed: URL;
      try {
        parsed = new URL(req.query.url);
      } catch {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'invalid url', req.id));
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'only http(s) URLs are supported', req.id));
        return;
      }
      let result: UrlMetadataResponse = { url: parsed.toString(), title: null, site_name: null };
      try {
        const metadata = await fetchUrlMetadata(parsed.toString());
        result = { url: metadata.url, title: metadata.title, site_name: metadata.siteName };
      } catch {
      }
      reply.send(okEnvelope(result, req.id));
    },
  );
  app.get(route.path, route.options, route.handler as Parameters<UrlMetadataRouteHost['get']>[2]);
}
