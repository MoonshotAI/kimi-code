const MAX_REASON_LENGTH = 300;

export function mcpFailureMessage(name: string, error: string | undefined): string {
  const reason = (error ?? '').replaceAll(/\s+/g, ' ').trim();
  const shown = reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason;
  return `MCP server "${name}" failed, so its tools are not available${shown === '' ? '.' : `: ${shown.replace(/\.$/, '')}.`} Send /mcp to see the status of every server.`;
}
