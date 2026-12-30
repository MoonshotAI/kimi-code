import {
  Box,
  HStack,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  VStack,
  type Component,
  type MarkdownTheme,
  type StackEntryOptions,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import { setLegacyUserSelect } from '@moonshot-ai/pi-tui/dom';

import { splitPlainLines } from '#/tui/components/media/code-highlight';
import { CHROME_GUTTER, THINKING_PREVIEW_LINES } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET, SUCCESS_MARK } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { KimiMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { InlineSkillActivation } from '#/tui/types';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';

import { mouseTarget, OverflowScrollView } from '../chrome/dock-section';
import { Markdown } from '../markdown/markdown';

type BtwPanelPhase = 'running' | 'done' | 'failed';

export type BtwToolCallStatus = 'running' | 'done' | 'error';

export interface BtwToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly summary?: string;
  readonly summaryKeep?: 'head' | 'tail';
  readonly chip?: string;
  readonly status: BtwToolCallStatus;
}

const MIN_COLLAPSED_PANEL_LINES = 3;
const MAX_VISIBLE_BTW_TOOL_CALLS = 4;
const CLOSE_LABEL: LocalizedText = { en: 'Esc close', zh: 'Esc 关闭' };

const paintBorder = (text: string): string => currentTheme.fg('border', text);

interface BtwTurn {
  readonly prompt: string;
  answer: string;
  thinking: string;
  thinkingOffsetAtLastTool: number;
  toolCalls: readonly BtwToolCall[];
  error?: string;
  phase: BtwPanelPhase;
}

interface BtwBodyRender {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

interface TurnLinesCache {
  readonly revision: number;
  readonly width: number;
  readonly palette: ColorPalette;
  readonly lines: readonly string[];
}

export interface BtwPanelOptions {
  readonly markdownTheme: MarkdownTheme;
  readonly canUseScrollKeys: () => boolean;
  readonly onPrompt: (
    prompt: string,
    inlineSkillActivations?: readonly InlineSkillActivation[],
  ) => void;
  readonly terminalRows: () => number;
  readonly fullscreen?: boolean;
  readonly onClose?: () => void;
}

function padLines(lines: readonly string[], targetRows: number): readonly string[] {
  if (lines.length >= targetRows) return lines;
  const padded = [...lines];
  while (padded.length < targetRows) padded.push('');
  return padded;
}

class BtwFrameBox extends Box {
  private closeRange: { readonly start: number; readonly end: number } | undefined;

  constructor(private readonly onClose: (() => void) | undefined) {
    super({
      border: { top: true, left: true, right: true },
      borderStyle: 'rounded',
      borderColor: paintBorder,
      padding: { left: 1 },
    });
    setLegacyUserSelect(this, 'contain');
  }

  updateHeader(title: string, closeStart: number, closeEnd: number): void {
    this.setTitle(title);
    this.closeRange = { start: closeStart, end: closeEnd };
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (
      this.onClose !== undefined &&
      event.y === 0 &&
      event.button === 'left' &&
      this.closeRange !== undefined &&
      event.x >= this.closeRange.start &&
      event.x < this.closeRange.end &&
      event.x < event.width - 1 &&
      (event.type === 'press' || event.type === 'release' || event.type === 'click')
    ) {
      if (event.type === 'click') this.onClose();
      return { handled: true, target: mouseTarget(this, event) };
    }
    return undefined;
  }
}

export class BtwPanelComponent extends VStack {
  private readonly turns: BtwTurn[] = [];
  private readonly transientNotices: string[] = [];
  private minBodyLines = 0;
  private followTail = true;
  private scrollTop = 0;
  private maxScrollTop = 0;
  private contentRevision = 0;
  private turnLinesCache: TurnLinesCache | undefined;
  private fullscreen = false;
  private pendingScrollTop: number | undefined;
  private frameBox: BtwFrameBox | undefined;
  private bodyScroll: OverflowScrollView | undefined;
  private rowEntryOptions: { maxSize?: number } | undefined;

  constructor(private readonly options: BtwPanelOptions) {
    super();
    this.mountFullscreen(options.fullscreen === true);
  }

  setFullscreen(fullscreen: boolean): void {
    if (this.fullscreen === fullscreen) return;
    this.mountFullscreen(fullscreen);
    this.invalidate();
  }

  private mountFullscreen(fullscreen: boolean): void {
    if (this.bodyScroll !== undefined && this.bodyScroll.viewportHeight > 0) {
      this.scrollTop = this.bodyScroll.scrollTop;
      this.followTail = this.bodyScroll.isFollowingEnd;
    }
    this.fullscreen = fullscreen;
    this.clear();
    this.frameBox = undefined;
    this.bodyScroll = undefined;
    this.rowEntryOptions = undefined;
    this.pendingScrollTop = undefined;
    if (!fullscreen) return;
    if (!this.followTail) {
      this.pendingScrollTop = this.scrollTop;
    }
    const bodyComponent: Component = {
      render: (width) => {
        this.syncFullscreenHeader();
        return this.renderUnclippedBody(width);
      },
      invalidate: () => {},
    };
    this.bodyScroll = new OverflowScrollView(bodyComponent, {
      follow: 'end',
      onScroll: (top) => {
        this.scrollTop = top;
        if (this.bodyScroll !== undefined && this.bodyScroll.viewportHeight > 0) {
          this.followTail = this.bodyScroll.isFollowingEnd;
        }
      },
      onLayout: () => {
        const target = this.pendingScrollTop;
        if (target === undefined || this.bodyScroll === undefined) return;
        this.pendingScrollTop = undefined;
        this.bodyScroll.scrollTo(target);
      },
    });
    this.frameBox = new BtwFrameBox(this.options.onClose);
    this.frameBox.addChild(this.bodyScroll);
    const row = new HStack([
      { component: new Spacer(0), basis: CHROME_GUTTER, shrink: 0 },
      { component: this.frameBox, basis: 0, grow: 1, shrink: 1 },
      { component: new Spacer(0), basis: CHROME_GUTTER, shrink: 0 },
    ]);
    const entryOpts: StackEntryOptions = {
      shrink: 1,
      minSize: 0,
      maxSize: this.maxFullscreenPanelRows(),
    };
    this.addChild(row, entryOpts);
    this.rowEntryOptions = this.entries[0];
    this.syncFullscreenHeader();
  }

  override invalidate(): void {
    this.turnLinesCache = undefined;
    super.invalidate();
  }

  submit(prompt: string, inlineSkillActivations?: readonly InlineSkillActivation[]): void {
    const normalized = prompt.trim();
    if (normalized.length === 0 || this.isRunning()) return;
    this.followTail = true;
    this.scrollTop = 0;
    this.pendingScrollTop = undefined;
    this.transientNotices.length = 0;
    this.turns.push({
      prompt: normalized,
      answer: '',
      thinking: '',
      thinkingOffsetAtLastTool: 0,
      toolCalls: [],
      phase: 'running',
    });
    this.contentRevision += 1;
    this.bodyScroll?.scrollToEnd();
    this.options.onPrompt(normalized, inlineSkillActivations);
  }

  addTransientNotice(message: string): void {
    this.transientNotices.push(message);
    this.contentRevision += 1;
    this.followTail = true;
    this.pendingScrollTop = undefined;
    this.bodyScroll?.scrollToEnd();
  }

  appendAnswer(delta: string): void {
    const turn = this.currentTurn();
    if (turn === undefined) return;
    turn.answer += delta;
    this.contentRevision += 1;
  }

  appendThinking(delta: string): void {
    const turn = this.currentTurn();
    if (turn === undefined) return;
    turn.thinking += delta;
    this.contentRevision += 1;
  }

  setToolCalls(toolCalls: readonly BtwToolCall[]): void {
    const turn = this.currentTurn();
    if (turn === undefined) return;
    turn.toolCalls = [...toolCalls];
    turn.thinkingOffsetAtLastTool = turn.thinking.length;
    this.contentRevision += 1;
  }

  markDone(resultSummary?: string): void {
    const turn = this.currentTurn();
    if (turn === undefined) return;
    if (turn.answer.trim().length === 0 && resultSummary !== undefined) {
      turn.answer = resultSummary;
    }
    turn.toolCalls = settleRunningToolCalls(turn.toolCalls, 'done');
    this.transientNotices.length = 0;
    turn.phase = 'done';
    this.contentRevision += 1;
  }

  markFailed(error: string): void {
    const turn = this.currentTurn();
    if (turn === undefined || turn.phase !== 'running') {
      this.turns.push({
        prompt: '',
        answer: '',
        thinking: '',
        thinkingOffsetAtLastTool: 0,
        toolCalls: [],
        error,
        phase: 'failed',
      });
      this.transientNotices.length = 0;
      this.contentRevision += 1;
      return;
    }
    turn.toolCalls = settleRunningToolCalls(turn.toolCalls, 'error');
    turn.error = error;
    this.transientNotices.length = 0;
    turn.phase = 'failed';
    this.contentRevision += 1;
  }

  consumeOverflowChange(): boolean {
    if (this.bodyScroll === undefined) return false;
    const changed = this.bodyScroll.consumeOverflowChange();
    if (changed) this.syncFullscreenHeader();
    return changed;
  }

  override render(width: number): string[] {
    const gutter = this.fullscreen ? CHROME_GUTTER : 0;
    const panelWidth = Math.max(4, width - gutter * 2);
    const contentWidth = Math.max(1, panelWidth - 4);
    const body = this.fitBodyLines(this.getTurnLines(contentWidth));
    const { title } = this.buildTitle(body.truncated);
    const box = new Box({
      border: { top: true, left: true, right: true },
      borderStyle: 'rounded',
      borderColor: paintBorder,
      title,
      padding: { left: 1, right: 1 },
    });
    box.addChild({
      render: () => body.lines,
      invalidate: () => {},
    });
    const rendered = box.render(panelWidth);
    if (gutter === 0) return [...rendered];
    const pad = ' '.repeat(gutter);
    return rendered.map((line) => truncateToWidth(`${pad}${line}${pad}`, width));
  }

  private syncFullscreenHeader(): void {
    if (this.frameBox === undefined) return;
    if (this.rowEntryOptions !== undefined) {
      this.rowEntryOptions.maxSize = this.maxFullscreenPanelRows();
    }
    const truncated = this.bodyScroll?.canScroll ?? false;
    const { title, closeStart, closeEnd } = this.buildTitle(truncated);
    this.frameBox.updateHeader(title, closeStart, closeEnd);
  }

  private buildTitle(truncated: boolean): {
    readonly title: string;
    readonly closeStart: number;
    readonly closeEnd: number;
  } {
    const prefixPlain = ' BTW ─ ';
    const closeLabel = t(CLOSE_LABEL);
    const hint =
      truncated && this.options.canUseScrollKeys()
        ? t({ en: `${closeLabel} · ↑↓ scroll `, zh: `${closeLabel} · ↑↓ 滚动 ` })
        : `${closeLabel} `;
    const title =
      currentTheme.boldFg('accent', ' BTW ') +
      currentTheme.fg('border', '─ ') +
      currentTheme.fg('textMuted', hint);
    const closeStart = 1 + visibleWidth(prefixPlain);
    const closeEnd = closeStart + visibleWidth(closeLabel);
    return { title, closeStart, closeEnd };
  }

  private resolveMinBodyRows(lineCount: number): number {
    const bodyLimit = this.collapsedBodyLimit();
    const targetUncapped = Math.max(this.minBodyLines, lineCount);
    const target = bodyLimit === undefined ? targetUncapped : Math.min(bodyLimit, targetUncapped);
    this.minBodyLines = Math.max(this.minBodyLines, target);
    return target;
  }

  private renderUnclippedBody(width: number): readonly string[] {
    const lines = this.getTurnLines(width);
    const target = this.resolveMinBodyRows(lines.length);
    return padLines(lines, target);
  }

  private getTurnLines(width: number): readonly string[] {
    const safeWidth = Math.max(1, width);
    const palette = currentTheme.palette;
    const cached = this.turnLinesCache;
    if (
      cached?.revision === this.contentRevision &&
      cached.width === safeWidth &&
      cached.palette === palette
    ) {
      return cached.lines;
    }
    const lines = this.collectTurnLines(safeWidth);
    this.turnLinesCache = { revision: this.contentRevision, width: safeWidth, palette, lines };
    return lines;
  }

  private collectTurnLines(width: number): string[] {
    const lines: string[] = [];
    for (const [index, turn] of this.turns.entries()) {
      if (index > 0) lines.push('');
      lines.push(...this.renderTurn(turn, width));
    }
    if (this.turns.length === 0) {
      lines.push(
        currentTheme.fg('textDim', t({ en: 'Ready for a side question…', zh: '等你提问…' })),
      );
    }
    for (const notice of this.transientNotices) {
      lines.push(...new Text(currentTheme.fg('textDim', notice), 0, 0).render(width));
    }
    return lines;
  }

  private fitBodyLines(lines: readonly string[]): BtwBodyRender {
    const target = this.resolveMinBodyRows(lines.length);

    if (lines.length > target) {
      this.maxScrollTop = lines.length - target;
      const following =
        this.bodyScroll !== undefined && this.bodyScroll.viewportHeight > 0
          ? this.bodyScroll.isFollowingEnd
          : this.followTail;
      const baseScrollTop =
        this.bodyScroll !== undefined && this.bodyScroll.viewportHeight > 0
          ? this.bodyScroll.scrollTop
          : this.scrollTop;
      if (following) {
        this.scrollTop = this.maxScrollTop;
      } else {
        this.scrollTop = Math.max(0, Math.min(baseScrollTop, this.maxScrollTop));
      }
      const start = this.scrollTop;
      return { lines: lines.slice(start, start + target), truncated: true };
    }

    this.followTail = true;
    this.scrollTop = 0;
    this.maxScrollTop = 0;
    return { lines: padLines(lines, target), truncated: false };
  }

  private maxFullscreenPanelRows(): number {
    const limit = this.collapsedBodyLimit();
    return limit === undefined ? Number.MAX_SAFE_INTEGER : limit + 1;
  }

  private collapsedBodyLimit(): number | undefined {
    const terminalRows = this.options.terminalRows();
    if (!Number.isFinite(terminalRows) || terminalRows <= 0) return undefined;
    const maxPanelLines = Math.max(MIN_COLLAPSED_PANEL_LINES, Math.floor(terminalRows / 3));
    return Math.max(1, maxPanelLines - 1);
  }

  private renderTurn(turn: BtwTurn, width: number): string[] {
    const prompt = currentTheme.fg(
      'accent',
      t({ en: `Q: ${turn.prompt}`, zh: `问：${turn.prompt}` }),
    );
    const lines = [...new Text(prompt, 0, 0).render(width)];
    const answer = turn.answer.trim();
    const hasTools = turn.toolCalls.length > 0;
    if (answer.length > 0) {
      if (hasTools) {
        lines.push(renderBtwToolTrailLine(turn.toolCalls, width));
      }
      const theme: KimiMarkdownTheme =
        turn.phase === 'running'
          ? {
              ...this.options.markdownTheme,
              transient: true,
              highlightCode: (code) => splitPlainLines(code),
            }
          : this.options.markdownTheme;
      lines.push(
        ...new Markdown(answer, 0, 0, theme, undefined, createMarkdownOptions()).render(width),
      );
    } else if (hasTools) {
      lines.push(...renderBtwToolProgressLines(turn.toolCalls, width));
      const allSettled = turn.toolCalls.every((call) => call.status !== 'running');
      const trailingThinking = turn.thinking.slice(turn.thinkingOffsetAtLastTool).trim();
      if (allSettled && trailingThinking.length > 0) {
        lines.push(...renderThinkingPreview(trailingThinking, width));
      }
    } else {
      const thinking = turn.thinking.trim();
      if (thinking.length > 0) {
        lines.push(...renderThinkingPreview(thinking, width));
      } else if (turn.error === undefined) {
        lines.push(
          currentTheme.fg('textDim', t({ en: 'Waiting for answer…', zh: '正在等待回答…' })),
        );
      }
    }
    if (turn.error !== undefined) {
      const error = currentTheme.fg('error', turn.error);
      lines.push(...new Text(error, 0, 0).render(width));
    }
    return lines;
  }

  private currentTurn(): BtwTurn | undefined {
    return this.turns.at(-1);
  }

  isRunning(): boolean {
    return this.currentTurn()?.phase === 'running';
  }

  isEmpty(): boolean {
    return this.turns.length === 0;
  }

  scroll(direction: 'up' | 'down'): boolean {
    this.pendingScrollTop = undefined;
    if (this.bodyScroll !== undefined) {
      const delta = direction === 'up' ? -1 : 1;
      const moved = this.bodyScroll.scrollBy(delta) !== delta;
      if (moved) {
        this.scrollTop = this.bodyScroll.scrollTop;
        this.followTail = this.bodyScroll.isFollowingEnd;
        this.syncFullscreenHeader();
      }
      return moved;
    }
    if (this.maxScrollTop <= 0) return false;
    const current = this.followTail ? this.maxScrollTop : this.scrollTop;
    const next =
      direction === 'up'
        ? Math.max(0, current - 1)
        : Math.min(this.maxScrollTop, current + 1);
    this.scrollTop = next;
    this.followTail = next === this.maxScrollTop;
    return true;
  }
}

function settleRunningToolCalls(
  toolCalls: readonly BtwToolCall[],
  terminalStatus: 'done' | 'error',
): readonly BtwToolCall[] {
  if (!toolCalls.some((call) => call.status === 'running')) return toolCalls;
  return toolCalls.map((call) =>
    call.status === 'running' ? { ...call, status: terminalStatus } : call,
  );
}

function renderThinkingPreview(thinking: string, width: number): readonly string[] {
  const thinkingLines = new Text(currentTheme.fg('textDim', thinking), 0, 0).render(width);
  return thinkingLines.length > THINKING_PREVIEW_LINES
    ? thinkingLines.slice(thinkingLines.length - THINKING_PREVIEW_LINES)
    : thinkingLines;
}

function truncatePlain(text: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  if (visibleWidth(text) <= maxCols) return text;
  if (maxCols === 1) return '…';
  let result = '';
  let used = 0;
  for (const ch of text) {
    const w = visibleWidth(ch);
    if (used + w > maxCols - 1) break;
    result += ch;
    used += w;
  }
  return `${result}…`;
}

function fitSummaryText(text: string, maxCols: number, keep: 'head' | 'tail'): string {
  if (maxCols <= 0) return '';
  if (visibleWidth(text) <= maxCols) return text;
  if (maxCols === 1) return '…';
  if (keep === 'head') return truncatePlain(text, maxCols);

  const chars = Array.from(text);
  let tail = '';
  let used = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    const w = visibleWidth(ch);
    if (used + w > maxCols - 1) break;
    tail = ch + tail;
    used += w;
  }
  const slashMatch = /[/\\]/.exec(tail);
  if (
    slashMatch !== null &&
    slashMatch.index > 0 &&
    slashMatch.index <= 6 &&
    visibleWidth(tail.slice(slashMatch.index)) >= Math.min(12, maxCols - 1)
  ) {
    return `…${tail.slice(slashMatch.index)}`;
  }
  return `…${tail}`;
}

function renderBtwToolProgressLines(toolCalls: readonly BtwToolCall[], width: number): string[] {
  const safeWidth = Math.max(1, width);
  if (toolCalls.length <= MAX_VISIBLE_BTW_TOOL_CALLS) {
    return toolCalls.map((call) => renderBtwToolCallLine(call, safeWidth));
  }
  const visibleCount = MAX_VISIBLE_BTW_TOOL_CALLS - 1;
  const hiddenCount = toolCalls.length - visibleCount;
  const noun = hiddenCount === 1 ? 'call' : 'calls';
  const foldedLine = truncateToWidth(
    currentTheme.fg(
      'textDim',
      t({
        en: `  … +${String(hiddenCount)} earlier tool ${noun}`,
        zh: `  … 前面还有 ${String(hiddenCount)} 次工具调用`,
      }),
    ),
    safeWidth,
  );
  return [
    foldedLine,
    ...toolCalls.slice(-visibleCount).map((call) => renderBtwToolCallLine(call, safeWidth)),
  ];
}

function renderBtwToolCallLine(call: BtwToolCall, width: number): string {
  const safeWidth = Math.max(1, width);
  const mark =
    call.status === 'done'
      ? currentTheme.fg('success', SUCCESS_MARK)
      : call.status === 'error'
        ? currentTheme.fg('error', FAILURE_MARK)
        : currentTheme.fg('primary', STATUS_BULLET);
  const namePlain = call.toolName.length > 0 ? call.toolName : 'Tool';
  const styledName =
    call.status === 'error'
      ? currentTheme.fg('error', namePlain)
      : currentTheme.fg('primary', namePlain);
  const baseCols = 2 + visibleWidth(namePlain);
  if (baseCols >= safeWidth) {
    return truncateToWidth(`${mark}${styledName}`, safeWidth);
  }

  const summaryPlain = call.summary?.trim() ?? '';
  const chipPlain =
    call.status !== 'running' && call.chip !== undefined && call.chip.length > 0
      ? ` · ${call.chip}`
      : '';
  const styledChip =
    chipPlain.length === 0
      ? ''
      : call.status === 'error'
        ? currentTheme.fg('error', chipPlain)
        : currentTheme.fg('textDim', chipPlain);

  if (summaryPlain.length === 0) {
    const tail = call.status === 'running' ? currentTheme.fg('textDim', ' …') : styledChip;
    return truncateToWidth(`${mark}${styledName}${tail}`, safeWidth);
  }

  const remCols = safeWidth - baseCols - 1;
  if (remCols <= 0) {
    return truncateToWidth(`${mark}${styledName}`, safeWidth);
  }
  if (call.status === 'running') {
    if (remCols === 1) {
      return `${mark}${styledName} ${currentTheme.fg('textDim', '…')}`;
    }
    const fitted = fitSummaryText(summaryPlain, remCols - 1, call.summaryKeep ?? 'head');
    return truncateToWidth(
      `${mark}${styledName} ${currentTheme.fg('text', fitted)}${currentTheme.fg('textDim', '…')}`,
      safeWidth,
    );
  }

  let finalChip = '';
  let chipCols = 0;
  if (chipPlain.length > 0) {
    const fullChipCols = visibleWidth(chipPlain);
    const summaryCols = visibleWidth(summaryPlain);
    if (call.status === 'error') {
      if (remCols - fullChipCols >= Math.min(summaryCols, 14)) {
        finalChip = styledChip;
        chipCols = fullChipCols;
      } else if (remCols >= 18) {
        const shortChip = truncatePlain(chipPlain, Math.max(8, Math.floor(remCols * 0.45)));
        finalChip = currentTheme.fg('error', shortChip);
        chipCols = visibleWidth(shortChip);
      }
    } else if (remCols - fullChipCols >= Math.min(summaryCols, 18)) {
      finalChip = styledChip;
      chipCols = fullChipCols;
    }
  }

  const summaryBudget = Math.max(1, remCols - chipCols);
  const fitted = fitSummaryText(summaryPlain, summaryBudget, call.summaryKeep ?? 'head');
  return truncateToWidth(
    `${mark}${styledName} ${currentTheme.fg('textMuted', fitted)}${finalChip}`,
    safeWidth,
  );
}

interface TrailSegment {
  text: string;
  readonly isError: boolean;
  count: number;
  readonly readLabels?: string[];
}

function buildDisambiguatedReadLabels(toolCalls: readonly BtwToolCall[]): Map<number, string> {
  const byBase = new Map<string, Set<string>>();
  for (const call of toolCalls) {
    if (call.toolName !== 'Read' || call.summary === undefined) continue;
    const normalized = call.summary.trim().replaceAll('\\', '/');
    if (normalized.length === 0) continue;
    const base = normalized.split('/').at(-1) ?? normalized;
    let paths = byBase.get(base);
    if (paths === undefined) {
      paths = new Set<string>();
      byBase.set(base, paths);
    }
    paths.add(normalized);
  }

  const result = new Map<number, string>();
  for (const [index, call] of toolCalls.entries()) {
    if (call.toolName !== 'Read' || call.summary === undefined) continue;
    const normalized = call.summary.trim().replaceAll('\\', '/');
    if (normalized.length === 0) continue;
    const parts = normalized.split('/').filter((part) => part.length > 0);
    const base = parts.at(-1) ?? normalized;
    const ambiguous = (byBase.get(base)?.size ?? 0) > 1;
    const label =
      ambiguous && parts.length >= 2
        ? `${parts.at(-2)!}/${base}`
        : normalized.length <= 20
          ? normalized
          : base;
    result.set(index, fitSummaryText(label, 28, 'tail'));
  }
  return result;
}

function shortTrailArg(call: BtwToolCall, readLabel: string | undefined): string {
  if (readLabel !== undefined) return readLabel;
  const raw = call.summary?.trim() ?? '';
  if (raw.length === 0) return '';
  if ((call.toolName === 'Grep' || call.toolName === 'Glob') && raw.startsWith('"')) {
    const closingQuote = raw.indexOf('"', 1);
    if (closingQuote > 1) {
      return fitSummaryText(raw.slice(0, closingQuote + 1), 22, 'head');
    }
  }
  return fitSummaryText(raw, 24, call.summaryKeep ?? 'head');
}

function moreCallsText(count: number): string {
  return t({ en: ` +${String(count)} more`, zh: ` 还有 ${String(count)} 个` });
}

function renderBtwToolTrailLine(toolCalls: readonly BtwToolCall[], width: number): string {
  const safeWidth = Math.max(1, width);
  const hasRunning = toolCalls.some((call) => call.status === 'running');
  const allErrors = toolCalls.every((call) => call.status === 'error');
  const mark = hasRunning
    ? currentTheme.fg('primary', STATUS_BULLET)
    : allErrors
      ? currentTheme.fg('error', FAILURE_MARK)
      : currentTheme.fg('success', SUCCESS_MARK);
  if (safeWidth <= 2) return truncateToWidth(mark, safeWidth);

  const readLabels = buildDisambiguatedReadLabels(toolCalls);
  const segments: TrailSegment[] = [];
  for (const [index, call] of toolCalls.entries()) {
    const name = call.toolName.length > 0 ? call.toolName : 'Tool';
    if (call.status === 'error') {
      const prefix = allErrors ? '' : '✗ ';
      const arg = shortTrailArg(call, readLabels.get(index));
      const reason =
        call.chip !== undefined && call.chip.length > 0
          ? t({
              en: ` (${truncatePlain(call.chip, 18)})`,
              zh: `（${truncatePlain(call.chip, 18)}）`,
            })
          : '';
      segments.push({
        text: `${prefix}${name}${arg.length > 0 ? ` ${arg}` : ''}${reason}`,
        isError: true,
        count: 1,
      });
      continue;
    }
    if (name === 'Read') {
      const label = readLabels.get(index) ?? shortTrailArg(call, undefined);
      const prev = segments.at(-1);
      if (prev !== undefined && !prev.isError && prev.readLabels !== undefined) {
        prev.count += 1;
        if (label.length > 0 && !prev.readLabels.includes(label)) {
          prev.readLabels.push(label);
          prev.text = `Read ${prev.readLabels.join(', ')}`;
        }
        continue;
      }
      const initialLabels = label.length > 0 ? [label] : [];
      segments.push({
        text: initialLabels.length > 0 ? `Read ${initialLabels.join(', ')}` : 'Read',
        isError: false,
        count: 1,
        readLabels: initialLabels,
      });
      continue;
    }
    const arg = shortTrailArg(call, undefined);
    segments.push({
      text: arg.length > 0 ? `${name} ${arg}` : name,
      isError: false,
      count: 1,
    });
  }

  const availCols = safeWidth - 2;
  const separator = currentTheme.fg('textDim', ' · ');
  const styleSegment = (seg: TrailSegment): string =>
    seg.isError ? currentTheme.fg('error', seg.text) : currentTheme.fg('textDim', seg.text);

  const totalWidth = segments.reduce(
    (sum, seg, idx) => sum + (idx > 0 ? 3 : 0) + visibleWidth(seg.text),
    0,
  );
  if (totalWidth <= availCols) {
    return truncateToWidth(`${mark}${segments.map(styleSegment).join(separator)}`, safeWidth);
  }

  const totalCalls = toolCalls.length;
  const kept: TrailSegment[] = [];
  let usedCols = 0;
  let coveredCalls = 0;
  let overflowSegment: TrailSegment | undefined;
  for (const seg of segments) {
    const nextCalls = coveredCalls + seg.count;
    const remainingCalls = totalCalls - nextCalls;
    const moreWidth = remainingCalls > 0 ? visibleWidth(moreCallsText(remainingCalls)) : 0;
    const segCols = (kept.length > 0 ? 3 : 0) + visibleWidth(seg.text);
    if (usedCols + segCols + moreWidth <= availCols) {
      kept.push(seg);
      usedCols += segCols;
      coveredCalls = nextCalls;
    } else {
      overflowSegment = seg;
      break;
    }
  }

  if (kept.length > 0) {
    const remainingCalls = totalCalls - coveredCalls;
    if (overflowSegment !== undefined && remainingCalls > 0) {
      const afterPartialRemaining = Math.max(1, remainingCalls - 1);
      const partialMore = moreCallsText(afterPartialRemaining);
      const partialBudget = availCols - usedCols - 3 - visibleWidth(partialMore);
      if (partialBudget >= 16) {
        const partialSeg: TrailSegment = {
          ...overflowSegment,
          text: truncatePlain(overflowSegment.text, partialBudget),
        };
        return truncateToWidth(
          `${mark}${[...kept, partialSeg].map(styleSegment).join(separator)}${currentTheme.fg('textDim', partialMore)}`,
          safeWidth,
        );
      }
    }
    const moreSuffix =
      remainingCalls > 0 ? currentTheme.fg('textDim', moreCallsText(remainingCalls)) : '';
    return truncateToWidth(
      `${mark}${kept.map(styleSegment).join(separator)}${moreSuffix}`,
      safeWidth,
    );
  }

  const first = segments[0]!;
  const extraCalls = totalCalls - 1;
  const suffixPlain = extraCalls > 0 && availCols > 14 ? moreCallsText(extraCalls) : '';
  const firstBudget = Math.max(1, availCols - visibleWidth(suffixPlain));
  const clippedFirst: TrailSegment = {
    ...first,
    text: truncatePlain(first.text, firstBudget),
  };
  const suffixStyled = suffixPlain.length > 0 ? currentTheme.fg('textDim', suffixPlain) : '';
  return truncateToWidth(`${mark}${styleSegment(clippedFirst)}${suffixStyled}`, safeWidth);
}
