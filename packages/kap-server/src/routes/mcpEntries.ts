import {
  deleteMcpEntry,
  listMcpEntries,
  parseMcpEntries,
  readMcpEntry,
  saveMcpEntries,
  setMcpEntryEnabled,
  testMcpEntry,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { withClientDisconnectSignal } from '../lib/clientDisconnect';
import { replyWithOperation } from '../lib/kapOperation';
import { defineRoute, type GetRouteHost, type PostRouteHost } from '../middleware/defineRoute';
import { ErrorCode } from '../protocol/error-codes';
import {
  deleteMcpEntryRequestSchema,
  listMcpEntriesQuerySchema,
  listMcpEntriesResponseSchema,
  mcpEntrySchema,
  mcpServerConflictDetailsSchema,
  parseMcpEntriesRequestSchema,
  parseMcpEntriesResponseSchema,
  readMcpEntryRequestSchema,
  readMcpEntryResponseSchema,
  saveMcpEntriesRequestSchema,
  saveMcpEntriesResponseSchema,
  setMcpEntryEnabledRequestSchema,
  testMcpEntryRequestSchema,
  testMcpEntryResponseSchema,
} from '../protocol/rest-mcp-entries';

type McpEntriesRouteHost = GetRouteHost & PostRouteHost;

const validationDetailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

const readErrors = {
  [ErrorCode.VALIDATION_FAILED]: { detailsSchema: validationDetailsSchema },
  [ErrorCode.WORKSPACE_NOT_FOUND]: {},
  [ErrorCode.PROJECT_UNTRUSTED]: {},
  [ErrorCode.MCP_SERVER_NOT_FOUND]: {},
  [ErrorCode.MCP_SERVER_READ_ONLY]: {},
};

const writeErrors = {
  ...readErrors,
  [ErrorCode.MCP_SERVER_CONFLICT]: { detailsSchema: mcpServerConflictDetailsSchema },
};

export function registerMcpEntriesRoutes(app: McpEntriesRouteHost, core: Scope): void {
  const context = { core };

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/mcp/entries',
      querystring: listMcpEntriesQuerySchema,
      success: { data: listMcpEntriesResponseSchema },
      errors: readErrors,
      description:
        'List MCP server entries as written in configuration files. `source` (custom | plugin | managed) is where an entry comes from; `scope` (global | project) is where it applies: custom + global is the user `mcp.json`, custom + project is a trusted project\'s `.mcp.json` and `.kimi-code/mcp.json` merged as sessions do, plugin and managed entries are global. Both are repeatable filters (OR within a field, AND across fields); omitting both returns everything, including every trusted local project. `project_id` narrows project-scope entries to one project and does not filter global ones. Unlike `/mcp/servers`, same-named servers from different scopes are all listed; a custom entry shadowed by a same-named managed server carries `overridden_by`. Secrets are not included; use `/mcp/entries:read` to edit one entry.',
      tags: ['mcp'],
      operationId: 'listMcpEntries',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => listMcpEntries(context, req.query));
    },
  );
  app.get(listRoute.path, listRoute.options, listRoute.handler as Parameters<McpEntriesRouteHost['get']>[2]);

  const readRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::read',
      body: readMcpEntryRequestSchema,
      success: { data: readMcpEntryResponseSchema },
      errors: readErrors,
      description:
        'Read one global or project MCP server entry exactly as written, including secrets, together with the file that defines it.',
      tags: ['mcp'],
      operationId: 'readMcpEntry',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => readMcpEntry(context, req.body));
    },
  );
  app.post(readRoute.path, readRoute.options, readRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);

  const parseRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::parse',
      body: parseMcpEntriesRequestSchema,
      success: { data: parseMcpEntriesResponseSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: { detailsSchema: validationDetailsSchema } },
      description:
        'Validate pasted MCP JSON (`{"mcpServers":{…}}`, `{"<name>":{…}}`, or a single `"<name>": {…}` fragment) without saving. Problems come back in `errors` with a stable `code` and optional `field`. A Claude Code style `type` is accepted only when it matches the transport inferred from `url` (`http`, `streamable-http`) or `command` (`stdio`); `"type": "sse"` is rejected with `unsupported-type` (set `"transport": "sse"` for a legacy SSE server).',
      tags: ['mcp'],
      operationId: 'parseMcpEntries',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => parseMcpEntries(context, req.body));
    },
  );
  app.post(parseRoute.path, parseRoute.options, parseRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);

  const testRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::test',
      body: testMcpEntryRequestSchema,
      success: { data: testMcpEntryResponseSchema },
      errors: readErrors,
      description:
        'Probe an unsaved MCP server entry. Local commands run in the project root when `project_id` is given. `needs-auth` means the server answered and wants OAuth. Closing the request cancels the probe and stops a started command. Messages are redacted.',
      tags: ['mcp'],
      operationId: 'testMcpEntry',
    },
    async (req, reply) => {
      let disconnected: AbortSignal | undefined;
      await replyWithOperation(req, reply, async () => {
        try {
          return await withClientDisconnectSignal(reply, (signal) => {
            disconnected = signal;
            return testMcpEntry(context, req.body, { signal });
          });
        } catch (error) {
          if (disconnected?.aborted === true) return undefined;
          throw error;
        }
      });
    },
  );
  app.post(testRoute.path, testRoute.options, testRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);

  const saveRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::save',
      body: saveMcpEntriesRequestSchema,
      success: { data: saveMcpEntriesResponseSchema },
      errors: writeErrors,
      description:
        'Create (one or more, all-or-nothing) or update (exactly one, no rename) MCP server entries in the target file, written exactly as given. Creating rejects names that already exist in the target scope\'s own config files (`40944` lists the conflicts) unless `overwrite` is true, which replaces those entries in place; same-named plugin, managed or other-scope servers do not block creation. This does not probe the servers.',
      tags: ['mcp'],
      operationId: 'saveMcpEntries',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => saveMcpEntries(context, req.body));
    },
  );
  app.post(saveRoute.path, saveRoute.options, saveRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);

  const setEnabledRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::set-enabled',
      body: setMcpEntryEnabledRequestSchema,
      success: { data: mcpEntrySchema },
      errors: readErrors,
      description:
        'Enable or disable a global or project MCP server by adding or removing `"enabled": false` in the file that defines it. Enabling a project server also clears a disabling override in `.kimi-code/mcp.json`. Plugin and managed servers return `40945`.',
      tags: ['mcp'],
      operationId: 'setMcpEntryEnabled',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => setMcpEntryEnabled(context, req.body));
    },
  );
  app.post(
    setEnabledRoute.path,
    setEnabledRoute.options,
    setEnabledRoute.handler as Parameters<McpEntriesRouteHost['post']>[2],
  );

  const deleteRoute = defineRoute(
    {
      method: 'POST',
      path: '/mcp/entries::delete',
      body: deleteMcpEntryRequestSchema,
      success: { data: z.object({ ok: z.literal(true) }) },
      errors: readErrors,
      description:
        'Delete a global or project MCP server entry from the file that defines it, leaving sibling entries untouched. Also clears a disabling override for the same name in the project `.kimi-code/mcp.json`. Plugin and managed servers return `40945`.',
      tags: ['mcp'],
      operationId: 'deleteMcpEntry',
    },
    async (req, reply) => {
      await replyWithOperation(req, reply, () => deleteMcpEntry(context, req.body));
    },
  );
  app.post(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);
}
