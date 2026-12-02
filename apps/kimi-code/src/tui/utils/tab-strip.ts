/**
 * Shared tab strip renderer for tabbed dialogs (model selector, plugin
 * marketplace, …). The active tab is filled with the brand background, inactive
 * tabs are muted — matching the AskUserQuestion dialog. See
 * .agents/skills/write-tui/DESIGN.md §5.
 *
 * When the strip is wider than the terminal, it scrolls to keep the active tab
 * visible, framed by `<`/`>` markers.
 */

import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import type { ColorPalette } from '#/tui/theme/colors';

export interface RenderTabStripOptions {
  readonly labels: readonly string[];
  readonly activeIndex: number;
  readonly width: number;
  readonly colors: ColorPalette;
}

export interface LayoutStyledTabStripOptions {
  readonly segments: readonly string[];
  readonly activeIndex: number;
  readonly width: number;
  readonly separator?: string;
  readonly styleMarker: (text: string) => string;
}

/** Where one tab sits in the rendered strip, in columns. */
export interface TabStripSpan {
  /** First column of the tab's cell (inclusive). */
  readonly start: number;
  /** Column just past the tab's cell (exclusive). */
  readonly end: number;
  /** Index of the tab in `labels`. */
  readonly index: number;
}

export interface TabStripLayout {
  readonly text: string;
  readonly spans: readonly TabStripSpan[];
}

/** Style one tab cell. Active and inactive cells have the same visible width so
 * switching never shifts the layout. */
function styleTab(label: string, isActive: boolean, colors: ColorPalette): string {
  const cell = ` ${label} `;
  return isActive
    ? chalk.bgHex(colors.primary).hex(colors.text).bold(cell)
    : chalk.hex(colors.textMuted)(cell);
}

/**
 * The strip and the columns each tab occupies. A tabbed dialog records the
 * spans as click targets so the pointer can switch tabs.
 *
 * `layoutStyledTabStrip` is the same layout over already-styled cells: a
 * dialog whose tabs carry an answered marker or a wider separator keeps the
 * clipping and the `<`/`>` scroll markers without restyling its cells here.
 * A marker's span points at the tab it reveals, so clicking it steps the
 * window exactly one tab.
 */
export function layoutStyledTabStrip(opts: LayoutStyledTabStripOptions): TabStripLayout {
  const { segments, activeIndex, width, separator = ' ', styleMarker } = opts;
  if (segments.length === 0) return { text: '', spans: [] };
  const separatorWidth = visibleWidth(separator);
  const segmentWidths = segments.map((segment) => visibleWidth(segment));

  const totalSegmentWidth = segmentWidths.reduce((sum, w) => sum + w, 0);
  const fullSeparatorWidth = Math.max(0, segments.length - 1) * separatorWidth;
  if (1 + totalSegmentWidth + fullSeparatorWidth <= width) {
    const spans: TabStripSpan[] = [];
    let column = 1;
    for (let i = 0; i < segments.length; i++) {
      const segmentWidth = segmentWidths[i] ?? 0;
      spans.push({ start: column, end: column + segmentWidth, index: i });
      column += segmentWidth + separatorWidth;
    }
    return { text: ' ' + segments.join(separator), spans };
  }

  // Scrolling needed. Find the widest window that contains activeIndex.
  const clampedActive = Math.max(0, Math.min(activeIndex, segments.length - 1));
  let start = clampedActive;
  let end = clampedActive + 1;
  let contentWidth = segmentWidths[clampedActive] ?? 0;

  const fits = (s: number, e: number, cw: number): boolean => {
    const needLeft = s > 0;
    const needRight = e < segments.length;
    const frameWidth = (needLeft ? 2 : 1) + (needRight ? 2 : 0);
    const separators = Math.max(0, e - s - 1) * separatorWidth;
    return cw + separators + frameWidth <= width;
  };

  while (true) {
    const leftW = start > 0 ? (segmentWidths[start - 1] ?? 0) : Infinity;
    const rightW = end < segments.length ? (segmentWidths[end] ?? 0) : Infinity;
    if (leftW === Infinity && rightW === Infinity) break;

    if (leftW <= rightW) {
      if (fits(start - 1, end, contentWidth + leftW)) {
        contentWidth += leftW;
        start--;
      } else if (fits(start, end + 1, contentWidth + rightW)) {
        contentWidth += rightW;
        end++;
      } else {
        break;
      }
    } else if (fits(start, end + 1, contentWidth + rightW)) {
      contentWidth += rightW;
      end++;
    } else if (fits(start - 1, end, contentWidth + leftW)) {
      contentWidth += leftW;
      start--;
    } else {
      break;
    }
  }

  const hasLeft = start > 0;
  const hasRight = end < segments.length;
  const leftWidth = hasLeft ? 2 : 1;
  const rightWidth = hasRight ? 2 : 0;
  const maxSingleWidth = Math.max(1, width - leftWidth - rightWidth);

  const spans: TabStripSpan[] = [];
  if (hasLeft && width >= 2) {
    spans.push({ index: start - 1, start: 0, end: 2 });
  }
  let column = leftWidth;
  const renderedSlice: string[] = [];
  for (let i = start; i < end; i++) {
    if (i > start) column += separatorWidth;
    const raw = segments[i] ?? '';
    const segment =
      end - start === 1 && (segmentWidths[i] ?? 0) > maxSingleWidth
        ? truncateToWidth(raw, maxSingleWidth)
        : raw;
    const segmentWidth = visibleWidth(segment);
    if (column < width) {
      spans.push({ index: i, start: column, end: Math.min(width, column + segmentWidth) });
    }
    column += segmentWidth;
    renderedSlice.push(segment);
  }
  if (hasRight && column < width) {
    spans.push({ index: end, start: column, end: Math.min(width, column + rightWidth) });
  }

  let strip = hasLeft ? styleMarker('< ') : ' ';
  strip += renderedSlice.join(separator);
  if (hasRight) strip += styleMarker(' >');
  return { text: strip, spans };
}

export function layoutTabStrip(opts: RenderTabStripOptions): TabStripLayout {
  const { labels, activeIndex, width, colors } = opts;
  return layoutStyledTabStrip({
    segments: labels.map((label, i) => styleTab(label, i === activeIndex, colors)),
    activeIndex,
    width,
    styleMarker: (text) => chalk.hex(colors.textMuted)(text),
  });
}

export function renderTabStrip(opts: RenderTabStripOptions): string {
  return layoutTabStrip(opts).text;
}
