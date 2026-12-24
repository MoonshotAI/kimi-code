import { getCoreVersion } from '#/_base/version';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { $ZodError } from 'zod/v4/core';

import type { MCPClient, MCPToolDefinition, MCPToolResult } from './types';

export const KIMI_MCP_CLIENT_NAME = 'kimi-code';
export const KIMI_MCP_CLIENT_VERSION = getCoreVersion();

export interface UnexpectedCloseReason {
  readonly error?: Error;
  readonly stderr?: string;
}

export type SessionEvidence =
  | { readonly kind: 'hard'; readonly reason: UnexpectedCloseReason }
  | { readonly kind: 'weak'; readonly reason: UnexpectedCloseReason };

export type SessionEvidenceListener = (evidence: SessionEvidence) => void;

export abstract class McpToolListChangeSource implements MCPClient {
  protected abstract readonly client: Client;
  protected abstract readonly startupTimeoutMs?: number;
  protected abstract readonly toolCallTimeoutMs?: number;
  protected started = false;
  protected closed = false;
  protected ready = false;
  protected hooksInstalled = false;
  protected lastTransportError: Error | undefined;
  private sessionEvidenceListener: SessionEvidenceListener | undefined;
  private pendingSessionEvidence: SessionEvidence | undefined;

  onToolsChanged(listener: () => void): void {
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      if (this.closed || !this.ready) return;
      listener();
    });
  }

  onSessionEvidence(listener: SessionEvidenceListener): void {
    this.sessionEvidenceListener = listener;
    const pending = this.pendingSessionEvidence;
    if (pending !== undefined) {
      this.pendingSessionEvidence = undefined;
      listener(pending);
    }
  }

  protected deliverSessionEvidence(evidence: SessionEvidence): void {
    const listener = this.sessionEvidenceListener;
    if (listener !== undefined) {
      listener(evidence);
    } else {
      this.pendingSessionEvidence = evidence;
    }
  }

  protected installClientHooks(
    onUnexpectedClose: () => void,
    onReadyTransportError?: (error: Error) => void,
  ): void {
    if (this.hooksInstalled) return;
    this.hooksInstalled = true;
    this.client.onclose = () => {
      if (this.closed || !this.ready) return;
      onUnexpectedClose();
    };
    this.client.onerror = (error) => {
      this.lastTransportError = error;
      if (this.closed || !this.ready) return;
      onReadyTransportError?.(error);
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.closeStartedClient();
  }

  protected async closeStartedClient(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.client.close();
  }

  listTools(): Promise<MCPToolDefinition[]> {
    return listMcpTools(this.client, this.startupTimeoutMs);
  }

  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    meta?: Record<string, unknown>,
  ): Promise<MCPToolResult> {
    return callMcpSdkTool(this.client, name, args, this.toolCallTimeoutMs, signal, meta);
  }

  async ping(signal?: AbortSignal): Promise<void> {
    await this.client.ping(buildRequestOptions(MCP_LIVENESS_PROBE_TIMEOUT_MS, signal));
  }
}

export type McpFailureKind = 'config' | 'protocol' | 'auth-static' | 'auth-oauth' | 'transport';

export class McpClassifiedStartupError extends Error {
  readonly failureKind: McpFailureKind;

  constructor(failureKind: McpFailureKind, message: string, options?: { readonly cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'McpClassifiedStartupError';
    this.failureKind = failureKind;
  }
}

export function classifyMcpDiscoveryError(error: unknown): unknown {
  const deterministic =
    (error instanceof McpError &&
      (error as Error & { readonly code?: unknown }).code === ErrorCode.MethodNotFound) ||
    isMcpMalformedResultError(error);
  if (!deterministic) return error;
  return new McpClassifiedStartupError(
    'protocol',
    error instanceof Error ? error.message : String(error),
    { cause: error },
  );
}

export function isMcpConnectionClosedError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Error & { readonly code?: unknown }).code === ErrorCode.ConnectionClosed
  );
}

export function isMcpTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof McpToolOutcomeUnknownError) return false;
  if (isMcpConnectionClosedError(error)) return true;
  return !(error instanceof McpError) && !isMcpMalformedResultError(error);
}

export const MCP_LIVENESS_PROBE_TIMEOUT_MS = 5_000;

export function isMcpMalformedResultError(error: unknown): boolean {
  return error instanceof $ZodError;
}

export async function probeMcpLiveness(client: MCPClient, signal: AbortSignal): Promise<boolean> {
  try {
    await client.ping(signal);
    return true;
  } catch (error) {
    if (isMcpConnectionClosedError(error)) return false;
    if (isMcpMalformedResultError(error)) return true;
    if (error instanceof McpError) {
      return (error as Error & { readonly code?: unknown }).code !== ErrorCode.RequestTimeout;
    }
    return false;
  }
}

export interface McpRequestOptions {
  readonly timeout?: number;
  readonly signal?: AbortSignal;
}

export function buildRequestOptions(
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
): McpRequestOptions | undefined {
  if (timeoutMs === undefined && signal === undefined) return undefined;
  return { timeout: timeoutMs, signal };
}

interface SdkListedTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
}

function toMcpToolDefinition(tool: SdkListedTool): MCPToolDefinition {
  return {
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: tool.inputSchema,
  };
}

export async function listMcpTools(
  client: Pick<Client, 'listTools'>,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
): Promise<MCPToolDefinition[]> {
  const startedAt = Date.now();
  const tools: MCPToolDefinition[] = [];
  const followed = new Set<string>();
  let cursor: string | undefined;
  let remainingMs = timeoutMs;
  for (;;) {
    const page = await client.listTools(
      cursor === undefined ? undefined : { cursor },
      buildRequestOptions(remainingMs, signal),
    );
    const listedEarlier = new Set(tools.map((tool) => tool.name));
    tools.push(
      ...page.tools.filter((tool) => !listedEarlier.has(tool.name)).map(toMcpToolDefinition),
    );
    cursor = page.nextCursor;
    if (cursor === undefined || cursor === '' || followed.has(cursor)) return tools;
    followed.add(cursor);
    if (timeoutMs !== undefined) remainingMs = Math.max(0, startedAt + timeoutMs - Date.now());
  }
}

export class McpToolOutcomeUnknownError extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'McpToolOutcomeUnknownError';
  }
}

export class McpReplacedConnectionTimeoutError extends McpError {
  constructor() {
    super(ErrorCode.ConnectionClosed, 'MCP connection was replaced before the server answered');
    this.name = 'McpReplacedConnectionTimeoutError';
  }
}

export async function callMcpSdkTool(
  client: Pick<Client, 'callTool'>,
  name: string,
  args: Record<string, unknown>,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
  meta?: Record<string, unknown>,
): Promise<MCPToolResult> {
  const requestOptions = buildRequestOptions(timeoutMs, signal);
  const result = await client.callTool(
    meta === undefined ? { name, arguments: args } : { name, arguments: args, _meta: meta },
    undefined,
    requestOptions,
  );
  return toMcpToolResult(result);
}

export function toMcpToolResult(result: unknown): MCPToolResult {
  if (typeof result === 'object' && result !== null && 'content' in result) {
    const typed = result as {
      content: unknown;
      isError?: unknown;
      structuredContent?: unknown;
      _meta?: unknown;
    };
    if (Array.isArray(typed.content)) {
      return {
        content: typed.content as MCPToolResult['content'],
        isError: typed.isError === true,
        structuredContent: typed.structuredContent,
        _meta:
          typeof typed._meta === 'object' && typed._meta !== null
            ? (typed._meta as Record<string, unknown>)
            : undefined,
      };
    }
  }
  if (typeof result === 'object' && result !== null && 'toolResult' in result) {
    const legacy = (result as { toolResult: unknown }).toolResult;
    return {
      content: [
        {
          type: 'text',
          text: typeof legacy === 'string' ? legacy : JSON.stringify(legacy),
        },
      ],
      isError: false,
    };
  }
  return { content: [], isError: false };
}
