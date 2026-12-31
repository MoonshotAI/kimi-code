import { ErrorCodes, isError2 } from '#/errors';
import {
  IMcpManagementService,
  type GlobalMcpServerConfig,
  type McpManagedServer,
  type McpServerAuthBeginResult,
  type McpServerAuthStatus,
  type McpServerInspection,
  type McpServerLocator,
} from '#/features/mcp/app/mcpManagement/mcpManagement';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpServerConfigView } from '#/mcpCore/configView';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import {
  globalMcpServerConfigSchema,
  mcpAuthCancelBodySchema,
  mcpAuthCompleteBodySchema,
  mcpInspectServersBodySchema,
  mcpServerConfigBodySchema,
  mcpServerLocatorSchema,
  mcpTestServerBodySchema,
  type GlobalMcpServerConfigWire,
  type McpManagedServerWire,
  type McpServerAuthBeginResultWire,
  type McpServerAuthStatusWire,
  type McpServerConfigDataWire,
  type McpServerConfigWire,
  type McpServerInspectionWire,
  type McpServerLocatorWire,
} from '../protocol/rest-mcp';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type McpContext = Pick<KapOperationContext, 'core'>;
type McpServerTestResult = Awaited<ReturnType<IMcpManagementService['testServer']>>;

/** Which project layers join the user-level servers: those of the project at `cwd`. */
export interface McpServerScope {
  readonly cwd?: string;
}

interface McpServerName {
  readonly name: string;
}

/**
 * Every MCP server the management plane knows about: the user-level file and
 * plugin manifests, plus the project layers when `cwd` is given. Entries that
 * cannot be edited carry redacted configs.
 */
export function listMcpServers({ core }: McpContext, scope: McpServerScope = {}): Promise<McpManagedServerWire[]> {
  return asMcpOperation(async () => (await management(core).listServers({ cwd: scope.cwd })).map(toManagedServerWire));
}

/** One MCP server by its runtime name. */
export function getMcpServer(
  { core }: McpContext,
  { name }: McpServerName,
  scope: McpServerScope = {},
): Promise<McpManagedServerWire> {
  return asMcpOperation(async () => toManagedServerWire(await management(core).getServer(name, { cwd: scope.cwd })));
}

/** Adds a server to the user-level file and returns the refreshed list. */
export function addMcpServer(
  { core }: McpContext,
  server: GlobalMcpServerConfigWire,
  scope: McpServerScope = {},
): Promise<McpManagedServerWire[]> {
  return asMcpOperation(async () =>
    (
      await management(core).addServer(
        fromGlobalMcpServerConfigWire(parseOperationInput(globalMcpServerConfigSchema, server)),
        { cwd: scope.cwd },
      )
    ).map(toManagedServerWire),
  );
}

/** Replaces the user-level entry called `name` and returns the refreshed list. */
export function updateMcpServer(
  { core }: McpContext,
  { name }: McpServerName,
  server: McpServerConfigWire,
  scope: McpServerScope = {},
): Promise<McpManagedServerWire[]> {
  return asMcpOperation(async () =>
    (
      await management(core).updateServer(
        { ...fromMcpServerConfigWire(parseOperationInput(mcpServerConfigBodySchema, server)), name },
        { cwd: scope.cwd },
      )
    ).map(toManagedServerWire),
  );
}

/** Removes a user-level entry and returns the refreshed list. */
export function removeMcpServer(
  { core }: McpContext,
  { name }: McpServerName,
  scope: McpServerScope = {},
): Promise<McpManagedServerWire[]> {
  return asMcpOperation(async () => (await management(core).removeServer(name, { cwd: scope.cwd })).map(toManagedServerWire));
}

/**
 * Probes a real connection to one server: a known one by `name`, or the
 * `server` config as given. Nothing is saved.
 */
export function testMcpServer(
  { core }: McpContext,
  input: { readonly name?: string; readonly server?: GlobalMcpServerConfigWire; readonly cwd?: string },
): Promise<McpServerTestResult> {
  return asMcpOperation(async () => {
    const body = parseOperationInput(mcpTestServerBodySchema, input);
    return management(core).testServer({
      name: body.name,
      server: body.server === undefined ? undefined : fromGlobalMcpServerConfigWire(body.server),
      cwd: body.cwd,
    });
  });
}

/**
 * The catalog addressed by locator, with redacted configs and a real
 * connection probe of every server that may want OAuth. `targets` narrows it.
 */
export function inspectMcpServers(
  { core }: McpContext,
  input: { readonly targets?: readonly McpServerLocatorWire[]; readonly cwd?: string } = {},
): Promise<McpServerInspectionWire[]> {
  return asMcpOperation(async () => {
    const body = parseOperationInput(mcpInspectServersBodySchema, input);
    return (await management(core).inspectServers(body.targets?.map(fromMcpLocatorWire), { cwd: body.cwd })).map(toInspectionWire);
  });
}

/**
 * The OAuth state of every server. `verify` left out keeps the implicit
 * detection, `'false'` stays offline and `'true'` checks every candidate.
 */
export function listMcpAuthStatuses(
  { core }: McpContext,
  query: { readonly cwd?: string; readonly verify?: 'true' | 'false' } = {},
): Promise<McpServerAuthStatusWire[]> {
  return asMcpOperation(async () =>
    (
      await management(core).listAuthStatuses({
        cwd: query.cwd,
        verify: query.verify === undefined ? undefined : query.verify === 'true',
      })
    ).map(toAuthStatusWire),
  );
}

/** Starts an interactive OAuth flow for a remote server, unless it already has a grant. */
export function beginMcpServerAuth(
  { core }: McpContext,
  locator: McpServerLocatorWire,
  scope: McpServerScope = {},
): Promise<McpServerAuthBeginResultWire> {
  return asMcpOperation(async () =>
    toAuthBeginResultWire(
      await management(core).beginServerAuth(fromMcpLocatorWire(parseOperationInput(mcpServerLocatorSchema, locator)), {
        cwd: scope.cwd,
      }),
    ),
  );
}

/** Waits for the browser to come back on a started flow and finishes the exchange. */
export function completeMcpServerAuth(
  { core }: McpContext,
  input: { readonly flow_id: string; readonly timeout_ms?: number },
  options: { readonly signal?: AbortSignal } = {},
): Promise<null> {
  return asMcpOperation(async () => {
    const body = parseOperationInput(mcpAuthCompleteBodySchema, input);
    await management(core).completeServerAuth({ flowId: body.flow_id, timeoutMs: body.timeout_ms }, { signal: options.signal });
    return null;
  });
}

/** Drops a started OAuth flow without finishing it; an unknown flow is ignored. */
export function cancelMcpServerAuth({ core }: McpContext, input: { readonly flow_id: string }): Promise<null> {
  return asMcpOperation(async () => {
    const body = parseOperationInput(mcpAuthCancelBodySchema, input);
    await management(core).cancelServerAuth({ flowId: body.flow_id });
    return null;
  });
}

/** Clears the stored credentials of one server. */
export function resetMcpServerAuth(
  { core }: McpContext,
  locator: McpServerLocatorWire,
  scope: McpServerScope = {},
): Promise<null> {
  return asMcpOperation(async () => {
    await management(core).resetServerAuth(fromMcpLocatorWire(parseOperationInput(mcpServerLocatorSchema, locator)), {
      cwd: scope.cwd,
    });
    return null;
  });
}

function management(core: McpContext['core']): IMcpManagementService {
  return core.accessor.get(IMcpManagementService);
}

async function asMcpOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isError2(error)) {
      if (error.code === ErrorCodes.MCP_SERVER_NOT_FOUND) throw new KapError(ErrorCode.MCP_SERVER_NOT_FOUND, error.message);
      if (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID) {
        throw new KapError(ErrorCode.VALIDATION_FAILED, error.message);
      }
      if (error.code === ErrorCodes.MCP_OAUTH_FAILED) throw new KapError(ErrorCode.MCP_OAUTH_FAILED, error.message, error.details);
    }
    throw error;
  }
}

function fromMcpServerConfigWire(wire: McpServerConfigWire): McpServerConfig {
  const common = {
    enabled: wire.enabled,
    deferred: wire.deferred,
    startupTimeoutMs: wire.startup_timeout_ms,
    toolTimeoutMs: wire.tool_timeout_ms,
    enabledTools: wire.enabled_tools,
    disabledTools: wire.disabled_tools,
  };
  if (wire.transport === 'stdio') {
    return {
      transport: 'stdio',
      command: wire.command,
      args: wire.args,
      env: wire.env,
      cwd: wire.cwd,
      executor: wire.executor,
      environment_id: wire.environment_id,
      ...common,
    };
  }
  return {
    transport: wire.transport,
    url: wire.url,
    headers: wire.headers,
    auth: wire.auth,
    bearerTokenEnvVar: wire.bearer_token_env_var,
    ...common,
  };
}

function fromGlobalMcpServerConfigWire(wire: GlobalMcpServerConfigWire): GlobalMcpServerConfig {
  return { ...fromMcpServerConfigWire(wire), name: wire.name };
}

function toMcpServerConfigDataWire(config: McpServerConfig | McpServerConfigView): McpServerConfigDataWire {
  const common = {
    enabled: config.enabled,
    deferred: config.deferred,
    startup_timeout_ms: config.startupTimeoutMs,
    tool_timeout_ms: config.toolTimeoutMs,
    enabled_tools: config.enabledTools,
    disabled_tools: config.disabledTools,
  };
  if (config.transport === 'stdio') {
    const envKeys = 'envKeys' in config && config.envKeys !== undefined ? [...config.envKeys] : undefined;
    return {
      transport: 'stdio',
      command: config.command,
      args: config.args,
      env: 'env' in config ? config.env : undefined,
      env_keys: envKeys,
      cwd: config.cwd,
      executor: config.executor,
      environment_id: config.environment_id,
      ...common,
    };
  }
  const headerKeys = 'headerKeys' in config && config.headerKeys !== undefined ? [...config.headerKeys] : undefined;
  return {
    transport: config.transport,
    url: config.url,
    headers: 'headers' in config ? config.headers : undefined,
    header_keys: headerKeys,
    auth: config.auth,
    bearer_token_env_var: config.bearerTokenEnvVar,
    ...common,
  };
}

function fromMcpLocatorWire(locator: McpServerLocatorWire): McpServerLocator {
  if (locator.source === 'global') return { source: 'global', name: locator.name };
  return { source: 'plugin', pluginId: locator.plugin_id, serverName: locator.server_name };
}

function toMcpLocatorWire(locator: McpServerLocator): McpServerLocatorWire {
  if (locator.source === 'global') return { source: 'global', name: locator.name };
  return { source: 'plugin', plugin_id: locator.pluginId, server_name: locator.serverName };
}

function toManagedServerWire(server: McpManagedServer): McpManagedServerWire {
  return {
    name: server.name,
    config: toMcpServerConfigDataWire(server.config),
    source: server.source,
    origin: server.origin,
    mutable: server.mutable,
    plugin: server.plugin,
  };
}

function toAuthStatusWire(item: McpServerAuthStatus): McpServerAuthStatusWire {
  return { name: item.name, auth_status: item.authStatus };
}

function toInspectionWire(item: McpServerInspection): McpServerInspectionWire {
  return {
    server_id: item.serverId,
    locator: toMcpLocatorWire(item.locator),
    runtime_name: item.runtimeName,
    canonical_url: item.canonicalUrl,
    origin: item.origin,
    config: toMcpServerConfigDataWire(item.config),
    enabled: item.enabled,
    editable: item.editable,
    auth_status: item.authStatus,
    checked_at: item.checkedAt,
    error: item.error,
  };
}

function toAuthBeginResultWire(result: McpServerAuthBeginResult): McpServerAuthBeginResultWire {
  if (result.status === 'already-authorized') return { status: 'already-authorized' };
  return {
    status: 'authorization-required',
    flow_id: result.flowId,
    authorization_url: result.authorizationUrl,
  };
}
