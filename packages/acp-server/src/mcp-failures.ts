export function mcpFailureMessage(names: readonly string[]): string {
  const servers = names.map((name) => `"${name}"`).join(', ');
  return names.length === 1
    ? `MCP server ${servers} is not connected, so its tools are not available right now. Send /mcp to see why.`
    : `MCP servers ${servers} are not connected, so their tools are not available right now. Send /mcp to see why.`;
}
