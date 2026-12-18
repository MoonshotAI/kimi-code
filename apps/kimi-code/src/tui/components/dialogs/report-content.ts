import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor, type Element, type SpanStyle } from '@moonshot-ai/pi-tui/dom';

import type { McpServerInfo, SessionUsage } from '@moonshot-ai/kimi-code-sdk';

import { PRODUCT_NAME } from '#/constant/app';
import { SpinnerGlyph } from '#/tui/components/dialogs/report-dialog';
import {
  formatErrorLine,
  formatToolCount,
  formatToolsAvailable,
  MCP_STATUS_LABEL,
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
} from '#/tui/components/messages/usage-panel';
import type { ColorToken } from '#/tui/theme';
import type { ManagedWorkspaceSummary } from '#/tui/types';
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
  readonly state?: 'loading' | 'failed';
}

export type Fetched<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly error: string }
  | { readonly state: 'ready'; readonly value: T };

export type McpServerRow = McpServerInfo & { readonly lastError?: string };

export interface UsageReportView {
  readonly sessionUsage?: Fetched<SessionUsage>;
  readonly contextUsage: number;
  readonly contextTokens: number;
  readonly maxContextTokens: number;
  readonly managedUsage?: Fetched<ManagedUsageReport>;
}

export type StatusReportView = Omit<
  StatusReportOptions,
  'managedUsage' | 'managedUsageError' | 'managedWorkspace' | 'managedWorkspaceError'
> & {
  readonly managedWorkspace?: Fetched<ManagedWorkspaceSummary | null>;
  readonly managedUsage?: Fetched<ManagedUsageReport>;
};

type McpRowState = McpServerInfo['status'] | 'reconnecting';

const MCP_ROW_LABEL: Record<McpRowState, string> = {
  ...MCP_STATUS_LABEL,
  pending: 'connecting',
  reconnecting: 'reconnecting',
};

const MCP_ROW_TONE: Record<McpRowState, ColorToken> = {
  connected: 'success',
  pending: 'primary',
  reconnecting: 'warning',
  'needs-auth': 'warning',
  failed: 'error',
  disabled: 'textDim',
  removed: 'textDim',
};

const MCP_ROW_ICON: Record<Exclude<McpRowState, 'pending' | 'reconnecting'>, string> = {
  connected: '●',
  'needs-auth': '!',
  failed: '✕',
  disabled: '○',
  removed: '○',
};

const MCP_SUMMARY_ORDER: readonly McpRowState[] = [
  'connected',
  'pending',
  'reconnecting',
  'needs-auth',
  'failed',
  'disabled',
  'removed',
];

export function usageReportContent(view: UsageReportView): Element[] {
  return present([
    sessionUsage(view.sessionUsage),
    view.maxContextTokens > 0
      ? section('Context window', [meter(view.contextUsage, contextText(view.contextTokens, view.maxContextTokens))])
      : undefined,
    planUsage(view.managedUsage),
    extraUsage(readyValue(view.managedUsage)?.extraUsage),
  ]);
}

export function statusReportContent(view: StatusReportView): Element[] {
  const { managedWorkspace: workspace, managedUsage, ...local } = view;
  const options: StatusReportOptions = {
    ...local,
    ...(workspace?.state === 'ready' ? { managedWorkspace: workspace.value } : {}),
    ...(workspace?.state === 'failed' ? { managedWorkspaceError: `Could not load workspace: ${workspace.error}` } : {}),
  };
  const { ratio, tokens, maxTokens } = statusContextValues(options);
  const fields: Field[] = statusFieldRows(options).map(({ label, value, severity }) =>
    severity === 'error' ? { label, value, state: 'failed' } : { label, value },
  );
  if (workspace?.state === 'loading') {
    const directory = fields.findIndex((field) => field.label === 'Directory');
    fields.splice(directory + 1, 0, { label: 'Workspace', value: 'Loading workspace…', state: 'loading' });
  }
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
    planUsage(managedUsage),
    extraUsage(readyValue(managedUsage)?.extraUsage),
  ]);
}

export function mcpReportContent(fetched: Fetched<readonly McpServerRow[]>, reconnectingAll = false): Element[] {
  if (fetched.state === 'loading') return [section('Servers', [loadingLine('Loading MCP servers…')])];
  if (fetched.state === 'failed') {
    return [
      section('Servers', [failureLine(`Could not load MCP servers: ${formatErrorLine(fetched.error)}`)]),
    ];
  }
  const servers = fetched.value;
  if (servers.length === 0) {
    return [section('Servers', [line(span('No MCP servers configured. Run /mcp-config to add one.', 'textDim'))])];
  }
  const states = servers.map((server) => mcpRowState(server, reconnectingAll));
  const nameWidth = widest('Name', servers.map((server) => server.name));
  const statusWidth = widest('Status', Object.values(MCP_ROW_LABEL).map((label) => `  ${label}`));
  const transportWidth = widest('Transport', servers.map((server) => server.transport));
  const rows: Element[] = [
    row(
      cell('Name', 'textDim', nameWidth),
      cell('Status', 'textDim', statusWidth),
      cell('Transport', 'textDim', transportWidth),
      cell('Tools', 'textDim'),
    ),
  ];
  servers.forEach((server, index) => {
    const state = states[index]!;
    const status = line(...mcpStatusIcon(state), span(MCP_ROW_LABEL[state], MCP_ROW_TONE[state]));
    Object.assign(status.style, { width: statusWidth, flexShrink: 0 });
    rows.push(
      row(
        cell(server.name, 'text', nameWidth),
        status,
        cell(server.transport, 'textDim', transportWidth),
        cell(state === 'pending' || state === 'reconnecting' ? '—' : formatToolCount(server), 'text'),
      ),
    );
    const lastError = state === 'reconnecting' ? mcpLastError(server) : undefined;
    if (lastError !== undefined && lastError.trim().length > 0) {
      rows.push(note(span('last error:', 'textMuted'), ' ', span(formatErrorLine(lastError), 'textMuted')));
    }
    if (state === 'failed' && server.error !== undefined && server.error.trim().length > 0) {
      rows.push(note(span('error:', 'textDim'), ' ', span(formatErrorLine(server.error), 'error')));
    }
    if (server.status === 'needs-auth') {
      const tone = state === 'reconnecting' ? 'textMuted' : 'text';
      rows.push(note(span('action:', 'textDim'), ' ', span(`run /mcp-config login ${server.name}`, tone)));
    }
  });
  return [
    section('Servers', rows),
    section(undefined, [
      line(span(mcpSummary(servers, states), 'text')),
      line(span('Configure with', 'textDim'), ' ', span('/mcp-config', 'text')),
    ]),
  ];
}

function mcpRowState(server: McpServerRow, reconnectingAll: boolean): McpRowState {
  if (server.status === 'disabled' || server.status === 'removed') return server.status;
  if (reconnectingAll || (server.status === 'pending' && server.lastError !== undefined)) return 'reconnecting';
  return server.status;
}

function mcpLastError(server: McpServerRow): string | undefined {
  return server.status === 'failed' ? server.error : server.lastError;
}

function mcpStatusIcon(state: McpRowState): Inline[] {
  const tone = MCP_ROW_TONE[state];
  const gap = span(' ', tone, { userSelect: 'none' });
  if (state === 'pending' || state === 'reconnecting') return [new SpinnerGlyph(tone), gap];
  return [span(MCP_ROW_ICON[state], tone, { userSelect: 'none' }), gap];
}

function mcpSummary(servers: readonly McpServerInfo[], states: readonly McpRowState[]): string {
  const counts = new Map<McpRowState, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  const tools = servers.reduce(
    (sum, server, index) => (states[index] === 'connected' ? sum + server.toolCount : sum),
    0,
  );
  const parts = MCP_SUMMARY_ORDER.filter((state) => (counts.get(state) ?? 0) > 0).map(
    (state) => `${String(counts.get(state))} ${MCP_ROW_LABEL[state]}`,
  );
  const waiting = (counts.get('pending') ?? 0) + (counts.get('reconnecting') ?? 0) > 0;
  const tally = waiting && (counts.get('connected') ?? 0) === 0 ? [] : [formatToolsAvailable(tools)];
  return [...parts, ...tally].join(' · ');
}

function sessionUsage(fetched: Fetched<SessionUsage> | undefined): Box {
  if (fetched?.state === 'loading') return section('Session usage', [loadingLine('Loading session usage…')]);
  if (fetched?.state === 'failed') return section('Session usage', [line(span(fetched.error, 'textDim'))]);
  const rows = sessionUsageRows(fetched?.value);
  if (rows.length === 0) {
    return section('Session usage', [line(span('No token usage recorded yet.', 'textDim'))]);
  }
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

function planUsage(fetched: Fetched<ManagedUsageReport> | undefined): Box | undefined {
  if (fetched === undefined) return undefined;
  if (fetched.state === 'loading') return section('Plan usage', [loadingLine('Loading plan usage…')]);
  if (fetched.state === 'failed') {
    return section('Plan usage', [failureLine(`Could not load plan usage: ${fetched.error}`)]);
  }
  const { rows } = fetched.value;
  if (rows.length === 0) {
    return section('Plan usage', [line(span('No usage data available.', 'textDim'))]);
  }
  const limits = new Box();
  limits.style.gap = 1;
  limits.append(...rows.map(planLimit));
  return section('Plan usage', [limits]);
}

function readyValue<T>(fetched: Fetched<T> | undefined): T | undefined {
  return fetched?.state === 'ready' ? fetched.value : undefined;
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
    rows.map(({ label, cell: value }) => ({ label, value })),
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
  return fields.map((field) => row(cell(field.label, 'textDim', labelWidth), fieldValue(field)));
}

function fieldValue(field: Field): TextBlock {
  if (field.state === undefined) return cell(field.value, 'text');
  const value = field.state === 'loading' ? loadingLine(field.value) : failureLine(field.value);
  value.style.flexGrow = 1;
  return value;
}

function loadingLine(text: string): TextBlock {
  return line(new SpinnerGlyph('primary'), span(' ', 'textMuted', { userSelect: 'none' }), span(text, 'textMuted'));
}

function failureLine(text: string): TextBlock {
  return line(span('✕ ', 'error', { userSelect: 'none' }), span(text, 'error'));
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
