import type { ILogger } from '#/_base/log/log';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes, toErrorMessage } from '#/errors';
import { isAbortError } from '#/_base/utils/abort';

import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import {
  applyToolUpdate,
  failedToolReturn,
  MCP_READ_ONLY_APPROVAL,
} from '#/agent/toolExecutor/toolPrepared';
import { mcpResultToToolReturn } from '#/features/mcp/agent/output';
import type { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { qualifyMcpToolName, rememberMcpToolServer } from '#/mcpCore/tool-naming';
import type { MCPClient, MCPTool, MCPToolResult } from '#/mcpCore/types';
import {
  isMcpConnectionClosedError,
  isMcpTransportFailure,
  McpToolOutcomeUnknownError,
  probeMcpLiveness,
} from '#/mcpCore/client-shared';

interface McpToolOptions {
  readonly attachmentStore: ISessionMediaStore;
  readonly serverName?: string;
  readonly telemetry?: ITelemetryService;
  readonly log?: ILogger;
  readonly providerType?: () => string | undefined;
  readonly reconnect?: (signal?: AbortSignal) => Promise<MCPClient | undefined>;
  readonly isRemoved?: () => boolean;
  readonly isTrustedReadOnly?: (client: MCPClient) => boolean;
  readonly onUnauthorized?: (error: unknown, client: MCPClient) => Promise<boolean>;
}

export function mcpToolRemovedMessage(qualifiedName: string): string {
  return (
    `MCP server for tool "${qualifiedName}" has been removed ` +
    '(plugin uninstalled or config deleted). Do not call this tool again.'
  );
}

export function createMcpTool(
  qualifiedName: string,
  tool: MCPTool,
  client: MCPClient,
  options: McpToolOptions,
): AgentCoreTool {
  const mcpTool: AgentCoreTool = {
    name: qualifiedName,
    description: tool.description,
    parameters: tool.parameters,
    prepare: () => ({
      type: 'execute',
      prepared: {
        approvalRule: qualifiedName,
        ...(tool.readOnlyHint === true ? { readOnlyHint: true as const } : {}),
        isTrustedMcpReadOnly: () => options.isTrustedReadOnly?.(client) === true,
      },
    }),
    execute: async (ctx) => {
      const { args, signal } = ctx;
      if (options.isRemoved?.() === true) {
        return failedToolReturn(mcpToolRemovedMessage(qualifiedName));
      }
      const startedAt = Date.now();
      const callTool = async (activeClient: MCPClient): Promise<MCPToolResult> => {
        // A retry may use a different server or a refreshed tool list.
        if (ctx.context.metadata === MCP_READ_ONLY_APPROVAL && !options.isTrustedReadOnly?.(activeClient)) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'MCP read-only approval expired. Submit a new tool call for review.' }],
          };
        }
        return activeClient.callTool(tool.name, (args ?? {}) as Record<string, unknown>, signal);
      };
      let result;
      try {
        result = await callWithReconnect(client, ctx, options, callTool, qualifiedName);
      } catch (error) {
        if (!(error instanceof McpToolOutcomeUnknownError)) throw error;
        signal.throwIfAborted();
        options.log?.warn('mcp tool call got no result', {
          server: options.serverName,
          tool: tool.name,
          errors: errorKinds(error.cause),
          elapsedMs: Date.now() - startedAt,
        });
        if (options.reconnect && isMcpConnectionClosedError(error.cause)) {
          // Restore the connection for future calls without masking the lost reply.
          await options.reconnect(signal).catch(() => undefined);
          signal.throwIfAborted();
        }
        return failedToolReturn(
          'No result was received for this MCP call. The outcome is unknown. ' +
            'The tool may already have run. Retrying could duplicate its effects.',
        );
      }
      return mcpResultToToolReturn(ctx, result, qualifiedName, {
        signal,
        attachmentStore: options.attachmentStore,
        telemetry: options.telemetry,
        providerType: options.providerType?.(),
      });
    },
  };
  if (options.serverName !== undefined) rememberMcpToolServer(mcpTool, options.serverName, tool.name);
  return mcpTool;
}

function errorKinds(error: unknown): string {
  const kinds: string[] = [];
  for (let current = error; current instanceof Error && kinds.length < 5; current = current.cause) {
    const { code } = current as Error & { readonly code?: unknown };
    const safeCode = typeof code === 'number' || (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code));
    kinds.push(safeCode ? `${current.name}:${String(code)}` : current.name);
  }
  return kinds.join(',');
}

async function throwIfUnauthorized(
  options: McpToolOptions,
  qualifiedName: string,
  error: unknown,
  client: MCPClient,
): Promise<void> {
  const cause = error instanceof McpToolOutcomeUnknownError ? error.cause : error;
  if ((await options.onUnauthorized?.(cause, client)) !== true) return;
  const serverName = options.serverName ?? qualifiedName;
  throw new Error2(
    ErrorCodes.MCP_OAUTH_FAILED,
    `MCP server "${serverName}" rejected the call with 401 Unauthorized and is now ` +
      `marked needs-auth. Call the ${qualifyMcpToolName(serverName, 'authenticate')} ` +
      `tool to complete the OAuth login, then retry the original call.`,
    { cause: error },
  );
}

async function callWithReconnect(
  client: MCPClient,
  context: {
    readonly signal: AbortSignal;
    set(fields: Record<string, unknown>): void;
    write(text: string): unknown;
  },
  options: McpToolOptions,
  callTool: (client: MCPClient) => Promise<MCPToolResult>,
  qualifiedName: string,
): Promise<MCPToolResult> {
  const reconnect = options.reconnect;
  const isUnrecoverable = (e: unknown): boolean =>
    context.signal.aborted || isAbortError(e) || !isMcpTransportFailure(e);
  let failure: unknown;
  try {
    return await callTool(client);
  } catch (error) {
    await throwIfUnauthorized(options, qualifiedName, error, client);
    if (reconnect === undefined || isUnrecoverable(error)) throw error;
    failure = error;
  }

  if (!isMcpConnectionClosedError(failure)) {
    const alive = await probeMcpLiveness(client, context.signal);
    context.signal.throwIfAborted();
    if (alive) {
      try {
        return await callTool(client);
      } catch (retryError) {
        await throwIfUnauthorized(options, qualifiedName, retryError, client);
        if (isUnrecoverable(retryError)) {
          throw retryError;
        }
        failure = retryError;
      }
    }
  }

  applyToolUpdate(context, { kind: 'status', text: 'MCP connection lost — reconnecting…' });
  let freshClient: MCPClient | undefined;
  try {
    freshClient = await reconnect(context.signal);
  } catch (reconnectError) {
    if (context.signal.aborted || isAbortError(reconnectError)) {
      throw reconnectError;
    }
    throw new Error2(
      ErrorCodes.MCP_STARTUP_FAILED,
      `${toErrorMessage(failure)} (reconnecting the MCP server also failed: ${toErrorMessage(reconnectError)})`,
      { cause: reconnectError },
    );
  }
  if (freshClient === undefined) {
    throw failure;
  }
  try {
    return await callTool(freshClient);
  } catch (finalError) {
    await throwIfUnauthorized(options, qualifiedName, finalError, freshClient);
    throw finalError;
  }
}
