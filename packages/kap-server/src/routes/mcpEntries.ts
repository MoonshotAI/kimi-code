import {
  ErrorCodes,
  IMcpConfigEditor,
  IProjectService,
  isError2,
  type McpConfigProject,
  type McpEditTarget,
  type McpEntry,
  type McpParseError,
  type McpServerConflict,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import {
  SERVER_SHUTTING_DOWN_MESSAGE,
  withClientDisconnectSignal,
  type RequestAbortControl,
} from '../lib/clientDisconnect';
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
  type McpEditTargetWire,
  type McpEntryWire,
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

class ProjectNotFound extends Error {}

export function registerMcpEntriesRoutes(app: McpEntriesRouteHost, core: Scope): void {
  const editor = (): IMcpConfigEditor => core.accessor.get(IMcpConfigEditor);

  async function resolveProject(projectId: string): Promise<McpConfigProject> {
    const project = await core.accessor.get(IProjectService).get(projectId);
    if (project === undefined) throw new ProjectNotFound(`project ${projectId} does not exist`);
    return { id: project.id, root: project.root, additionalDirs: project.additionalDirs };
  }

  async function resolveTarget(target: McpEditTargetWire): Promise<McpEditTarget> {
    return target.scope === 'global'
      ? { scope: 'global' }
      : { scope: 'project', project: await resolveProject(target.project_id) };
  }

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
      try {
        const entries = await editor().list({
          ...(req.query.source === undefined ? {} : { sources: [req.query.source].flat() }),
          ...(req.query.scope === undefined ? {} : { scopes: [req.query.scope].flat() }),
          ...(req.query.project_id === undefined ? {} : { projectId: req.query.project_id }),
        });
        reply.send(okEnvelope({ servers: entries.map(toEntryWire) }, req.id));
      } catch (error) {
        sendMappedError(reply, req.id, error);
      }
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
      try {
        const content = await editor().read(await resolveTarget(req.body.target), req.body.name);
        reply.send(
          okEnvelope(
            { name: content.name, scope: content.scope, config_path: content.configPath, entry: content.entry },
            req.id,
          ),
        );
      } catch (error) {
        sendMappedError(reply, req.id, error);
      }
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
      const result = editor().parse(req.body.text);
      reply.send(
        okEnvelope(
          {
            servers: result.servers.map((server) => ({
              name: server.name,
              transport: server.transport,
              entry: server.entry,
            })),
            errors: result.errors.map(toParseErrorWire),
          },
          req.id,
        ),
      );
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
      let abortControl: RequestAbortControl | undefined;
      try {
        const cwd = req.body.project_id === undefined ? undefined : (await resolveProject(req.body.project_id)).root;
        const result = await withClientDisconnectSignal(reply, async (signal, control) => {
          abortControl = control;
          if (control.serverShuttingDown()) return undefined;
          return editor().test(
            { name: req.body.name, entry: req.body.entry, ...(cwd === undefined ? {} : { cwd }) },
            { signal },
          );
        });
        if (abortControl?.clientDisconnected() === true) return;
        if (result === undefined) {
          reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, SERVER_SHUTTING_DOWN_MESSAGE, req.id));
          return;
        }
        reply.send(
          okEnvelope(
            {
              status: result.status,
              message: result.message,
              ...(result.toolCount === undefined ? {} : { tool_count: result.toolCount }),
            },
            req.id,
          ),
        );
      } catch (error) {
        if (abortControl?.clientDisconnected() === true) return;
        if (
          !(error instanceof ProjectNotFound) &&
          !isError2(error) &&
          abortControl?.serverShuttingDown() === true
        ) {
          reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, SERVER_SHUTTING_DOWN_MESSAGE, req.id));
          return;
        }
        sendMappedError(reply, req.id, error);
      }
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
      try {
        const saved = await editor().save(
          await resolveTarget(req.body.target),
          req.body.mode,
          req.body.servers.map((server) => ({ name: server.name, entry: server.entry })),
          { overwrite: req.body.overwrite === true },
        );
        reply.send(okEnvelope({ servers: saved.map(toEntryWire) }, req.id));
      } catch (error) {
        sendMappedError(reply, req.id, error);
      }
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
      try {
        const entry = await editor().setEnabled(
          await resolveTarget(req.body.target),
          req.body.name,
          req.body.enabled,
        );
        reply.send(okEnvelope(toEntryWire(entry), req.id));
      } catch (error) {
        sendMappedError(reply, req.id, error);
      }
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
      try {
        await editor().remove(await resolveTarget(req.body.target), req.body.name);
        reply.send(okEnvelope({ ok: true as const }, req.id));
      } catch (error) {
        sendMappedError(reply, req.id, error);
      }
    },
  );
  app.post(deleteRoute.path, deleteRoute.options, deleteRoute.handler as Parameters<McpEntriesRouteHost['post']>[2]);
}

function toEntryWire(entry: McpEntry): McpEntryWire {
  return {
    name: entry.name,
    source: entry.source,
    scope: entry.scope,
    ...(entry.configPath === undefined ? {} : { config_path: entry.configPath }),
    ...(entry.projectId === undefined ? {} : { project_id: entry.projectId }),
    ...(entry.projectDir === undefined ? {} : { project_dir: entry.projectDir }),
    ...(entry.plugin === undefined ? {} : { plugin: { ...entry.plugin } }),
    ...(entry.description === undefined ? {} : { description: entry.description }),
    transport: entry.transport,
    summary: entry.summary,
    enabled: entry.enabled,
    editable: entry.editable,
    managed: entry.managed,
    ...(entry.overriddenBy === undefined ? {} : { overridden_by: { source: entry.overriddenBy.source } }),
  };
}

function toParseErrorWire(error: McpParseError): z.infer<typeof parseMcpEntriesResponseSchema>['errors'][number] {
  return {
    ...(error.server === undefined ? {} : { server: error.server }),
    code: error.code,
    ...(error.field === undefined ? {} : { field: error.field }),
    message: error.message,
  };
}

const KAP_ERROR_CODES: ReadonlyMap<string, number> = new Map([
  [ErrorCodes.MCP_SERVER_NOT_FOUND, ErrorCode.MCP_SERVER_NOT_FOUND],
  [ErrorCodes.MCP_SERVER_READ_ONLY, ErrorCode.MCP_SERVER_READ_ONLY],
  [ErrorCodes.MCP_PROJECT_UNTRUSTED, ErrorCode.PROJECT_UNTRUSTED],
  [ErrorCodes.WORKSPACE_NOT_FOUND, ErrorCode.WORKSPACE_NOT_FOUND],
]);

function sendMappedError(reply: { send(payload: unknown): unknown }, requestId: string, error: unknown): void {
  if (error instanceof ProjectNotFound) {
    reply.send(errEnvelope(ErrorCode.WORKSPACE_NOT_FOUND, error.message, requestId));
    return;
  }
  if (!isError2(error)) throw error;
  if (error.code === ErrorCodes.MCP_SERVER_CONFLICT) {
    reply.send(
      errEnvelope(ErrorCode.MCP_SERVER_CONFLICT, error.message, requestId, {
        conflicts: conflictsOf(error.details).map((conflict) => ({
          name: conflict.name,
          source: conflict.source,
          scope: conflict.scope,
          ...(conflict.configPath === undefined ? {} : { config_path: conflict.configPath }),
          ...(conflict.projectId === undefined ? {} : { project_id: conflict.projectId }),
        })),
      }),
    );
    return;
  }
  if (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID) {
    reply.send(
      errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, requestId, validationDetails(error.details)),
    );
    return;
  }
  const code = KAP_ERROR_CODES.get(error.code);
  if (code === undefined) throw error;
  reply.send(errEnvelope(code, error.message, requestId));
}

function conflictsOf(details: unknown): readonly McpServerConflict[] {
  if (typeof details !== 'object' || details === null) return [];
  const conflicts = (details as { conflicts?: unknown }).conflicts;
  return Array.isArray(conflicts) ? (conflicts as McpServerConflict[]) : [];
}

function validationDetails(details: unknown): z.infer<typeof validationDetailsSchema> | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const errors = (details as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return undefined;
  return (errors as McpParseError[]).map((error) => ({
    path: [error.server, error.field].filter((part) => part !== undefined).join('.'),
    message: error.message,
  }));
}
