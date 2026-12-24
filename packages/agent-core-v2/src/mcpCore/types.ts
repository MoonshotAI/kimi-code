import { ErrorCodes, Error2 } from '#/errors';

export interface MCPEmbeddedResourceContents {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  [key: string]: unknown;
}

export interface MCPContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  resource?: MCPEmbeddedResourceContents;
  [key: string]: unknown;
}

export interface MCPToolResult {
  content: MCPContentBlock[];
  isError: boolean;
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
}

export interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface KimiMcpCallContext {
  readonly caller: 'ui' | 'agent';
  readonly pluginId: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly cwd?: string;
  readonly workspaceRoot?: string;
}

export function withKimiMcpMeta(
  existingMeta: Record<string, unknown> | undefined,
  kimi: KimiMcpCallContext,
): Record<string, unknown> {
  const kimiRecord: Record<string, unknown> = {
    caller: kimi.caller,
    pluginId: kimi.pluginId,
    ...(kimi.sessionId !== undefined ? { sessionId: kimi.sessionId } : {}),
    ...(kimi.agentId !== undefined ? { agentId: kimi.agentId } : {}),
    ...(kimi.cwd !== undefined ? { cwd: kimi.cwd } : {}),
    ...(kimi.workspaceRoot !== undefined ? { workspaceRoot: kimi.workspaceRoot } : {}),
  };
  return {
    ...existingMeta,
    kimi: kimiRecord,
  };
}

export interface MCPClient {
  listTools(): Promise<MCPToolDefinition[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    meta?: Record<string, unknown>,
  ): Promise<MCPToolResult>;
  ping(signal?: AbortSignal): Promise<void>;
}

export function assertMcpInputSchema(
  toolName: string,
  inputSchema: unknown,
): Record<string, unknown> {
  if (typeof inputSchema === 'object' && inputSchema !== null && !Array.isArray(inputSchema)) {
    return inputSchema as Record<string, unknown>;
  }
  throw new Error2(
    ErrorCodes.MCP_STARTUP_FAILED,
    `Invalid inputSchema for MCP tool "${toolName}": schema must be a JSON object`,
  );
}
