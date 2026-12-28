import { truncateToWidth, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  renderElementToAnsiLines,
  ResizeObserver,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { renderHeaderContent } from '#/tui/components/messages/truncated-header-line';
import { MESSAGE_INDENT, THINKING_PREVIEW_LINES } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { Elapsed } from '#/tui/types';
import { isWhitespaceCode, renderMessageLines, setBoxChildren } from '#/tui/utils/message-lines';
import { isRenderCacheEnabled, WidthRenderCache } from '#/tui/utils/render-cache';
import { elapsedLabel, elapsedSuffix, shownSeconds, TitleSweep } from './running-title';

const LIVE_LABEL: LocalizedText = { en: 'Thinking', zh: '正在思考' };
const FINALIZED_FOLD_HINT_ROWS = 1;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export type ThinkingRenderMode = 'live' | 'finalized';

export type FinishedThinkingForm =
  | { readonly kind: 'standalone' }
  | { readonly kind: 'opened'; readonly title: string };

interface ThinkingElements {
  readonly liveTitle: TextBlock;
  titleGlyphs: readonly Span[];
  readonly elapsed: Span;
  readonly openedHeader: Box;
  readonly openedTitle: TextBlock;
  readonly bodyLine: Box;
  readonly bullet: TextBlock;
  readonly bodyColumn: Box;
  readonly bodyClip: Box;
  readonly bodyText: TextBlock;
  readonly foldHintRow: Box;
  readonly foldHint: TextBlock;
}

export class ThinkingComponent extends Box implements DomComponent {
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
  private shownAnimation: string | undefined;
  private titleBackground: string | undefined;
  private elapsed: Elapsed | undefined;
  private projectionVersion = 0;

  private dom: ThinkingElements | undefined;
  private bodyObserver: ResizeObserver | undefined;
  private bodyRows = 0;

  private readonly lineFullBox = new Box();
  private readonly lineHeaderBox = new Box();
  private readonly lineBodyRow = new Box();
  private readonly lineMarkerBlock = new TextBlock();
  private readonly lineBodyBlock = new TextBlock();
  private readonly lineFoldedBox = new Box();
  private styledBodySource: string | undefined;
  private markerBulletShown: boolean | undefined;
  private bodyRestyle = true;
  private fullBoxDirty = true;

  private detailRoot: Box | undefined;
  private detailTextBlock: TextBlock | undefined;
  private detailEmptyRow: Box | undefined;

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
    super();
    this.text = blankAsEmpty(text);
    this.showMarker = showMarker;
    this.mode = mode;
    this.ui = ui;
    this.elapsed = mode === 'live' ? undefined : { known: false };

    this.lineHeaderBox.style.userSelect = 'none';
    this.lineHeaderBox.append(
      new AnsiComponentElement({
        render: (width) => [this.renderHeaderLine(width)],
        invalidate: () => {},
      }),
    );

    this.lineMarkerBlock.style.width = MESSAGE_INDENT.length;
    this.lineMarkerBlock.style.flexShrink = 0;
    this.lineMarkerBlock.style.userSelect = 'none';
    this.lineMarkerBlock.style.pointerEvents = 'none';
    const content = new Box();
    Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
    content.append(this.lineBodyBlock);
    this.lineBodyRow.style.flexDirection = 'row';
    this.lineBodyRow.append(this.lineMarkerBlock, content);

    this.lineFoldedBox.style.userSelect = 'none';
    this.lineFoldedBox.append(
      new AnsiComponentElement({
        render: (width) => this.renderFoldedLines(width),
        invalidate: () => {},
      }),
    );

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
    this.fullBoxDirty = true;
    if (this.dom === undefined) return;
    this.syncTitle(this.dom);
    if (this.mode === 'live') this.paintTitle(this.dom);
    this.syncFold(this.dom);
  }

  setText(text: string): void {
    const shown = blankAsEmpty(text);
    if (this.text === shown) return;
    this.text = shown;
    this.markRenderDirty();
    this.wrappedCache = undefined;
    this.liveTailCache = undefined;
    this.fullBoxDirty = true;
    this.syncViews();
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
    this.syncViews();
  }

  get thinkingElapsed(): Elapsed | undefined {
    return this.elapsed;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  dispose(): void {
    this.disposed = true;
    this.bodyObserver?.disconnect();
    this.stopFrames();
  }

  override connectedCallback(): void {
    if (this.dom !== undefined) this.bodyObserver?.observe(this.dom.bodyText);
    if (this.mode === 'live') this.scheduleFrame();
  }

  override disconnectedCallback(): void {
    this.bodyObserver?.disconnect();
    this.stopFrames();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.markRenderDirty();
    this.syncViews();
  }

  setFinishedForm(form: FinishedThinkingForm): void {
    if (sameFinishedForm(this.finishedForm, form)) return;
    this.finishedForm = form;
    this.markRenderDirty();
    this.fullBoxDirty = true;
    this.syncViews();
  }

  hasHiddenContent(): boolean {
    return this.isConnected ? this.hidesRows(this.bodyRows) : this.hidesLinesAt(this.shownWidth);
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  omitsExpandHint(): boolean {
    return true;
  }

  rowDetailElement(): Box {
    if (this.detailRoot === undefined) {
      this.detailRoot = new Box();
      this.detailTextBlock = new TextBlock();
      Object.assign(this.detailTextBlock.style, { italic: true, color: themeColor('textDim') });
      const empty = new Box();
      empty.style.height = 1;
      this.detailEmptyRow = empty;
    }
    this.syncDetailElement();
    return this.detailRoot;
  }

  [DOM_ELEMENT](): Box {
    this.dom ??= this.buildElement();
    if (this.mode === 'live') {
      this.scheduleFrame();
    }
    return this;
  }

  render(width: number): string[] {
    if (width > 0) this.shownWidth = width;
    if (this.mode === 'live') {
      this.standaloneRendered = true;
      this.scheduleFrame();
    }
    return this.renderCache.render(width, (safeWidth) => [
      '',
      ...renderMessageLines(this.formAt(safeWidth), safeWidth, MESSAGE_INDENT.length),
    ]);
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

  private buildElement(): ThinkingElements {
    const dom: ThinkingElements = {
      liveTitle: new TextBlock(),
      titleGlyphs: [],
      elapsed: new Span(),
      openedHeader: new Box(),
      openedTitle: new TextBlock(),
      bodyLine: new Box(),
      bullet: new TextBlock(),
      bodyColumn: new Box(),
      bodyClip: new Box(),
      bodyText: new TextBlock(),
      foldHintRow: new Box(),
      foldHint: new TextBlock(),
    };
    this.style.paddingTop = 1;
    const line = { textWrap: 'nowrap', textOverflow: 'ellipsis', userSelect: 'none' } as const;
    Object.assign(dom.liveTitle.style, line);
    dom.elapsed.style.dim = true;
    this.syncTitle(dom);
    Object.assign(dom.openedTitle.style, { ...line, color: themeColor('textDim') });
    dom.openedHeader.style.paddingLeft = MESSAGE_INDENT.length;
    dom.openedHeader.append(dom.openedTitle);
    dom.bullet.style.width = MESSAGE_INDENT.length;
    dom.bullet.style.flexShrink = 0;
    dom.bullet.style.userSelect = 'none';
    dom.bullet.style.pointerEvents = 'none';
    dom.bullet.style.color = themeColor('textDim');
    Object.assign(dom.bodyColumn.style, { flexGrow: 1, flexBasis: 0 });
    Object.assign(dom.bodyText.style, { flexShrink: 0, italic: true, color: themeColor('textDim') });
    dom.bodyClip.append(dom.bodyText);
    dom.bodyColumn.append(dom.bodyClip);
    dom.bodyLine.style.flexDirection = 'row';
    dom.bodyLine.append(dom.bullet, dom.bodyColumn);
    Object.assign(dom.foldHint.style, { ...line, dim: true });
    dom.foldHintRow.style.paddingLeft = MESSAGE_INDENT.length;
    dom.foldHintRow.append(dom.foldHint);
    this.append(dom.liveTitle, dom.openedHeader, dom.bodyLine, dom.foldHintRow);
    this.bodyObserver = new ResizeObserver(([entry]) => {
      if (entry !== undefined) this.bodyResized(dom, entry.contentRect.height);
    });
    if (this.isConnected) this.bodyObserver.observe(dom.bodyText);
    if (this.mode === 'live') this.paintTitle(dom);
    this.syncElement(dom);
    return dom;
  }

  private bodyResized(dom: ThinkingElements, rows: number): void {
    if (rows === this.bodyRows) return;
    this.bodyRows = rows;
    this.syncFold(dom);
  }

  private syncViews(): void {
    if (this.dom !== undefined) this.syncElement(this.dom);
    if (this.detailRoot !== undefined && (this.expanded || this.detailRoot.isConnected)) {
      this.syncDetailElement();
    }
  }

  private syncElement(dom: ThinkingElements): void {
    const live = this.mode === 'live';
    const opened = !live && this.finishedForm.kind === 'opened';
    const source = this.bodySource();
    dom.liveTitle.hidden = !live;
    dom.openedHeader.hidden = !opened;
    if (this.finishedForm.kind === 'opened') dom.openedTitle.textContent = this.finishedForm.title;
    dom.bodyLine.hidden = (live || opened) && source.length === 0;
    dom.bullet.textContent = !live && !opened && this.showMarker ? STATUS_BULLET : '';
    dom.bodyText.textContent = source;
    this.syncFold(dom);
  }

  private syncFold(dom: ThinkingElements): void {
    const live = this.mode === 'live';
    const folded = !this.expanded && this.hidesRows(this.bodyRows);
    dom.bodyClip.style.maxHeight = folded ? THINKING_PREVIEW_LINES : undefined;
    dom.bodyClip.style.justifyContent = live ? 'end' : undefined;
    dom.bodyClip.style.userSelect = folded ? 'none' : undefined;
    dom.foldHintRow.hidden = !folded || live;
    if (folded && !live) dom.foldHint.textContent = foldHint(this.bodyRows - THINKING_PREVIEW_LINES);
  }

  private syncTitle(dom: ThinkingElements): void {
    const title = STATUS_BULLET + t(LIVE_LABEL);
    if (title === dom.titleGlyphs.map((glyph) => glyph.textContent).join('')) return;
    dom.titleGlyphs = Array.from(GRAPHEMES.segment(title), ({ segment }) => new Span(segment));
    dom.liveTitle.replaceChildren(...dom.titleGlyphs, dom.elapsed);
  }

  private paintTitle(dom: ThinkingElements): void {
    this.titleBackground = currentTheme.terminalBackground();
    const colors = this.sweep.glyphColors(dom.titleGlyphs.map((glyph) => glyph.textContent));
    for (const [index, glyph] of dom.titleGlyphs.entries()) glyph.style.color = colors[index];
    dom.elapsed.textContent = elapsedLabel(this.startedAtMs, Date.now());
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

  private ensureFullBoxSynced(): Box {
    const showBullet =
      this.mode === 'finalized' && this.finishedForm.kind === 'standalone' && this.showMarker;
    if (this.bodyRestyle || this.markerBulletShown !== showBullet) {
      this.markerBulletShown = showBullet;
      this.lineMarkerBlock.replaceChildren(
        ...(showBullet ? spansFromAnsi(currentTheme.fg('textDim', STATUS_BULLET)) : [MESSAGE_INDENT]),
      );
    }

    const source = this.bodySource();
    if (this.bodyRestyle || this.styledBodySource !== source) {
      this.styledBodySource = source;
      this.lineBodyBlock.replaceChildren(...(source.length > 0 ? spansFromAnsi(this.styled(source)) : []));
    }
    this.bodyRestyle = false;

    if (this.fullBoxDirty) {
      this.fullBoxDirty = false;
      const hasHeader = this.mode === 'live' || this.finishedForm.kind === 'opened';
      setBoxChildren(
        this.lineFullBox,
        hasHeader
          ? source.length > 0
            ? [this.lineHeaderBox, this.lineBodyRow]
            : [this.lineHeaderBox]
          : [this.lineBodyRow],
      );
    }
    return this.lineFullBox;
  }

  private syncDetailElement(): void {
    const root = this.detailRoot;
    const block = this.detailTextBlock;
    const empty = this.detailEmptyRow;
    if (root === undefined || block === undefined || empty === undefined) return;
    block.textContent = this.text;
    setBoxChildren(root, [this.text.length > 0 ? block : empty]);
  }

  private formAt(width: number): Box {
    return !this.expanded && this.hidesLinesAt(width) ? this.lineFoldedBox : this.ensureFullBoxSynced();
  }

  private hidesRows(rows: number): boolean {
    if (this.mode === 'finalized' && this.finishedForm.kind === 'opened') return false;
    return rows > this.foldThreshold();
  }

  private foldThreshold(): number {
    return this.mode === 'live' ? THINKING_PREVIEW_LINES : THINKING_PREVIEW_LINES + FINALIZED_FOLD_HINT_ROWS;
  }

  private hidesLinesAt(width: number): boolean {
    if (this.mode === 'finalized' && this.finishedForm.kind === 'opened') return false;
    const threshold = this.foldThreshold();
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
        paint(t(LIVE_LABEL), visibleWidth(STATUS_BULLET)) +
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
    const hint = foldHint(contentLines.length - THINKING_PREVIEW_LINES);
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
    if (!this.isConnected && !this.standaloneRendered) return;
    this.sweep.advance(time, visibleWidth(STATUS_BULLET + t(LIVE_LABEL)), true);
    const shown = `${this.sweep.frameKey}|${String(shownSeconds(this.startedAtMs, Date.now()))}`;
    if (shown !== this.shownAnimation) {
      this.shownAnimation = shown;
      this.markRenderDirty();
      if (this.dom !== undefined) this.paintTitle(this.dom);
      this.ui?.requestRender();
    } else if (this.dom !== undefined && this.titleBackground !== currentTheme.terminalBackground()) {
      this.paintTitle(this.dom);
    }
    this.scheduleFrame();
  };

  private stopFrames(): void {
    if (this.frameRequest === undefined) return;
    this.ui?.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }
}

function foldHint(remaining: number): string {
  return t({
    en: `… (${String(remaining)} more lines, ctrl+o to expand)`,
    zh: `… 还有 ${String(remaining)} 行（ctrl+o 展开）`,
  });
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
