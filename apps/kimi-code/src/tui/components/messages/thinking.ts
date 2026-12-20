import { truncateToWidth, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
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
import { renderMessageLines, setBoxChildren } from '#/tui/utils/message-lines';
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
  private shownAnimation: string | undefined;
  private elapsed: Elapsed | undefined;
  private projectionVersion = 0;

  private readonly element = new Box();
  private readonly fullBox = new Box();
  private readonly headerBox = new Box();
  private readonly bodyRow = new Box();
  private readonly markerBlock = new TextBlock();
  private readonly bodyBlock = new TextBlock();
  private readonly foldedBox = new Box();
  private styledBodySource: string | undefined;
  private markerBulletShown: boolean | undefined;

  private detailRoot: Box | undefined;
  private detailTextBlock: TextBlock | undefined;
  private detailEmptyRow: Box | undefined;

  private wrappedCache: { width: number; source: string; styled: boolean; lines: string[] } | undefined;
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
    this.headerBox.append(
      new AnsiComponentElement({
        render: (width) => [this.renderHeaderLine(width)],
        invalidate: () => {},
      }),
    );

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

    this.foldedBox.style.userSelect = 'none';
    this.foldedBox.append(
      new AnsiComponentElement({
        render: (width) => this.renderFoldedLines(width),
        invalidate: () => {},
      }),
    );

    this.syncElement(true);
    if (mode === 'live') {
      this.startFrames();
    }
  }

  private markRenderDirty(): void {
    this.renderCache.clear();
    this.rowDetailCache = undefined;
  }

  invalidate(): void {
    this.markRenderDirty();
    this.wrappedCache = undefined;
    this.syncElement(true);
  }

  setText(text: string): void {
    const shown = blankAsEmpty(text);
    if (this.text === shown) return;
    this.text = shown;
    this.markRenderDirty();
    this.wrappedCache = undefined;
    this.syncElement(false);
  }

  private styled(text: string): string {
    return currentTheme.italicFg('textDim', text);
  }

  finalize(elapsed: Elapsed): void {
    this.elapsed = elapsed;
    this.projectionVersion += 1;
    this.mode = 'finalized';
    this.markRenderDirty();
    this.stopFrames();
    this.syncElement(false);
  }

  get thinkingElapsed(): Elapsed | undefined {
    return this.elapsed;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  dispose(): void {
    this.stopFrames();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.markRenderDirty();
    this.syncTreeChildren();
  }

  setFinishedForm(form: FinishedThinkingForm): void {
    if (sameFinishedForm(this.finishedForm, form)) return;
    this.finishedForm = form;
    this.markRenderDirty();
    this.syncElement(false);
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
    this.syncTreeChildren();
  }

  rowDetailElement(): Box {
    if (this.detailRoot === undefined) {
      this.detailRoot = new Box();
      this.detailTextBlock = new TextBlock();
      const empty = new Box();
      empty.style.height = 1;
      this.detailEmptyRow = empty;
      this.syncDetailElement();
    }
    return this.detailRoot;
  }

  [DOM_ELEMENT](): Box {
    return this.element;
  }

  render(width: number): string[] {
    if (width > 0) this.shownWidth = width;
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

  private bodySource(): string {
    return this.mode === 'live' || this.finishedForm.kind === 'opened'
      ? trimTrailingBlankLines(this.text)
      : this.text;
  }

  private syncElement(restyle: boolean): void {
    const showBullet =
      this.mode === 'finalized' && this.finishedForm.kind === 'standalone' && this.showMarker;
    if (restyle || this.markerBulletShown !== showBullet) {
      this.markerBulletShown = showBullet;
      this.markerBlock.replaceChildren(
        ...(showBullet ? spansFromAnsi(currentTheme.fg('textDim', STATUS_BULLET)) : [MESSAGE_INDENT]),
      );
    }

    const source = this.bodySource();
    if (restyle || this.styledBodySource !== source) {
      this.styledBodySource = source;
      this.bodyBlock.replaceChildren(...(source.length > 0 ? spansFromAnsi(this.styled(source)) : []));
    }

    if (this.detailRoot !== undefined) {
      this.syncDetailElement();
    }

    const hasHeader = this.mode === 'live' || this.finishedForm.kind === 'opened';
    setBoxChildren(
      this.fullBox,
      hasHeader ? (source.length > 0 ? [this.headerBox, this.bodyRow] : [this.headerBox]) : [this.bodyRow],
    );
    this.syncTreeChildren();
  }

  private syncDetailElement(): void {
    const root = this.detailRoot;
    const block = this.detailTextBlock;
    const empty = this.detailEmptyRow;
    if (root === undefined || block === undefined || empty === undefined) return;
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
    return !this.expanded && this.hidesLinesAt(width) ? this.foldedBox : this.fullBox;
  }

  private hidesLinesAt(width: number): boolean {
    if (this.mode === 'finalized' && this.finishedForm.kind === 'opened') return false;
    const threshold =
      this.mode === 'live'
        ? THINKING_PREVIEW_LINES
        : THINKING_PREVIEW_LINES + FINALIZED_FOLD_HINT_ROWS;
    const source = this.bodySource();
    if (source.length === 0) return false;
    if (countHardLines(source) > threshold) return true;
    const contentWidth = Math.max(1, width - MESSAGE_INDENT.length);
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
    const block = new TextBlock();
    block.append(...(styled ? spansFromAnsi(this.styled(source)) : [source]));
    const lines = renderElementToAnsiLines(block, contentWidth);
    this.wrappedCache = { width: contentWidth, source, styled, lines };
    return lines;
  }

  private renderHeaderLine(width: number): string {
    if (this.mode === 'live') {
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
      const streamed = this.wrappedLinesAt(contentWidth, this.bodySource());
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

  private startFrames(): void {
    if (this.ui === undefined || this.frameRequest !== undefined) return;
    this.sweep.start(performance.now(), true);
    this.frameRequest = this.ui.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.sweep.advance(time, visibleWidth(STATUS_BULLET + LIVE_LABEL), true);
    const shown = `${this.sweep.frameKey}|${String(shownSeconds(this.startedAtMs, Date.now()))}`;
    if (shown !== this.shownAnimation) {
      this.shownAnimation = shown;
      this.markRenderDirty();
      this.ui?.requestRender();
    }
    this.frameRequest = this.ui?.requestAnimationFrame(this.onFrame);
  };

  private stopFrames(): void {
    if (this.frameRequest === undefined) return;
    this.ui?.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }
}

function countHardLines(text: string): number {
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function blankAsEmpty(text: string): string {
  return /\S/.test(text) ? text : '';
}

function trimTrailingBlankLines(text: string): string {
  const lines = text.split(/\r\n|\r|\n/);
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? '').trim() === '') end--;
  return lines.slice(0, end).join('\n');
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
