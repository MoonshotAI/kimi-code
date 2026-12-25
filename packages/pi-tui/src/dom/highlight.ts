import { isImageLine } from "../terminal-image.ts";
import { AnsiComponentElement, renderedSymbol } from "./ansi-component-element.ts";
import type { CellBuffer } from "./cell-buffer.ts";
import { forEachVisibleChild, type TuiDocument } from "./document.ts";
import { Box, type Element, layoutSymbol, type Rect } from "./element.ts";
import { Image } from "./image.ts";
import { inDocumentFrame, selectableText, TextBlock, textSweepSymbol } from "./text.ts";

/**
 * Text of a leaf that a highlight covers, wherever the leaf is laid out: UTF-16 offsets into the text of a TextBlock, or
 * columns of one of the lines an AnsiComponentElement shows or of the alt text of an Image.
 */
export interface HighlightRange {
	/** The index of the line among the lines the leaf shows; -1 for a TextBlock. */
	readonly line: number;
	readonly start: number;
	readonly end: number;
	/** The cell attributes the range adds to the cells of its text. */
	attrs: number;
}

/** The ranges each document highlights, by the leaf they are in. */
const highlights = new WeakMap<TuiDocument, ReadonlyMap<Element, readonly HighlightRange[]>>();

/**
 * Sets the ranges the document highlights, replacing the ones it highlighted before; undefined for none. The ranges of
 * a leaf come in the order of its text, as the matches of a search do: by offset in a TextBlock, by line and then
 * column in other leaves.
 */
export function setHighlights(
	document: TuiDocument,
	ranges: ReadonlyMap<Element, readonly HighlightRange[]> | undefined,
): void {
	if (ranges && ranges.size > 0) highlights.set(document, ranges);
	else highlights.delete(document);
}

/**
 * Adds the attributes of the document's highlights to the cells where the main tree shows their text, as paintTree
 * paints it, so that what is painted over the tree after them, such as a scroll bar, covers them too. Text that does
 * not show, such as text cut off by an ellipsis or an image line, keeps its cells as they are.
 */
export function paintHighlights(document: TuiDocument, buffer: CellBuffer): void {
	const ranges = highlights.get(document);
	if (!ranges) return;
	const { root } = document;
	const { rect } = root[layoutSymbol];
	const paint: Paint = { ranges, buffer };
	inDocumentFrame(document[textSweepSymbol], () => forEachVisibleChild(root, rect, rect, rect, paintLeaf, paint));
}

interface Paint {
	readonly ranges: ReadonlyMap<Element, readonly HighlightRange[]>;
	readonly buffer: CellBuffer;
}

function paintLeaf(element: Element, rect: Rect, clip: Rect, bound: Rect, paint: Paint): void {
	if (element instanceof Box) {
		forEachVisibleChild(element, rect, clip, bound, paintLeaf, paint);
		return;
	}
	const ranges = paint.ranges.get(element);
	if (!ranges) return;
	if (element instanceof TextBlock) paintText(element, ranges, rect, clip, paint);
	else if (element instanceof AnsiComponentElement) paintLines(element, ranges, rect, clip, paint);
	else if (element instanceof Image) paintCells(element, ranges, 0, rect.x, rect.y, clip, paint);
}

/** Paints the ranges over the graphemes of a TextBlock, at the cells paintText puts them in. */
function paintText(block: TextBlock, ranges: readonly HighlightRange[], rect: Rect, clip: Rect, paint: Paint): void {
	const { layout } = selectableText(block, true);
	if (layout.text === "") return;
	const ellipsis = block[layoutSymbol].style.textOverflow === "ellipsis";
	const endLine = Math.min(layout.lines.length, clip.y + clip.height - rect.y);
	let index = Math.max(0, clip.y - rect.y);
	if (index >= endLine) return;
	const firstStart = layout.lines[index]!.start;
	// Ranges before this one end before the text the view shows; the walk below passes each range once.
	let next = firstRange(ranges, (range) => range.end > firstStart);
	for (; index < endLine && next < ranges.length; index++) {
		const line = layout.lines[index]!;
		if (ranges[next]!.start >= line.end) continue;
		const cut = ellipsis && line.width > rect.width ? rect.width - 1 : Number.POSITIVE_INFINITY;
		const y = rect.y + index;
		let x = 0;
		for (let grapheme = layout.graphemeIndexAt(line.start); layout.graphemeStart(grapheme) < line.end; grapheme++) {
			const width = layout.graphemeWidth(grapheme);
			if (width === 0) continue;
			if (x + width > cut) break;
			const offset = layout.graphemeStart(grapheme);
			while (next < ranges.length && ranges[next]!.end <= offset) next++;
			for (let covering = next; covering < ranges.length && ranges[covering]!.start <= offset; covering++) {
				addAttrs(paint.buffer, block, y, rect.x + x, width, clip, ranges[covering]!.attrs);
			}
			x += width;
		}
	}
}

/** Paints the ranges over the rows of the lines an AnsiComponentElement shows, leaving image lines as they are. */
function paintLines(
	leaf: AnsiComponentElement,
	ranges: readonly HighlightRange[],
	rect: Rect,
	clip: Rect,
	paint: Paint,
): void {
	const { lines, lineOffset } = leaf[renderedSymbol];
	const count = Math.max(0, Math.min(rect.height, lines.length - lineOffset));
	const last = Math.min(count, clip.y + clip.height - rect.y);
	let shown = Math.max(0, clip.y - rect.y);
	const firstLine = lineOffset + shown;
	let next = firstRange(ranges, (range) => range.line >= firstLine);
	for (; shown < last && next < ranges.length; shown++) {
		const line = lineOffset + shown;
		const first = next;
		while (next < ranges.length && ranges[next]!.line === line) next++;
		if (isImageLine(lines[line]!)) continue;
		for (let index = first; index < next; index++) {
			const range = ranges[index]!;
			addAttrs(paint.buffer, leaf, rect.y + shown, rect.x + range.start, range.end - range.start, clip, range.attrs);
		}
	}
}

function paintCells(
	image: Image,
	ranges: readonly HighlightRange[],
	line: number,
	x: number,
	y: number,
	clip: Rect,
	paint: Paint,
): void {
	if (y < clip.y || y >= clip.y + clip.height) return;
	for (const range of ranges) {
		if (range.line !== line) continue;
		addAttrs(paint.buffer, image, y, x + range.start, range.end - range.start, clip, range.attrs);
	}
}

/** The index of the first range `follows`, which holds for every range after it too; the length for none. */
function firstRange(ranges: readonly HighlightRange[], follows: (range: HighlightRange) => boolean): number {
	let low = 0;
	let high = ranges.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (follows(ranges[middle]!)) high = middle;
		else low = middle + 1;
	}
	return low;
}

function addAttrs(
	buffer: CellBuffer,
	leaf: Element,
	y: number,
	x: number,
	width: number,
	clip: Rect,
	attrs: number,
): void {
	if (y < 0 || y >= buffer.height) return;
	const start = Math.max(x, clip.x, 0);
	const end = Math.min(x + width, clip.x + clip.width, buffer.width);
	const row = y * buffer.width;
	for (let cell = row + start; cell < row + end; cell++) {
		if (!buffer.paintedOver(cell, leaf)) buffer.attrs[cell]! |= attrs;
	}
}
