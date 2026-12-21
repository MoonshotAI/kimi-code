import type { McpServerInfo } from '@moonshot-ai/kimi-code-sdk';

import { currentTheme, type ColorToken } from '#/tui/theme';

export interface McpStatusReportOptions {
  readonly servers: readonly McpServerInfo[];
}

const STATUS_PRIORITY: Record<McpServerInfo['status'], number> = {
  failed: 0,
  'needs-auth': 1,
  pending: 2,
  connected: 3,
  disabled: 4,
  removed: 5,
};

export const MCP_STATUS_LABEL: Record<McpServerInfo['status'], string> = {
  connected: 'connected',
  pending: 'pending',
  'needs-auth': 'needs auth',
  failed: 'failed',
  disabled: 'disabled',
  removed: 'removed',
};

const SUMMARY_ORDER: readonly McpServerInfo['status'][] = [
  'connected',
  'pending',
  'needs-auth',
  'failed',
  'disabled',
  'removed',
];

export function mcpStatusTone(status: McpServerInfo['status']): ColorToken {
  switch (status) {
    case 'connected':
      return 'success';
    case 'failed':
      return 'error';
    case 'needs-auth':
    case 'pending':
      return 'warning';
    case 'disabled':
    case 'removed':
      return 'textDim';
  }
}

function statusPainter(status: McpServerInfo['status']): (text: string) => string {
  return (text) => currentTheme.fg(mcpStatusTone(status), text);
}

export function formatToolCount(server: McpServerInfo): string {
  if (server.status === 'disabled' || server.status === 'removed') return '—';
  return `${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`;
}

export function formatToolsAvailable(count: number): string {
  return `${count} tool${count === 1 ? '' : 's'} available`;
}

export function formatErrorLine(error: string): string {
  return error.trim().replaceAll(/\s+/g, ' ');
}

export function sortedServers<T extends McpServerInfo>(servers: readonly T[]): T[] {
  return servers.toSorted(
    (a, b) =>
      STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] || a.name.localeCompare(b.name),
  );
}

export function buildSummary(servers: readonly McpServerInfo[]): string {
  const counts: Partial<Record<McpServerInfo['status'], number>> = {};
  let toolsAvailable = 0;
  for (const server of servers) {
    counts[server.status] = (counts[server.status] ?? 0) + 1;
    if (server.status === 'connected') toolsAvailable += server.toolCount;
  }
  const parts: string[] = [];
  for (const status of SUMMARY_ORDER) {
    const n = counts[status];
    if (n === undefined || n === 0) continue;
    parts.push(`${n} ${MCP_STATUS_LABEL[status]}`);
  }
  parts.push(formatToolsAvailable(toolsAvailable));
  return parts.join(' · ');
}

export function buildMcpStatusReportLines(options: McpStatusReportOptions): string[] {
  const servers = sortedServers(options.servers);
  const accent = (text: string) => currentTheme.boldFg('primary', text);
  const muted = (text: string) => currentTheme.fg('textDim', text);
  const value = (text: string) => currentTheme.fg('text', text);
  const error = (text: string) => currentTheme.fg('error', text);

  const lines: string[] = [accent('Servers')];

  if (servers.length === 0) {
    lines.push(muted('  No MCP servers configured. Run /mcp-config to add one.'));
    return lines;
  }

  const nameWidth = Math.max('Name'.length, ...servers.map((server) => server.name.length));
  const statusWidth = Math.max(
    'Status'.length,
    ...servers.map((server) => MCP_STATUS_LABEL[server.status].length),
  );
  const transportWidth = Math.max(
    'Transport'.length,
    ...servers.map((server) => server.transport.length),
  );

  lines.push(
    `  ${muted('Name'.padEnd(nameWidth))}  ${muted('Status'.padEnd(statusWidth))}  ${muted(
      'Transport'.padEnd(transportWidth),
    )}  ${muted('Tools')}`,
  );

  for (const server of servers) {
    const status = statusPainter(
      server.status,
    )(MCP_STATUS_LABEL[server.status].padEnd(statusWidth));
    lines.push(
      `  ${value(server.name.padEnd(nameWidth))}  ${status}  ${muted(
        server.transport.padEnd(transportWidth),
      )}  ${value(formatToolCount(server))}`,
    );

    if (
      server.status === 'failed' &&
      server.error !== undefined &&
      server.error.trim().length > 0
    ) {
      lines.push(`    ${muted('error:')} ${error(formatErrorLine(server.error))}`);
    }
    if (server.status === 'needs-auth') {
      lines.push(`    ${muted('action:')} ${value(`run /mcp-config login ${server.name}`)}`);
    }
  }

  lines.push('');
  lines.push(`  ${value(buildSummary(servers))}`);
  lines.push(`  ${muted('Configure with')} ${value('/mcp-config')}`);

  return lines;
}
