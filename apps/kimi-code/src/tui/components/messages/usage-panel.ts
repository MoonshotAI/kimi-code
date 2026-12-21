import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';
import { formatDuration } from '@moonshot-ai/kimi-code-account';
import type { SessionUsage, TokenUsage } from '@moonshot-ai/kimi-code-sdk';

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
import type { HasLayoutWidth } from '#/tui/utils/component-capabilities';
import { setBoxChildren } from '#/tui/utils/message-lines';
import {
  createTitledCardDom,
  LayoutWidthTracker,
  splitAnsiLineForDom,
  syncTitledCardFrame,
  type TitledCardDom,
} from './titled-card-dom';

const LEFT_MARGIN = 2;
const SIDE_PADDING = 1;
const BOX_OVERHEAD = LEFT_MARGIN + 2 + 2 * SIDE_PADDING;

type Colorize = (text: string) => string;

export function usageRowResetHint(row: QuotaUsageRow): string | undefined {
  const resetAt = row.resetAt;
  if (resetAt === undefined) return undefined;
  const parsed = Date.parse(resetAt);
  if (!Number.isFinite(parsed)) return undefined;
  const diffSec = Math.floor((parsed - Date.now()) / 1000);
  if (diffSec <= 0) return 'reset';
  return `resets in ${formatDuration(diffSec)}`;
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
      label: 'total',
      input: rows.reduce((sum, row) => sum + row.input, 0),
      output: rows.reduce((sum, row) => sum + row.output, 0),
    });
  }
  return rows;
}

function buildSessionUsageSection(
  usage: SessionUsage | undefined,
  error: string | undefined,
  value: Colorize,
  muted: Colorize,
): string[] {
  if (error !== undefined) return [muted(`  ${error}`)];
  const rows = sessionUsageRows(usage);
  if (rows.length === 0) return [muted('  No token usage recorded yet.')];
  return rows.map(
    ({ label, input, output }) =>
      `  ${muted(label)}  input ${value(formatTokenCount(input))}  output ${value(
        formatTokenCount(output),
      )}  total ${value(formatTokenCount(input + output))}`,
  );
}

function buildManagedUsageSection(
  usage: ManagedUsageReport | undefined,
  error: string | undefined,
  accent: Colorize,
  value: Colorize,
  muted: Colorize,
  errorStyle: Colorize,
): string[] {
  if (error !== undefined) return [accent('Plan usage'), errorStyle(`  ${error}`)];
  if (usage === undefined) return [];
  const { rows } = usage;
  if (rows.length === 0) {
    return [accent('Plan usage'), muted('  No usage data available.')];
  }

  const labels = rows.map((r) => r.name);
  const labelWidth = Math.max(10, ...labels.map((l) => l.length));
  const rowRatio = (r: QuotaUsageRow): number => safeUsageRatio(r.usedRatio);
  const pctWidth = Math.max(...rows.map((r) => `${Math.round(rowRatio(r) * 100)}% used`.length));

  const out: string[] = [accent('Plan usage')];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const ratioUsed = rowRatio(row);
    const bar = renderProgressBar(ratioUsed, 20);
    const pct = `${Math.round(ratioUsed * 100)}% used`;
    const barColoured = currentTheme.fg(severityColor(ratioSeverity(ratioUsed)), bar);
    const label = labels[i]!.padEnd(labelWidth, ' ');
    const resetHint = usageRowResetHint(row);
    const resetStr = resetHint !== undefined ? `  ${muted(resetHint)}` : '';
    out.push(`  ${muted(label)}  ${barColoured}  ${value(pct.padEnd(pctWidth, ' '))}${resetStr}`);
    const breakdown = row.breakdown;
    if (breakdown !== undefined) {
      const kimi = Math.round(safeUsageRatio(breakdown.kimiRatio) * 100);
      const code = Math.round(safeUsageRatio(breakdown.codeRatio) * 100);
      out.push(`  ${' '.repeat(labelWidth)}  ${muted(`kimi ${String(kimi)}% · code ${String(code)}%`)}`);
    }
  }
  return out;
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
    rows.push({ label: 'Used this month', ...used });
    rows.push({ label: 'Monthly limit', ...limit });
    rows.push({ label: 'Balance', ...balance });
  } else {
    rows.push({ label: 'Used this month', ...used });
    rows.push({ label: 'Monthly limit', symbol: '', number: 'Unlimited' });
    rows.push({ label: 'Balance', ...balance });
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

export function buildExtraUsageSection(
  extraUsage: BoosterWalletInfo | undefined | null,
  accent: Colorize,
  value: Colorize,
  muted: Colorize,
): string[] {
  if (extraUsage === undefined || extraUsage === null) return [];
  const { limitRatio, rows } = extraUsageRows(extraUsage);
  const labelWidth = Math.max(...rows.map((r) => r.label.length));
  const lines: string[] = [accent('Extra Usage')];
  if (limitRatio !== undefined) {
    const bar = renderProgressBar(limitRatio, 20);
    lines.push(`  ${currentTheme.fg(severityColor(ratioSeverity(limitRatio)), bar)}`);
  }
  for (const r of rows) lines.push(`  ${muted(r.label.padEnd(labelWidth, ' '))}  ${value(r.cell)}`);
  return lines;
}

export function buildManagedUsageReportLines(options: ManagedUsageReportLineOptions): string[] {
  const accent = (text: string) => currentTheme.boldFg('primary', text);
  const value = (text: string) => currentTheme.fg('text', text);
  const muted = (text: string) => currentTheme.fg('textDim', text);
  const errorStyle = (text: string) => currentTheme.fg('error', text);

  return buildManagedUsageSection(
    options.managedUsage,
    options.managedUsageError,
    accent,
    value,
    muted,
    errorStyle,
  );
}

export function buildUsageReportLines(options: UsageReportOptions): string[] {
  const accent = (text: string) => currentTheme.boldFg('primary', text);
  const value = (text: string) => currentTheme.fg('text', text);
  const muted = (text: string) => currentTheme.fg('textDim', text);

  const lines: string[] = [
    accent('Session usage'),
    ...buildSessionUsageSection(options.sessionUsage, options.sessionUsageError, value, muted),
  ];

  if (options.maxContextTokens > 0) {
    const ratio = safeUsageRatio(options.contextUsage);
    const bar = renderProgressBar(ratio, 20);
    const pct = `${String(usagePercent(options.contextTokens, options.maxContextTokens))}%`;
    const barColoured = currentTheme.fg(severityColor(ratioSeverity(ratio)), bar);
    lines.push('');
    lines.push(accent('Context window'));
    lines.push(
      `  ${barColoured}  ${value(pct.padStart(6, ' '))}  ` +
        muted(
          `(${formatTokenCount(options.contextTokens)} / ${formatTokenCount(
            options.maxContextTokens,
          )})`,
        ),
    );
  }

  const managedSection = buildManagedUsageReportLines({
    managedUsage: options.managedUsage,
    managedUsageError: options.managedUsageError,
  });
  if (managedSection.length > 0) {
    lines.push('');
    lines.push(...managedSection);
  }

  const extraSection = buildExtraUsageSection(
    options.managedUsage?.extraUsage,
    accent,
    value,
    muted,
  );
  if (extraSection.length > 0) {
    lines.push('');
    lines.push(...extraSection);
  }

  return lines;
}

interface PanelRowSlot {
  readonly box: Box;
  readonly block: TextBlock;
}

export class UsagePanelComponent implements Component, DomComponent, HasLayoutWidth {
  private lines: readonly string[];
  private readonly widthTracker = new LayoutWidthTracker();
  private domDirty = true;
  private cardDom: TitledCardDom | undefined;
  private fallbackTitleBlock: TextBlock | undefined;
  private readonly rowSlots: PanelRowSlot[] = [];

  constructor(
    private readonly buildLines: () => readonly string[],
    private readonly borderToken: ColorToken,
    private readonly title: string = ' Usage ',
  ) {
    this.lines = buildLines();
  }

  invalidate(): void {
    this.lines = this.buildLines();
    this.domDirty = true;
    if (this.cardDom !== undefined) {
      this.syncDom(this.widthTracker.width);
    }
  }

  setLayoutWidth(width: number): void {
    const next = this.widthTracker.update(width, this.cardDom !== undefined, this.domDirty);
    if (next !== undefined) this.syncDom(next);
  }

  [DOM_ELEMENT](): Box {
    if (this.cardDom === undefined) {
      this.cardDom = createTitledCardDom('rounded', themeColor(this.borderToken), SIDE_PADDING);
      const fallbackTitle = new TextBlock();
      Object.assign(fallbackTitle.style, {
        userSelect: 'none',
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
        color: themeColor(this.borderToken),
      });
      this.fallbackTitleBlock = fallbackTitle;
      this.syncDom(this.widthTracker.width);
    }
    return this.cardDom.root;
  }

  private measurePanelBox(availableInterior: number): {
    readonly contentWidth: number;
    readonly horzLen: number;
    readonly title: string;
  } {
    const longestLine = this.lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
    const contentWidth = Math.max(
      1,
      Math.min(availableInterior, Math.max(longestLine, visibleWidth(this.title))),
    );
    const horzLen = contentWidth + 2 * SIDE_PADDING;
    return {
      contentWidth,
      horzLen,
      title: truncateToWidth(this.title, horzLen, '…'),
    };
  }

  private syncDom(width: number): void {
    const card = this.cardDom;
    const fallbackTitle = this.fallbackTitleBlock;
    if (card === undefined || fallbackTitle === undefined) return;
    this.domDirty = false;
    this.widthTracker.rendered = width;

    const availableInterior = width - BOX_OVERHEAD;
    if (availableInterior < 1) {
      fallbackTitle.textContent = truncateToWidth(this.title.trim(), width, '…');
      this.syncRows(card.body, width);
      syncTitledCardFrame(card, {
        bordered: false,
        leftMargin: LEFT_MARGIN,
        fallbackChildren: [fallbackTitle, card.body],
      });
      return;
    }

    const { contentWidth, horzLen, title } = this.measurePanelBox(availableInterior);
    card.titleBlock.textContent = title;
    this.syncRows(card.body, contentWidth);
    syncTitledCardFrame(card, {
      bordered: true,
      leftMargin: LEFT_MARGIN,
      cardWidth: horzLen + 2,
    });
  }

  private syncRows(body: Box, maxLineWidth: number): void {
    while (this.rowSlots.length < this.lines.length) {
      const box = new Box();
      const block = new TextBlock();
      block.style.textWrap = 'nowrap';
      box.append(block);
      this.rowSlots.push({ box, block });
    }
    for (let index = 0; index < this.lines.length; index += 1) {
      const slot = this.rowSlots[index]!;
      const rawLine = this.lines[index]!;
      const clipped =
        visibleWidth(rawLine) > maxLineWidth ? truncateToWidth(rawLine, maxLineWidth) : rawLine;
      const { indent, nodes } = splitAnsiLineForDom(clipped);
      if (nodes.length === 0) {
        slot.box.style.height = 1;
        slot.box.style.paddingLeft = 0;
        slot.box.style.userSelect = 'none';
        slot.block.hidden = true;
        slot.block.replaceChildren();
      } else {
        slot.box.style.height = undefined;
        slot.box.style.paddingLeft = indent;
        slot.box.style.userSelect = undefined;
        slot.block.hidden = false;
        slot.block.replaceChildren(...nodes);
      }
    }
    setBoxChildren(
      body,
      this.rowSlots.slice(0, this.lines.length).map((slot) => slot.box),
    );
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const paint = (s: string): string => currentTheme.fg(this.borderToken, s);
    const availableInterior = safeWidth - BOX_OVERHEAD;
    if (availableInterior < 1) {
      return [
        truncateToWidth(this.title.trim(), safeWidth, '…'),
        ...this.lines.map((line) => truncateToWidth(line, safeWidth, '…')),
      ];
    }

    const indent = ' '.repeat(LEFT_MARGIN);
    const { contentWidth, horzLen, title } = this.measurePanelBox(availableInterior);

    const trailingDashLen = Math.max(0, horzLen - visibleWidth(title));
    const top =
      indent + paint('╭') + paint(title) + paint('─'.repeat(trailingDashLen)) + paint('╮');
    const bottom = indent + paint('╰' + '─'.repeat(horzLen) + '╯');

    const out: string[] = [top];
    for (const line of this.lines) {
      const clipped = visibleWidth(line) > contentWidth ? truncateToWidth(line, contentWidth) : line;
      const pad = Math.max(0, contentWidth - visibleWidth(clipped));
      out.push(indent + paint('│') + ' ' + clipped + ' '.repeat(pad) + ' ' + paint('│'));
    }
    out.push(bottom);
    return out.map((line) => truncateToWidth(line, safeWidth, '…'));
  }
}
