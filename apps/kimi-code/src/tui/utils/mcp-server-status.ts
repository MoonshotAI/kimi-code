import type { McpServerInfo, McpServerStatusEvent } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

export type McpServerStatusSnapshot = McpServerInfo | McpServerStatusEvent['server'];

export const MCP_STARTUP_STATUS_ROW_LIMIT = 4;

function mcpStartupStatusPriority(status: McpServerStatusSnapshot['status']): number {
  switch (status) {
    case 'failed':
      return 0;
    case 'needs-auth':
      return 1;
    case 'pending':
      return 2;
    case 'connected':
      return 3;
    case 'disabled':
      return 4;
    case 'removed':
      return 5;
  }
}

export function selectMcpStartupStatusRows(
  servers: readonly McpServerStatusSnapshot[],
): McpServerStatusSnapshot[] {
  return [...servers]
    .filter((server) => server.status !== 'disabled' && server.status !== 'removed')
    .toSorted((a, b) => mcpStartupStatusPriority(a.status) - mcpStartupStatusPriority(b.status))
    .slice(0, MCP_STARTUP_STATUS_ROW_LIMIT);
}

export function formatMcpStartupStatusSummary(
  servers: readonly McpServerStatusSnapshot[],
): string {
  let failed = 0;
  let needsAuth = 0;
  let connecting = 0;
  let connected = 0;
  let disabled = 0;
  let removed = 0;
  for (const server of servers) {
    switch (server.status) {
      case 'failed':
        failed++;
        break;
      case 'needs-auth':
        needsAuth++;
        break;
      case 'pending':
        connecting++;
        break;
      case 'connected':
        connected++;
        break;
      case 'disabled':
        disabled++;
        break;
      case 'removed':
        removed++;
        break;
    }
  }

  const parts: string[] = [];
  if (failed > 0) parts.push(t({ en: `${failed} failed`, zh: `失败 ${failed} 个` }));
  if (needsAuth > 0) {
    parts.push(t({ en: `${needsAuth} need auth`, zh: `需要授权 ${needsAuth} 个` }));
  }
  if (connecting > 0) {
    parts.push(t({ en: `${connecting} connecting`, zh: `连接中 ${connecting} 个` }));
  }
  if (connected > 0) parts.push(t({ en: `${connected} connected`, zh: `已连接 ${connected} 个` }));
  if (disabled > 0) parts.push(t({ en: `${disabled} disabled`, zh: `已停用 ${disabled} 个` }));
  if (removed > 0) parts.push(t({ en: `${removed} removed`, zh: `已移除 ${removed} 个` }));
  return parts.join(t({ en: ', ', zh: '，' }));
}

export function mcpServerStatusKey(server: McpServerStatusSnapshot): string {
  return JSON.stringify([server.status, server.transport, server.toolCount, server.error]);
}
