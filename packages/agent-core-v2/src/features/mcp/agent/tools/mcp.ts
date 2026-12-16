import type { ToolDescription as KosongTool } from '@moonshot-ai/core/llm/message';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes, toErrorMessage } from '#/errors';
import { isAbortError } from '#/_base/utils/abort';

import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import {
  applyToolUpdate,
  failedToolReturn,
} from '#/agent/toolExecutor/toolPrepared';
import { mcpResultToToolReturn } from '#/features/mcp/agent/output';
import type { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { qualifyMcpToolName } from '#/mcpCore/tool-naming';
import type { MCPClient, MCPToolResult } from '#/mcpCore/types';
import {
  isMcpConnectionClosedError,
  isMcpMalformedResultError,
  isMcpTransportFailure,
  probeMcpLiveness,
} from '#/mcpCore/client-shared';

interface McpToolOptions {
  readonly attachmentStore: ISessionMediaStore;
  readonly serverName?: string;
  readonly telemetry?: ITelemetryService;
  readonly providerType?: () => string | undefined;
  readonly reconnect?: (signal?: AbortSignal) => Promise<MCPClient | undefined>;
  readonly isRemoved?: () => boolean;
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
  tool: KosongTool,
  client: MCPClient,
  options: McpToolOptions,
): AgentCoreTool {
  const callTool = (activeClient: MCPClient, args: unknown, signal: AbortSignal) =>
    activeClient.callTool(tool.name, (args ?? {}) as Record<string, unknown>, signal);
  return {
    name: qualifiedName,
    description: tool.description,
    parameters: tool.parameters,
    prepare: () => ({
      type: 'execute',
      prepared: { approvalRule: qualifiedName },
    }),
    execute: async (ctx) => {
      const { args, signal } = ctx;
      if (options.isRemoved?.() === true) {
        return failedToolReturn(mcpToolRemovedMessage(qualifiedName));
      }
      let result;
      try {
        result = await callTool(client, args, signal);
      } catch (error) {
        await throwIfUnauthorized(options, qualifiedName, error, client);
        result = await retryAfterReconnect(
          error,
          client,
          args,
          ctx,
          options,
          callTool,
          qualifiedName,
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
}

async function throwIfUnauthorized(
  options: McpToolOptions,
  qualifiedName: string,
  error: unknown,
  client: MCPClient,
): Promise<void> {
  if ((await options.onUnauthorized?.(error, client)) !== true) return;
  const serverName = options.serverName ?? qualifiedName;
  throw new Error2(
    ErrorCodes.MCP_OAUTH_FAILED,
    `MCP server "${serverName}" rejected the call with 401 Unauthorized and is now ` +
      `marked needs-auth. Call the ${qualifyMcpToolName(serverName, 'authenticate')} ` +
      `tool to complete the OAuth login, then retry the original call.`,
    { cause: error },
  );
}

async function retryAfterReconnect(
  error: unknown,
  client: MCPClient,
  args: unknown,
  context: {
    readonly signal: AbortSignal;
    set(fields: Record<string, unknown>): void;
    write(text: string): unknown;
  },
  options: McpToolOptions,
  callTool: (client: MCPClient, args: unknown, signal: AbortSignal) => Promise<MCPToolResult>,
  qualifiedName: string,
): Promise<MCPToolResult> {
  const reconnect = options.reconnect;
  const isUnrecoverable = (e: unknown): boolean =>
    context.signal.aborted ||
    isAbortError(e) ||
    !isMcpTransportFailure(e) ||
    isMcpMalformedResultError(e);
  if (reconnect === undefined || isUnrecoverable(error)) {
    throw error;
  }

  let failure = error;
  if (!isMcpConnectionClosedError(failure)) {
    const alive = await probeMcpLiveness(client, context.signal);
    context.signal.throwIfAborted();
    if (alive) {
      try {
        return await callTool(client, args, context.signal);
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
    return await callTool(freshClient, args, context.signal);
  } catch (finalError) {
    await throwIfUnauthorized(options, qualifiedName, finalError, freshClient);
    throw finalError;
  }
}
