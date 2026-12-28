import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  Span,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';
import { formatDuration } from '@moonshot-ai/kimi-code-account';
import type { SessionUsage, TokenUsage } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';
import {
  formatTokenCount,
  ratioSeverity,
  renderProgressBar,
  safeUsageRatio,
  usagePercent,
  type QuotaUsageRow,
} from '#/utils/usage/usage-format';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { padEndToWidth } from '#/tui/utils/text-width';

const LEFT_MARGIN = 2;
const SIDE_PADDING = 1;
const BOX_OVERHEAD = LEFT_MARGIN + 2 + 2 * SIDE_PADDING;

const accent = (text: string): PanelSpan => ({ text, tone: 'primary', bold: true });
const value = (text: string): PanelSpan => ({ text, tone: 'text' });
const muted = (text: string): PanelSpan => ({ text, tone: 'textDim' });
const errorStyle = (text: string): PanelSpan => ({ text, tone: 'error' });

export function usageRowResetHint(row: QuotaUsageRow): string | undefined {
  const resetAt = row.resetAt;
  if (resetAt === undefined) return undefined;
  const parsed = Date.parse(resetAt);
  if (!Number.isFinite(parsed)) return undefined;
  const diffSec = Math.floor((parsed - Date.now()) / 1000);
  if (diffSec <= 0) return t({ en: 'reset', zh: '已重置' });
  return t({ en: `resets in ${formatDuration(diffSec)}`, zh: `${formatDuration(diffSec)} 后重置` });
}

export interface BoosterWalletInfo {
  readonly balanceCents: number;
  readonly totalCents: number;
  readonly monthlyChargeLimitEnabled: boolean;
  readonly monthlyChargeLimitCents: number;
  readonly monthlyUsedCents: number;
  readonly currency: string;
}

export interface ManagedUsageReport {
  readonly rows: readonly QuotaUsageRow[];
  readonly extraUsage?: BoosterWalletInfo | null;
}

export interface UsageReportOptions {
  readonly sessionUsage?: SessionUsage;
  readonly sessionUsageError?: string;
  readonly contextUsage: number;
  readonly contextTokens: number;
  readonly maxContextTokens: number;
  readonly managedUsage?: ManagedUsageReport;
  readonly managedUsageError?: string;
}

export interface ManagedUsageReportLineOptions {
  readonly managedUsage?: ManagedUsageReport;
  readonly managedUsageError?: string;
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function usageInputTotal(usage: TokenUsage): number {
  return (
    usageNumber(usage.inputOther) +
    usageNumber(usage.inputCacheRead) +
    usageNumber(usage.inputCacheCreation)
  );
}

export interface SessionUsageRow {
  readonly label: string;
  readonly input: number;
  readonly output: number;
}

export function sessionUsageRows(usage: SessionUsage | undefined): SessionUsageRow[] {
  const byModel = (usage as { readonly byModel?: Record<string, TokenUsage> } | undefined)
    ?.byModel;
  const rows = Object.entries(byModel ?? {}).map(([label, row]) => ({
    label,
    input: usageInputTotal(row),
    output: usageNumber(row.output),
  }));
  if (rows.length > 1) {
    rows.push({
      label: t({ en: 'total', zh: '合计' }),
      input: rows.reduce((sum, row) => sum + row.input, 0),
      output: rows.reduce((sum, row) => sum + row.output, 0),
    });
  }
  return rows;
}

function buildSessionUsageSection(usage: SessionUsage | undefined, error: string | undefined): PanelPart[][] {
  if (error !== undefined) return [[muted(`  ${error}`)]];
  const rows = sessionUsageRows(usage);
  if (rows.length === 0) {
    return [[muted(t({ en: '  No token usage recorded yet.', zh: '  还没有 token 用量记录。' }))]];
  }
  return rows.map(({ label, input, output }) => [
    '  ',
    muted(label),
    t({ en: '  input ', zh: '  输入 ' }),
    value(formatTokenCount(input)),
    t({ en: '  output ', zh: '  输出 ' }),
    value(formatTokenCount(output)),
    t({ en: '  total ', zh: '  合计 ' }),
    value(formatTokenCount(input + output)),
  ]);
}

export function usageBar(ratio: number): PanelSpan {
  return { text: renderProgressBar(ratio, 20), tone: severityColor(ratioSeverity(ratio)), userSelect: 'none' };
}

export function managedUsageReportParts(options: ManagedUsageReportLineOptions): PanelPart[][] {
  const { managedUsage: usage, managedUsageError: error } = options;
  const title = accent(t({ en: 'Plan usage', zh: '套餐用量' }));
  if (error !== undefined) return [[title], [errorStyle(`  ${error}`)]];
  if (usage === undefined) return [];
  const { rows } = usage;
  if (rows.length === 0) {
    return [[title], [muted(t({ en: '  No usage data available.', zh: '  没有用量数据。' }))]];
  }

  const labels = rows.map((r) => r.name);
  const labelWidth = Math.max(10, ...labels.map((l) => visibleWidth(l)));
  const rowRatio = (r: QuotaUsageRow): number => safeUsageRatio(r.usedRatio);
  const usedText = (r: QuotaUsageRow): string => {
    const pct = Math.round(rowRatio(r) * 100);
    return t({ en: `${pct}% used`, zh: `已用 ${pct}%` });
  };
  const pctWidth = Math.max(...rows.map((r) => visibleWidth(usedText(r))));

  const out: PanelPart[][] = [[title]];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const resetHint = usageRowResetHint(row);
    out.push([
      '  ',
      muted(padEndToWidth(labels[i]!, labelWidth)),
      '  ',
      usageBar(rowRatio(row)),
      '  ',
      value(padEndToWidth(usedText(row), pctWidth)),
      ...(resetHint !== undefined ? ['  ', muted(resetHint)] : []),
    ]);
    const breakdown = row.breakdown;
    if (breakdown !== undefined) {
      const kimi = Math.round(safeUsageRatio(breakdown.kimiRatio) * 100);
      const code = Math.round(safeUsageRatio(breakdown.codeRatio) * 100);
      out.push([`  ${' '.repeat(labelWidth)}  `, muted(`kimi ${String(kimi)}% · code ${String(code)}%`)]);
    }
  }
  return out;
}

export function managedAndExtraUsageParts(options: ManagedUsageReportLineOptions): PanelPart[][] {
  const lines: PanelPart[][] = [];
  const managedSection = managedUsageReportParts(options);
  if (managedSection.length > 0) lines.push([], ...managedSection);
  const extraSection = buildExtraUsageSection(options.managedUsage?.extraUsage);
  if (extraSection.length > 0) lines.push([], ...extraSection);
  return lines;
}

export function severityColor(sev: 'ok' | 'warn' | 'danger'): 'success' | 'warning' | 'error' {
  return sev === 'danger' ? 'error' : sev === 'warn' ? 'warning' : 'success';
}

function currencySymbol(currency: string): string {
  switch (currency.toUpperCase()) {
    case 'CNY':
      return '¥';
    case 'USD':
      return '$';
    default:
      return '';
  }
}

interface CurrencyParts {
  readonly symbol: string;
  readonly number: string;
}

function formatCurrencyParts(cents: number, currency: string): CurrencyParts {
  const symbol = currencySymbol(currency);
  const main = cents / 100;
  const formatted = main.toFixed(2);
  return symbol.length > 0
    ? { symbol, number: formatted }
    : { symbol: '', number: `${formatted} ${currency}` };
}

export interface ExtraUsageRows {
  readonly limitRatio?: number;
  readonly rows: readonly { readonly label: string; readonly cell: string }[];
}

export function extraUsageRows(extraUsage: BoosterWalletInfo): ExtraUsageRows {
  const hasMonthlyLimit =
    extraUsage.monthlyChargeLimitEnabled && extraUsage.monthlyChargeLimitCents > 0;

  const balance = formatCurrencyParts(extraUsage.balanceCents, extraUsage.currency);
  const used = formatCurrencyParts(extraUsage.monthlyUsedCents, extraUsage.currency);
  const rows: Array<{ label: string; symbol: string; number: string }> = [];
  let limitRatio: number | undefined;

  if (hasMonthlyLimit) {
    limitRatio = Math.max(
      0,
      Math.min(extraUsage.monthlyUsedCents / extraUsage.monthlyChargeLimitCents, 1),
    );
    const limit = formatCurrencyParts(extraUsage.monthlyChargeLimitCents, extraUsage.currency);
    rows.push({ label: t({ en: 'Used this month', zh: '本月已用' }), ...used });
    rows.push({ label: t({ en: 'Monthly limit', zh: '每月上限' }), ...limit });
    rows.push({ label: t({ en: 'Balance', zh: '余额' }), ...balance });
  } else {
    rows.push({ label: t({ en: 'Used this month', zh: '本月已用' }), ...used });
    rows.push({
      label: t({ en: 'Monthly limit', zh: '每月上限' }),
      symbol: '',
      number: t({ en: 'Unlimited', zh: '不限' }),
    });
    rows.push({ label: t({ en: 'Balance', zh: '余额' }), ...balance });
  }

  const numberWidth = Math.max(
    0,
    ...rows.filter((r) => r.symbol.length > 0).map((r) => visibleWidth(r.number)),
  );
  return {
    limitRatio,
    rows: rows.map(({ label, symbol, number }) => ({
      label,
      cell: symbol.length > 0 ? symbol + number.padStart(numberWidth, ' ') : number,
    })),
  };
}

export function buildExtraUsageSection(extraUsage: BoosterWalletInfo | undefined | null): PanelPart[][] {
  if (extraUsage === undefined || extraUsage === null) return [];
  const { limitRatio, rows } = extraUsageRows(extraUsage);
  const labelWidth = Math.max(...rows.map((r) => visibleWidth(r.label)));
  const lines: PanelPart[][] = [[accent(t({ en: 'Extra Usage', zh: '加油包' }))]];
  if (limitRatio !== undefined) lines.push(['  ', usageBar(limitRatio)]);
  for (const r of rows) {
    lines.push(['  ', muted(padEndToWidth(r.label, labelWidth)), '  ', value(r.cell)]);
  }
  return lines;
}

export function usageReportParts(options: UsageReportOptions): PanelPart[][] {
  const lines: PanelPart[][] = [
    [accent(t({ en: 'Session usage', zh: '会话用量' }))],
    ...buildSessionUsageSection(options.sessionUsage, options.sessionUsageError),
  ];

  if (options.maxContextTokens > 0) {
    const ratio = safeUsageRatio(options.contextUsage);
    const pct = `${String(usagePercent(options.contextTokens, options.maxContextTokens))}%`;
    lines.push([]);
    lines.push([accent(t({ en: 'Context window', zh: '上下文窗口' }))]);
    lines.push([
      '  ',
      usageBar(ratio),
      '  ',
      value(pct.padStart(6, ' ')),
      '  ',
      muted(`(${formatTokenCount(options.contextTokens)} / ${formatTokenCount(options.maxContextTokens)})`),
    ]);
  }

  lines.push(...managedAndExtraUsageParts(options));
  return lines;
}

export interface PanelSpan {
  readonly text: string;
  readonly tone?: ColorToken;
  readonly bold?: true;
  readonly userSelect?: 'none';
  readonly pointerEvents?: 'none';
}

export type PanelPart = string | PanelSpan;

export type PanelLine = string | readonly PanelPart[];

export function styledPanelLine(line: PanelLine): string {
  if (typeof line === 'string') return line;
  return line.map(styledPart).join('');
}

function styledPart(part: PanelPart): string {
  if (typeof part === 'string') return part;
  const { text, tone, bold } = part;
  if (tone === undefined) return bold === undefined ? text : currentTheme.bold(text);
  return bold === undefined ? currentTheme.fg(tone, text) : currentTheme.boldFg(tone, text);
}

export class UsagePanelComponent extends Box implements DomComponent {
  private lines: readonly string[] = [];
  private readonly rows = new Box();
  private readonly titleRoom = new Box();
  private readonly titleLine: TextBlock;

  constructor(
    private readonly buildLines: () => readonly PanelLine[],
    private readonly borderToken: ColorToken,
    private readonly title: string | (() => string) = () => t({ en: ' Usage ', zh: ' 用量 ' }),
  ) {
    super();
    this.titleRoom.style.height = 0;
    const frame = new Box();
    Object.assign(frame.style, {
      borderStyle: 'rounded',
      borderColor: themeColor(borderToken),
      paddingLeft: SIDE_PADDING,
      paddingRight: SIDE_PADDING,
    });
    frame.append(this.titleRoom, this.rows);
    this.titleLine = new TextBlock();
    this.titleLine.style.textWrap = 'nowrap';
    this.titleLine.style.textOverflow = 'ellipsis';
    this.titleLine.style.position = 'absolute';
    this.titleLine.style.top = 0;
    this.titleLine.style.left = 1;
    this.titleLine.style.right = 1;
    this.titleLine.style.color = themeColor(borderToken);
    this.titleLine.style.userSelect = 'none';
    const card = new Box();
    card.append(frame, this.titleLine);
    Object.assign(this.style, { flexDirection: 'row', paddingLeft: LEFT_MARGIN });
    this.append(card);
    this.invalidate();
  }

  invalidate(): void {
    const title = this.titleText();
    this.titleRoom.style.width = visibleWidth(title);
    this.titleLine.textContent = title;
    this.showLines();
  }

  render(width: number): string[] {
    return renderUsagePanel(this.lines, width, this.borderToken, this.titleText());
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private titleText(): string {
    return typeof this.title === 'string' ? this.title : this.title();
  }

  private showLines(): void {
    const content = this.buildLines();
    this.lines = content.map(styledPanelLine);
    content.forEach((line, index) => {
      const row = this.rows.children[index];
      if (row instanceof PanelRow) row.show(line);
      else this.rows.append(new PanelRow(line));
    });
    for (const extra of this.rows.children.slice(content.length)) extra.remove();
  }
}

export function renderUsagePanel(
  lines: readonly string[],
  width: number,
  borderToken: ColorToken,
  title: string,
): string[] {
  const safeWidth = Math.max(0, width);
  if (safeWidth <= 0) return [''];

  const paint = (s: string): string => currentTheme.fg(borderToken, s);
  const availableInterior = safeWidth - BOX_OVERHEAD;
  if (availableInterior < 1) {
    return [
      truncateToWidth(title.trim(), safeWidth, '…'),
      ...lines.map((line) => truncateToWidth(line, safeWidth, '…')),
    ];
  }

  const indent = ' '.repeat(LEFT_MARGIN);
  const longestLine = lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
  const contentWidth = Math.max(
    1,
    Math.min(availableInterior, Math.max(longestLine, visibleWidth(title))),
  );
  const horzLen = contentWidth + 2 * SIDE_PADDING;
  const shownTitle = truncateToWidth(title, horzLen, '…');

  const trailingDashLen = Math.max(0, horzLen - visibleWidth(shownTitle));
  const top =
    indent + paint('╭') + paint(shownTitle) + paint('─'.repeat(trailingDashLen)) + paint('╮');
  const bottom = indent + paint('╰' + '─'.repeat(horzLen) + '╯');

  const out: string[] = [top];
  for (const line of lines) {
    const clipped = visibleWidth(line) > contentWidth ? truncateToWidth(line, contentWidth) : line;
    const pad = Math.max(0, contentWidth - visibleWidth(clipped));
    out.push(indent + paint('│') + ' ' + clipped + ' '.repeat(pad) + ' ' + paint('│'));
  }
  out.push(bottom);
  return out.map((line) => truncateToWidth(line, safeWidth, '…'));
}

class PanelRow extends Box {
  private readonly block = new TextBlock();
  private shown = '';

  constructor(line: PanelLine) {
    super();
    this.style.minHeight = 1;
    this.block.style.textWrap = 'nowrap';
    this.block.style.textOverflow = 'ellipsis';
    this.append(this.block);
    this.show(line);
  }

  show(line: PanelLine): void {
    const parts: PanelSpan[] = (typeof line === 'string' ? [line] : line).map((part) =>
      typeof part === 'string' ? { text: part } : part,
    );
    const key = JSON.stringify(parts);
    if (key === this.shown) return;
    this.shown = key;
    let indent = 0;
    let afterUnselectable = false;
    const nodes: (Span | string)[] = [];
    for (const part of parts) {
      let text = nodes.length === 0 ? part.text.replace(/^ +/, '') : part.text;
      if (nodes.length === 0) indent += part.text.length - text.length;
      if (afterUnselectable && part.userSelect !== 'none') {
        const rest = text.replace(/^ +/, '');
        const gap = text.slice(0, text.length - rest.length);
        if (gap !== '') {
          nodes.push(partNode({ ...part, text: gap, userSelect: 'none', pointerEvents: 'none' }));
        }
        text = rest;
      }
      if (text === '') continue;
      nodes.push(partNode({ ...part, text }));
      afterUnselectable = part.userSelect === 'none';
    }
    this.style.paddingLeft = indent;
    this.block.replaceChildren(...nodes);
  }
}

function partNode({ text, tone, bold, userSelect, pointerEvents }: PanelSpan): Span | string {
  if (
    tone === undefined &&
    bold === undefined &&
    userSelect === undefined &&
    pointerEvents === undefined
  ) {
    return text;
  }
  const node = new Span(text);
  if (tone !== undefined) node.style.color = themeColor(tone);
  if (bold !== undefined) node.style.bold = bold;
  if (userSelect !== undefined) node.style.userSelect = userSelect;
  if (pointerEvents !== undefined) node.style.pointerEvents = pointerEvents;
  return node;
}
