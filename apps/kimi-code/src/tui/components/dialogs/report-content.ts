import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor, type Element, type SpanStyle } from '@moonshot-ai/pi-tui/dom';

import { PRODUCT_NAME } from '#/constant/app';
import {
  buildSummary,
  formatErrorLine,
  formatToolCount,
  MCP_STATUS_LABEL,
  mcpStatusTone,
  sortedServers,
  type McpStatusReportOptions,
} from '#/tui/components/messages/mcp-status-panel';
import {
  statusContextValues,
  statusFieldRows,
  type StatusReportOptions,
} from '#/tui/components/messages/status-panel';
import {
  extraUsageRows,
  sessionUsageRows,
  severityColor,
  usageRowResetHint,
  type BoosterWalletInfo,
  type ManagedUsageReport,
  type UsageReportOptions,
} from '#/tui/components/messages/usage-panel';
import type { ColorToken } from '#/tui/theme';
import {
  formatTokenCount,
  ratioSeverity,
  renderProgressBar,
  safeUsageRatio,
  usagePercent,
  type QuotaUsageRow,
} from '#/utils/usage/usage-format';

const INDENT = 2;
const COLUMN_GAP = 2;
const BAR_WIDTH = 20;
const FIELD_LABEL_MIN_WIDTH = 10;

type Inline = Span | string;

interface Field {
  readonly label: string;
  readonly value: string;
  readonly tone: ColorToken;
}

export function usageReportContent(options: UsageReportOptions): Element[] {
  return present([
    sessionUsage(options),
    options.maxContextTokens > 0
      ? section('Context window', [meter(options.contextUsage, contextText(options.contextTokens, options.maxContextTokens))])
      : undefined,
    planUsage(options.managedUsage, options.managedUsageError),
    extraUsage(options.managedUsage?.extraUsage),
  ]);
}

export function statusReportContent(options: StatusReportOptions): Element[] {
  const { ratio, tokens, maxTokens } = statusContextValues(options);
  const fields = statusFieldRows(options).map(({ label, value, severity }) => ({
    label,
    value,
    tone: severity === 'error' ? ('error' as const) : ('text' as const),
  }));
  return present([
    line(
      span('>_ ', 'primary', { bold: true, userSelect: 'none' }),
      span(PRODUCT_NAME, 'primary', { bold: true }),
      ' ',
      span(`(v${options.version})`, 'textDim'),
    ),
    section(undefined, fieldRows(fields, FIELD_LABEL_MIN_WIDTH)),
    section('Context window', [
      maxTokens > 0 ? meter(ratio, contextText(tokens, maxTokens)) : line(span('No context window data available.', 'textDim')),
    ]),
    planUsage(options.managedUsage, options.managedUsageError),
    extraUsage(options.managedUsage?.extraUsage),
  ]);
}

export function mcpReportContent(options: McpStatusReportOptions): Element[] {
  const servers = sortedServers(options.servers);
  if (servers.length === 0) {
    return [section('Servers', [line(span('No MCP servers configured. Run /mcp-config to add one.', 'textDim'))])];
  }
  const nameWidth = widest('Name', servers.map((server) => server.name));
  const statusWidth = widest('Status', servers.map((server) => MCP_STATUS_LABEL[server.status]));
  const transportWidth = widest('Transport', servers.map((server) => server.transport));
  const rows: Element[] = [
    row(
      cell('Name', 'textDim', nameWidth),
      cell('Status', 'textDim', statusWidth),
      cell('Transport', 'textDim', transportWidth),
      cell('Tools', 'textDim'),
    ),
  ];
  for (const server of servers) {
    rows.push(
      row(
        cell(server.name, 'text', nameWidth),
        cell(MCP_STATUS_LABEL[server.status], mcpStatusTone(server.status), statusWidth),
        cell(server.transport, 'textDim', transportWidth),
        cell(formatToolCount(server), 'text'),
      ),
    );
    if (server.status === 'failed' && server.error !== undefined && server.error.trim().length > 0) {
      rows.push(note(span('error:', 'textDim'), ' ', span(formatErrorLine(server.error), 'error')));
    }
    if (server.status === 'needs-auth') {
      rows.push(note(span('action:', 'textDim'), ' ', span(`run /mcp-config login ${server.name}`, 'text')));
    }
  }
  return [
    section('Servers', rows),
    section(undefined, [
      line(span(buildSummary(servers), 'text')),
      line(span('Configure with', 'textDim'), ' ', span('/mcp-config', 'text')),
    ]),
  ];
}

function sessionUsage({ sessionUsage: usage, sessionUsageError: error }: UsageReportOptions): Box {
  if (error !== undefined) return section('Session usage', [line(span(error, 'textDim'))]);
  const rows = sessionUsageRows(usage);
  if (rows.length === 0) return section('Session usage', [line(span('No token usage recorded yet.', 'textDim'))]);
  return section(
    'Session usage',
    rows.map(({ label, input, output }) =>
      line(
        span(label, 'textDim'),
        '  input ',
        span(formatTokenCount(input), 'text'),
        '  output ',
        span(formatTokenCount(output), 'text'),
        '  total ',
        span(formatTokenCount(input + output), 'text'),
      ),
    ),
  );
}

function planUsage(usage: ManagedUsageReport | undefined, error: string | undefined): Box | undefined {
  if (error !== undefined) return section('Plan usage', [line(span(error, 'error'))]);
  if (usage === undefined) return undefined;
  if (usage.rows.length === 0) return section('Plan usage', [line(span('No usage data available.', 'textDim'))]);
  const limits = new Box();
  limits.style.gap = 1;
  limits.append(...usage.rows.map(planLimit));
  return section('Plan usage', [limits]);
}

function planLimit(row: QuotaUsageRow): Box {
  const ratio = safeUsageRatio(row.usedRatio);
  const limit = new Box();
  limit.append(line(span(row.name, 'text')), meter(ratio, [span(`${String(Math.round(ratio * 100))}% used`, 'text')]));
  const { breakdown } = row;
  if (breakdown !== undefined) {
    const kimi = Math.round(safeUsageRatio(breakdown.kimiRatio) * 100);
    const code = Math.round(safeUsageRatio(breakdown.codeRatio) * 100);
    limit.append(line(span(`kimi ${String(kimi)}% · code ${String(code)}%`, 'textDim')));
  }
  const reset = usageRowResetHint(row);
  if (reset !== undefined) limit.append(line(span(reset.charAt(0).toUpperCase() + reset.slice(1), 'textDim')));
  return limit;
}

function extraUsage(info: BoosterWalletInfo | null | undefined): Box | undefined {
  if (info === undefined || info === null) return undefined;
  const { limitRatio, rows } = extraUsageRows(info);
  const fields = fieldRows(
    rows.map(({ label, cell: value }) => ({ label, value, tone: 'text' as const })),
    0,
  );
  return section('Extra Usage', limitRatio === undefined ? fields : [bar(limitRatio), ...fields]);
}

function contextText(tokens: number, maxTokens: number): Inline[] {
  return [
    span(`${String(usagePercent(tokens, maxTokens))}%`, 'text'),
    span(`  (${formatTokenCount(tokens)} / ${formatTokenCount(maxTokens)})`, 'textDim'),
  ];
}

function section(title: string | undefined, rows: readonly Element[]): Box {
  const box = new Box();
  if (title !== undefined) {
    const heading = new TextBlock(title);
    Object.assign(heading.style, { color: themeColor('primary'), bold: true });
    box.append(heading);
  }
  const body = new Box();
  body.style.paddingLeft = INDENT;
  body.append(...rows);
  box.append(body);
  return box;
}

function fieldRows(fields: readonly Field[], minLabelWidth: number): Box[] {
  const labelWidth = widest('', fields.map((field) => field.label), minLabelWidth);
  return fields.map((field) => row(cell(field.label, 'textDim', labelWidth), cell(field.value, field.tone)));
}

function meter(ratio: number, text: readonly Inline[]): Box {
  const value = line(...text);
  value.style.flexGrow = 1;
  return row(bar(safeUsageRatio(ratio)), value);
}

function bar(ratio: number): TextBlock {
  const block = new TextBlock(renderProgressBar(ratio, BAR_WIDTH));
  Object.assign(block.style, {
    color: themeColor(severityColor(ratioSeverity(ratio))),
    width: BAR_WIDTH,
    flexShrink: 0,
    userSelect: 'none',
  });
  return block;
}

function row(...cells: TextBlock[]): Box {
  const box = new Box();
  Object.assign(box.style, { flexDirection: 'row', gap: COLUMN_GAP });
  box.append(...cells);
  return box;
}

function cell(text: string, tone: ColorToken, width?: number): TextBlock {
  const block = new TextBlock(text);
  block.style.color = themeColor(tone);
  if (width === undefined) block.style.flexGrow = 1;
  else Object.assign(block.style, { width, flexShrink: 0 });
  return block;
}

function note(...parts: Inline[]): Box {
  const box = new Box();
  box.style.paddingLeft = INDENT;
  box.append(line(...parts));
  return box;
}

function line(...parts: Inline[]): TextBlock {
  const block = new TextBlock();
  block.append(...parts);
  return block;
}

function span(text: string, tone: ColorToken, style: SpanStyle = {}): Span {
  const node = new Span(text);
  Object.assign(node.style, { color: themeColor(tone) }, style);
  return node;
}

function widest(header: string, texts: readonly string[], min = 0): number {
  return Math.max(min, visibleWidth(header), ...texts.map((text) => visibleWidth(text)));
}

function present(elements: readonly (Element | undefined)[]): Element[] {
  return elements.filter((element) => element !== undefined);
}
