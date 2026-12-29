import { Text, truncateToWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import {
  Box,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { streamText } from '#/tui/utils/message-lines';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

import { bindPointerLook, POINTER_BACKGROUNDS } from '../truncated-header-line';
import { outcomeRows } from './outcome';
import { PREVIEW_LINES, WidthAwareDomBox, type ResultRenderer } from './types';

const DEFAULT_INDENT = 2;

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

interface ParsedContent {
  readonly plain: string;
  readonly nodes: readonly (Span | string)[] | undefined;
  readonly hardLines: readonly { readonly start: number; readonly end: number }[];
}

function splitPlainHardLines(
  plain: string,
): readonly { readonly start: number; readonly end: number }[] {
  const lines: { readonly start: number; readonly end: number }[] = [];
  const pattern = /\r\n|\r|\n/g;
  let start = 0;
  for (let match = pattern.exec(plain); match !== null; match = pattern.exec(plain)) {
    lines.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  lines.push({ start, end: plain.length });
  return lines;
}

function rowBoundaryInHardLine(
  line: string,
  wrapped: readonly string[],
  targetRow: number,
  edge: 'start' | 'end',
): number {
  let cursor = 0;
  for (let r = 0; r <= targetRow; r++) {
    const row = wrapped[r] ?? '';
    if (row.length === 0) {
      if (r === targetRow) return cursor;
      continue;
    }
    if (r > 0) {
      while (cursor < line.length && /^\s$/.test(line[cursor]!)) cursor++;
    }
    if (r === targetRow && edge === 'start') return cursor;
    for (let ri = 0; ri < row.length && cursor < line.length; ) {
      if (line[cursor] === '\t' && row.startsWith('   ', ri)) {
        cursor += 1;
        ri += 3;
      } else {
        cursor += 1;
        ri += 1;
      }
    }
    if (r === targetRow && edge === 'end') return cursor;
  }
  return cursor;
}

function sliceInlineNodes(
  nodes: readonly (Span | string)[],
  start: number,
  end: number,
): (Span | string)[] {
  const sliced: (Span | string)[] = [];
  let offset = 0;
  for (const node of nodes) {
    const text = typeof node === 'string' ? node : node.textContent;
    const nodeStart = offset;
    const nodeEnd = offset + text.length;
    offset = nodeEnd;
    if (nodeEnd <= start || nodeStart >= end) continue;
    const piece = text.slice(Math.max(0, start - nodeStart), Math.min(text.length, end - nodeStart));
    if (piece.length === 0) continue;
    if (typeof node === 'string') {
      sliced.push(piece);
    } else {
      const copy = new Span(piece);
      Object.assign(copy.style, node.style);
      if (node.href !== undefined) copy.href = node.href;
      sliced.push(copy);
    }
  }
  return sliced;
}

export class TruncatedOutputComponent extends WidthAwareDomBox {
  private readonly textComponent: Text;
  private cleaned = '';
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
  private parsedCache: ParsedContent | undefined;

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
    super();
    this.expanded = options.expanded;
    this.maxLines = options.maxLines ?? PREVIEW_LINES;
    this.indent = options.indent ?? DEFAULT_INDENT;
    this.expandHint = options.expandHint ?? true;
    this.tail = options.tail ?? false;
    this.isError = options.isError ?? false;
    this.successColor = options.color ?? 'textDim';
    this.textComponent = new Text('', this.indent, 0);
    this.setOutput(output);
  }

  setOutput(output: string): void {
    this.cleaned = trimTrailingEmptyLines(output.split('\n')).join('\n');
    this.textComponent.setText(currentTheme.fg(this.isError ? 'error' : this.successColor, this.cleaned));
    this.invalidate();
  }

  protected override onInvalidate(): void {
    this.renderCache = undefined;
    this.measuredRowsCache = undefined;
    this.parsedCache = undefined;
    this.textComponent.invalidate();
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

  private getParsedContent(): ParsedContent {
    if (this.parsedCache !== undefined) return this.parsedCache;
    const tone: keyof ColorPalette = this.isError ? 'error' : this.successColor;
    if (this.cleaned.includes('\u001B')) {
      const nodes = spansFromAnsi(currentTheme.fg(tone, this.cleaned));
      const plain = nodes.map((node) => (typeof node === 'string' ? node : node.textContent)).join('');
      this.parsedCache = { plain, nodes, hardLines: splitPlainHardLines(plain) };
    } else {
      this.parsedCache = {
        plain: this.cleaned,
        nodes: undefined,
        hardLines: splitPlainHardLines(this.cleaned),
      };
    }
    return this.parsedCache;
  }

  private buildContentBlock(range?: readonly [start: number, end: number]): TextBlock {
    const parsed = this.getParsedContent();
    const start = range?.[0] ?? 0;
    const end = range?.[1] ?? parsed.plain.length;
    const block = new TextBlock();
    const tone: keyof ColorPalette = this.isError ? 'error' : this.successColor;
    if (parsed.nodes !== undefined) {
      block.append(...sliceInlineNodes(parsed.nodes, start, end));
    } else {
      block.style.color = themeColor(tone);
      block.textContent = parsed.plain.slice(start, end);
    }
    return block;
  }

  private contentWidthAt(width: number): number {
    const safe = Math.max(1, width);
    const paddingX = Math.min(this.indent, Math.max(0, Math.floor((safe - 1) / 2)));
    return Math.max(1, safe - paddingX * 2);
  }

  private measureVisualRows(width: number): number {
    const parsed = this.getParsedContent();
    if (parsed.plain.trim().length === 0) return 0;
    const contentWidth = this.contentWidthAt(width);
    if (this.measuredRowsCache?.contentWidth === contentWidth) {
      return this.measuredRowsCache.rows;
    }
    const rows = wrapTextWithAnsi(parsed.plain.replaceAll('\t', '   '), contentWidth).length;
    this.measuredRowsCache = { contentWidth, rows };
    return rows;
  }

  private sliceVisibleRange(width: number): readonly [start: number, end: number] {
    const { plain, hardLines } = this.getParsedContent();
    const contentWidth = this.contentWidthAt(width);
    let usedRows = 0;
    for (let step = 0; step < hardLines.length; step++) {
      const index = this.tail ? hardLines.length - 1 - step : step;
      const { start, end } = hardLines[index]!;
      const line = plain.slice(start, end);
      const wrapped = wrapTextWithAnsi(line.replaceAll('\t', '   '), contentWidth);
      if (usedRows + wrapped.length < this.maxLines) {
        usedRows += wrapped.length;
        continue;
      }
      if (usedRows + wrapped.length === this.maxLines) {
        return this.tail ? [start, plain.length] : [0, end];
      }
      const keepRows = this.maxLines - usedRows;
      return this.tail
        ? [start + rowBoundaryInHardLine(line, wrapped, wrapped.length - keepRows, 'start'), plain.length]
        : [0, start + rowBoundaryInHardLine(line, wrapped, keepRows - 1, 'end')];
    }
    return [0, plain.length];
  }

  protected override populateDomBox(box: Box, width: number): void {
    const parsed = this.getParsedContent();
    if (parsed.plain.trim().length === 0) {
      this.truncatedAtLastRender = false;
      box.replaceChildren();
      return;
    }
    if (this.expanded) {
      const shown = box.children[0]?.children[0];
      if (parsed.nodes === undefined && shown instanceof TextBlock) {
        streamText(shown, parsed.plain);
        return;
      }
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
    const range = this.sliceVisibleRange(width);
    const clipBox = new Box();
    Object.assign(clipBox.style, {
      paddingLeft: this.indent,
      paddingRight: this.indent,
      minHeight: range[0] === range[1] ? 1 : undefined,
      maxHeight: this.maxLines,
    });
    clipBox.append(this.buildContentBlock(range));

    if (this.tail) {
      const hintRow = buildExpandHintRow(
        this.indent,
        t({
          en: `… (${String(remaining)} earlier lines)`,
          zh: `… 前面还有 ${String(remaining)} 行`,
        }),
        this.expandHint,
      );
      box.replaceChildren(hintRow, clipBox);
      return;
    }
    const hintText = this.expandHint
      ? t({
          en: `… (${String(remaining)} more lines, ctrl+o to expand)`,
          zh: `… 还有 ${String(remaining)} 行（ctrl+o 展开）`,
        })
      : t({ en: `… (${String(remaining)} more lines)`, zh: `… 还有 ${String(remaining)} 行` });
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
        this.renderHint(
          width,
          t({
            en: `… (${String(remaining)} earlier lines)`,
            zh: `… 前面还有 ${String(remaining)} 行`,
          }),
        ),
        ...shown,
      ];
    }

    const shown = contentLines.slice(0, this.maxLines);
    const hint = this.expandHint
      ? t({
          en: `… (${String(remaining)} more lines, ctrl+o to expand)`,
          zh: `… 还有 ${String(remaining)} 行（ctrl+o 展开）`,
        })
      : t({ en: `… (${String(remaining)} more lines)`, zh: `… 还有 ${String(remaining)} 行` });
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
