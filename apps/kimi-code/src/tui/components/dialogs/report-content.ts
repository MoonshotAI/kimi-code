import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';

import type { McpServerInfo, SessionUsage } from '@moonshot-ai/kimi-code-sdk';

import { PRODUCT_NAME } from '#/constant/app';
import { CopyText, SpinnerGlyph } from '#/tui/components/dialogs/report-dialog';
import {
  formatErrorLine,
  formatToolCount,
  formatToolsAvailable,
  MCP_STATUS_LABEL,
} from '#/tui/components/messages/mcp-status-panel';
import { statusFieldRows, type StatusReportOptions } from '#/tui/components/messages/status-panel';
import {
  extraUsageRows,
  sessionUsageRows,
  severityColor,
  usageRowResetHint,
  type BoosterWalletInfo,
  type ManagedUsageReport,
} from '#/tui/components/messages/usage-panel';
import { t, type LocalizedText } from '#/tui/i18n';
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
};

type McpRowState = McpServerInfo['status'] | 'reconnecting';

const MCP_ROW_LABEL: Record<McpRowState, LocalizedText> = {
  ...MCP_STATUS_LABEL,
  pending: { en: 'connecting', zh: '连接中' },
  reconnecting: { en: 'reconnecting', zh: '重新连接中' },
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
      ? section(t({ en: 'Context window', zh: '上下文窗口' }), [
          meter(view.contextUsage, contextText(view.contextTokens, view.maxContextTokens)),
        ])
      : undefined,
    planUsage(view.managedUsage),
    extraUsage(readyValue(view.managedUsage)?.extraUsage),
  ]);
}

export function statusReportContent(view: StatusReportView): Element[] {
  const { managedWorkspace: workspace, ...local } = view;
  const options: StatusReportOptions = {
    ...local,
    ...(workspace?.state === 'ready' ? { managedWorkspace: workspace.value } : {}),
    ...(workspace?.state === 'failed'
      ? {
          managedWorkspaceError: t({
            en: `Could not load workspace: ${workspace.error}`,
            zh: `加载工作空间失败：${workspace.error}`,
          }),
        }
      : {}),
  };
  const rows = statusFieldRows(options);
  const fields: Field[] = rows.map(({ label, value, severity }) =>
    severity === 'error' ? { label, value, state: 'failed' } : { label, value },
  );
  if (workspace?.state === 'loading') {
    const directory = rows.findIndex((row) => row.key === 'directory');
    fields.splice(directory + 1, 0, {
      label: t({ en: 'Workspace', zh: '工作空间' }),
      value: t({ en: 'Loading workspace…', zh: '正在加载工作空间…' }),
      state: 'loading',
    });
  }
  const logo = decoration('>_ ', 'primary');
  logo.style.bold = true;
  const product = toned(PRODUCT_NAME, 'primary');
  product.style.bold = true;
  const header = new Box();
  header.style.flexDirection = 'row';
  header.style.gap = 1;
  header.append(
    line(logo, product),
    new CopyText({ text: `(v${options.version})`, tone: 'textDim', copy: `v${options.version}` }),
  );
  return present([header, section(undefined, fieldRows(fields, FIELD_LABEL_MIN_WIDTH))]);
}

export function mcpReportContent(fetched: Fetched<readonly McpServerRow[]>, reconnectingAll = false): Element[] {
  const title = t({ en: 'Servers', zh: 'MCP 服务器' });
  if (fetched.state === 'loading') {
    return [
      section(title, [loadingLine(t({ en: 'Loading MCP servers…', zh: '正在加载 MCP 服务器…' }))]),
    ];
  }
  if (fetched.state === 'failed') {
    return [
      section(title, [
        failureLine(
          t({
            en: `Could not load MCP servers: ${formatErrorLine(fetched.error)}`,
            zh: `加载 MCP 服务器失败：${formatErrorLine(fetched.error)}`,
          }),
        ),
      ]),
    ];
  }
  const servers = fetched.value;
  if (servers.length === 0) {
    return [
      section(title, [
        line(
          toned(
            t({
              en: 'No MCP servers configured. Run /mcp-config to add one.',
              zh: '还没有配置 MCP 服务器。运行 /mcp-config 添加。',
            }),
            'textDim',
          ),
        ),
      ]),
    ];
  }
  const states = servers.map((server) => mcpRowState(server, reconnectingAll));
  const nameHeading = t({ en: 'Name', zh: '名称' });
  const statusHeading = t({ en: 'Status', zh: '状态' });
  const transportHeading = t({ en: 'Transport', zh: '传输方式' });
  const nameWidth = widest(
    nameHeading,
    servers.map((server) => server.name),
  );
  const statusWidth = widest(
    statusHeading,
    Object.values(MCP_ROW_LABEL).map((label) => `  ${t(label)}`),
  );
  const transportWidth = widest(
    transportHeading,
    servers.map((server) => server.transport),
  );
  const rows: Element[] = [
    row(
      cell(nameHeading, 'textDim', nameWidth),
      cell(statusHeading, 'textDim', statusWidth),
      cell(transportHeading, 'textDim', transportWidth),
      cell(t({ en: 'Tools', zh: '工具' }), 'textDim'),
    ),
  ];
  servers.forEach((server, index) => {
    const state = states[index]!;
    const status = line(
      ...mcpStatusIcon(state),
      toned(t(MCP_ROW_LABEL[state]), MCP_ROW_TONE[state]),
    );
    status.style.width = statusWidth;
    status.style.flexShrink = 0;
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
      rows.push(
        note(
          toned(t({ en: 'last error: ', zh: '上次错误：' }), 'textMuted'),
          toned(formatErrorLine(lastError), 'textMuted'),
        ),
      );
    }
    if (state === 'failed' && server.error !== undefined && server.error.trim().length > 0) {
      rows.push(
        note(
          toned(t({ en: 'error: ', zh: '错误：' }), 'textDim'),
          toned(formatErrorLine(server.error), 'error'),
        ),
      );
    }
    if (server.status === 'needs-auth') {
      const tone = state === 'reconnecting' ? 'textMuted' : 'text';
      rows.push(
        note(
          toned(t({ en: 'action: ', zh: '操作：' }), 'textDim'),
          toned(
            t({
              en: `run /mcp-config login ${server.name}`,
              zh: `运行 /mcp-config login ${server.name}`,
            }),
            tone,
          ),
        ),
      );
    }
  });
  return [
    section(title, rows),
    section(undefined, [
      line(toned(mcpSummary(servers, states), 'text')),
      line(
        toned(t({ en: 'Configure with', zh: '运行' }), 'textDim'),
        ' ',
        toned('/mcp-config', 'text'),
        toned(t({ en: '', zh: ' 修改配置' }), 'textDim'),
      ),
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
  const gap = decoration(' ', tone);
  if (state === 'pending' || state === 'reconnecting') return [new SpinnerGlyph({ tone }), gap];
  return [decoration(MCP_ROW_ICON[state], tone), gap];
}

function mcpSummary(servers: readonly McpServerInfo[], states: readonly McpRowState[]): string {
  const counts = new Map<McpRowState, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  const tools = servers.reduce(
    (sum, server, index) => (states[index] === 'connected' ? sum + server.toolCount : sum),
    0,
  );
  const parts = MCP_SUMMARY_ORDER.filter((state) => (counts.get(state) ?? 0) > 0).map(
    (state) => `${String(counts.get(state))}${t({ en: ' ', zh: ' 个' })}${t(MCP_ROW_LABEL[state])}`,
  );
  const waiting = (counts.get('pending') ?? 0) + (counts.get('reconnecting') ?? 0) > 0;
  const tally = waiting && (counts.get('connected') ?? 0) === 0 ? [] : [formatToolsAvailable(tools)];
  return [...parts, ...tally].join(' · ');
}

function sessionUsage(fetched: Fetched<SessionUsage> | undefined): Box {
  const title = t({ en: 'Session usage', zh: '会话用量' });
  if (fetched?.state === 'loading') {
    return section(title, [
      loadingLine(t({ en: 'Loading session usage…', zh: '正在加载会话用量…' })),
    ]);
  }
  if (fetched?.state === 'failed') return section(title, [line(toned(fetched.error, 'textDim'))]);
  const rows = sessionUsageRows(fetched?.value);
  if (rows.length === 0) {
    return section(title, [
      line(
        toned(t({ en: 'No token usage recorded yet.', zh: '还没有 token 用量记录。' }), 'textDim'),
      ),
    ]);
  }
  return section(
    title,
    rows.flatMap(({ label, input, output }) => [
      line(toned(label, 'textDim')),
      line(
        t({ en: 'input ', zh: '输入 ' }),
        toned(formatTokenCount(input), 'text'),
        t({ en: '  output ', zh: '  输出 ' }),
        toned(formatTokenCount(output), 'text'),
        t({ en: '  total ', zh: '  合计 ' }),
        toned(formatTokenCount(input + output), 'text'),
      ),
    ]),
  );
}

function planUsage(fetched: Fetched<ManagedUsageReport> | undefined): Box | undefined {
  if (fetched === undefined) return undefined;
  const title = t({ en: 'Plan usage', zh: '套餐用量' });
  if (fetched.state === 'loading') {
    return section(title, [loadingLine(t({ en: 'Loading plan usage…', zh: '正在加载套餐用量…' }))]);
  }
  if (fetched.state === 'failed') {
    return section(title, [
      failureLine(
        t({
          en: `Could not load plan usage: ${fetched.error}`,
          zh: `加载套餐用量失败：${fetched.error}`,
        }),
      ),
    ]);
  }
  const { rows } = fetched.value;
  if (rows.length === 0) {
    return section(title, [
      line(toned(t({ en: 'No usage data available.', zh: '没有用量数据。' }), 'textDim')),
    ]);
  }
  const limits = new Box();
  limits.style.gap = 1;
  limits.append(...rows.map(planLimit));
  return section(title, [limits]);
}

function readyValue<T>(fetched: Fetched<T> | undefined): T | undefined {
  return fetched?.state === 'ready' ? fetched.value : undefined;
}

function planLimit(row: QuotaUsageRow): Box {
  const ratio = safeUsageRatio(row.usedRatio);
  const limit = new Box();
  limit.append(
    line(toned(row.name, 'text')),
    meter(ratio, [
      toned(
        t({
          en: `${String(Math.round(ratio * 100))}% used`,
          zh: `已用 ${String(Math.round(ratio * 100))}%`,
        }),
        'text',
      ),
    ]),
  );
  const { breakdown } = row;
  if (breakdown !== undefined) {
    const kimi = Math.round(safeUsageRatio(breakdown.kimiRatio) * 100);
    const code = Math.round(safeUsageRatio(breakdown.codeRatio) * 100);
    limit.append(line(toned(`kimi ${String(kimi)}% · code ${String(code)}%`, 'textDim')));
  }
  const reset = usageRowResetHint(row);
  if (reset !== undefined) limit.append(line(toned(reset.charAt(0).toUpperCase() + reset.slice(1), 'textDim')));
  return limit;
}

function extraUsage(info: BoosterWalletInfo | null | undefined): Box | undefined {
  if (info === undefined || info === null) return undefined;
  const { limitRatio, rows } = extraUsageRows(info);
  const fields = fieldRows(
    rows.map(({ label, cell: value }) => ({ label, value })),
    0,
  );
  return section(
    t({ en: 'Extra Usage', zh: '加油包' }),
    limitRatio === undefined ? fields : [bar(limitRatio), ...fields],
  );
}

function contextText(tokens: number, maxTokens: number): Inline[] {
  return [
    toned(`${String(usagePercent(tokens, maxTokens))}%`, 'text'),
    toned(`  (${formatTokenCount(tokens)} / ${formatTokenCount(maxTokens)})`, 'textDim'),
  ];
}

function section(title: string | undefined, rows: readonly Element[]): Box {
  const box = new Box();
  if (title !== undefined) {
    const heading = new TextBlock(title);
    heading.style.color = themeColor('primary');
    heading.style.bold = true;
    box.append(heading);
  }
  box.append(...rows);
  return box;
}

function fieldRows(fields: readonly Field[], minLabelWidth: number): Box[] {
  const labelWidth = widest('', fields.map((field) => field.label), minLabelWidth);
  return fields.map((field) => row(cell(field.label, 'textDim', labelWidth), fieldValue(field)));
}

function fieldValue(field: Field): TextBlock {
  if (field.state === undefined) return new CopyText({ text: field.value, tone: 'text' });
  const value = field.state === 'loading' ? loadingLine(field.value) : failureLine(field.value);
  value.style.flexGrow = 1;
  return value;
}

function loadingLine(text: string): TextBlock {
  return line(new SpinnerGlyph({ tone: 'primary' }), decoration(' ', 'textMuted'), toned(text, 'textMuted'));
}

function failureLine(text: string): TextBlock {
  return line(decoration('✕ ', 'error'), toned(text, 'error'));
}

function meter(ratio: number, text: readonly Inline[]): Box {
  const value = line(...text);
  value.style.flexGrow = 1;
  return row(bar(safeUsageRatio(ratio)), value);
}

function bar(ratio: number): TextBlock {
  const block = new TextBlock(renderProgressBar(ratio, BAR_WIDTH));
  block.style.color = themeColor(severityColor(ratioSeverity(ratio)));
  block.style.width = BAR_WIDTH;
  block.style.flexShrink = 0;
  block.style.userSelect = 'none';
  return block;
}

function row(...cells: TextBlock[]): Box {
  const box = new Box();
  box.style.flexDirection = 'row';
  box.style.gap = COLUMN_GAP;
  box.append(...cells);
  return box;
}

function cell(text: string, tone: ColorToken, width?: number): TextBlock {
  const block = new TextBlock(text);
  block.style.color = themeColor(tone);
  if (width === undefined) {
    block.style.flexGrow = 1;
  } else {
    block.style.width = width;
    block.style.flexShrink = 0;
  }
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

function toned(text: string, tone: ColorToken): Span {
  const node = new Span(text);
  node.style.color = themeColor(tone);
  return node;
}

function decoration(text: string, tone: ColorToken): Span {
  const node = toned(text, tone);
  node.style.userSelect = 'none';
  node.style.pointerEvents = 'none';
  return node;
}

function widest(header: string, texts: readonly string[], min = 0): number {
  return Math.max(min, visibleWidth(header), ...texts.map((text) => visibleWidth(text)));
}

function present(elements: readonly (Element | undefined)[]): Element[] {
  return elements.filter((element) => element !== undefined);
}
