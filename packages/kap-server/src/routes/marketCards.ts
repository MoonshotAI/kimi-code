import { ErrorCodes, IMarketCardService, MarketTrustError, isError2, type Scope } from '@moonshot-ai/agent-core-v2';
import { MarketCardBusyError, MarketCardConflictError } from '@moonshot-ai/agent-core-v2/app/marketCards/fileMarketCardStore';
import { marketDataErrorMessage } from '@moonshot-ai/agent-core-v2/app/marketCards/kimiDatasource';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { errEnvelope, okEnvelope } from '../envelope';
import { sendRawError } from '../lib/rawError';
import { defineRoute, httpErrorSchema, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import { toWireMarketCard, toWireMarketCardRun, toWireMarketRunAccepted } from '../protocol/market-card';
import {
  createMarketCardSchema, marketArtifactParams, marketCardParams, marketCardRunSchema, marketCardSchema,
  marketRunAcceptedSchema, marketRunParams, marketWorkspaceParams, refreshMarketCardSchema,
} from '../protocol/rest-market-card';

function errorEnvelope(error: unknown, requestId: string) {
  if (error instanceof MarketTrustError) return errEnvelope(ErrorCode.WORKSPACE_UNTRUSTED, 'Workspace is not trusted', requestId);
  if (error instanceof MarketCardBusyError || error instanceof MarketCardConflictError)
    return errEnvelope(ErrorCode.MARKET_CARD_CONFLICT, 'Market card operation conflicts with an existing request', requestId);
  if (isError2(error)) {
    if (error.code === ErrorCodes.WORKSPACE_NOT_FOUND) return errEnvelope(ErrorCode.WORKSPACE_NOT_FOUND, 'Workspace not found', requestId);
    if (error.code === 'storage.not_found') return errEnvelope(ErrorCode.MARKET_ITEM_NOT_FOUND, 'Market card, run or artifact not found', requestId);
  }
  const sourceError = marketDataErrorMessage(error);
  if (sourceError) return errEnvelope(ErrorCode.TOOL_EXECUTION_FAILED, sourceError, requestId);
  return errEnvelope(ErrorCode.INTERNAL_ERROR, 'Market card operation failed', requestId);
}

export function registerMarketCardRoutes(app: GetRouteHost & PostRouteHost, core: Scope): void {
  const base = '/workspaces/{workspace_id}/market-cards';
  const card = base + '/{card_id}';
  const run = card + '/runs/{run_id}';
  const service = () => core.accessor.get(IMarketCardService);
  const common = { tags: ['market-cards'], querystring: z.strictObject({}), errors: {
    [ErrorCode.WORKSPACE_UNTRUSTED]: {}, [ErrorCode.MARKET_CARD_CONFLICT]: {}, [ErrorCode.WORKSPACE_NOT_FOUND]: {},
    [ErrorCode.MARKET_ITEM_NOT_FOUND]: {}, [ErrorCode.TOOL_EXECUTION_FAILED]: {}, [ErrorCode.INTERNAL_ERROR]: {},
    [ErrorCode.VALIDATION_FAILED]: {},
  } };

  const routes = [
    defineRoute({ ...common, method: 'GET', path: base, params: marketWorkspaceParams,
      operationId: 'listMarketCards', success: { data: z.object({ items: z.array(marketCardSchema) }) } },
    async (req, reply) => {
      const cards = await service().list(req.params.workspace_id);
      reply.send(okEnvelope({ items: cards.map(toWireMarketCard) }, req.id));
    }),
    defineRoute({ ...common, method: 'POST', path: base, params: marketWorkspaceParams,
      body: createMarketCardSchema, operationId: 'createMarketCard', success: { data: marketRunAcceptedSchema } },
    async (req, reply) => {
      const input = req.body;
      const accepted = await service().create(req.params.workspace_id, {
        securityCode: input.security_code, requestedDate: input.requested_date, adjustment: input.adjustment,
        title: input.title, idempotencyKey: input.idempotency_key,
      });
      reply.send(okEnvelope(toWireMarketRunAccepted(accepted), req.id));
    }),
    defineRoute({ ...common, method: 'GET', path: card, params: marketCardParams,
      operationId: 'getMarketCard', success: { data: marketCardSchema } },
    async (req, reply) => {
      const view = await service().get(req.params.workspace_id, req.params.card_id);
      reply.send(okEnvelope(toWireMarketCard(view), req.id));
    }),
    defineRoute({ ...common, method: 'POST', path: card + '([a-fA-F0-9-]+)::refresh', params: marketCardParams,
      body: refreshMarketCardSchema, operationId: 'refreshMarketCard', success: { data: marketRunAcceptedSchema } },
    async (req, reply) => {
      const accepted = await service().refresh(req.params.workspace_id, req.params.card_id, { idempotencyKey: req.body.idempotency_key });
      reply.send(okEnvelope(toWireMarketRunAccepted(accepted), req.id));
    }),
    defineRoute({ ...common, method: 'GET', path: run, params: marketRunParams,
      operationId: 'getMarketCardRun', success: { data: marketCardRunSchema } },
    async (req, reply) => {
      const record = await service().getRun(req.params.workspace_id, req.params.card_id, req.params.run_id);
      reply.send(okEnvelope(toWireMarketCardRun(record), req.id));
    }),
  ];
  for (const route of routes) {
    const register = route.method === 'GET' ? app.get.bind(app) : app.post.bind(app);
    register(route.path, route.options, async (req, reply) => {
      try {
        const handle = route.handler as (request: typeof req, response: typeof reply) => Promise<void> | void;
        await handle(req, reply);
      } catch (error) {
        reply.send(errorEnvelope(error, req.id));
      }
    });
  }
  const artifact = defineRoute({ method: 'GET', path: run + '/artifacts/{kind}', params: marketArtifactParams,
    querystring: common.querystring, tags: common.tags, operationId: 'readMarketCardArtifact', rawErrorStatus: true,
    rawResponse: { 200: { type: 'string', format: 'binary' }, 400: httpErrorSchema(ErrorCode.VALIDATION_FAILED),
      404: { oneOf: [httpErrorSchema(ErrorCode.WORKSPACE_NOT_FOUND), httpErrorSchema(ErrorCode.MARKET_ITEM_NOT_FOUND)] },
      500: httpErrorSchema(ErrorCode.INTERNAL_ERROR) } },
  async (req, reply) => {
    const raw = reply as FastifyReply;
    try {
      const item = await service().readArtifact(req.params.workspace_id, req.params.card_id, req.params.run_id, req.params.kind);
      raw.header('content-disposition', 'attachment; filename="' + item.fileName + '"').type(item.mimeType).send(Buffer.from(item.bytes));
    } catch (error) {
      sendRawError(raw, errorEnvelope(error, req.id));
    }
  });
  app.get(artifact.path, artifact.options, artifact.handler as unknown as Parameters<GetRouteHost['get']>[2]);
}
