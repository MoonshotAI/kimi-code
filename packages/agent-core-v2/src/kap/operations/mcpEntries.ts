import type { z } from 'zod';

import { IProjectService } from '#/app/project/project';
import { ErrorCodes, isError2 } from '#/errors';
import {
  IMcpConfigEditor,
  type McpConfigProject,
  type McpEditTarget,
  type McpEntry,
  type McpParseError,
  type McpServerConflict,
} from '#/features/mcp/app/mcpConfig/configEditor';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import {
  deleteMcpEntryRequestSchema,
  listMcpEntriesQuerySchema,
  type listMcpEntriesResponseSchema,
  type McpEditTargetWire,
  type McpEntryWire,
  parseMcpEntriesRequestSchema,
  type parseMcpEntriesResponseSchema,
  readMcpEntryRequestSchema,
  type readMcpEntryResponseSchema,
  saveMcpEntriesRequestSchema,
  type saveMcpEntriesResponseSchema,
  setMcpEntryEnabledRequestSchema,
  testMcpEntryRequestSchema,
  type testMcpEntryResponseSchema,
} from '../protocol/rest-mcp-entries';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type McpEntriesContext = Pick<KapOperationContext, 'core'>;
type Core = McpEntriesContext['core'];

/**
 * MCP server entries as written in configuration files, optionally narrowed by
 * where they come from, where they apply and one project. Same-named servers
 * of different scopes are all listed, and secrets are left out.
 */
export function listMcpEntries(
  { core }: McpEntriesContext,
  input: z.infer<typeof listMcpEntriesQuerySchema> = {},
): Promise<z.infer<typeof listMcpEntriesResponseSchema>> {
  return asMcpEntriesOperation(async () => {
    const query = parseOperationInput(listMcpEntriesQuerySchema, input);
    const entries = await editor(core).list({
      ...(query.source === undefined ? {} : { sources: [query.source].flat() }),
      ...(query.scope === undefined ? {} : { scopes: [query.scope].flat() }),
      ...(query.project_id === undefined ? {} : { projectId: query.project_id }),
    });
    return { servers: entries.map(toEntryWire) };
  });
}

/** One global or project entry exactly as written, secrets included, with the file that defines it. */
export function readMcpEntry(
  { core }: McpEntriesContext,
  input: z.infer<typeof readMcpEntryRequestSchema>,
): Promise<z.infer<typeof readMcpEntryResponseSchema>> {
  return asMcpEntriesOperation(async () => {
    const body = parseOperationInput(readMcpEntryRequestSchema, input);
    const content = await editor(core).read(await resolveTarget(core, body.target), body.name);
    return { name: content.name, scope: content.scope, config_path: content.configPath, entry: content.entry };
  });
}

/** Checks pasted MCP JSON without saving it; problems come back in `errors`. */
export async function parseMcpEntries(
  { core }: McpEntriesContext,
  input: z.infer<typeof parseMcpEntriesRequestSchema>,
): Promise<z.infer<typeof parseMcpEntriesResponseSchema>> {
  const result = editor(core).parse(parseOperationInput(parseMcpEntriesRequestSchema, input).text);
  return {
    servers: result.servers.map((server) => ({ name: server.name, transport: server.transport, entry: server.entry })),
    errors: result.errors.map(toParseErrorWire),
  };
}

/**
 * Probes an entry that has not been saved. A local command runs in the root of
 * the project named by `project_id`; aborting `signal` cancels the probe and
 * stops a started command.
 */
export function testMcpEntry(
  { core }: McpEntriesContext,
  input: z.infer<typeof testMcpEntryRequestSchema>,
  options: { readonly signal?: AbortSignal } = {},
): Promise<z.infer<typeof testMcpEntryResponseSchema>> {
  return asMcpEntriesOperation(async () => {
    const body = parseOperationInput(testMcpEntryRequestSchema, input);
    const cwd = body.project_id === undefined ? undefined : (await resolveProject(core, body.project_id)).root;
    const result = await editor(core).test(
      { name: body.name, entry: body.entry, ...(cwd === undefined ? {} : { cwd }) },
      { signal: options.signal },
    );
    return {
      status: result.status,
      message: result.message,
      ...(result.toolCount === undefined ? {} : { tool_count: result.toolCount }),
    };
  });
}

/**
 * Creates one or more entries, all or nothing, or updates exactly one, in the
 * target file. Creating refuses names the target scope already defines unless
 * `overwrite` is set. The servers are not probed.
 */
export function saveMcpEntries(
  { core }: McpEntriesContext,
  input: z.infer<typeof saveMcpEntriesRequestSchema>,
): Promise<z.infer<typeof saveMcpEntriesResponseSchema>> {
  return asMcpEntriesOperation(async () => {
    const body = parseOperationInput(saveMcpEntriesRequestSchema, input);
    const saved = await editor(core).save(
      await resolveTarget(core, body.target),
      body.mode,
      body.servers.map((server) => ({ name: server.name, entry: server.entry })),
      { overwrite: body.overwrite === true },
    );
    return { servers: saved.map(toEntryWire) };
  });
}

/** Enables or disables a global or project server in the file that defines it. */
export function setMcpEntryEnabled(
  { core }: McpEntriesContext,
  input: z.infer<typeof setMcpEntryEnabledRequestSchema>,
): Promise<McpEntryWire> {
  return asMcpEntriesOperation(async () => {
    const body = parseOperationInput(setMcpEntryEnabledRequestSchema, input);
    return toEntryWire(await editor(core).setEnabled(await resolveTarget(core, body.target), body.name, body.enabled));
  });
}

/** Deletes a global or project entry from the file that defines it, leaving its siblings alone. */
export function deleteMcpEntry(
  { core }: McpEntriesContext,
  input: z.infer<typeof deleteMcpEntryRequestSchema>,
): Promise<{ ok: true }> {
  return asMcpEntriesOperation(async () => {
    const body = parseOperationInput(deleteMcpEntryRequestSchema, input);
    await editor(core).remove(await resolveTarget(core, body.target), body.name);
    return { ok: true as const };
  });
}

function editor(core: Core): IMcpConfigEditor {
  return core.accessor.get(IMcpConfigEditor);
}

async function resolveProject(core: Core, projectId: string): Promise<McpConfigProject> {
  const project = await core.accessor.get(IProjectService).get(projectId);
  if (project === undefined) throw new KapError(ErrorCode.WORKSPACE_NOT_FOUND, `project ${projectId} does not exist`);
  return { id: project.id, root: project.root, additionalDirs: project.additionalDirs };
}

async function resolveTarget(core: Core, target: McpEditTargetWire): Promise<McpEditTarget> {
  return target.scope === 'global'
    ? { scope: 'global' }
    : { scope: 'project', project: await resolveProject(core, target.project_id) };
}

const PROTOCOL_CODES: ReadonlyMap<string, ErrorCode> = new Map([
  [ErrorCodes.MCP_SERVER_NOT_FOUND, ErrorCode.MCP_SERVER_NOT_FOUND],
  [ErrorCodes.MCP_SERVER_READ_ONLY, ErrorCode.MCP_SERVER_READ_ONLY],
  [ErrorCodes.MCP_PROJECT_UNTRUSTED, ErrorCode.PROJECT_UNTRUSTED],
  [ErrorCodes.WORKSPACE_NOT_FOUND, ErrorCode.WORKSPACE_NOT_FOUND],
]);

async function asMcpEntriesOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isError2(error)) throw error;
    if (error.code === ErrorCodes.MCP_SERVER_CONFLICT) {
      throw new KapError(ErrorCode.MCP_SERVER_CONFLICT, error.message, {
        conflicts: conflictsOf(error.details).map((conflict) => ({
          name: conflict.name,
          source: conflict.source,
          scope: conflict.scope,
          ...(conflict.configPath === undefined ? {} : { config_path: conflict.configPath }),
          ...(conflict.projectId === undefined ? {} : { project_id: conflict.projectId }),
        })),
      });
    }
    if (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID) {
      throw new KapError(ErrorCode.VALIDATION_FAILED, error.message, validationDetails(error.details));
    }
    const code = PROTOCOL_CODES.get(error.code);
    if (code === undefined) throw error;
    throw new KapError(code, error.message);
  }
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

function conflictsOf(details: unknown): readonly McpServerConflict[] {
  if (typeof details !== 'object' || details === null) return [];
  const conflicts = (details as { conflicts?: unknown }).conflicts;
  return Array.isArray(conflicts) ? (conflicts as McpServerConflict[]) : [];
}

function validationDetails(details: unknown): { path: string; message: string }[] | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const errors = (details as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return undefined;
  return (errors as McpParseError[]).map((error) => ({
    path: [error.server, error.field].filter((part) => part !== undefined).join('.'),
    message: error.message,
  }));
}
