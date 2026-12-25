import { visibleWidth } from '@moonshot-ai/pi-tui';
import type { McpServerInfo } from '@moonshot-ai/kimi-code-sdk';

import { t, type LocalizedText } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';
import { padEndToWidth } from '#/tui/utils/text-width';

import type { PanelPart } from './usage-panel';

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

export const MCP_STATUS_LABEL: Record<McpServerInfo['status'], LocalizedText> = {
  connected: { en: 'connected', zh: '已连接' },
  pending: { en: 'pending', zh: '连接中' },
  'needs-auth': { en: 'needs auth', zh: '需要授权' },
  failed: { en: 'failed', zh: '失败' },
  disabled: { en: 'disabled', zh: '已停用' },
  removed: { en: 'removed', zh: '已移除' },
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

export function formatToolCount(server: McpServerInfo): string {
  if (server.status === 'disabled' || server.status === 'removed') return '—';
  return t({
    en: `${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`,
    zh: `${server.toolCount} 个工具`,
  });
}

export function formatToolsAvailable(count: number): string {
  return t({ en: `${count} tool${count === 1 ? '' : 's'} available`, zh: `${count} 个工具可用` });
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
    const label = t(MCP_STATUS_LABEL[status]);
    parts.push(t({ en: `${n} ${label}`, zh: `${label} ${n} 个` }));
  }
  parts.push(formatToolsAvailable(toolsAvailable));
  return parts.join(' · ');
}

export function mcpStatusReportParts(options: McpStatusReportOptions): PanelPart[][] {
  const servers = sortedServers(options.servers);
  const accent = (text: string): PanelPart => ({ text, tone: 'primary', bold: true });
  const muted = (text: string): PanelPart => ({ text, tone: 'textDim' });
  const value = (text: string): PanelPart => ({ text, tone: 'text' });
  const error = (text: string): PanelPart => ({ text, tone: 'error' });

  const lines: PanelPart[][] = [[accent(t({ en: 'Servers', zh: 'Server 列表' }))]];

  if (servers.length === 0) {
    lines.push([
      muted(
        t({
          en: '  No MCP servers configured. Run /mcp-config to add one.',
          zh: '  还没有配置 MCP server。运行 /mcp-config 添加。',
        }),
      ),
    ]);
    return lines;
  }

  const nameTitle = t({ en: 'Name', zh: '名称' });
  const statusTitle = t({ en: 'Status', zh: '状态' });
  const transportTitle = t({ en: 'Transport', zh: '传输方式' });
  const nameWidth = widest([nameTitle, ...servers.map((server) => server.name)]);
  const statusWidth = widest([
    statusTitle,
    ...servers.map((server) => t(MCP_STATUS_LABEL[server.status])),
  ]);
  const transportWidth = widest([transportTitle, ...servers.map((server) => server.transport)]);

  lines.push([
    '  ',
    muted(padEndToWidth(nameTitle, nameWidth)),
    '  ',
    muted(padEndToWidth(statusTitle, statusWidth)),
    '  ',
    muted(padEndToWidth(transportTitle, transportWidth)),
    '  ',
    muted(t({ en: 'Tools', zh: '工具' })),
  ]);

  for (const server of servers) {
    lines.push([
      '  ',
      value(padEndToWidth(server.name, nameWidth)),
      '  ',
      {
        text: padEndToWidth(t(MCP_STATUS_LABEL[server.status]), statusWidth),
        tone: mcpStatusTone(server.status),
      },
      '  ',
      muted(padEndToWidth(server.transport, transportWidth)),
      '  ',
      value(formatToolCount(server)),
    ]);

    if (
      server.status === 'failed' &&
      server.error !== undefined &&
      server.error.trim().length > 0
    ) {
      lines.push([
        '    ',
        muted(t({ en: 'error: ', zh: '错误：' })),
        error(formatErrorLine(server.error)),
      ]);
    }
    if (server.status === 'needs-auth') {
      lines.push([
        '    ',
        muted(t({ en: 'action: ', zh: '操作：' })),
        value(
          t({
            en: `run /mcp-config login ${server.name}`,
            zh: `运行 /mcp-config login ${server.name}`,
          }),
        ),
      ]);
    }
  }

  lines.push([]);
  lines.push(['  ', value(buildSummary(servers))]);
  lines.push(['  ', muted(t({ en: 'Configure with ', zh: '配置命令：' })), value('/mcp-config')]);

  return lines;
}

function widest(texts: readonly string[]): number {
  return Math.max(...texts.map((text) => visibleWidth(text)));
}
