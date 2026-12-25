const MCP_NAME_PREFIX = 'mcp__';
const MCP_NAME_SEPARATOR = '__';

const MAX_QUALIFIED_LENGTH = 64;

export function sanitizeMcpNamePart(part: string): string {
  return part.replaceAll(/[^a-zA-Z0-9_-]/g, '_').replaceAll(/_+/g, '_');
}

export function qualifyMcpToolName(serverName: string, toolName: string): string {
  const full = `${MCP_NAME_PREFIX}${sanitizeMcpNamePart(serverName)}${MCP_NAME_SEPARATOR}${sanitizeMcpNamePart(toolName)}`;
  if (full.length <= MAX_QUALIFIED_LENGTH) return full;

  const hash = stableHash8(full);
  const head = full.slice(0, MAX_QUALIFIED_LENGTH - hash.length - 1);
  return `${head}_${hash}`;
}

/** The names as the server gave them; a qualified name does not always lead back to them. */
export interface McpToolOrigin {
  readonly server: string;
  /** Absent for a tool that the app adds for the server, such as the one for signing in. */
  readonly tool?: string;
}

const mcpToolOrigins = new WeakMap<object, McpToolOrigin>();

export function rememberMcpToolServer(tool: object, serverName: string, toolName?: string): void {
  mcpToolOrigins.set(tool, { server: serverName, ...(toolName === undefined ? {} : { tool: toolName }) });
}

export function mcpToolOriginOf(tool: unknown): McpToolOrigin | undefined {
  return typeof tool === 'object' && tool !== null ? mcpToolOrigins.get(tool) : undefined;
}

export function mcpToolServerOf(tool: unknown): string | undefined {
  return mcpToolOriginOf(tool)?.server;
}

function stableHash8(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.codePointAt(i)!;
    hash = Math.trunc(Math.imul(hash, 0x01000193));
  }
  return hash.toString(16).padStart(8, '0');
}
