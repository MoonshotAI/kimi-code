import {
  addMcpServer,
  beginMcpServerAuth,
  cancelMcpServerAuth,
  completeMcpServerAuth,
  getMcpServer,
  inspectMcpServers,
  listMcpAuthStatuses,
  listMcpServers,
  removeMcpServer,
  resetMcpServerAuth,
  testMcpServer,
  updateMcpServer,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { withClientDisconnectSignal } from '../lib/clientDisconnect';
import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  mcpAuthCancelBodySchema as authCancelBodySchema,
  mcpAuthCompleteBodySchema as authCompleteBodySchema,
  mcpAuthStatusesQuerySchema as authStatusesQuerySchema,
  globalMcpServerConfigSchema,
  mcpInspectServersBodySchema as inspectServersBodySchema,
  mcpManagedServerSchema,
  mcpServerAuthBeginResultSchema,
  mcpServerAuthStatusSchema,
  mcpServerConfigBodySchema,
  mcpServerInspectionSchema,
  mcpServerLocatorSchema,
  mcpServerNameParamSchema as serverNameParamSchema,
  mcpServerScopedQuerySchema as serverScopedQuerySchema,
  mcpServerTestResultSchema,
  mcpTestServerBodySchema as testServerBodySchema,
} from '../protocol/rest-mcp';

interface McpRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; query: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  put(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; query: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  delete(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

const baseErrorSchemas = {
  [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
};

const namedServerErrorSchemas = {
  ...baseErrorSchemas,
  [ErrorCode.MCP_SERVER_NOT_FOUND]: {},
};

const oauthErrorSchemas = {
  ...baseErrorSchemas,
  [ErrorCode.MCP_OAUTH_FAILED]: {},
};

const namedServerOAuthErrorSchemas = {
  ...namedServerErrorSchemas,
  [ErrorCode.MCP_OAUTH_FAILED]: {},
};

export function registerMcpRoutes(app: McpRouteHost, core: Scope): void {
  const context = { core };

  const listServersRoute = defineRoute(
    {
      method: 'GET',
      path: '/mcp/servers',
      querystring: serverScopedQuerySchema,
      success: { data: z.array(mcpManagedServerSchema) },
      errors: baseErrorSchemas,
      description:
        'List every MCP server the management plane knows about (user-level file, plugin manifests; project layers join when `cwd` is given). Read-only entries carry redacted configs.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listMcpServers(context, req.query));
    },
  );
  app.get(
    listServersRoute.path,
    listServersRoute.options,
    listServersRoute.handler as Parameters<McpRouteHost['get']>[2],
  );

  const getServerRoute = defineRoute(
    {
      method: 'GET',
      path: '/mcp/servers/{name}',
      params: serverNameParamSchema,
      querystring: serverScopedQuerySchema,
      success: { data: mcpManagedServerSchema },
      errors: namedServerErrorSchemas,
      description: 'Get one MCP server by runtime name (`40408` when unknown).',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => getMcpServer(context, req.params, req.query));
    },
  );
  app.get(
    getServerRoute.path,
    getServerRoute.options,
    getServerRoute.handler as Parameters<McpRouteHost['get']>[2],
  );

  const addServerRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/servers',
      querystring: serverScopedQuerySchema,
      body: globalMcpServerConfigSchema,
      success: { data: z.array(mcpManagedServerSchema) },
      errors: baseErrorSchemas,
      description:
        'Add a server to the user-level `mcp.json`; a same-named read-only entry (plugin / project layer) is rejected. Returns the refreshed list.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => addMcpServer(context, req.body, req.query));
    },
  );
  app.post(
    addServerRoute.path,
    addServerRoute.options,
    addServerRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const updateServerRoute = defineRoute(
    {
      method: 'PUT',
      path: '/mcp/servers/{name}',
      params: serverNameParamSchema,
      querystring: serverScopedQuerySchema,
      body: mcpServerConfigBodySchema,
      success: { data: z.array(mcpManagedServerSchema) },
      errors: namedServerErrorSchemas,
      description:
        'Replace the user-level entry named in the path (the body carries no `name`); read-only entries reject the write. Returns the refreshed list.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => updateMcpServer(context, req.params, req.body, req.query));
    },
  );
  app.put(
    updateServerRoute.path,
    updateServerRoute.options,
    updateServerRoute.handler as Parameters<McpRouteHost['put']>[2],
  );

  const removeServerRoute = defineRoute(
    {
      method: 'DELETE',
      path: '/mcp/servers/{name}',
      params: serverNameParamSchema,
      querystring: serverScopedQuerySchema,
      success: { data: z.array(mcpManagedServerSchema) },
      errors: namedServerErrorSchemas,
      description:
        'Remove a user-level entry; read-only entries reject the delete. Returns the refreshed list.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => removeMcpServer(context, req.params, req.query));
    },
  );
  app.delete(
    removeServerRoute.path,
    removeServerRoute.options,
    removeServerRoute.handler as Parameters<McpRouteHost['delete']>[2],
  );

  const testServerRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/servers::test',
      body: testServerBodySchema,
      success: { data: mcpServerTestResultSchema },
      errors: namedServerErrorSchemas,
      description:
        'Probe a real connection to one server: pass `name` to test a registry entry (plugin and project layers included) or an inline `server` config to probe it as-is. Never persists anything.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => testMcpServer(context, req.body));
    },
  );
  app.post(
    testServerRoute.path,
    testServerRoute.options,
    testServerRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const inspectServersRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/servers::inspect',
      body: inspectServersBodySchema,
      success: { data: z.array(mcpServerInspectionSchema) },
      errors: namedServerErrorSchemas,
      description:
        'The locator-addressed catalog (redacted configs) plus a batched real-connection probe of every OAuth candidate. `targets` narrows the catalog; omitted inspects all. `cwd` includes trusted project layers.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => inspectMcpServers(context, req.body));
    },
  );
  app.post(
    inspectServersRoute.path,
    inspectServersRoute.options,
    inspectServersRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const authStatusesRoute = defineRoute(
    {
      method: 'GET',
      path: '/mcp/auth-statuses',
      querystring: authStatusesQuerySchema,
      success: { data: z.array(mcpServerAuthStatusSchema) },
      errors: baseErrorSchemas,
      description:
        'Per-server OAuth state over the registry catalog. Omitted `verify` preserves implicit OAuth detection; `verify=false` is fully offline; `verify=true` verifies every candidate. Probes may refresh or invalidate credentials.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listMcpAuthStatuses(context, req.query));
    },
  );
  app.get(
    authStatusesRoute.path,
    authStatusesRoute.options,
    authStatusesRoute.handler as Parameters<McpRouteHost['get']>[2],
  );

  const authBeginRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/auth::begin',
      body: mcpServerLocatorSchema,
      querystring: serverScopedQuerySchema,
      success: { data: mcpServerAuthBeginResultSchema },
      errors: namedServerOAuthErrorSchemas,
      description:
        'Begin an interactive OAuth flow for a remote server. Answers `authorization-required` with the flow handle + URL, or `already-authorized` when a grant exists.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => beginMcpServerAuth(context, req.body, req.query));
    },
  );
  app.post(
    authBeginRoute.path,
    authBeginRoute.options,
    authBeginRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const authCompleteRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/auth::complete',
      body: authCompleteBodySchema,
      success: { data: z.null() },
      errors: oauthErrorSchemas,
      description:
        'Await the browser callback of a begun flow and finish the code exchange (`40001` for an unknown `flow_id`).',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () =>
        withClientDisconnectSignal(reply, (signal) => completeMcpServerAuth(context, req.body, { signal })),
      );
    },
  );
  app.post(
    authCompleteRoute.path,
    authCompleteRoute.options,
    authCompleteRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const authCancelRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/auth::cancel',
      body: authCancelBodySchema,
      success: { data: z.null() },
      errors: oauthErrorSchemas,
      description: 'Tear down a begun OAuth flow without finishing it; unknown flows are ignored.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => cancelMcpServerAuth(context, req.body));
    },
  );
  app.post(
    authCancelRoute.path,
    authCancelRoute.options,
    authCancelRoute.handler as Parameters<McpRouteHost['post']>[2],
  );

  const authResetRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/auth::reset',
      body: mcpServerLocatorSchema,
      querystring: serverScopedQuerySchema,
      success: { data: z.null() },
      errors: namedServerOAuthErrorSchemas,
      description:
        'Clear the stored credentials of one server; the invalidation event reaches live sessions.',
      tags: ['mcp'],
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => resetMcpServerAuth(context, req.body, req.query));
    },
  );
  app.post(
    authResetRoute.path,
    authResetRoute.options,
    authResetRoute.handler as Parameters<McpRouteHost['post']>[2],
  );
}
