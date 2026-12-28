import { wordAround } from "../alt-screen-selection.ts";
import { getKeybindings } from "../keybindings.ts";
import { decodePrintableKey, matchesKey } from "../keys.ts";
import { KillRing } from "../kill-ring.ts";
import {
	cjkBreakRegex,
	getGraphemeSegmenter,
	getWordSegmenter,
	graphemesOf,
	graphemeWidth,
	isWhitespaceChar,
	normalizeTerminalOutput,
	THAI_LAO_AM_REGEX,
} from "../utils.ts";
import { findWordBackward, findWordForward } from "../word-navigation.ts";
import type { ParsedLine } from "./ansi-line.ts";
import { backgroundOver, CellAttr, CONTINUATION, cellColor, SPACE, TRANSPARENT } from "./cell-buffer.ts";
import type { StyleColor } from "./color.ts";
import {
	type BoxStyle,
	bordersOf,
	boxAround,
	type CanvasHooks,
	type CharStyle,
	collapseSelectionSymbol,
	dispatchEvent,
	Element,
	EMPTY_RECT,
	ensureFreshLayout,
	hooksSymbol,
	hostOf,
	insetsOf,
	invalidateLayout,
	isFocusedElement,
	layoutSymbol,
	type PaintContext,
	type Rect,
	rendered,
	reportScrollAfterFrame,
	requestFocusReveal,
	revealFocus,
	rootOf,
	type ScrollMetrics,
	scrollMetricsSymbol,
	takeSelection,
} from "./element.ts";
import { type ElementEventMap, eventMap, TuiEvent, type TuiKeyboardEvent } from "./events.ts";
import { TAB_WIDTH, TEXT_ATTRIBUTES } from "./text.ts";

const graphemeSegmenter = getGraphemeSegmenter();
const wordSegmenter = getWordSegmenter();

export const handleKeySymbol = Symbol("pi-tui.dom.textControl.handleKey");
export const handlePasteSymbol = Symbol("pi-tui.dom.textControl.handlePaste");
export const pointerPressSymbol = Symbol("pi-tui.dom.textControl.pointerPress");
export const pointerDragSymbol = Symbol("pi-tui.dom.textControl.pointerDrag");
export const pointerReleaseSymbol = Symbol("pi-tui.dom.textControl.pointerRelease");
export const wheelScrollSymbol = Symbol("pi-tui.dom.textControl.wheelScroll");
export const userScrollSymbol = Symbol("pi-tui.dom.textControl.userScroll");

export interface TextControlStyle extends BoxStyle, CharStyle {
	/** The color of the placeholder. Without one it is drawn in the text color, dimmed. */
	placeholderColor?: StyleColor;
	/** The color of ghostText. Without one it is drawn in the text color, dimmed. */
	ghostTextColor?: StyleColor;
	/**
	 * Whether a TextArea always reserves the 1-column scrollbar gutter ("stable") or only when its content overflows
	 * vertically ("auto", the default). An Input never has a scrollbar.
	 */
	scrollbarGutter?: "auto" | "stable";
	/** Whether a turn of the wheel that the control cannot scroll by goes on to the views around it, as in a ScrollView. */
	overscrollBehavior?: "auto" | "contain";
}

/** Where a stretch of a control's text is on the screen; see TextControl.createValueRange(). */
export interface OpaqueRange {
	/** One rect for each row the text takes, in screen cells and one row high. Empty when the range covers no text. */
	getClientRects(): readonly Rect[];
	/** The smallest box around the text. A range without text has a box of width 0 where the caret would be. */
	getBoundingClientRect(): Rect;
}

export interface TextControlEventMap extends ElementEventMap {
	/**
	 * Sent when a TextArea scrolled by the wheel, its scroll bar or a drag, or to keep the caret in view. After an edit or
	 * a new size, the next frame scrolls to the caret, and the event comes after that frame. Unlike in a browser,
	 * assigning scrollTop sends none, and an Input sends none. Does not bubble.
	 */
	scroll: TuiEvent<TextControl, TextControl>;
	/** Sent when selectionStart, selectionEnd, or selectionDirection changes. Does not bubble. */
	selectionchange: TuiEvent<TextControl, TextControl>;
}

/**
 * A stretch of a TextArea's text with a style or a behavior of its own, such as a placeholder for pasted text. A
 * browser's textarea has none. It moves with the text around it. An edit that touches an atomic mark removes it, and
 * undo brings it back. A mark object does not change: read `marks` again after an edit.
 */
export interface TextAreaMark {
	readonly id: string;
	/** Offsets into `value`: from `start` up to, not including, `end`. */
	readonly start: number;
	readonly end: number;
	/** Whether the caret, a deletion and a selection take the marked text as one character. */
	readonly atomic: boolean;
	/** Drawn over the control's own style. */
	readonly style?: CharStyle;
	/** What getExpandedValue(), copy and cut give in place of the marked text. */
	readonly expandedText?: string;
}

/** A mark to add; see TextAreaMark. */
export interface TextAreaMarkInit {
	/** Replaces the mark that has the same id. Without one the mark gets an id of its own. */
	id?: string;
	start: number;
	end: number;
	/** Defaults to false. */
	atomic?: boolean;
	style?: CharStyle;
	expandedText?: string;
}

/** A character, at offsets into the line it is in, or into the whole text when a TextRow has it. */
interface GraphemeInfo {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	readonly width: number;
	readonly isWhitespace: boolean;
	readonly isCjk: boolean;
}

interface VisualRow {
	readonly start: number;
	readonly end: number;
	readonly width: number;
	readonly hardBreak: boolean;
}

/**
 * A line of the text, without the newline that ends it. Its offsets count from its own start, so that an edit of other
 * lines leaves it as it is, with the rows it wraps to.
 */
class TextLine {
	readonly graphemes: readonly GraphemeInfo[];
	readonly length: number;
	readonly width: number;
	private readonly unwrapped: readonly VisualRow[];
	/** The rows for two widths, as each layout of a text that overflows asks for those with and without a scroll bar. */
	private wrapped: readonly { readonly width: number; readonly rows: readonly VisualRow[] }[] = [];

	constructor(graphemes: readonly GraphemeInfo[], length: number) {
		let width = 0;
		for (const grapheme of graphemes) width += grapheme.width;
		this.graphemes = graphemes;
		this.length = length;
		this.width = width;
		this.unwrapped = [{ start: 0, end: length, width, hardBreak: true }];
	}

	/** The rows in `maxWidth` columns, with the atomic marks in the line at offsets into it. */
	rowsIn(maxWidth: number, atomicMarks: readonly OffsetRange[]): readonly VisualRow[] {
		if (this.width <= maxWidth) return this.unwrapped;
		if (atomicMarks.length > 0) return wrapLine(this, maxWidth, atomicMarks);
		const known = this.wrapped.find((entry) => entry.width === maxWidth);
		if (known) return known.rows;
		const rows = wrapLine(this, maxWidth, atomicMarks);
		this.wrapped = [{ width: maxWidth, rows }, ...this.wrapped.slice(0, 1)];
		return rows;
	}
}

interface SegmentedText {
	readonly text: string;
	readonly masked: boolean;
	readonly lines: readonly TextLine[];
	/** Where each line starts in the text. */
	readonly starts: readonly number[];
	readonly maxLineWidth: number;
}

interface ControlLayout {
	readonly width: number;
	readonly marks: readonly TextAreaMark[];
	readonly segmented: SegmentedText;
	/** The rows of each line, at offsets into that line. */
	readonly lineRows: readonly (readonly VisualRow[])[];
	/** How many rows come before each line. */
	readonly firstRows: readonly number[];
	readonly rowCount: number;
}

/** A row of a layout with its characters, at offsets into the whole text. */
interface TextRow extends VisualRow {
	readonly graphemes: readonly GraphemeInfo[];
}

/** The rows that a layout gave the text, and the columns and rows of the control's content box that show them. */
interface ShownLayout {
	readonly layout: ControlLayout;
	readonly width: number;
	readonly height: number;
}

interface TextSnapshot {
	readonly value: string;
	readonly anchor: number;
	readonly focus: number;
	readonly marks: readonly TextAreaMark[];
}

interface CellStyle {
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
}

const PLAIN_STYLE: CellStyle = { fg: 0, bg: 0, attrs: 0 };

function resolveCellStyle(base: CellStyle, style: CharStyle | undefined): CellStyle {
	if (!style) return base;
	let attrs = base.attrs;
	for (const [key, bit] of TEXT_ATTRIBUTES) {
		const value = style[key];
		if (value !== undefined) attrs = value ? attrs | bit : attrs & ~bit;
	}
	const fg = style.color === undefined ? base.fg : cellColor(style.color);
	const bg = style.backgroundColor === undefined ? base.bg : backgroundOver(cellColor(style.backgroundColor), base.bg);
	if (fg === base.fg && bg === base.bg && attrs === base.attrs) return base;
	return { fg, bg, attrs };
}

/** Where the caret is in the content box of a control. */
interface PaintedCaret {
	/** Its column in its row of the text, wherever that is scrolled to. */
	readonly column: number;
	readonly x: number;
	readonly y: number;
	/** Whether the control has the focus and is not scrolled away from it. */
	readonly visible: boolean;
	/** Whether an inverse cell stands for it, as the terminal's own cursor is hidden. */
	readonly drawn: boolean;
}

class ControlRowCells implements ParsedLine {
	width = 0;
	readonly chars: string[] = [];
	fg = new Uint32Array(0);
	bg = new Uint32Array(0);
	attrs = new Uint8Array(0);
	readonly links: string[] = [];
	readonly hrefs: string[] = [];
	readonly cursorColumn = null;

	reserve(width: number): void {
		if (width <= this.fg.length) return;
		const size = Math.max(width, this.fg.length * 2);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
	}

	set(x: number, char: string, fg: number, bg: number, attrs: number): void {
		this.chars[x] = char;
		this.fg[x] = fg;
		this.bg[x] = bg === 0 ? TRANSPARENT : bg;
		this.attrs[x] = attrs;
		this.links[x] = "";
		this.hrefs[x] = "";
	}

	writeGrapheme(x: number, maxX: number, grapheme: string, width: number, style: CellStyle, hasThaiAm: boolean): number {
		if (width <= 0) return 0;
		if (grapheme === "\t" || x < 0 || x + width > maxX) {
			for (let i = Math.max(0, x); i < Math.min(maxX, x + width); i++) {
				this.set(i, SPACE, style.fg, style.bg, style.attrs);
			}
			return width;
		}
		if (hasThaiAm && THAI_LAO_AM_REGEX.test(grapheme)) {
			let col = x;
			for (const part of graphemesOf(normalizeTerminalOutput(grapheme))) {
				const partWidth = graphemeWidth(part);
				if (partWidth === 0) continue;
				this.set(col, part, style.fg, style.bg, style.attrs);
				for (let c = 1; c < partWidth; c++) this.set(col + c, CONTINUATION, style.fg, style.bg, style.attrs);
				col += partWidth;
			}
			return width;
		}
		this.set(x, grapheme, style.fg, style.bg, style.attrs);
		for (let c = 1; c < width; c++) this.set(x + c, CONTINUATION, style.fg, style.bg, style.attrs);
		return width;
	}

	/** Inverts the character at `x`, or a blank after the `written` cells of the row, and returns how many it has then. */
	drawCaret(x: number, written: number, style: CellStyle): number {
		if (x >= written) {
			for (let fill = written; fill < x; fill++) this.set(fill, SPACE, style.fg, style.bg, 0);
			this.set(x, SPACE, style.fg, style.bg, style.attrs | CellAttr.Inverse);
			return x + 1;
		}
		this.attrs[x]! |= CellAttr.Inverse;
		for (let c = x + 1; c < written && this.chars[c] === CONTINUATION; c++) this.attrs[c]! |= CellAttr.Inverse;
		return written;
	}
}

function graphemeInfo(segment: string, start: number, masked: boolean): GraphemeInfo {
	const end = start + segment.length;
	if (masked) return { start, end, text: "•", width: 1, isWhitespace: false, isCjk: false };
	return {
		start,
		end,
		text: segment,
		width: segment === "\t" ? TAB_WIDTH : graphemeWidth(segment),
		isWhitespace: isWhitespaceChar(segment),
		isCjk: cjkBreakRegex.test(segment),
	};
}

/** Cuts a text into its lines, or takes it as one line whatever is in it. */
function segmentLines(text: string, masked: boolean, singleLine: boolean): TextLine[] {
	const lines: TextLine[] = [];
	let graphemes: GraphemeInfo[] = [];
	let start = 0;
	for (const { segment, index } of graphemeSegmenter.segment(text)) {
		if (segment === "\n" && !singleLine) {
			lines.push(new TextLine(graphemes, index - start));
			graphemes = [];
			start = index + 1;
		} else {
			graphemes.push(graphemeInfo(segment, index - start, masked));
		}
	}
	lines.push(new TextLine(graphemes, text.length - start));
	return lines;
}

function segmentHint(hint: string): TextLine {
	return segmentLines(hint, false, true)[0]!;
}

/** Segments a text, and takes the lines before and after what changed since `previous` from there. */
function segmentText(text: string, masked: boolean, singleLine: boolean, previous?: SegmentedText): SegmentedText {
	let lines: readonly TextLine[];
	if (!previous || singleLine) {
		lines = segmentLines(text, masked, singleLine);
	} else {
		const sameStart = sharedStart(previous.text, text);
		const sameEnd = sharedEnd(previous.text, text, Math.min(previous.text.length, text.length) - sameStart);
		const first = lastAtMost(previous.starts, sameStart);
		// A line is still the same when the newline before it is in what the texts end with alike.
		const after = lastAtMost(previous.starts, previous.text.length - sameEnd) + 1;
		const from = previous.starts[first]!;
		const to = text.length - (after < previous.lines.length ? previous.text.length - previous.starts[after]! + 1 : 0);
		const changed = segmentLines(text.slice(from, to), masked, singleLine);
		lines = previous.lines.slice(0, first).concat(changed, previous.lines.slice(after));
	}
	const starts: number[] = [];
	let start = 0;
	let maxLineWidth = 0;
	for (const line of lines) {
		starts.push(start);
		start += line.length + 1;
		if (line.width > maxLineWidth) maxLineWidth = line.width;
	}
	return { text, masked, lines, starts, maxLineWidth };
}

/** How many characters two texts start with alike. It compares slices, as going by character is slow in a long text. */
function sharedStart(a: string, b: string): number {
	const length = Math.min(a.length, b.length);
	let same = 0;
	for (let step = 4096; step >= 1; step /= 8) {
		while (same + step <= length && a.slice(same, same + step) === b.slice(same, same + step)) same += step;
	}
	return same;
}

/** How many characters two texts end with alike, up to `limit`. */
function sharedEnd(a: string, b: string, limit: number): number {
	let same = 0;
	const alike = (count: number): boolean =>
		a.slice(a.length - count, a.length - same) === b.slice(b.length - count, b.length - same);
	for (let step = 4096; step >= 1; step /= 8) {
		while (same + step <= limit && alike(same + step)) same += step;
	}
	return same;
}

/** The index of the last number that is not above `value`, in an ascending list that starts with 0. */
function lastAtMost(ascending: readonly number[], value: number): number {
	let low = 0;
	let high = ascending.length;
	while (high - low > 1) {
		const mid = (low + high) >>> 1;
		if (ascending[mid]! <= value) low = mid;
		else high = mid;
	}
	return low;
}

/** A hint as it shows in `width` columns: all of it, or as much as leaves room for the … that ends it. */
function cutHint(hint: string, width: number): string {
	let used = 0;
	let end = 0;
	for (const grapheme of segmentHint(hint).graphemes) {
		used += grapheme.width;
		if (used < width) end = grapheme.end;
	}
	return used <= width ? hint : `${hint.slice(0, end)}…`;
}

interface WrapUnit {
	readonly start: number;
	readonly end: number;
	readonly width: number;
	readonly isWhitespace: boolean;
	readonly isCjk: boolean;
	readonly isAtomic: boolean;
	readonly subUnits?: readonly GraphemeInfo[];
}

function wrapUnitsToRows(units: readonly WrapUnit[], lineStart: number, lineEnd: number, maxWidth: number): VisualRow[] {
	if (units.length === 0 || maxWidth <= 0) {
		return [{ start: lineStart, end: lineEnd, width: 0, hardBreak: true }];
	}
	let totalWidth = 0;
	for (const unit of units) totalWidth += unit.width;
	if (totalWidth <= maxWidth) {
		return [{ start: lineStart, end: lineEnd, width: totalWidth, hardBreak: true }];
	}

	const rows: VisualRow[] = [];
	let chunkStart = lineStart;
	let currentWidth = 0;
	let wrapOppOffset = -1;
	let wrapOppWidth = 0;

	for (let i = 0; i < units.length; i++) {
		const unit = units[i]!;
		const uWidth = unit.width;

		if (currentWidth + uWidth > maxWidth) {
			if (wrapOppOffset >= 0 && currentWidth - wrapOppWidth + uWidth <= maxWidth) {
				rows.push({ start: chunkStart, end: wrapOppOffset, width: wrapOppWidth, hardBreak: false });
				chunkStart = wrapOppOffset;
				currentWidth -= wrapOppWidth;
			} else if (chunkStart < unit.start) {
				rows.push({ start: chunkStart, end: unit.start, width: currentWidth, hardBreak: false });
				chunkStart = unit.start;
				currentWidth = 0;
			}
			wrapOppOffset = -1;
		}

		if (uWidth > maxWidth && unit.subUnits && unit.subUnits.length > 1) {
			const subWrapUnits: WrapUnit[] = unit.subUnits.map((grapheme) => ({
				start: grapheme.start,
				end: grapheme.end,
				width: grapheme.width,
				isWhitespace: grapheme.isWhitespace,
				isCjk: grapheme.isCjk,
				isAtomic: false,
			}));
			const subRows = wrapUnitsToRows(subWrapUnits, unit.start, unit.end, maxWidth);
			for (let j = 0; j < subRows.length - 1; j++) {
				const sr = subRows[j]!;
				rows.push({ start: sr.start, end: sr.end, width: sr.width, hardBreak: false });
			}
			const last = subRows[subRows.length - 1]!;
			chunkStart = last.start;
			currentWidth = last.width;
			wrapOppOffset = -1;
			continue;
		}

		currentWidth += uWidth;

		const next = units[i + 1];
		if (unit.isWhitespace && next && (next.isAtomic || !next.isWhitespace)) {
			wrapOppOffset = next.start;
			wrapOppWidth = currentWidth;
		} else if (!unit.isWhitespace && next && !next.isWhitespace) {
			if ((!unit.isAtomic && unit.isCjk) || (!next.isAtomic && next.isCjk)) {
				wrapOppOffset = next.start;
				wrapOppWidth = currentWidth;
			}
		}
	}

	rows.push({ start: chunkStart, end: lineEnd, width: currentWidth, hardBreak: true });
	return rows;
}

function wrapLine({ graphemes, length }: TextLine, maxWidth: number, atomicMarks: readonly OffsetRange[]): VisualRow[] {
	const units: WrapUnit[] = [];
	let mIdx = 0;
	for (let i = 0; i < graphemes.length; ) {
		const grapheme = graphemes[i]!;
		while (mIdx < atomicMarks.length && atomicMarks[mIdx]!.end <= grapheme.start) mIdx++;
		const mark = mIdx < atomicMarks.length ? atomicMarks[mIdx] : undefined;
		if (mark && grapheme.start >= mark.start && grapheme.start < mark.end) {
			const sub: GraphemeInfo[] = [];
			let atomicWidth = 0;
			while (i < graphemes.length && graphemes[i]!.start < mark.end) {
				sub.push(graphemes[i]!);
				atomicWidth += graphemes[i]!.width;
				i++;
			}
			units.push({
				start: sub[0]!.start,
				end: sub[sub.length - 1]!.end,
				width: atomicWidth,
				isWhitespace: false,
				isCjk: false,
				isAtomic: true,
				subUnits: sub,
			});
		} else {
			units.push({
				start: grapheme.start,
				end: grapheme.end,
				width: grapheme.width,
				isWhitespace: grapheme.isWhitespace,
				isCjk: grapheme.isCjk,
				isAtomic: false,
			});
			i++;
		}
	}
	return wrapUnitsToRows(units, 0, length, maxWidth);
}

function buildControlLayout(
	segmented: SegmentedText,
	width: number,
	singleLine: boolean,
	marks: readonly TextAreaMark[],
): ControlLayout {
	const safeWidth = Math.max(1, width);
	const wrapWidth = singleLine ? Infinity : safeWidth;
	const atomicMarks = marks.filter((mark) => mark.atomic && mark.start < mark.end);
	const lineRows: (readonly VisualRow[])[] = [];
	const firstRows: number[] = [];
	let rowCount = 0;
	let nextMark = 0;
	for (let i = 0; i < segmented.lines.length; i++) {
		const line = segmented.lines[i]!;
		const start = segmented.starts[i]!;
		while (nextMark < atomicMarks.length && atomicMarks[nextMark]!.end <= start) nextMark++;
		const marksInLine: OffsetRange[] = [];
		for (let m = nextMark; m < atomicMarks.length && atomicMarks[m]!.start < start + line.length; m++) {
			marksInLine.push({ start: atomicMarks[m]!.start - start, end: atomicMarks[m]!.end - start });
		}
		const rows = line.rowsIn(wrapWidth, marksInLine);
		lineRows.push(rows);
		firstRows.push(rowCount);
		rowCount += rows.length;
	}
	return { width: safeWidth, marks, segmented, lineRows, firstRows, rowCount };
}

function rowAt({ segmented, lineRows, firstRows }: ControlLayout, index: number): TextRow | undefined {
	const line = lastAtMost(firstRows, index);
	const row = lineRows[line]![index - firstRows[line]!];
	if (!row) return undefined;
	const start = segmented.starts[line]!;
	const { graphemes } = segmented.lines[line]!;
	const inRow =
		row.end - row.start === segmented.lines[line]!.length
			? graphemes
			: graphemes.slice(findGraphemeIndex(graphemes, row.start), findGraphemeIndex(graphemes, row.end));
	if (start === 0) return { ...row, graphemes: inRow };
	return {
		...row,
		start: start + row.start,
		end: start + row.end,
		graphemes: inRow.map((grapheme) => ({ ...grapheme, start: start + grapheme.start, end: start + grapheme.end })),
	};
}

/** The character that `offset` is in or before, where a newline is one too; undefined at the end of the text. */
function characterAt({ text, lines, starts }: SegmentedText, offset: number): OffsetRange | undefined {
	const index = lastAtMost(starts, offset);
	const start = starts[index]!;
	const { graphemes, length } = lines[index]!;
	const grapheme = graphemes[findGraphemeIndex(graphemes, offset - start)];
	if (grapheme) return { start: start + grapheme.start, end: start + grapheme.end };
	return start + length < text.length ? { start: start + length, end: start + length + 1 } : undefined;
}

function findGraphemeIndex(graphemes: readonly GraphemeInfo[], offset: number): number {
	let low = 0;
	let high = graphemes.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (graphemes[mid]!.end <= offset) low = mid + 1;
		else high = mid;
	}
	return low;
}

function positionInLayout(layout: ControlLayout, offset: number): { line: number; column: number } {
	const { segmented, lineRows, firstRows } = layout;
	const index = lastAtMost(segmented.starts, offset);
	const inLine = offset - segmented.starts[index]!;
	const rows = lineRows[index]!;
	let rowIndex = 0;
	while (rowIndex < rows.length - 1 && inLine >= rows[rowIndex]!.end) rowIndex++;
	const row = rows[rowIndex]!;
	const { graphemes } = segmented.lines[index]!;
	let column = 0;
	for (let idx = findGraphemeIndex(graphemes, row.start); idx < graphemes.length; idx++) {
		const grapheme = graphemes[idx]!;
		if (grapheme.start >= row.end || grapheme.end > inLine) break;
		column += grapheme.width;
	}
	return { line: firstRows[index]! + rowIndex, column };
}

interface OffsetRange {
	readonly start: number;
	readonly end: number;
}

interface TextUnit extends OffsetRange {
	/** The part of it on the row, in columns. */
	readonly column: number;
	readonly width: number;
}

/** The character at a column of a row, or the whole atomic mark it belongs to; undefined beside the row's text. */
function unitInRow(row: TextRow, column: number, marks: readonly TextAreaMark[]): TextUnit | undefined {
	if (column < 0) return undefined;
	const { graphemes } = row;
	let x = 0;
	for (let idx = 0; idx < graphemes.length; idx++) {
		const grapheme = graphemes[idx]!;
		if (column >= x + grapheme.width) {
			x += grapheme.width;
			continue;
		}
		const mark = marks.find((entry) => entry.atomic && grapheme.start >= entry.start && grapheme.end <= entry.end);
		if (!mark) return { start: grapheme.start, end: grapheme.end, column: x, width: grapheme.width };
		for (let back = idx - 1; back >= 0 && graphemes[back]!.start >= mark.start; back--) x -= graphemes[back]!.width;
		let width = 0;
		for (let i = findGraphemeIndex(graphemes, mark.start); i < graphemes.length && graphemes[i]!.start < mark.end; i++) {
			width += graphemes[i]!.width;
		}
		return { start: mark.start, end: mark.end, column: x, width };
	}
	return undefined;
}

/**
 * The end of a character or an atomic mark that the caret goes to from a cell of a row: the nearer one of those that the
 * caret is drawn at on that row. In the middle of a mark that wraps, a row has neither, and Up and Down go on to the end
 * in their `direction`, or the caret would come back to where it was.
 */
function caretStop(row: VisualRow, unit: OffsetRange, nearEnd: boolean, direction: number): number {
	const startsHere = unit.start >= row.start;
	// After the last character of a row that wraps, the caret is drawn on the next row.
	const endsHere = unit.end < row.end || (unit.end === row.end && row.hardBreak);
	if (startsHere !== endsHere) return startsHere ? unit.start : unit.end;
	if (!startsHere && direction !== 0) return direction < 0 ? unit.start : unit.end;
	return nearEnd ? unit.end : unit.start;
}

/** The caret offset for a cell; `direction` is below 0 when the caret moves up to it, and above 0 when down. */
function offsetInLayout(
	layout: ControlLayout,
	visualLine: number,
	visualCol: number,
	marks: readonly TextAreaMark[],
	direction = 0,
): number {
	const row = rowAt(layout, Math.max(0, Math.min(layout.rowCount - 1, visualLine)))!;
	const column = Math.max(0, visualCol);
	const unit = unitInRow(row, column, marks);
	if (unit) return caretStop(row, unit, 2 * (column - unit.column) >= unit.width, direction);
	const last = row.graphemes.at(-1);
	if (!row.hardBreak && last) {
		for (const mark of marks) {
			if (mark.atomic && mark.start < last.start && last.start < mark.end) {
				return caretStop(row, mark, mark.start < row.start, direction);
			}
		}
		return last.start;
	}
	return row.end;
}

function logicalLineBounds(text: string, offset: number): { readonly start: number; readonly end: number } {
	let start = offset;
	while (start > 0 && text.charCodeAt(start - 1) !== 10) start--;
	let end = offset;
	while (end < text.length && text.charCodeAt(end) !== 10) end++;
	return { start, end };
}

function stripDisallowedControls(text: string, singleLine: boolean): string {
	const normalized = singleLine ? text.replace(/\r\n|\r|\n/g, "") : text.replace(/\r\n?/g, "\n");
	let clean = "";
	for (const ch of normalized) {
		const code = ch.charCodeAt(0);
		if (ch === "\t" || (!singleLine && ch === "\n") || (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f))) {
			clean += ch;
		}
	}
	return clean;
}

function hasWhitespaceText(text: string): boolean {
	for (const { segment } of graphemeSegmenter.segment(text)) {
		if (isWhitespaceChar(segment)) return true;
	}
	return false;
}

const EMPTY_MARKS: readonly TextAreaMark[] = Object.freeze([]);

/** Text that a kill took, with the atomic marks that were in it, at offsets into it. */
interface KilledText {
	readonly text: string;
	readonly marks: readonly TextAreaMark[];
}

function joinKilled(first: KilledText, second: KilledText): KilledText {
	const marks = second.marks.map((mark) => shiftMark(mark, first.text.length));
	return { text: first.text + second.text, marks: [...first.marks, ...marks] };
}

function shiftMark(mark: TextAreaMark, delta: number): TextAreaMark {
	return Object.freeze({ ...mark, start: mark.start + delta, end: mark.end + delta });
}

function finiteInt(value: number, fallback: number): number {
	if (Number.isNaN(value)) return fallback;
	if (!Number.isFinite(value)) return value > 0 ? 0x3fffffff : 0;
	return Math.floor(value);
}

/**
 * How far a row of text `width` columns wide scrolls sideways when asked for `scrollLeft`: no further than to show a
 * caret after the text, and then on to the start of a character, as half of one cannot be drawn.
 */
function scrollLeftWithin(layout: ControlLayout, width: number, scrollLeft: number): number {
	const row = rowAt(layout, 0)!;
	const left = Math.max(0, Math.min(scrollLeft, row.width + 1 - width));
	let column = 0;
	for (const grapheme of row.graphemes) {
		if (column >= left) break;
		if (column + grapheme.width > left && width >= grapheme.width) return column + grapheme.width;
		column += grapheme.width;
	}
	return left;
}

/**
 * What Input and TextArea share: editable text with a caret, a selection and an undo history. Keys and pastes edit the
 * text. A press takes the focus and places the caret, and a drag from it selects. A listener that cancels the keydown,
 * paste or pointerdown event stops what it would do.
 *
 * While a control has the focus, every ScrollView around it scrolls to its caret when the text or the caret changes, as
 * in a browser, and also when a new layout would take the caret out of view. A caret that the user scrolled away from
 * stays there until then.
 *
 * Offsets count UTF-16 code units of `value`, as in a browser. The caret and the ends of the selection never stand
 * inside a character or an atomic mark. Sizes and scroll positions are in cells.
 */
export abstract class TextControl extends Element {
	declare readonly [eventMap]: TextControlEventMap;
	declare readonly style: TextControlStyle;
	/** @internal */
	readonly [scrollMetricsSymbol]: ScrollMetrics = {
		contentWidth: 0,
		contentHeight: 0,
		viewportWidth: 0,
		viewportHeight: 0,
		dragged: undefined,
	};
	/** @internal */
	override readonly [hooksSymbol]: CanvasHooks = {
		measureWidth: (width) => this.measureWidth(width),
		measureHeight: (width) => this.measureHeight(width),
		beforeLayout: (rect) => this.beforeLayout(rect),
		paint: (context) => this.paint(context),
		tookFocus: () => this.takeSelectionIfShown(),
		scrollToCaret: () => this.scrollTextToCaret(),
		caretCell: () => this.caretCell(),
	};

	protected rawValue = "";
	private committedValue = "";
	private currentPlaceholder = "";
	private currentGhostText = "";
	protected anchorOffset = 0;
	protected focusOffset = 0;
	private notifiedAnchor = 0;
	private notifiedFocus = 0;
	protected currentScrollTop = 0;
	protected currentScrollLeft = 0;
	protected lastWrapWidth = 80;
	private segmented: SegmentedText | undefined;
	private cachedLayout: ControlLayout | undefined;
	/** What the last layout of the document gave the control. */
	private shown: ShownLayout | undefined;
	protected markList: readonly TextAreaMark[] = EMPTY_MARKS;
	private readonly undoStack: TextSnapshot[] = [];
	private readonly redoStack: TextSnapshot[] = [];
	private readonly killRing = new KillRing(joinKilled);
	private nextYankedMarkCounter = 0;
	private lastEditKind: "word" | "kill" | "yank" | "programmatic-range" | null = null;
	private yankStart = 0;
	private yankEnd = 0;
	private preferredColumn: number | null = null;
	private dragMode: "char" | "word" | "line" = "char";
	/** What the press took, which a drag from it always keeps selected. */
	private dragOrigin: OffsetRange = { start: 0, end: 0 };
	/** Where a press put the caret and at which cell of the text: a drag back to that cell selects nothing again. */
	private pressedCaret: { readonly line: number; readonly column: number; readonly offset: number } | undefined;
	/** Whether the next layout scrolls to the caret: after an edit, or when the caret moved while there was no layout. */
	private pendingCaretReveal = false;
	private readonly rowCells = new ControlRowCells();

	constructor() {
		super();
		this[layoutSymbol].focusable = true;
		this.addEventListener("focus", () => {
			this.committedValue = this.rawValue;
		});
		this.addEventListener("blur", () => {
			this.commitValueChange();
		});
	}

	protected abstract isSingleLine(): boolean;
	protected abstract isPassword(): boolean;

	/**
	 * The text. Assigning it puts the caret at the end, clears the undo history and a TextArea's marks, and sends no
	 * input or change event. Control characters are dropped, and in an Input newlines too.
	 */
	get value(): string {
		return this.rawValue;
	}

	set value(next: string) {
		const normalized = this.normalizeText(next);
		this.rawValue = normalized;
		this.committedValue = normalized;
		this.undoStack.length = 0;
		this.redoStack.length = 0;
		this.markList = EMPTY_MARKS;
		this.lastEditKind = null;
		this.placeSelection(normalized.length);
		this.textEdited();
		this.notifySelectionChange();
	}

	/** Shown while the value is empty. */
	get placeholder(): string {
		return this.currentPlaceholder;
	}

	set placeholder(next: string) {
		if (next === this.currentPlaceholder) return;
		this.currentPlaceholder = next;
		invalidateLayout(this)?.requestRender();
	}

	/**
	 * Suggested text drawn after the caret, while the caret is at the end of its row and nothing is selected. A browser
	 * has nothing like it. It is not part of the value, and only its first line shows, cut with … at the end of the row.
	 * In an empty control it replaces the placeholder while the control has the focus.
	 */
	get ghostText(): string {
		return this.currentGhostText;
	}

	set ghostText(next: string) {
		if (next === this.currentGhostText) return;
		this.currentGhostText = next;
		hostOf(this)?.requestRender();
	}

	/** Where the selection starts, or the caret. Unlike in a browser it is read-only: use setSelectionRange(). */
	get selectionStart(): number {
		return Math.min(this.anchorOffset, this.focusOffset);
	}

	/** Where the selection ends, or the caret. Read-only, as selectionStart is. */
	get selectionEnd(): number {
		return Math.max(this.anchorOffset, this.focusOffset);
	}

	/** The direction in which the selection was made: "forward", "backward", or "none" when collapsed. */
	get selectionDirection(): "forward" | "backward" | "none" {
		if (this.focusOffset < this.anchorOffset) return "backward";
		if (this.focusOffset > this.anchorOffset) return "forward";
		return "none";
	}

	/** Selects all text in the control. */
	select(): void {
		this.setSelectionRange(0, this.rawValue.length);
	}

	/** The rows a TextArea is scrolled by. The next layout brings what is set into range. An Input stays at 0. */
	get scrollTop(): number {
		ensureFreshLayout(this);
		return this.currentScrollTop;
	}

	set scrollTop(next: number) {
		if (this.isSingleLine()) return;
		this.pendingCaretReveal = false;
		const clamped = Math.max(0, finiteInt(next, this.currentScrollTop));
		if (clamped === this.currentScrollTop) return;
		this.currentScrollTop = clamped;
		invalidateLayout(this)?.requestRender();
	}

	/**
	 * The columns an Input is scrolled by. The next layout brings what is set into range. A TextArea wraps its lines and
	 * stays at 0.
	 */
	get scrollLeft(): number {
		ensureFreshLayout(this);
		return this.currentScrollLeft;
	}

	set scrollLeft(next: number) {
		if (!this.isSingleLine()) return;
		this.pendingCaretReveal = false;
		const clamped = Math.max(0, finiteInt(next, this.currentScrollLeft));
		if (clamped === this.currentScrollLeft) return;
		this.currentScrollLeft = clamped;
		invalidateLayout(this)?.requestRender();
	}

	/** The rows of the text, padding included, never less than clientHeight. */
	get scrollHeight(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		const metrics = this[scrollMetricsSymbol];
		return Math.max(0, Math.max(metrics.contentHeight, metrics.viewportHeight) - this.borderRows());
	}

	/** The columns of the widest row of the text, padding included, never less than clientWidth. */
	get scrollWidth(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		const metrics = this[scrollMetricsSymbol];
		return Math.max(0, Math.max(metrics.contentWidth, metrics.viewportWidth) - this.borderColumns());
	}

	/** The rows inside the border. */
	get clientHeight(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(0, this[scrollMetricsSymbol].viewportHeight - this.borderRows());
	}

	/** The columns inside the border, less the one a scroll bar takes. */
	get clientWidth(): number {
		ensureFreshLayout(this);
		if (this[layoutSymbol].rect === EMPTY_RECT || !rendered(this)) return 0;
		return Math.max(0, this[scrollMetricsSymbol].viewportWidth - this.borderColumns());
	}

	/**
	 * Selects the text between two offsets and scrolls its end into view; equal offsets place the caret. Unlike in a
	 * browser, a start after the end selects the text between them too.
	 */
	setSelectionRange(start: number, end: number, direction?: "forward" | "backward" | "none"): void {
		const safeStart = finiteInt(start, this.selectionStart);
		const safeEnd = finiteInt(end, safeStart);
		const low = Math.min(safeStart, safeEnd);
		const high = Math.max(safeStart, safeEnd);
		if (low === high) {
			this.moveSelection(this.snapOffset(low, 0));
		} else {
			const snappedLow = this.snapOffset(low, -1);
			const snappedHigh = this.snapOffset(high, 1);
			if (direction === "backward") this.moveSelection(snappedHigh, snappedLow);
			else this.moveSelection(snappedLow, snappedHigh);
		}
		this.ensureCaretVisible();
		this.notifySelectionChange();
	}

	/**
	 * Replaces the text between two offsets, or the selection without them. `selectMode` says what is selected then: the
	 * new text, the caret before or after it, or, by default, what was selected before. Sends no input event. Unlike in
	 * a browser, undo() takes it back.
	 */
	setRangeText(
		replacement: string,
		start?: number,
		end?: number,
		selectMode: "select" | "start" | "end" | "preserve" = "preserve",
	): void {
		const rawStart = start === undefined && end === undefined ? this.selectionStart : finiteInt(start ?? 0, 0);
		const rawEnd = start === undefined && end === undefined ? this.selectionEnd : finiteInt(end ?? rawStart, rawStart);
		const orderedStart = Math.max(0, Math.min(this.rawValue.length, Math.min(rawStart, rawEnd)));
		const orderedEnd = Math.max(orderedStart, Math.min(this.rawValue.length, Math.max(rawStart, rawEnd)));
		const from = orderedStart === orderedEnd ? this.snapOffset(orderedStart, 0) : this.snapOffset(orderedStart, -1);
		const to = orderedStart === orderedEnd ? from : Math.max(from, this.snapOffset(orderedEnd, 1));
		const clean = this.normalizeText(replacement);

		this.pushUndoSnapshot();
		this.lastEditKind = "programmatic-range";

		const oldSelStart = this.selectionStart;
		const oldSelEnd = this.selectionEnd;
		const wasBackward = this.focusOffset < this.anchorOffset;

		this.applySplice(from, to, clean);
		const newEnd = from + clean.length;
		const delta = clean.length - (to - from);

		switch (selectMode) {
			case "select":
				this.placeSelection(from, newEnd);
				break;
			case "start":
				this.placeSelection(from);
				break;
			case "end":
				this.placeSelection(newEnd);
				break;
			case "preserve": {
				let nextStart = oldSelStart;
				if (oldSelStart > to) nextStart = oldSelStart + delta;
				else if (oldSelStart > from) nextStart = from;

				let nextEnd = oldSelEnd;
				if (oldSelEnd > to) nextEnd = oldSelEnd + delta;
				else if (oldSelEnd > from) nextEnd = newEnd;

				const clampedStart = this.snapOffset(nextStart, -1);
				const clampedEnd = Math.max(clampedStart, this.snapOffset(nextEnd, 1));
				this.placeSelection(wasBackward ? clampedEnd : clampedStart, wasBackward ? clampedStart : clampedEnd);
				break;
			}
		}
		this.textEdited();
		this.notifySelectionChange();
	}

	/**
	 * A range over `value` from `start` to `end`, to ask where that text is. Fractions are truncated toward zero and
	 * offsets are clamped to `[0, value.length]` (`NaN` -> `0`), and an end before the start gives an empty range at
	 * the start. A password counts as the characters it shows.
	 *
	 * Text scrolled out of the control still has a position, outside the control's box. While the control is hidden or
	 * not laid out, the range has no rects and a box of zeros.
	 *
	 * It gives other positions than a browser in two cases. An empty range where a line wraps, or after a newline at the
	 * end, is at the cell where the caret is drawn, not at the end of the row before. And the range keeps its offsets
	 * when the text changes: it reads the text and the layout each time it is asked, so make a new one after an edit.
	 */
	createValueRange(start: number, end: number): OpaqueRange {
		const from = this.clampedOffset(start);
		const to = this.clampedOffset(end);
		return {
			getClientRects: () => this.textRects(from, to),
			getBoundingClientRect: () => boxAround(this.textRects(from, to)) ?? this.caretBox(from),
		};
	}

	private clampedOffset(offset: number): number {
		const whole = Math.trunc(offset) || 0;
		return Math.max(0, Math.min(this.rawValue.length, whole));
	}

	private textRects(from: number, to: number): Rect[] {
		if (from >= to || this.getClientRects().length === 0) return [];
		const content = this.contentBox();
		const layout = this.getLayout(this.wrapWidthFor(content.width));
		const rects: Rect[] = [];
		for (let line = positionInLayout(layout, from).line; line < layout.rowCount; line++) {
			const row = rowAt(layout, line)!;
			if (row.start >= to) break;
			let left = -1;
			let right = 0;
			let x = 0;
			for (const grapheme of row.graphemes) {
				if (grapheme.start < to && grapheme.end > from && grapheme.width > 0) {
					if (left < 0) left = x;
					right = x + grapheme.width;
				}
				x += grapheme.width;
			}
			if (left < 0) continue;
			rects.push({
				x: content.x + left - this.currentScrollLeft,
				y: content.y + line - this.currentScrollTop,
				width: right - left,
				height: 1,
			});
		}
		return rects;
	}

	private caretBox(offset: number): Rect {
		if (this.getClientRects().length === 0) return { x: 0, y: 0, width: 0, height: 0 };
		const content = this.contentBox();
		const { line, column } = positionInLayout(this.getLayout(this.wrapWidthFor(content.width)), offset);
		const shownColumn = this.isSingleLine() ? column : Math.min(column, this.caretAreaWidth(content.width) - 1);
		return {
			x: content.x + shownColumn - this.currentScrollLeft,
			y: content.y + line - this.currentScrollTop,
			width: 0,
			height: 1,
		};
	}

	/**
	 * Takes back the last step of editing, and returns whether there was one. A word and the space before it are one
	 * step, and so is each paste, newline, deletion and setRangeText(). A browser has no such method on its inputs.
	 */
	undo(): boolean {
		return this.stepHistory(this.undoStack, this.redoStack);
	}

	/** Does again what undo() took back last, and returns whether there was something. */
	redo(): boolean {
		return this.stepHistory(this.redoStack, this.undoStack);
	}

	/** Goes to the last state in `from`, and keeps the present one in `to` for the way back. */
	private stepHistory(from: TextSnapshot[], to: TextSnapshot[]): boolean {
		const snapshot = from.pop();
		if (!snapshot) return false;
		to.push(this.captureSnapshot());
		const valueChanged = snapshot.value !== this.rawValue;
		this.restoreSnapshot(snapshot);
		if (valueChanged) dispatchEvent(this, new TuiEvent("input", { bubbles: true }), true);
		this.notifySelectionChange();
		return true;
	}

	/** @internal */
	[collapseSelectionSymbol](): boolean {
		if (this.anchorOffset === this.focusOffset) return false;
		this.moveSelection(this.focusOffset);
		this.notifySelectionChange();
		return true;
	}

	/** @internal */
	[handlePasteSymbol](pastedText: string): boolean {
		const clean = stripDisallowedControls(pastedText, this.isSingleLine());
		if (clean.length === 0 && this.selectionStart === this.selectionEnd) return false;
		this.pushUndoSnapshot();
		this.lastEditKind = null;
		const previous = this.rawValue;
		this.replaceText(this.selectionStart, this.selectionEnd, clean);
		if (this.rawValue !== previous) dispatchEvent(this, new TuiEvent("input", { bubbles: true }), true);
		this.notifySelectionChange();
		return true;
	}

	/** @internal */
	[handleKeySymbol](event: TuiKeyboardEvent): boolean {
		const data = event.sequence;
		return (
			this.handleHistoryKey(data) ||
			this.handleClipboardKey(data) ||
			this.handleCommitKey(event) ||
			this.handleNewLineKey(data) ||
			this.handleSelectionKey(data) ||
			this.handleCursorKey(data) ||
			this.handleDeleteKey(data) ||
			this.handleTextKey(event)
		);
	}

	private handleCommitKey(event: TuiKeyboardEvent): boolean {
		if (!this.isSingleLine() || event.defaultPrevented) return false;
		if (!matchesKey(event.sequence, "enter")) return false;
		return this.commitValueChange();
	}

	private commitValueChange(): boolean {
		if (this.rawValue === this.committedValue) return false;
		this.committedValue = this.rawValue;
		dispatchEvent(this, new TuiEvent("change", { bubbles: true }), true);
		return true;
	}

	private handleHistoryKey(data: string): boolean {
		const kb = getKeybindings();
		if (kb.matches(data, "tui.editor.undo") || matchesKey(data, "super+z") || matchesKey(data, "alt+z")) {
			this.undo();
			return true;
		}
		if (
			kb.matches(data, "tui.editor.redo") ||
			matchesKey(data, "super+shift+z") ||
			matchesKey(data, "alt+shift+z")
		) {
			this.redo();
			return true;
		}
		return false;
	}

	/** Select all, copy and cut. */
	private handleClipboardKey(data: string): boolean {
		if (matchesKey(data, "super+a") || matchesKey(data, "ctrl+shift+a")) {
			this.moveSelection(0, this.rawValue.length);
			this.notifySelectionChange();
			return true;
		}

		const hasSelection = this.selectionStart < this.selectionEnd;
		if (
			hasSelection &&
			(getKeybindings().matches(data, "tui.input.copy") ||
				matchesKey(data, "ctrl+c") ||
				matchesKey(data, "super+c") ||
				matchesKey(data, "ctrl+shift+c"))
		) {
			if (!this.isPassword()) {
				hostOf(this)?.copyToClipboard?.(this.getSelectedCopyText());
			}
			return true;
		}

		if (hasSelection && (matchesKey(data, "ctrl+x") || matchesKey(data, "super+x"))) {
			if (this.isPassword()) return true;
			hostOf(this)?.copyToClipboard?.(this.getSelectedCopyText());
			this.deleteRangeByUser(this.selectionStart, this.selectionEnd);
			return true;
		}
		return false;
	}

	private handleNewLineKey(data: string): boolean {
		if (
			!this.isSingleLine() &&
			(getKeybindings().matches(data, "tui.input.newLine") ||
				matchesKey(data, "enter") ||
				data === "\n" ||
				// What terminals without a key code for Shift+Enter are set up to send for it, as in Editor.
				data === "\x1b\r" ||
				data === "\x1b[13;2~")
		) {
			this.insertTextByUser("\n", false);
			return true;
		}
		return false;
	}

	/** The keys that move the end of the selection. */
	private handleSelectionKey(data: string): boolean {
		if (matchesKey(data, "shift+left")) {
			this.moveCaretTo(this.prevCursorStop(this.focusOffset), true);
			return true;
		}
		if (matchesKey(data, "shift+right")) {
			this.moveCaretTo(this.nextCursorStop(this.focusOffset), true);
			return true;
		}
		if (matchesKey(data, "alt+shift+left") || matchesKey(data, "ctrl+shift+left")) {
			this.moveCaretTo(this.wordStopBackward(this.focusOffset), true);
			return true;
		}
		if (matchesKey(data, "alt+shift+right") || matchesKey(data, "ctrl+shift+right")) {
			this.moveCaretTo(this.wordStopForward(this.focusOffset), true);
			return true;
		}
		if (matchesKey(data, "shift+home")) {
			this.moveCaretTo(logicalLineBounds(this.rawValue, this.focusOffset).start, true);
			return true;
		}
		if (matchesKey(data, "shift+end")) {
			this.moveCaretTo(logicalLineBounds(this.rawValue, this.focusOffset).end, true);
			return true;
		}
		if (!this.isSingleLine()) {
			if (matchesKey(data, "shift+up")) {
				this.moveVertically(-1, true);
				return true;
			}
			if (matchesKey(data, "shift+down")) {
				this.moveVertically(1, true);
				return true;
			}
			if (matchesKey(data, "shift+pageUp")) {
				this.moveVertically(-this.pageRows(), true);
				return true;
			}
			if (matchesKey(data, "shift+pageDown")) {
				this.moveVertically(this.pageRows(), true);
				return true;
			}
		}
		return false;
	}

	private handleCursorKey(data: string): boolean {
		const kb = getKeybindings();
		const hasSelection = this.selectionStart < this.selectionEnd;
		if (kb.matches(data, "tui.editor.cursorLeft")) {
			if (hasSelection) this.moveCaretTo(this.selectionStart, false);
			else this.moveCaretTo(this.prevCursorStop(this.focusOffset), false);
			return true;
		}
		if (kb.matches(data, "tui.editor.cursorRight")) {
			if (hasSelection) this.moveCaretTo(this.selectionEnd, false);
			else this.moveCaretTo(this.nextCursorStop(this.focusOffset), false);
			return true;
		}
		if (kb.matches(data, "tui.editor.cursorWordLeft")) {
			const base = hasSelection ? this.selectionStart : this.focusOffset;
			this.moveCaretTo(this.wordStopBackward(base), false);
			return true;
		}
		if (kb.matches(data, "tui.editor.cursorWordRight")) {
			const base = hasSelection ? this.selectionEnd : this.focusOffset;
			this.moveCaretTo(this.wordStopForward(base), false);
			return true;
		}
		if (kb.matches(data, "tui.editor.cursorLineStart")) {
			this.moveCaretTo(logicalLineBounds(this.rawValue, this.focusOffset).start, false);
			return true;
		}
		if (kb.matches(data, "tui.editor.cursorLineEnd")) {
			this.moveCaretTo(logicalLineBounds(this.rawValue, this.focusOffset).end, false);
			return true;
		}
		if (!this.isSingleLine()) {
			if (kb.matches(data, "tui.editor.cursorUp")) {
				this.moveVertically(-1, false, this.selectionStart);
				return true;
			}
			if (kb.matches(data, "tui.editor.cursorDown")) {
				this.moveVertically(1, false, this.selectionEnd);
				return true;
			}
			if (kb.matches(data, "tui.editor.pageUp")) {
				this.moveVertically(-this.pageRows(), false);
				return true;
			}
			if (kb.matches(data, "tui.editor.pageDown")) {
				this.moveVertically(this.pageRows(), false);
				return true;
			}
		}
		return false;
	}

	/** The keys that delete, and those that put back what was deleted. */
	private handleDeleteKey(data: string): boolean {
		const kb = getKeybindings();
		const hasSelection = this.selectionStart < this.selectionEnd;
		if (kb.matches(data, "tui.editor.deleteCharBackward") || matchesKey(data, "shift+backspace")) {
			if (hasSelection) this.deleteRangeByUser(this.selectionStart, this.selectionEnd);
			else if (this.focusOffset > 0) this.deleteRangeByUser(this.prevCursorStop(this.focusOffset), this.focusOffset);
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteCharForward") || matchesKey(data, "shift+delete")) {
			if (hasSelection) this.deleteRangeByUser(this.selectionStart, this.selectionEnd);
			else if (this.focusOffset < this.rawValue.length) {
				this.deleteRangeByUser(this.focusOffset, this.nextCursorStop(this.focusOffset));
			}
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteWordBackward")) {
			if (hasSelection) this.killRange(this.selectionStart, this.selectionEnd, true);
			else if (this.focusOffset > 0) this.killRange(this.wordStopBackward(this.focusOffset), this.focusOffset, true);
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteWordForward")) {
			if (hasSelection) this.killRange(this.selectionStart, this.selectionEnd, false);
			else if (this.focusOffset < this.rawValue.length) {
				this.killRange(this.focusOffset, this.wordStopForward(this.focusOffset), false);
			}
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteToLineStart")) {
			if (hasSelection) {
				this.killRange(this.selectionStart, this.selectionEnd, true);
			} else {
				const { start } = logicalLineBounds(this.rawValue, this.focusOffset);
				if (this.focusOffset > start) this.killRange(start, this.focusOffset, true);
				else if (!this.isSingleLine() && start > 0) this.killRange(start - 1, start, true);
			}
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
			if (hasSelection) {
				this.killRange(this.selectionStart, this.selectionEnd, false);
			} else {
				const { end } = logicalLineBounds(this.rawValue, this.focusOffset);
				if (this.focusOffset < end) this.killRange(this.focusOffset, end, false);
				else if (!this.isSingleLine() && end < this.rawValue.length) this.killRange(end, end + 1, false);
			}
			return true;
		}
		if (kb.matches(data, "tui.editor.yank")) {
			this.yank();
			return true;
		}
		if (kb.matches(data, "tui.editor.yankPop")) {
			this.yankPop();
			return true;
		}
		return false;
	}

	private handleTextKey(event: TuiKeyboardEvent): boolean {
		const data = event.sequence;
		const decoded = decodePrintableKey(data);
		if (decoded !== undefined) {
			const clean = stripDisallowedControls(decoded, this.isSingleLine());
			if (clean.length > 0) {
				this.insertTextByUser(clean, true);
				return true;
			}
			return false;
		}

		// As in a browser, Tab types nothing. Only a paste puts tabs in the text.
		if (!event.ctrlKey && !event.altKey && !event.metaKey && data.length > 0 && !data.includes("\t")) {
			const clean = stripDisallowedControls(data, this.isSingleLine());
			if (clean.length > 0 && clean === data) {
				this.insertTextByUser(clean, true);
				return true;
			}
		}

		return false;
	}

	/** @internal */
	[pointerPressSymbol](screenX: number, screenY: number, shiftKey: boolean, clickCount: number): void {
		this.lastEditKind = null;
		this.preferredColumn = null;
		this.pressedCaret = undefined;
		const { unit, caret } = this.textAt(screenX, screenY);
		this.dragMode = clickCount >= 3 ? "line" : clickCount === 2 ? "word" : "char";
		if (this.dragMode === "char" && shiftKey) {
			this.dragOrigin = { start: this.anchorOffset, end: this.anchorOffset };
			this.selectFromOriginTo(unit);
			this.followPointer(screenX);
		} else {
			this.dragOrigin = this.dragUnitAt(unit, caret);
			if (this.dragMode === "char") this.placeSelection(caret);
			else this.placeSelection(this.dragOrigin.start, this.dragOrigin.end);
			this.ensureCaretVisible();
			if (this.dragMode === "char") {
				const { line, column } = this.textAt(screenX, screenY);
				this.pressedCaret = { line, column, offset: caret };
			}
		}
		hostOf(this)?.requestRender();
		this.notifySelectionChange();
	}

	/** @internal */
	[pointerDragSymbol](screenX: number, screenY: number): void {
		if (!this.isSingleLine()) {
			const content = this.contentBox();
			if (screenY < content.y && this.currentScrollTop > 0) {
				this[userScrollSymbol](this.currentScrollTop - 1);
			} else if (screenY >= content.y + content.height) {
				this[userScrollSymbol](this.currentScrollTop + 1);
			}
		}
		const { line, column, unit, caret } = this.textAt(screenX, screenY);
		this.selectFromOriginTo(this.dragUnitAt(unit, caret));
		const pressed = this.pressedCaret;
		if (pressed && (this.anchorOffset === this.focusOffset || (line === pressed.line && column === pressed.column))) {
			this.placeSelection(pressed.offset);
		}
		if (this.dragMode === "char") this.followPointer(screenX);
		else if (this.isSingleLine()) this.ensureCaretVisible();
		hostOf(this)?.requestRender();
		this.notifySelectionChange();
	}

	/** What a drag that comes to a cell takes there: the character, or with a double or triple click its word or line. */
	private dragUnitAt(unit: OffsetRange, caret: number): OffsetRange {
		if (this.dragMode === "char") return unit;
		const offset = unit.start < unit.end ? unit.start : caret;
		return this.dragMode === "word" ? this.wordBoundsAt(offset) : logicalLineBounds(this.rawValue, offset);
	}

	/** Selects from what the press took to `range`, both included, whichever comes first. */
	private selectFromOriginTo(range: OffsetRange): void {
		const { start, end } = this.dragOrigin;
		if (range.start >= start) this.placeSelection(start, range.end);
		else this.placeSelection(end, range.start);
	}

	/** Scrolls an Input after a pointer beside its text. Over the text it stays, or the text would run on under it. */
	private followPointer(screenX: number): void {
		const { x, width } = this.contentBox();
		if (this.isSingleLine() && (screenX < x || screenX >= x + width)) this.ensureCaretVisible();
	}

	/** @internal */
	[pointerReleaseSymbol](): void {
		this.dragMode = "char";
		if (this.selectionStart < this.selectionEnd && !this.isPassword() && hostOf(this)?.copyOnSelect?.() === true) {
			hostOf(this)?.copyToClipboard?.(this.getSelectedCopyText());
		}
	}

	/** @internal */
	[wheelScrollSymbol](deltaY: number): boolean {
		return !this.isSingleLine() && this[userScrollSymbol](this.currentScrollTop + deltaY);
	}

	/** @internal Returns whether that moved the text. */
	[userScrollSymbol](nextTop: number): boolean {
		const metrics = this[scrollMetricsSymbol];
		const maxTop = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
		const clamped = Math.max(0, Math.min(maxTop, finiteInt(nextTop, this.currentScrollTop)));
		if (clamped === this.currentScrollTop) return false;
		this.pendingCaretReveal = false;
		this.currentScrollTop = clamped;
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("scroll"), false);
		return true;
	}

	protected normalizeText(text: string): string {
		return stripDisallowedControls(text, this.isSingleLine());
	}

	protected getSelectedCopyText(): string {
		return this.rawValue.slice(this.selectionStart, this.selectionEnd);
	}

	/** The characters of the value, in an object that stays the same until the text or the type of an Input changes. */
	protected segments(): SegmentedText {
		const text = this.rawValue;
		const masked = this.isPassword();
		const previous = this.segmented?.masked === masked ? this.segmented : undefined;
		if (previous?.text === text) return previous;
		this.segmented = segmentText(text, masked, this.isSingleLine(), previous);
		return this.segmented;
	}

	protected getLayout(wrapWidth = this.lastWrapWidth): ControlLayout {
		const width = Math.max(1, wrapWidth);
		const singleLine = this.isSingleLine();
		const segmented = this.segments();
		const cached = this.cachedLayout;
		if (cached?.segmented !== segmented || cached.marks !== this.markList || !(singleLine || cached.width === width)) {
			this.cachedLayout = buildControlLayout(segmented, width, singleLine, this.markList);
		}
		return this.cachedLayout!;
	}

	protected snapOffset(offset: number, bias: -1 | 0 | 1): number {
		const clamped = Math.max(0, Math.min(this.rawValue.length, finiteInt(offset, 0)));
		let snapped = clamped;
		const grapheme = characterAt(this.segments(), clamped);
		if (grapheme && grapheme.start < clamped && clamped < grapheme.end) {
			if (bias < 0) snapped = grapheme.start;
			else if (bias > 0) snapped = grapheme.end;
			else snapped = clamped - grapheme.start <= grapheme.end - clamped ? grapheme.start : grapheme.end;
		}
		for (const mark of this.markList) {
			if (mark.atomic && mark.start < snapped && snapped < mark.end) {
				if (bias < 0) return mark.start;
				if (bias > 0) return mark.end;
				return snapped - mark.start <= mark.end - snapped ? mark.start : mark.end;
			}
		}
		return snapped;
	}

	private prevCursorStop(offset: number): number {
		if (offset <= 0) return 0;
		for (const mark of this.markList) {
			if (mark.atomic && mark.start < offset && offset <= mark.end) return mark.start;
		}
		const { lines, starts } = this.segments();
		const index = lastAtMost(starts, offset);
		const lineStart = starts[index]!;
		const { graphemes } = lines[index]!;
		const before = graphemes[findGraphemeIndex(graphemes, offset - lineStart) - 1];
		const prev = before ? lineStart + before.start : Math.max(0, lineStart - 1);
		for (const mark of this.markList) {
			if (mark.atomic && mark.start < prev && prev < mark.end) return mark.start;
		}
		return prev;
	}

	private nextCursorStop(offset: number): number {
		if (offset >= this.rawValue.length) return this.rawValue.length;
		for (const mark of this.markList) {
			if (mark.atomic && mark.start <= offset && offset < mark.end) return mark.end;
		}
		const current = characterAt(this.segments(), offset);
		const next =
			current?.start === offset
				? current.end
				: (characterAt(this.segments(), offset + 1)?.end ?? this.rawValue.length);
		for (const mark of this.markList) {
			if (mark.atomic && mark.start < next && next < mark.end) return mark.end;
		}
		return next;
	}

	private wordStopBackward(offset: number): number {
		if (offset <= 0) return 0;
		const bounds = logicalLineBounds(this.rawValue, offset);
		if (offset === bounds.start && bounds.start > 0) return bounds.start - 1;
		const lineSlice = this.rawValue.slice(bounds.start, offset);
		const rel = findWordBackward(lineSlice, lineSlice.length, this.wordNavOptions(bounds.start));
		return this.snapOffset(bounds.start + rel, -1);
	}

	private wordStopForward(offset: number): number {
		if (offset >= this.rawValue.length) return this.rawValue.length;
		const bounds = logicalLineBounds(this.rawValue, offset);
		if (offset === bounds.end && bounds.end < this.rawValue.length) return bounds.end + 1;
		const lineSlice = this.rawValue.slice(bounds.start, bounds.end);
		const rel = findWordForward(lineSlice, offset - bounds.start, this.wordNavOptions(offset));
		return this.snapOffset(bounds.start + rel, 1);
	}

	private wordNavOptions(baseOffset: number) {
		const atomic = this.markList.filter((mark) => mark.atomic && mark.end > baseOffset);
		if (atomic.length === 0) return undefined;
		const atomicTexts = new Set<string>();
		for (const mark of atomic) atomicTexts.add(this.rawValue.slice(mark.start, mark.end));
		return {
			segment: (slice: string): Iterable<Intl.SegmentData> => {
				const out: Intl.SegmentData[] = [];
				let mIdx = 0;
				for (const seg of wordSegmenter.segment(slice)) {
					const abs = baseOffset + seg.index;
					while (mIdx < atomic.length && atomic[mIdx]!.end <= abs) mIdx++;
					const mark = mIdx < atomic.length ? atomic[mIdx] : undefined;
					if (mark && abs >= mark.start && abs < mark.end && mark.end - baseOffset <= slice.length) {
						if (abs === mark.start) {
							out.push({
								segment: slice.slice(mark.start - baseOffset, mark.end - baseOffset),
								index: mark.start - baseOffset,
								input: slice,
								isWordLike: true,
							});
						}
					} else {
						out.push(seg);
					}
				}
				return out;
			},
			isAtomicSegment: (seg: string) => atomicTexts.has(seg),
		};
	}

	private wordBoundsAt(offset: number): { readonly start: number; readonly end: number } {
		if (this.isPassword()) return { start: 0, end: this.rawValue.length };
		for (const mark of this.markList) {
			if (mark.atomic && offset >= mark.start && offset <= mark.end && mark.start < mark.end) {
				if (offset < mark.end || offset === this.rawValue.length) return { start: mark.start, end: mark.end };
			}
		}
		const line = logicalLineBounds(this.rawValue, offset);
		const lineText = this.rawValue.slice(line.start, line.end);
		if (lineText.length === 0) return line;
		const rel = Math.min(Math.max(0, offset - line.start), Math.max(0, lineText.length - 1));
		const word = wordAround(lineText, rel, (text) => text.length);
		if (!word) return { start: offset, end: offset };
		return {
			start: this.snapOffset(line.start + word.start, -1),
			end: this.snapOffset(line.start + word.end, 1),
		};
	}

	private moveCaretTo(nextOffset: number, extendSelection: boolean): void {
		this.moveSelection(extendSelection ? this.anchorOffset : nextOffset, nextOffset);
		this.ensureCaretVisible();
		this.notifySelectionChange();
	}

	private moveVertically(deltaRows: number, extendSelection: boolean, fromOffset = this.focusOffset): void {
		const layout = this.getLayout();
		const pos = positionInLayout(layout, fromOffset);
		const targetCol = this.preferredColumn ?? pos.column;
		if (deltaRows < 0 && pos.line === 0) {
			this.moveCaretTo(0, extendSelection);
		} else if (deltaRows > 0 && pos.line >= layout.rowCount - 1) {
			this.moveCaretTo(this.rawValue.length, extendSelection);
		} else {
			const targetLine = Math.max(0, Math.min(layout.rowCount - 1, pos.line + deltaRows));
			this.moveCaretTo(offsetInLayout(layout, targetLine, targetCol, this.markList, deltaRows), extendSelection);
			this.preferredColumn = targetCol;
		}
	}

	private pageRows(): number {
		const insets = insetsOf(this[layoutSymbol].style);
		const innerHeight = this[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom;
		return Math.max(1, (innerHeight > 0 ? innerHeight : 5) - 1);
	}

	private insertTextByUser(text: string, coalesceWord: boolean): void {
		const start = this.selectionStart;
		const end = this.selectionEnd;
		// Whitespace starts an undo step and the word after it joins that step, so one undo removes both.
		if (coalesceWord && start === end && this.lastEditKind === "word" && !hasWhitespaceText(text)) {
			this.redoStack.length = 0;
		} else {
			this.pushUndoSnapshot();
		}
		this.lastEditKind = coalesceWord ? "word" : null;
		this.commitEdit(start, end, text);
	}

	private deleteRangeByUser(start: number, end: number): void {
		if (start >= end) return;
		this.pushUndoSnapshot();
		this.lastEditKind = null;
		this.commitEdit(start, end, "");
	}

	private killRange(start: number, end: number, prepend: boolean): void {
		if (start >= end) return;
		const marks = this.markList
			.filter((mark) => mark.atomic && mark.start >= start && mark.end <= end)
			.map((mark) => shiftMark(mark, -start));
		const killed = { text: this.rawValue.slice(start, end), marks };
		const accumulate = this.lastEditKind === "kill";
		this.pushUndoSnapshot();
		this.killRing.push(killed, { prepend, accumulate });
		this.lastEditKind = "kill";
		this.commitEdit(start, end, "");
	}

	private yank(): void {
		this.replaceWithKilled(this.selectionStart, this.selectionEnd);
	}

	private yankPop(): void {
		if (this.lastEditKind !== "yank" || this.killRing.length <= 1) return;
		this.killRing.rotate();
		this.replaceWithKilled(this.yankStart, this.yankEnd);
	}

	/** Puts the last killed text back between two offsets. Its marks get ids of their own, as it can be put back twice. */
	private replaceWithKilled(start: number, end: number): void {
		const killed = this.killRing.peek();
		if (!killed) return;
		this.pushUndoSnapshot();
		this.yankStart = start;
		this.yankEnd = start + killed.text.length;
		this.lastEditKind = "yank";
		const marks = killed.marks.map((mark) =>
			Object.freeze({ ...shiftMark(mark, start), id: `yank-mark-${++this.nextYankedMarkCounter}` }),
		);
		this.commitEdit(start, end, killed.text, marks);
	}

	/** Makes an edit of the user's and tells the listeners. What undo and the next edit go by has to be set before. */
	private commitEdit(start: number, end: number, replacement: string, marks = EMPTY_MARKS): void {
		this.replaceText(start, end, replacement, marks);
		dispatchEvent(this, new TuiEvent("input", { bubbles: true }), true);
		this.notifySelectionChange();
	}

	/** Replaces the text between two offsets with text that has `marks` in it, and places the caret after it. */
	private replaceText(start: number, end: number, replacement: string, marks = EMPTY_MARKS): void {
		this.applySplice(start, end, replacement);
		if (marks.length > 0) {
			this.markList = Object.freeze([...this.markList, ...marks].sort((a, b) => a.start - b.start));
		}
		this.placeSelection(start + replacement.length);
		this.textEdited();
	}

	/** Moves the ends of the selection, or without `focus` the caret, for something else than an edit. */
	private moveSelection(anchor: number, focus = anchor): void {
		this.placeSelection(anchor, focus);
		this.lastEditKind = null;
		this.preferredColumn = null;
		hostOf(this)?.requestRender();
	}

	/** @internal Sets the ends of the selection, or without `focus` the caret. All that moves either goes through here. */
	protected placeSelection(anchor: number, focus = anchor): void {
		this.anchorOffset = anchor;
		this.focusOffset = focus;
		this.takeSelectionIfShown();
	}

	protected notifySelectionChange(): void {
		const anchor = this.anchorOffset;
		const focus = this.focusOffset;
		if (anchor === this.notifiedAnchor && focus === this.notifiedFocus) return;
		this.notifiedAnchor = anchor;
		this.notifiedFocus = focus;
		dispatchEvent(this, new TuiEvent("selectionchange"), false);
	}

	/**
	 * Only the control with the focus shows what is selected in it, and so holds the selection of the document. The
	 * others remember theirs for when they get the focus, as in a browser.
	 */
	private takeSelectionIfShown(): void {
		if (this.anchorOffset !== this.focusOffset && isFocusedElement(this)) takeSelection(rootOf(this), this);
	}

	protected applySplice(start: number, end: number, replacement: string): void {
		this.rawValue = this.rawValue.slice(0, start) + replacement + this.rawValue.slice(end);
		if (this.markList.length > 0) {
			const delta = replacement.length - (end - start);
			const nextMarks: TextAreaMark[] = [];
			for (const mark of this.markList) {
				if (mark.end <= start) {
					nextMarks.push(mark);
				} else if (mark.start >= end) {
					nextMarks.push(shiftMark(mark, delta));
				} else if (!mark.atomic) {
					let nextStart = mark.start;
					let nextEnd = mark.end;
					if (start <= mark.start && end >= mark.end) continue;
					if (start <= mark.start) {
						nextStart = start + replacement.length;
						nextEnd = mark.end + delta;
					} else if (end >= mark.end) {
						nextEnd = start;
					} else {
						nextEnd = mark.end + delta;
					}
					if (nextStart < nextEnd) {
						nextMarks.push(Object.freeze({ ...mark, start: nextStart, end: nextEnd }));
					}
				}
			}
			this.markList = Object.freeze(nextMarks);
		}
	}

	private captureSnapshot(): TextSnapshot {
		return {
			value: this.rawValue,
			anchor: this.anchorOffset,
			focus: this.focusOffset,
			marks: this.markList,
		};
	}

	private pushUndoSnapshot(): void {
		this.undoStack.push(this.captureSnapshot());
		this.redoStack.length = 0;
	}

	private restoreSnapshot(snapshot: TextSnapshot): void {
		this.rawValue = snapshot.value;
		this.markList = snapshot.marks;
		this.placeSelection(snapshot.anchor, snapshot.focus);
		this.lastEditKind = null;
		this.textEdited();
	}

	/**
	 * Follows every change of the text, or of the characters it shows. The next layout scrolls to the caret, so that many
	 * edits in one frame lay the text out once, and a drag goes on from the caret, since the text it started in may be
	 * gone.
	 */
	protected textEdited(): void {
		this.preferredColumn = null;
		this.dragOrigin = { start: this.focusOffset, end: this.focusOffset };
		this.pressedCaret = undefined;
		this.pendingCaretReveal = true;
		if (isFocusedElement(this)) requestFocusReveal(this);
		invalidateLayout(this)?.requestRender();
	}

	/**
	 * The text at a screen cell: its row and column in the laid-out text, the character or atomic mark there, or the
	 * empty end of the row that the cell is beside, and the caret offset nearest to the cell. Beside a row that ends or
	 * starts in the middle of an atomic mark, it is that mark.
	 */
	private textAt(screenX: number, screenY: number): { line: number; column: number; unit: OffsetRange; caret: number } {
		const content = this.contentBox();
		const layout = this.getLayout(this.wrapWidthFor(content.width));
		const visibleRow = Math.max(0, Math.min(content.height - 1, screenY - content.y));
		const line = this.isSingleLine() ? 0 : Math.min(layout.rowCount - 1, this.currentScrollTop + visibleRow);
		const column = this.currentScrollLeft + screenX - content.x;
		const row = rowAt(layout, line)!;
		const edge = column < 0 ? row.start : row.end;
		const cutMark = this.markList.find((mark) => mark.atomic && mark.start < edge && edge < mark.end);
		return {
			line,
			column,
			unit: unitInRow(row, column, this.markList) ?? cutMark ?? { start: edge, end: edge },
			caret: offsetInLayout(layout, line, column, this.markList),
		};
	}

	/** The text's area in screen cells as of the last layout: the control's box less its border, padding and scroll bar. */
	private contentBox(): Rect {
		const { x, y } = this.getBoundingClientRect();
		const insets = insetsOf(this[layoutSymbol].style);
		const { viewportWidth, viewportHeight } = this[scrollMetricsSymbol];
		return {
			x: x + insets.left,
			y: y + insets.top,
			width: Math.max(1, viewportWidth - insets.left - insets.right),
			height: Math.max(1, viewportHeight - insets.top - insets.bottom),
		};
	}

	/**
	 * Scrolls the caret into view now, for a key or a press that moved it, since what comes next reads where the text is
	 * scrolled to. After an edit it is left to the next layout, which tells how many rows show; see textEdited(). While
	 * the control has the focus, the views around it scroll too.
	 */
	private ensureCaretVisible(): void {
		if (isFocusedElement(this)) revealFocus(this);
		else this.scrollTextToCaret();
	}

	private scrollTextToCaret(): void {
		const { shown } = this;
		if (this.pendingCaretReveal || !shown || shown.width <= 0 || shown.height <= 0) {
			this.pendingCaretReveal = true;
			return;
		}
		const layout = this.getLayout(this.wrapWidthFor(shown.width));
		if (this.scrollToCaret({ ...shown, layout })) dispatchEvent(this, new TuiEvent("scroll"), false);
	}

	/**
	 * The cell the caret is drawn on, from the control's corner, or undefined while the text is scrolled away from it or
	 * waits for the next layout to scroll to it.
	 */
	private caretCell(): Rect | undefined {
		const { shown } = this;
		if (!shown || this.pendingCaretReveal) return undefined;
		if (!this.showsCaret({ ...shown, layout: this.getLayout(this.wrapWidthFor(shown.width)) })) return undefined;
		const control = this.getBoundingClientRect();
		const { x, y } = this.caretBox(this.focusOffset);
		return { x: x - control.x, y: y - control.y, width: 1, height: 1 };
	}

	/** Scrolls no further than it takes to show the caret, and returns whether that calls for a scroll event. */
	private scrollToCaret({ layout, width, height }: ShownLayout): boolean {
		const pos = positionInLayout(layout, this.focusOffset);

		if (this.isSingleLine()) {
			const { graphemes } = rowAt(layout, 0)!;
			const focusGrapheme = graphemes[findGraphemeIndex(graphemes, this.focusOffset)];
			const caretSpan = Math.min(
				width,
				focusGrapheme && focusGrapheme.start === this.focusOffset ? Math.max(1, focusGrapheme.width) : 1,
			);
			let nextLeft = this.currentScrollLeft;
			if (pos.column < nextLeft) nextLeft = pos.column;
			else if (pos.column + caretSpan > nextLeft + width) nextLeft = pos.column + caretSpan - width;
			this.currentScrollLeft = scrollLeftWithin(layout, width, nextLeft);
			return false;
		}

		let nextTop = this.currentScrollTop;
		if (pos.line < nextTop) nextTop = pos.line;
		else if (pos.line >= nextTop + height) nextTop = pos.line - height + 1;
		nextTop = Math.max(0, Math.min(nextTop, Math.max(0, layout.rowCount - height)));
		if (nextTop === this.currentScrollTop) return false;
		this.currentScrollTop = nextTop;
		return true;
	}

	/** Whether the control is scrolled to where `shown` has the caret. */
	private showsCaret({ layout, width, height }: ShownLayout): boolean {
		const { line, column } = positionInLayout(layout, this.focusOffset);
		return this.isSingleLine()
			? column >= this.currentScrollLeft && column < this.currentScrollLeft + width
			: line >= this.currentScrollTop && line < this.currentScrollTop + height;
	}

	/**
	 * Takes what a layout gives the control, and scrolls to the caret after an edit, or where a caret that was on the
	 * screen would leave it. A caret the user scrolled away from stays where it is.
	 */
	private takeLayout(next: ShownLayout): void {
		const { shown } = this;
		this.shown = next;
		if (!this.pendingCaretReveal) {
			if (shown?.layout === next.layout && shown.width === next.width && shown.height === next.height) return;
			// The rows of another text cannot tell where the caret was, and the edit that changed it asked for the caret.
			if (shown?.layout.segmented !== next.layout.segmented || !this.showsCaret(shown)) return;
		}
		this.pendingCaretReveal = next.width <= 0 || next.height <= 0;
		if (!this.pendingCaretReveal && this.scrollToCaret(next)) reportScrollAfterFrame(this);
	}

	private borderColumns(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.left + borders.right;
	}

	private borderRows(): number {
		const borders = bordersOf(this[layoutSymbol].style);
		return borders.top + borders.bottom;
	}

	private hasRightPadding(): boolean {
		const style = this[layoutSymbol].style;
		return insetsOf(style).right > bordersOf(style).right;
	}

	/** The columns the caret can be drawn in: past a full row it goes into the right padding. */
	private caretAreaWidth(innerWidth: number): number {
		return innerWidth + (!this.isSingleLine() && this.hasRightPadding() ? 1 : 0);
	}

	private wrapWidthFor(innerWidth: number): number {
		if (this.isSingleLine()) return Math.max(1, innerWidth);
		return Math.max(1, innerWidth - (this.hasRightPadding() ? 0 : 1));
	}

	private measureWidth(_availableWidth: number): number {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const layout = this.getLayout(0x3fffffff);
		let placeholderWidth = 0;
		if (this.currentPlaceholder.length > 0) {
			for (const line of this.currentPlaceholder.split(/\r\n|\r|\n/)) {
				placeholderWidth = Math.max(placeholderWidth, segmentHint(line).width);
			}
		}
		const content = Math.max(1, layout.segmented.maxLineWidth + 1, placeholderWidth);
		const gutter = !this.isSingleLine() && style.scrollbarGutter === "stable" ? 1 : 0;
		return insets.left + content + insets.right + gutter;
	}

	private measureHeight(width: number): number {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		if (this.isSingleLine()) return insets.top + 1 + insets.bottom;
		const reserveGutter = style.scrollbarGutter === "stable" && width - insets.left - insets.right > 1;
		const availableWidth = reserveGutter ? width - 1 : width;
		const innerWidth = Math.max(1, availableWidth - insets.left - insets.right);
		const wrapWidth = this.wrapWidthFor(innerWidth);
		this.lastWrapWidth = wrapWidth;
		const layout = this.getLayout(wrapWidth);
		let rows = layout.rowCount;
		if (this.rawValue.length === 0 && this.currentPlaceholder.length > 0) {
			const placeholder = segmentText(this.currentPlaceholder, false, false);
			rows = Math.max(rows, buildControlLayout(placeholder, innerWidth, false, EMPTY_MARKS).rowCount);
		}
		return insets.top + Math.max(1, rows) + insets.bottom;
	}

	private beforeLayout(rect: Rect): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const metrics = this[scrollMetricsSymbol];

		if (this.isSingleLine()) {
			const innerWidth = Math.max(1, rect.width - insets.left - insets.right);
			this.lastWrapWidth = innerWidth;
			const layout = this.getLayout(innerWidth);
			metrics.viewportWidth = rect.width;
			metrics.viewportHeight = rect.height;
			metrics.contentWidth = insets.left + layout.segmented.maxLineWidth + insets.right;
			metrics.contentHeight = insets.top + 1 + insets.bottom;
			this.takeLayout({
				layout,
				width: rect.width - insets.left - insets.right,
				height: rect.height - insets.top - insets.bottom,
			});
			this.currentScrollLeft = Math.min(this.currentScrollLeft, scrollLeftWithin(layout, innerWidth, Infinity));
			return;
		}

		const canReserveGutter = rect.width - insets.left - insets.right > 1;
		const stableGutter = style.scrollbarGutter === "stable";
		let viewportWidth = stableGutter && canReserveGutter ? rect.width - 1 : rect.width;
		let wrapWidth = this.wrapWidthFor(Math.max(1, viewportWidth - insets.left - insets.right));
		let layout = this.getLayout(wrapWidth);
		if (!stableGutter && canReserveGutter && insets.top + layout.rowCount + insets.bottom > rect.height) {
			viewportWidth = rect.width - 1;
			wrapWidth = this.wrapWidthFor(Math.max(1, viewportWidth - insets.left - insets.right));
			layout = this.getLayout(wrapWidth);
		}
		let maxRowWidth = 0;
		for (const rows of layout.lineRows) {
			for (const row of rows) {
				if (row.width > maxRowWidth) maxRowWidth = row.width;
			}
		}
		this.lastWrapWidth = wrapWidth;
		metrics.viewportWidth = viewportWidth;
		metrics.viewportHeight = rect.height;
		metrics.contentWidth = insets.left + maxRowWidth + insets.right;
		metrics.contentHeight = insets.top + layout.rowCount + insets.bottom;
		this.takeLayout({
			layout,
			width: viewportWidth - insets.left - insets.right,
			height: rect.height - insets.top - insets.bottom,
		});
		const maxScrollTop = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
		if (this.currentScrollTop <= maxScrollTop) return;
		this.currentScrollTop = maxScrollTop;
		reportScrollAfterFrame(this);
	}

	private paint(context: PaintContext): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const metrics = this[scrollMetricsSymbol];
		const viewportWidth = metrics.viewportWidth || context.width;
		const viewportHeight = metrics.viewportHeight || context.height;
		const innerWidth = Math.max(0, viewportWidth - insets.left - insets.right);
		const innerHeight = Math.max(0, viewportHeight - insets.top - insets.bottom);
		const baseStyle = resolveCellStyle(PLAIN_STYLE, style);
		if (baseStyle.bg !== 0) this.paintBackground(context, viewportWidth, viewportHeight, baseStyle.bg);
		if (innerWidth <= 0 || innerHeight <= 0) return;

		const caret = this.caretIn(innerWidth, innerHeight);
		const textStyle = baseStyle.bg === 0 ? baseStyle : { ...baseStyle, bg: TRANSPARENT };
		if (this.rawValue.length === 0) this.paintHint(context, innerWidth, innerHeight, textStyle, caret);
		else this.paintRows(context, innerWidth, innerHeight, textStyle, caret);
		if (caret.visible) context.setHardwareCursor(insets.left + caret.x, insets.top + caret.y);
	}

	private paintBackground(context: PaintContext, viewportWidth: number, viewportHeight: number, bg: number): void {
		const borders = bordersOf(this[layoutSymbol].style);
		const { rowCells } = this;
		const fillWidth = Math.max(0, viewportWidth - borders.left - borders.right);
		if (fillWidth === 0) return;
		rowCells.reserve(fillWidth);
		rowCells.width = fillWidth;
		for (let x = 0; x < fillWidth; x++) rowCells.set(x, SPACE, 0, bg, 0);
		for (let y = borders.top; y < viewportHeight - borders.bottom; y++) {
			context.writeLine(rowCells, borders.left, y);
		}
	}

	private caretIn(innerWidth: number, innerHeight: number): PaintedCaret {
		const { line, column } = positionInLayout(this.getLayout(this.wrapWidthFor(innerWidth)), this.focusOffset);
		const x = column - this.currentScrollLeft;
		const y = line - this.currentScrollTop;
		const areaWidth = this.caretAreaWidth(innerWidth);
		const visible =
			isFocusedElement(this) &&
			y >= 0 &&
			y < innerHeight &&
			x >= 0 &&
			(x < areaWidth || (areaWidth === 1 && x >= 1));
		const hasSelection = this.selectionStart < this.selectionEnd;
		return {
			column,
			x: Math.min(Math.max(0, areaWidth - 1), x),
			y,
			visible,
			drawn: visible && !hasSelection && hostOf(this)?.showHardwareCursor?.() === false,
		};
	}

	/** Paints what a control without text shows: the ghost text while it has the focus, or the placeholder. */
	private paintHint(
		context: PaintContext,
		innerWidth: number,
		innerHeight: number,
		baseStyle: CellStyle,
		caret: PaintedCaret,
	): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const focused = isFocusedElement(this);
		const { rowCells } = this;
		const hintSource =
			focused && this.currentGhostText.length > 0 ? this.currentGhostText : this.currentPlaceholder;
		const isGhost = focused && this.currentGhostText.length > 0;
		const hintColor = isGhost ? style.ghostTextColor : style.placeholderColor;
		const hintStyle: CellStyle =
			hintColor !== undefined
				? { fg: cellColor(hintColor), bg: baseStyle.bg, attrs: baseStyle.attrs }
				: { fg: baseStyle.fg, bg: baseStyle.bg, attrs: baseStyle.attrs | CellAttr.Dim };
		const hintText = isGhost ? cutHint(hintSource.split(/\r\n|\r|\n/)[0] ?? "", innerWidth) : hintSource;
		const singleLine = this.isSingleLine();
		const hintLayout =
			hintText.length > 0
				? buildControlLayout(segmentText(hintText, false, singleLine), innerWidth, singleLine, EMPTY_MARKS)
				: undefined;
		const hintThai = hintText.length > 0 && THAI_LAO_AM_REGEX.test(hintText);

		for (let rowOffset = 0; rowOffset < innerHeight; rowOffset++) {
			const hintRow = hintLayout && rowAt(hintLayout, rowOffset);
			if (!hintRow && !(caret.drawn && rowOffset === 0)) continue;
			rowCells.reserve(innerWidth);
			let x = 0;
			for (const grapheme of hintRow?.graphemes ?? []) {
				if (x + grapheme.width > innerWidth) break;
				x += rowCells.writeGrapheme(x, innerWidth, grapheme.text, grapheme.width, hintStyle, hintThai);
			}
			if (caret.drawn && rowOffset === 0) x = rowCells.drawCaret(0, x, baseStyle);
			rowCells.width = x;
			if (x > 0) context.writeLine(rowCells, insets.left, insets.top + rowOffset);
		}
	}

	private paintRows(
		context: PaintContext,
		innerWidth: number,
		innerHeight: number,
		baseStyle: CellStyle,
		caret: PaintedCaret,
	): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const layout = this.getLayout(this.wrapWidthFor(innerWidth));
		const hasThaiAm = !this.isPassword() && THAI_LAO_AM_REGEX.test(this.rawValue);
		const selStart = this.selectionStart;
		const selEnd = this.selectionEnd;
		const hasSelection = isFocusedElement(this) && selStart < selEnd;
		const { rowCells } = this;
		const singleLineGhost =
			this.currentGhostText.length > 0 && !hasSelection
				? (this.currentGhostText.split(/\r\n|\r|\n/)[0] ?? "")
				: "";
		const ghostStyle: CellStyle =
			style.ghostTextColor !== undefined
				? { fg: cellColor(style.ghostTextColor), bg: baseStyle.bg, attrs: baseStyle.attrs }
				: { fg: baseStyle.fg, bg: baseStyle.bg, attrs: baseStyle.attrs | CellAttr.Dim };

		for (let rowOffset = 0; rowOffset < innerHeight; rowOffset++) {
			const lineIndex = this.currentScrollTop + rowOffset;
			const row = rowAt(layout, lineIndex);
			const isCaretRow = caret.visible && rowOffset === caret.y;
			if (!row && !isCaretRow) continue;

			rowCells.reserve(this.caretAreaWidth(innerWidth));
			for (let col = 0; col < innerWidth; col++) rowCells.set(col, SPACE, baseStyle.fg, baseStyle.bg, 0);
			let maxWritten = 0;

			if (row) {
				let lineCol = 0;
				for (const grapheme of row.graphemes) {
					const drawX = lineCol - this.currentScrollLeft;
					if (drawX >= innerWidth) break;
					if (drawX + grapheme.width > 0 && grapheme.width > 0) {
						let cellStyle = baseStyle;
						for (const mark of this.markList) {
							if (mark.style && grapheme.start >= mark.start && grapheme.start < mark.end) {
								cellStyle = resolveCellStyle(cellStyle, mark.style);
							}
						}
						if (hasSelection && grapheme.start < selEnd && grapheme.end > selStart) {
							cellStyle = { ...cellStyle, attrs: cellStyle.attrs | CellAttr.Inverse };
						}
						rowCells.writeGrapheme(drawX, innerWidth, grapheme.text, grapheme.width, cellStyle, hasThaiAm);
						maxWritten = Math.max(maxWritten, Math.min(innerWidth, drawX + grapheme.width));
					}
					lineCol += grapheme.width;
				}

				if (row.hardBreak && hasSelection && row.end >= selStart && row.end < selEnd) {
					const newlineX = row.width - this.currentScrollLeft;
					if (newlineX >= 0 && newlineX < innerWidth) {
						rowCells.set(newlineX, SPACE, baseStyle.fg, baseStyle.bg, baseStyle.attrs | CellAttr.Inverse);
						maxWritten = Math.max(maxWritten, newlineX + 1);
					}
				}

				if (singleLineGhost.length > 0 && rowOffset === caret.y && caret.column === row.width) {
					let gx = caret.column - this.currentScrollLeft;
					const ghostThai = THAI_LAO_AM_REGEX.test(singleLineGhost);
					for (const grapheme of segmentHint(cutHint(singleLineGhost, innerWidth - gx)).graphemes) {
						if (gx < 0) {
							gx += grapheme.width;
							continue;
						}
						if (gx + grapheme.width > innerWidth) break;
						gx += rowCells.writeGrapheme(gx, innerWidth, grapheme.text, grapheme.width, ghostStyle, ghostThai);
						maxWritten = Math.max(maxWritten, gx);
					}
				}
			}

			if (caret.drawn && rowOffset === caret.y) maxWritten = rowCells.drawCaret(caret.x, maxWritten, baseStyle);

			rowCells.width = maxWritten;
			if (maxWritten > 0) context.writeLine(rowCells, insets.left, insets.top + rowOffset);
		}
	}
}

/** A field for one line of text, which scrolls sideways when the text is longer. Enter does nothing in it. */
export class Input extends TextControl {
	private currentType: "text" | "password" = "text";

	/** "password" shows a • for each character, and keeps the text from being copied or cut. */
	get type(): "text" | "password" {
		return this.currentType;
	}

	set type(next: "text" | "password") {
		if (next === this.currentType) return;
		this.currentType = next;
		this.textEdited();
	}

	protected override isSingleLine(): boolean {
		return true;
	}

	protected override isPassword(): boolean {
		return this.currentType === "password";
	}
}

/**
 * A field for text of any number of lines, which wraps and scrolls up and down. Without a height it is as tall as its
 * text, unlike in a browser. Enter adds a newline. A submit key is up to a keydown listener that calls preventDefault().
 */
export class TextArea extends TextControl {
	private nextMarkCounter = 0;

	/** The marks in the text, by where they start. Assigning `value` clears them. */
	get marks(): readonly TextAreaMark[] {
		return this.markList;
	}

	/**
	 * Marks a stretch of the text, and returns the mark. It widens to whole characters, and one over no text is not
	 * added. An atomic mark replaces the atomic marks it overlaps.
	 */
	addMark(init: TextAreaMarkInit): TextAreaMark {
		const len = this.rawValue.length;
		const rawStart = finiteInt(init.start, 0);
		const rawEnd = finiteInt(init.end, rawStart);
		const orderedStart = Math.max(0, Math.min(len, Math.min(rawStart, rawEnd)));
		const orderedEnd = Math.max(orderedStart, Math.min(len, Math.max(rawStart, rawEnd)));
		const start = this.snapGraphemeOnly(orderedStart, -1);
		const end = Math.max(start, this.snapGraphemeOnly(orderedEnd, 1));
		const id = init.id ?? `mark-${++this.nextMarkCounter}`;
		const isAtomic = init.atomic ?? false;
		const mark: TextAreaMark = Object.freeze({
			id,
			start,
			end,
			atomic: isAtomic,
			...(init.style === undefined ? {} : { style: { ...init.style } }),
			...(init.expandedText === undefined ? {} : { expandedText: init.expandedText }),
		});
		const filtered = this.markList.filter(
			(entry) => entry.id !== id && !(isAtomic && entry.atomic && start < end && entry.start < end && entry.end > start),
		);
		if (start < end) {
			let insertAt = 0;
			while (insertAt < filtered.length && filtered[insertAt]!.start <= start) insertAt++;
			filtered.splice(insertAt, 0, mark);
		}
		this.markList = Object.freeze(filtered);
		if (mark.atomic && start < end) {
			this.placeSelection(this.snapOffset(this.anchorOffset, 0), this.snapOffset(this.focusOffset, 0));
		}
		invalidateLayout(this)?.requestRender();
		this.notifySelectionChange();
		return mark;
	}

	/** Removes a mark and keeps its text. Returns whether the mark was there. */
	removeMark(markOrId: TextAreaMark | string): boolean {
		const id = typeof markOrId === "string" ? markOrId : markOrId.id;
		const index = this.markList.findIndex((entry) => entry.id === id);
		if (index < 0) return false;
		this.markList = Object.freeze([...this.markList.slice(0, index), ...this.markList.slice(index + 1)]);
		invalidateLayout(this)?.requestRender();
		return true;
	}

	/** The text between two offsets, by default all of it, with the expandedText of each mark that is wholly in it. */
	getExpandedValue(start = 0, end = this.rawValue.length): string {
		const len = this.rawValue.length;
		const rawStart = finiteInt(start, 0);
		const rawEnd = finiteInt(end, len);
		const from = Math.max(0, Math.min(len, Math.min(rawStart, rawEnd)));
		const to = Math.max(from, Math.min(len, Math.max(rawStart, rawEnd)));
		if (this.markList.length === 0) return this.rawValue.slice(from, to);
		let out = "";
		let cursor = from;
		for (const mark of this.markList) {
			if (mark.expandedText === undefined) continue;
			if (mark.start < cursor || mark.end > to) continue;
			out += this.rawValue.slice(cursor, mark.start) + mark.expandedText;
			cursor = mark.end;
		}
		out += this.rawValue.slice(cursor, to);
		return out;
	}

	protected override getSelectedCopyText(): string {
		return this.getExpandedValue(this.selectionStart, this.selectionEnd);
	}

	protected override isSingleLine(): boolean {
		return false;
	}

	protected override isPassword(): boolean {
		return false;
	}

	private snapGraphemeOnly(offset: number, bias: -1 | 1): number {
		const grapheme = characterAt(this.segments(), offset);
		if (grapheme && grapheme.start < offset && offset < grapheme.end) return bias < 0 ? grapheme.start : grapheme.end;
		return offset;
	}
}
