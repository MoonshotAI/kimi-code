import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';

export const McpErrors = {
  codes: {
    MCP_SERVER_NOT_FOUND: 'mcp.server_not_found',
    MCP_SERVER_DISABLED: 'mcp.server_disabled',
    MCP_STARTUP_FAILED: 'mcp.startup_failed',
    MCP_TOOL_NAME_COLLISION: 'mcp.tool_name_collision',
    MCP_OAUTH_FAILED: 'mcp.oauth_failed',
    MCP_SERVER_CONFLICT: 'mcp.server_conflict',
    MCP_SERVER_READ_ONLY: 'mcp.server_read_only',
    MCP_PROJECT_UNTRUSTED: 'mcp.project_untrusted',
  },
} as const satisfies ErrorDomain;

registerErrorDomain(McpErrors);
