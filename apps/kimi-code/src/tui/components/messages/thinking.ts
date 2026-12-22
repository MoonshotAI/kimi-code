import { truncateToWidth, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  renderElementToAnsiLines,
  spansFromAnsi,
  TextBlock,
} from '@moonshot-ai/pi-tui/dom';

import { renderHeaderContent } from '#/tui/components/messages/truncated-header-line';
import { MESSAGE_INDENT, THINKING_PREVIEW_LINES } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { Elapsed } from '#/tui/types';
import { isWhitespaceCode, renderMessageLines, setBoxChildren } from '#/tui/utils/message-lines';
import { isRenderCacheEnabled, WidthRenderCache } from '#/tui/utils/render-cache';
import { elapsedSuffix, shownSeconds, TitleSweep } from './running-title';

const LIVE_LABEL = 'Thinking';
const FINALIZED_FOLD_HINT_ROWS = 1;

export type ThinkingRenderMode = 'live' | 'finalized';

export type FinishedThinkingForm =
  | { readonly kind: 'standalone' }
  | { readonly kind: 'opened'; readonly title: string };

export class ThinkingComponent implements DomComponent {
  readonly startedAtMs = Date.now();

  private text: string;
  private showMarker: boolean;
  private mode: ThinkingRenderMode;
  private finishedForm: FinishedThinkingForm = { kind: 'standalone' };
  private expanded = false;
  private shownWidth = 80;
  private readonly ui: TUI | undefined;
  private readonly sweep = new TitleSweep();
  private frameRequest: number | undefined;
  private disposed = false;
  private standaloneRendered = false;
  private elementRequested = false;
  private elementEverConnected = false;
  private shownAnimation: string | undefined;
  private elapsed: Elapsed | undefined;
  private projectionVersion = 0;

  private readonly element = new Box();
  private readonly fullBox = new Box();
  private readonly headerBox = new Box();
  private readonly headerBlock = new TextBlock();
  private readonly bodyRow = new Box();
  private readonly markerBlock = new TextBlock();
  private readonly bodyBlock = new TextBlock();
  private readonly foldedBox = new Box();
  private readonly foldedRows: TextBlock[] = [];
  private styledBodySource: string | undefined;
  private markerBulletShown: boolean | undefined;
  private bodyRestyle = true;
  private fullBoxDirty = true;

  private detailRoot: Box | undefined;
  private detailTextBlock: TextBlock | undefined;
  private detailEmptyRow: Box | undefined;
  private styledDetailSource: string | undefined;
  private detailRestyle = false;

  private trimmedCache: { raw: string; trimmed: string } | undefined;
  private wrappedCache: { width: number; source: string; styled: boolean; lines: string[] } | undefined;
  private liveTailCache: { width: number; source: string; lines: string[] } | undefined;
  private readonly renderCache = new WidthRenderCache();
  private rowDetailCache: { width: number; lines: string[] } | undefined;

  constructor(
    text: string,
    showMarker: boolean = true,
    mode: ThinkingRenderMode = 'finalized',
    ui?: TUI,
  ) {
    this.text = blankAsEmpty(text);
    this.showMarker = showMarker;
    this.mode = mode;
    this.ui = ui;
    this.elapsed = mode === 'live' ? undefined : { known: false };

    this.element.style.paddingTop = 1;
    this.headerBox.style.userSelect = 'none';
    this.headerBlock.style.textWrap = 'nowrap';
    this.headerBox.append(this.headerBlock);

    Object.assign(this.markerBlock.style, {
      width: MESSAGE_INDENT.length,
      flexShrink: 0,
      userSelect: 'none',
    });
    const content = new Box();
    Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
    content.append(this.bodyBlock);
    this.bodyRow.style.flexDirection = 'row';
    this.bodyRow.append(this.markerBlock, content);

    Object.assign(this.foldedBox.style, {
      flexDirection: 'column',
      userSelect: 'none',
      cursor: 'pointer',
    });

    if (mode === 'live') {
      this.sweep.start(performance.now(), true);
      this.scheduleFrame();
    }
  }

  private markRenderDirty(): void {
    this.renderCache.clear();
    this.rowDetailCache = undefined;
  }

  invalidate(): void {
    this.markRenderDirty();
    this.wrappedCache = undefined;
    this.liveTailCache = undefined;
    this.bodyRestyle = true;
    this.detailRestyle = true;
    this.fullBoxDirty = true;
    this.syncActiveViews();
  }

  setText(text: string): void {
    const shown = blankAsEmpty(text);
    if (this.text === shown) return;
    this.text = shown;
    this.markRenderDirty();
    this.wrappedCache = undefined;
    this.liveTailCache = undefined;
    this.fullBoxDirty = true;
    this.syncActiveViews();
  }

  private styled(text: string): string {
    return currentTheme.italicFg('textDim', text);
  }

  finalize(elapsed: Elapsed): void {
    this.elapsed = elapsed;
    this.projectionVersion += 1;
    this.mode = 'finalized';
    this.markRenderDirty();
    this.liveTailCache = undefined;
    this.fullBoxDirty = true;
    this.stopFrames();
    this.syncActiveViews();
  }

  get thinkingElapsed(): Elapsed | undefined {
    return this.elapsed;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  dispose(): void {
    this.disposed = true;
    this.stopFrames();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.markRenderDirty();
    this.syncActiveViews();
  }

  setFinishedForm(form: FinishedThinkingForm): void {
    if (sameFinishedForm(this.finishedForm, form)) return;
    this.finishedForm = form;
    this.markRenderDirty();
    this.fullBoxDirty = true;
    this.syncActiveViews();
  }

  hasHiddenContent(): boolean {
    return this.hidesLinesAt(this.shownWidth);
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  omitsExpandHint(): boolean {
    return true;
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.shownWidth) return;
    this.shownWidth = next;
    if (this.isElementActive()) {
      this.syncTreeChildren();
    }
  }

  rowDetailElement(): Box {
    if (this.detailRoot === undefined) {
      this.detailRoot = new Box();
      this.detailTextBlock = new TextBlock();
      const empty = new Box();
      empty.style.height = 1;
      this.detailEmptyRow = empty;
    }
    this.syncDetailElement();
    return this.detailRoot;
  }

  [DOM_ELEMENT](): Box {
    this.elementRequested = true;
    if (this.element.isConnected) this.elementEverConnected = true;
    this.syncTreeChildren();
    if (this.mode === 'live') {
      this.scheduleFrame();
    }
    return this.element;
  }

  render(width: number): string[] {
    if (width > 0) this.shownWidth = width;
    if (this.mode === 'live') {
      this.standaloneRendered = true;
      this.scheduleFrame();
    }
    return this.renderCache.render(width, (safeWidth) => {
      if (!this.expanded && this.hidesLinesAt(safeWidth)) {
        return ['', ...this.renderFoldedLines(safeWidth)];
      }
      this.ensureFullBoxSynced(safeWidth);
      const hasHeader = this.mode === 'live' || this.finishedForm.kind === 'opened';
      const source = this.bodySource();
      if (hasHeader) {
        const bodyLines =
          source.length > 0
            ? renderMessageLines(this.bodyRow, safeWidth, MESSAGE_INDENT.length)
            : [];
        return ['', this.renderHeaderLine(safeWidth), ...bodyLines];
      }
      return ['', ...renderMessageLines(this.bodyRow, safeWidth, MESSAGE_INDENT.length)];
    });
  }

  renderRowDetail(width: number): string[] {
    if (isRenderCacheEnabled() && this.rowDetailCache?.width === width) {
      return this.rowDetailCache.lines;
    }
    const contentWidth = Math.max(1, width - MESSAGE_INDENT.length);
    const plainLines =
      this.text.length > 0 ? this.wrappedLinesAt(contentWidth, this.text, false) : [''];
    const lines = plainLines.map(
      (line) => MESSAGE_INDENT + (line.length > 0 ? this.styled(line) : ''),
    );
    this.rowDetailCache = { width, lines };
    return lines;
  }

  private bodySource(): string {
    if (this.mode !== 'live' && this.finishedForm.kind !== 'opened') {
      return this.text;
    }
    if (this.trimmedCache?.raw === this.text) {
      return this.trimmedCache.trimmed;
    }
    const trimmed = trimTrailingBlankLines(this.text);
    this.trimmedCache = { raw: this.text, trimmed };
    return trimmed;
  }

  private isElementActive(): boolean {
    if (this.element.isConnected) this.elementEverConnected = true;
    return this.elementRequested && (this.element.isConnected || !this.elementEverConnected);
  }

  private syncActiveViews(): void {
    if (this.isElementActive()) {
      this.syncTreeChildren();
    }
    if (this.detailRoot !== undefined && (this.expanded || this.detailRoot.isConnected)) {
      this.syncDetailElement();
    }
  }

  private ensureFullBoxSynced(width: number = this.shownWidth): Box {
    const showBullet =
      this.mode === 'finalized' && this.finishedForm.kind === 'standalone' && this.showMarker;
    const canToggle =
      this.finishedForm.kind === 'opened' || this.expanded || this.hidesLinesAt(width);
    const hasHeader = this.mode === 'live' || this.finishedForm.kind === 'opened';
    this.headerBox.style.cursor = canToggle ? 'pointer' : undefined;
    this.markerBlock.style.cursor = showBullet && canToggle ? 'pointer' : undefined;
    if (hasHeader) {
      this.syncHeaderBlock(width);
    }
    if (this.bodyRestyle || this.markerBulletShown !== showBullet) {
      this.markerBulletShown = showBullet;
      this.markerBlock.replaceChildren(
        ...(showBullet ? spansFromAnsi(currentTheme.fg('textDim', STATUS_BULLET)) : [MESSAGE_INDENT]),
      );
    }

    const source = this.bodySource();
    if (this.bodyRestyle || this.styledBodySource !== source) {
      this.styledBodySource = source;
      this.bodyBlock.replaceChildren(...(source.length > 0 ? spansFromAnsi(this.styled(source)) : []));
    }
    this.bodyRestyle = false;

    if (this.fullBoxDirty) {
      this.fullBoxDirty = false;
      setBoxChildren(
        this.fullBox,
        hasHeader ? (source.length > 0 ? [this.headerBox, this.bodyRow] : [this.headerBox]) : [this.bodyRow],
      );
    }
    return this.fullBox;
  }

  private syncHeaderBlock(width: number): void {
    const line = this.renderHeaderLine(width);
    const nodes = line.length > 0 ? spansFromAnsi(line) : [];
    this.headerBlock.style.height = nodes.length === 0 ? 1 : undefined;
    this.headerBlock.replaceChildren(...nodes);
  }

  private syncFoldedBox(width: number): Box {
    const lines = this.renderFoldedLines(width);
    for (let index = 0; index < lines.length; index += 1) {
      let row = this.foldedRows[index];
      if (row === undefined) {
        row = new TextBlock();
        row.style.textWrap = 'nowrap';
        row.style.userSelect = 'none';
        this.foldedRows.push(row);
        this.foldedBox.append(row);
      }
      if (row.hidden) row.hidden = false;
      const line = lines[index] ?? '';
      const nodes = line.length > 0 ? spansFromAnsi(line) : [];
      row.style.height = nodes.length === 0 ? 1 : undefined;
      row.replaceChildren(...nodes);
    }
    for (let index = lines.length; index < this.foldedRows.length; index += 1) {
      const row = this.foldedRows[index];
      if (row !== undefined && !row.hidden) {
        row.hidden = true;
        row.replaceChildren();
      }
    }
    return this.foldedBox;
  }

  private syncDetailElement(): void {
    const root = this.detailRoot;
    const block = this.detailTextBlock;
    const empty = this.detailEmptyRow;
    if (root === undefined || block === undefined || empty === undefined) return;
    if (!this.detailRestyle && this.styledDetailSource === this.text) return;
    this.detailRestyle = false;
    this.styledDetailSource = this.text;
    if (this.text.length > 0) {
      block.replaceChildren(...spansFromAnsi(this.styled(this.text)));
      setBoxChildren(root, [block]);
    } else {
      block.replaceChildren();
      setBoxChildren(root, [empty]);
    }
  }

  private syncTreeChildren(): void {
    setBoxChildren(this.element, [this.formAt(this.shownWidth)]);
  }

  private formAt(width: number): Box {
    return !this.expanded && this.hidesLinesAt(width)
      ? this.syncFoldedBox(width)
      : this.ensureFullBoxSynced(width);
  }

  private hidesLinesAt(width: number): boolean {
    if (this.mode === 'finalized' && this.finishedForm.kind === 'opened') return false;
    const threshold =
      this.mode === 'live'
        ? THINKING_PREVIEW_LINES
        : THINKING_PREVIEW_LINES + FINALIZED_FOLD_HINT_ROWS;
    const source = this.bodySource();
    if (source.length === 0) return false;
    if (hasMoreHardLinesThan(source, threshold)) return true;
    const contentWidth = Math.max(1, width - MESSAGE_INDENT.length);
    const initialBudget = (threshold + 2) * contentWidth * 2;
    for (let limit = initialBudget; limit < source.length; limit *= 4) {
      const probe = sliceSafePrefix(source, limit);
      if (renderWrappedLines(contentWidth, probe, false).length >= threshold + 2) {
        return true;
      }
    }
    return this.wrappedLinesAt(contentWidth, source).length > threshold;
  }

  private wrappedLinesAt(contentWidth: number, source: string, styled = true): string[] {
    if (source.length === 0) return [];
    const cached = this.wrappedCache;
    if (
      cached !== undefined &&
      cached.width === contentWidth &&
      cached.source === source &&
      cached.styled === styled
    ) {
      return cached.lines;
    }
    const lines = renderWrappedLines(contentWidth, styled ? this.styled(source) : source, styled);
    this.wrappedCache = { width: contentWidth, source, styled, lines };
    return lines;
  }

  private liveTailWrappedLinesAt(contentWidth: number, source: string): string[] {
    if (source.length === 0) return [];
    const tailSource = tailHardLines(source, THINKING_PREVIEW_LINES);
    const cached = this.liveTailCache;
    if (cached !== undefined && cached.width === contentWidth && cached.source === tailSource) {
      return cached.lines;
    }
    const lines = renderWrappedLines(contentWidth, this.styled(tailSource), true);
    this.liveTailCache = { width: contentWidth, source: tailSource, lines };
    return lines;
  }

  private renderHeaderLine(width: number): string {
    if (this.mode === 'live') {
      this.scheduleFrame();
      const paint = this.sweep.painter();
      const title =
        paint(STATUS_BULLET, 0) +
        paint(LIVE_LABEL, visibleWidth(STATUS_BULLET)) +
        elapsedSuffix(this.startedAtMs, Date.now());
      return truncateToWidth(title, width, '…');
    }
    if (this.finishedForm.kind === 'opened') {
      return openedTitle(this.finishedForm.title, width);
    }
    return '';
  }

  private renderFoldedLines(width: number): string[] {
    const contentWidth = Math.max(1, width - MESSAGE_INDENT.length);
    if (this.mode === 'live') {
      const streamed = this.liveTailWrappedLinesAt(contentWidth, this.bodySource());
      const visibleLines =
        streamed.length > THINKING_PREVIEW_LINES
          ? streamed.slice(streamed.length - THINKING_PREVIEW_LINES)
          : streamed;
      return [
        this.renderHeaderLine(width),
        ...visibleLines.map((line) => MESSAGE_INDENT + line),
      ];
    }

    const contentLines = this.text.length > 0 ? this.wrappedLinesAt(contentWidth, this.text) : [''];
    const truncated: string[] = [];
    const limit = Math.min(THINKING_PREVIEW_LINES, contentLines.length);
    for (let i = 0; i < limit; i++) {
      const prefix =
        i === 0 && this.showMarker ? currentTheme.fg('textDim', STATUS_BULLET) : MESSAGE_INDENT;
      truncated.push(prefix + contentLines[i]);
    }
    const remaining = contentLines.length - THINKING_PREVIEW_LINES;
    const hint = `… (${String(remaining)} more lines, ctrl+o to expand)`;
    const indentWidth = Math.min(MESSAGE_INDENT.length, Math.max(0, width));
    const hintWidth = Math.max(0, width - indentWidth);
    truncated.push(
      ' '.repeat(indentWidth) + currentTheme.dim(truncateToWidth(hint, hintWidth, '…')),
    );
    return truncated;
  }

  private scheduleFrame(): void {
    if (this.disposed || this.mode !== 'live' || this.ui === undefined) return;
    this.frameRequest ??= this.ui.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    if (this.disposed || this.mode !== 'live') return;
    if (!this.element.isConnected && !this.standaloneRendered) return;
    this.sweep.advance(time, visibleWidth(STATUS_BULLET + LIVE_LABEL), true);
    const shown = `${this.sweep.frameKey}|${String(shownSeconds(this.startedAtMs, Date.now()))}`;
    if (shown !== this.shownAnimation) {
      this.shownAnimation = shown;
      this.markRenderDirty();
      if (this.isElementActive()) {
        this.syncTreeChildren();
      }
      this.ui?.requestRender();
    }
    this.scheduleFrame();
  };

  private stopFrames(): void {
    if (this.frameRequest === undefined) return;
    this.ui?.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }
}

function renderWrappedLines(contentWidth: number, text: string, styled: boolean): string[] {
  const block = new TextBlock();
  block.append(...(styled ? spansFromAnsi(text) : [text]));
  return renderElementToAnsiLines(block, contentWidth);
}

function hasMoreHardLinesThan(text: string, threshold: number): boolean {
  let lines = 1;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const nl = text.indexOf('\n', searchFrom);
    if (nl < 0) return false;
    lines += 1;
    if (lines > threshold) return true;
    searchFrom = nl + 1;
  }
  return false;
}

function tailHardLines(source: string, maxHardLines: number): string {
  let pos = source.length;
  for (let count = 0; count < maxHardLines; count++) {
    if (pos <= 0) return source;
    const nl = source.lastIndexOf('\n', pos - 1);
    if (nl < 0) return source;
    pos = nl;
  }
  return source.slice(pos + 1);
}

function sliceSafePrefix(text: string, limit: number): string {
  if (limit >= text.length) return text;
  const lastCode = text.charCodeAt(limit - 1);
  const nextCode = text.charCodeAt(limit);
  const end =
    lastCode >= 0xd800 && lastCode <= 0xdbff && nextCode >= 0xdc00 && nextCode <= 0xdfff
      ? limit + 1
      : limit;
  return text.slice(0, end);
}

function blankAsEmpty(text: string): string {
  return /\S/.test(text) ? text : '';
}

function trimTrailingBlankLines(text: string): string {
  let lineBreakPos = text.length;
  let index = text.length - 1;
  while (index >= 0) {
    const code = text.charCodeAt(index);
    if (code === 10) {
      if (index > 0 && text.charCodeAt(index - 1) === 13) {
        lineBreakPos = index - 1;
        index -= 2;
      } else {
        lineBreakPos = index;
        index -= 1;
      }
      continue;
    }
    if (code === 13) {
      lineBreakPos = index;
      index -= 1;
      continue;
    }
    if (isWhitespaceCode(code)) {
      index -= 1;
      continue;
    }
    const trimmed = text.slice(0, lineBreakPos);
    return trimmed.indexOf('\r') >= 0 ? trimmed.replaceAll(/\r\n|\r/g, '\n') : trimmed;
  }
  return '';
}

function sameFinishedForm(left: FinishedThinkingForm, right: FinishedThinkingForm): boolean {
  if (left.kind === 'standalone' || right.kind === 'standalone') return left.kind === right.kind;
  return left.title === right.title;
}

function openedTitle(title: string, width: number): string {
  const dim = (text: string): string => currentTheme.fg('textDim', text);
  return renderHeaderContent({
    head: '  ',
    flex: { text: title, style: dim, keep: 'head' },
    tail: '',
  }, width);
}
