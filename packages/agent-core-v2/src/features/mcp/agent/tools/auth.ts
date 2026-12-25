import { z } from 'zod';

import type { ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import {
  applyToolUpdate,
  failedToolReturn,
  textToolReturn,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import { MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE } from '#/tool/toolContract';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  AlreadyAuthorizedError,
  McpOAuthCallbackTimeout,
  McpOAuthCancelledError,
  type McpOAuthService,
} from '#/mcpCore/oauth/service';
import { qualifyMcpToolName, rememberMcpToolServer } from '#/mcpCore/tool-naming';

export { MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE } from '#/tool/toolContract';

export interface McpOAuthAuthorizationUrlUpdateData {
  readonly waitId: string;
  readonly serverName: string;
  readonly authorizationUrl: string;
  readonly expiresAt?: number;
}

const DEFAULT_AUTH_TIMEOUT_MS = 15 * 60 * 1000;

const AUTH_TOOL_TOOL_NAME = 'authenticate';

const DESCRIPTION_TEMPLATE = (serverName: string): string =>
  `Authenticate with MCP server "${serverName}" via OAuth.

This server requires an OAuth login that has not yet been completed. ` +
  `Calling this tool starts the authorization flow:

  1. The tool prints an authorization URL.
  2. **You must show that URL to the user verbatim** and ask them to open it
     in a browser, sign in, and approve the client.
  3. The tool blocks (up to 15 minutes) until the browser redirects back to
     the local callback listener.
  4. On success, the client reconnects the MCP server and the real tools
     replace this synthetic tool.

Take no arguments. Treat the URL as sensitive — do not modify it or strip
query parameters.`;

export interface CreateMcpAuthToolOptions {
  readonly serverName: string;
  readonly serverUrl: string;
  readonly oauthService: McpOAuthService;
  readonly reconnect: (signal?: AbortSignal) => Promise<void>;
  readonly timeoutMs?: number;
}

export function createMcpAuthTool(options: CreateMcpAuthToolOptions): AgentCoreTool {
  const { serverName, serverUrl, oauthService, reconnect, timeoutMs } = options;
  const name = qualifyMcpToolName(serverName, AUTH_TOOL_TOOL_NAME);
  const description = DESCRIPTION_TEMPLATE(serverName);
  const parameters = toInputJsonSchema(z.object({}));
  const authTool: AgentCoreTool = {
    name,
    description,
    parameters,
    prepare: () => ({
      type: 'execute',
      prepared: {
        display: { kind: 'generic', summary: `Authenticate ${serverName}`, detail: { kind: 'mcp_oauth', serverName } },
        description: `Authenticating ${serverName}`,
        approvalRule: name,
      },
    }),
    execute: async (ctx) => {
      const { signal } = ctx;
      signal.throwIfAborted();

      applyToolUpdate(ctx, { kind: 'status', text: `Discovering OAuth metadata for ${serverName}…` });

      let flow: Awaited<ReturnType<McpOAuthService['beginAuthorization']>>;
      try {
        flow = await oauthService.beginAuthorization(serverName, serverUrl);
      } catch (error) {
        if (!(error instanceof AlreadyAuthorizedError)) {
          return errorReturn(ctx, serverName, error);
        }
        applyToolUpdate(ctx, { kind: 'status', text: `Already authorized; reconnecting ${serverName}…`, fields: { 'mcp.oauth.reconnecting': true } });
        try {
          await reconnect(signal);
        } catch (reconnectError) {
          return errorReturn(ctx, serverName, reconnectError, signal.aborted ? 'mcp.oauth.cancelled' : 'mcp.oauth.reconnect_failed');
        }
        return textToolReturn(
          `MCP server "${serverName}" already had valid OAuth credentials. ` +
          `Reconnected; real tools are available now.`,
        );
      }

      const urlText = flow.authorizationUrl.toString();
      const waitTimeoutMs = timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
      const authorization: McpOAuthAuthorizationUrlUpdateData = {
        waitId: flow.waitId,
        serverName,
        authorizationUrl: urlText,
        expiresAt: Date.now() + waitTimeoutMs,
      };
      applyToolUpdate(ctx, {
        kind: 'custom',
        fields: { [MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE]: authorization },
      });
      applyToolUpdate(ctx, {
        kind: 'status',
        text:
          `Open this URL in your browser to authorize "${serverName}":\n` +
          `\n${urlText}\n\n` +
          `Waiting for the OAuth callback (timeout 15 min). ` +
          `If you cancel, call this tool again to restart the flow.`,
      });

      try {
        await flow.complete({ signal, timeoutMs: waitTimeoutMs });
      } catch (error) {
        const expired = error instanceof McpOAuthCallbackTimeout || (error instanceof Error && error.cause instanceof McpOAuthCallbackTimeout);
        const cancelled = signal.aborted || error instanceof McpOAuthCancelledError;
        return errorReturn(ctx, serverName, error, cancelled ? 'mcp.oauth.cancelled' : expired ? 'mcp.oauth.expired' : undefined);
      }

      applyToolUpdate(ctx, { kind: 'status', text: `Authorized — reconnecting ${serverName}…`, fields: { 'mcp.oauth.reconnecting': true } });
      try {
        await reconnect(signal);
      } catch (error) {
        return errorReturn(ctx, serverName, error, signal.aborted ? 'mcp.oauth.cancelled' : 'mcp.oauth.reconnect_failed');
      }

      return textToolReturn(
        `MCP server "${serverName}" authenticated successfully. ` +
        `The real MCP tools have replaced this synthetic authenticate tool.`,
      );
    },
  };
  rememberMcpToolServer(authTool, serverName);
  return authTool;
}

function errorReturn(
  ctx: { set(fields: Partial<AgentToolResultFields>): void },
  serverName: string,
  error: unknown,
  note?: string,
): ToolReturn {
  const message = error instanceof Error ? error.message : String(error);
  if (note !== undefined) ctx.set({ note });
  return failedToolReturn(`OAuth flow for MCP server "${serverName}" did not complete: ${message}`);
}
