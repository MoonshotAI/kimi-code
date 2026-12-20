import { Text, truncateToWidth, visibleWidth, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  renderElementToAnsiLines,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

import { bindPointerLook, POINTER_BACKGROUNDS } from '../truncated-header-line';
import { outcomeRows } from './outcome';
import type { CloneableDomComponent, ResultRenderer } from './types';
import { PREVIEW_LINES } from './types';

const DEFAULT_INDENT = 2;
const DEFAULT_DOM_WIDTH = 76;

export function trimTrailingEmptyLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0) {
    const line = lines[end - 1];
    if (line === undefined || line.length > 0) break;
    end--;
  }
  return lines.slice(0, end);
}

export function buildExpandHintRow(indent: number, hintText: string, interactive: boolean): Box {
  const hintBox = new Box();
  Object.assign(hintBox.style, { flexDirection: 'row', userSelect: 'none' });
  const blocks: TextBlock[] = [];
  if (indent > 0) {
    const indentBlock = new TextBlock(' '.repeat(indent));
    Object.assign(indentBlock.style, {
      width: indent,
      flexShrink: 0,
      textWrap: 'nowrap',
    });
    hintBox.append(indentBlock);
    blocks.push(indentBlock);
  }
  const hintBlock = new TextBlock(hintText);
  Object.assign(hintBlock.style, {
    flexGrow: 1,
    flexBasis: 0,
    textWrap: 'nowrap',
    textOverflow: 'ellipsis',
    dim: true,
  });
  hintBox.append(hintBlock);
  blocks.push(hintBlock);
  if (interactive) {
    bindPointerLook(hintBox, (look) => {
      const background = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
      for (const block of blocks) block.style.backgroundColor = background;
    });
  }
  return hintBox;
}

export class TruncatedOutputComponent implements Component, CloneableDomComponent {
  private textComponent: Text;
  private readonly cleaned: string;
  private readonly isError: boolean;
  private readonly successColor: keyof ColorPalette;
  private readonly expanded: boolean;
  private readonly maxLines: number;
  private readonly indent: number;
  private readonly expandHint: boolean;
  private readonly tail: boolean;
  private truncatedAtLastRender = false;
  private renderCache: { width: number; source: readonly string[]; lines: string[] } | undefined;
  private measuredRowsCache: { contentWidth: number; rows: number } | undefined;
  private domElement: Box | undefined;

  constructor(
    output: string,
    options: {
      expanded: boolean;
      isError: boolean | undefined;
      maxLines?: number;
      indent?: number;
      expandHint?: boolean;
      tail?: boolean;
      color?: keyof ColorPalette;
    },
  ) {
    this.expanded = options.expanded;
    this.maxLines = options.maxLines ?? PREVIEW_LINES;
    this.indent = options.indent ?? DEFAULT_INDENT;
    this.expandHint = options.expandHint ?? true;
    this.tail = options.tail ?? false;
    this.cleaned = trimTrailingEmptyLines(output.split('\n')).join('\n');
    this.isError = options.isError ?? false;
    this.successColor = options.color ?? 'textDim';
    this.textComponent = new Text(
      this.isError
        ? currentTheme.fg('error', this.cleaned)
        : currentTheme.fg(this.successColor, this.cleaned),
      this.indent,
      0,
    );
  }

  invalidate(): void {
    this.renderCache = undefined;
    this.measuredRowsCache = undefined;
    this.textComponent.invalidate();
    if (this.domElement !== undefined) {
      this.populateDomBox(this.domElement, this.domElement.getBoundingClientRect().width || DEFAULT_DOM_WIDTH);
    }
  }

  private renderHint(width: number, hint: string): string {
    const indentWidth = Math.min(this.indent, Math.max(0, width));
    const hintWidth = Math.max(0, width - indentWidth);
    return ' '.repeat(indentWidth) + currentTheme.dim(truncateToWidth(hint, hintWidth, '…'));
  }

  wasTruncated(): boolean {
    return this.truncatedAtLastRender;
  }

  wasTruncatedAt(width: number): boolean {
    return this.measureVisualRows(width) > this.maxLines + 1;
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      this.domElement = this.createDomElement();
    }
    return this.domElement;
  }

  createDomElement(width: number = DEFAULT_DOM_WIDTH): Box {
    const box = new Box();
    this.populateDomBox(box, width);
    return box;
  }

  private buildContentBlock(source: string = this.cleaned): TextBlock {
    const block = new TextBlock();
    const tone: keyof ColorPalette = this.isError ? 'error' : this.successColor;
    if (source.includes('\u001B')) {
      block.append(...spansFromAnsi(currentTheme.fg(tone, source)));
    } else {
      block.style.color = themeColor(tone);
      block.textContent = source;
    }
    return block;
  }

  private contentWidthAt(width: number): number {
    const safe = Math.max(1, width);
    const paddingX = Math.min(this.indent, Math.max(0, Math.floor((safe - 1) / 2)));
    return Math.max(1, safe - paddingX * 2);
  }

  private measureVisualRows(width: number): number {
    if (this.cleaned.trim().length === 0) return 0;
    const contentWidth = this.contentWidthAt(width);
    if (this.measuredRowsCache?.contentWidth === contentWidth) {
      return this.measuredRowsCache.rows;
    }
    const probe = new TextBlock(this.cleaned);
    const rows = renderElementToAnsiLines(probe, contentWidth).length;
    this.measuredRowsCache = { contentWidth, rows };
    return rows;
  }

  private sliceVisibleSource(width: number): string {
    const contentWidth = this.contentWidthAt(width);
    const hardLines = this.cleaned.split('\n');
    if (
      !this.cleaned.includes('\u001B') &&
      hardLines.every((line) => visibleWidth(line.replaceAll('\t', '   ')) <= contentWidth)
    ) {
      return (
        this.tail
          ? hardLines.slice(hardLines.length - this.maxLines)
          : hardLines.slice(0, this.maxLines)
      ).join('\n');
    }

    const rowsOf = (slice: string): number =>
      slice.length === 0 ? 0 : renderElementToAnsiLines(new TextBlock(slice), contentWidth).length;

    if (!this.tail) {
      let low = 1;
      let high = this.cleaned.length;
      let best = 1;
      while (low <= high) {
        const mid = (low + high) >>> 1;
        if (rowsOf(this.cleaned.slice(0, mid)) <= this.maxLines) {
          best = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      if (this.cleaned[best - 1] === '\n') best = Math.max(1, best - 1);
      return this.cleaned.slice(0, best);
    }

    let low = 0;
    let high = Math.max(0, this.cleaned.length - 1);
    let best = high;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (rowsOf(this.cleaned.slice(mid)) <= this.maxLines) {
        best = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    if (this.cleaned[best] === '\n') best = Math.min(this.cleaned.length, best + 1);
    return this.cleaned.slice(best);
  }

  private populateDomBox(box: Box, width: number): void {
    if (this.cleaned.trim().length === 0) {
      this.truncatedAtLastRender = false;
      box.replaceChildren();
      return;
    }
    if (this.expanded) {
      const contentBox = new Box();
      Object.assign(contentBox.style, { paddingLeft: this.indent, paddingRight: this.indent });
      contentBox.append(this.buildContentBlock());
      box.replaceChildren(contentBox);
      return;
    }
    const totalRows = this.measureVisualRows(width);
    this.truncatedAtLastRender = totalRows > this.maxLines + 1;
    if (!this.truncatedAtLastRender) {
      const contentBox = new Box();
      Object.assign(contentBox.style, { paddingLeft: this.indent, paddingRight: this.indent });
      contentBox.append(this.buildContentBlock());
      box.replaceChildren(contentBox);
      return;
    }
    const remaining = totalRows - this.maxLines;
    const clipBox = new Box();
    Object.assign(clipBox.style, {
      paddingLeft: this.indent,
      paddingRight: this.indent,
      maxHeight: this.maxLines,
    });
    clipBox.append(this.buildContentBlock(this.sliceVisibleSource(width)));

    if (this.tail) {
      const hintRow = buildExpandHintRow(
        this.indent,
        `… (${String(remaining)} earlier lines)`,
        this.expandHint,
      );
      box.replaceChildren(hintRow, clipBox);
      return;
    }
    const hintText = this.expandHint
      ? `… (${String(remaining)} more lines, ctrl+o to expand)`
      : `… (${String(remaining)} more lines)`;
    const hintRow = buildExpandHintRow(this.indent, hintText, this.expandHint);
    box.replaceChildren(clipBox, hintRow);
  }

  render(width: number): readonly string[] {
    const contentLines = this.textComponent.render(width);
    this.truncatedAtLastRender = contentLines.length > this.maxLines + 1;

    if (this.expanded || contentLines.length <= this.maxLines + 1) {
      return contentLines;
    }

    if (isRenderCacheEnabled() && this.renderCache?.width === width && this.renderCache.source === contentLines) {
      return this.renderCache.lines;
    }

    const lines = this.collapse(width, contentLines);
    if (isRenderCacheEnabled()) this.renderCache = { width, source: contentLines, lines };
    return lines;
  }

  private collapse(width: number, contentLines: readonly string[]): string[] {
    const remaining = contentLines.length - this.maxLines;
    if (this.tail) {
      const shown = contentLines.slice(contentLines.length - this.maxLines);
      return [
        this.renderHint(width, `… (${String(remaining)} earlier lines)`),
        ...shown,
      ];
    }

    const shown = contentLines.slice(0, this.maxLines);
    const hint = this.expandHint
      ? `… (${String(remaining)} more lines, ctrl+o to expand)`
      : `… (${String(remaining)} more lines)`;
    return [...shown, this.renderHint(width, hint)];
  }
}

export const renderTruncated: ResultRenderer = (_toolCall, result, ctx) => {
  if (!result.output) return [];
  if (!ctx.expanded && result.is_error !== true) return outcomeRows(result.output, 'first');
  return [
    new TruncatedOutputComponent(result.output, {
      expanded: ctx.expanded,
      isError: result.is_error ?? false,
    }),
  ];
};
