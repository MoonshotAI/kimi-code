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
import { backgroundOver, CellAttr, CONTINUATION, cellColor, SPACE } from "./cell-buffer.ts";
import type { StyleColor } from "./color.ts";
import {
	type BoxStyle,
	bordersOf,
	type CanvasHooks,
	type CharStyle,
	dispatchEvent,
	Element,
	EMPTY_RECT,
	hooksSymbol,
	hostOf,
	insetsOf,
	invalidateLayout,
	layoutSymbol,
	type PaintContext,
	type Rect,
	rendered,
	type ScrollMetrics,
	scrollMetricsSymbol,
} from "./element.ts";
import { type ElementEventMap, type ListenerOptions, TuiEvent, type TuiKeyboardEvent } from "./events.ts";
import { TEXT_ATTRIBUTES } from "./text.ts";

const graphemeSegmenter = getGraphemeSegmenter();
const wordSegmenter = getWordSegmenter();
const TAB_WIDTH = 3;

export const handleKeySymbol = Symbol("pi-tui.dom.textControl.handleKey");
export const handlePasteSymbol = Symbol("pi-tui.dom.textControl.handlePaste");
export const collapseSelectionSymbol = Symbol("pi-tui.dom.textControl.collapseSelection");
export const pointerPressSymbol = Symbol("pi-tui.dom.textControl.pointerPress");
export const pointerDragSymbol = Symbol("pi-tui.dom.textControl.pointerDrag");
export const pointerReleaseSymbol = Symbol("pi-tui.dom.textControl.pointerRelease");
export const wheelScrollSymbol = Symbol("pi-tui.dom.textControl.wheelScroll");
export const userScrollSymbol = Symbol("pi-tui.dom.textControl.userScroll");

export interface CaretVisualPosition {
	readonly line: number;
	readonly column: number;
	readonly lineCount: number;
}

export interface TextControlStyle extends BoxStyle, CharStyle {
	placeholderColor?: StyleColor;
	ghostTextColor?: StyleColor;
	selectionColor?: StyleColor;
	selectionBackgroundColor?: StyleColor;
	scrollbarWidth?: "auto" | "thin" | "none";
	overscrollBehavior?: "auto" | "contain";
}

export interface TextControlEventMap<TSelf = TextControl> extends ElementEventMap<TSelf> {
	input: TuiEvent<TSelf, TSelf>;
	scroll: TuiEvent<TSelf, TSelf>;
}

export interface TextAreaMark {
	readonly id: string;
	readonly start: number;
	readonly end: number;
	readonly atomic: boolean;
	readonly style?: CharStyle;
	readonly expandedText?: string;
}

export interface TextAreaMarkInit {
	id?: string;
	start: number;
	end: number;
	atomic?: boolean;
	style?: CharStyle;
	expandedText?: string;
}

interface GraphemeInfo {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	readonly width: number;
	readonly isNewline: boolean;
	readonly isWhitespace: boolean;
	readonly isCjk: boolean;
}

interface VisualRow {
	readonly start: number;
	readonly end: number;
	readonly width: number;
	readonly hardBreak: boolean;
}

interface ControlLayout {
	readonly text: string;
	readonly width: number;
	readonly singleLine: boolean;
	readonly masked: boolean;
	readonly graphemes: readonly GraphemeInfo[];
	readonly rows: readonly VisualRow[];
	readonly maxLineWidth: number;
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

class ControlRowCells implements ParsedLine {
	width = 0;
	readonly chars: string[] = [];
	fg = new Uint32Array(0);
	bg = new Uint32Array(0);
	attrs = new Uint8Array(0);
	readonly links: string[] = [];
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
		this.bg[x] = bg;
		this.attrs[x] = attrs;
		this.links[x] = "";
	}

	writeGrapheme(x: number, maxX: number, grapheme: string, width: number, style: CellStyle, hasThaiAm: boolean): number {
		if (width <= 0) return 0;
		if (grapheme === "\t") {
			const cols = Math.min(TAB_WIDTH, maxX - x);
			for (let i = 0; i < cols; i++) this.set(x + i, SPACE, style.fg, style.bg, style.attrs);
			return TAB_WIDTH;
		}
		if (x < 0 || x + width > maxX) {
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
}

function segmentGraphemes(text: string, masked: boolean): GraphemeInfo[] {
	if (text.length === 0) return [];
	const out: GraphemeInfo[] = [];
	for (const { segment, index } of graphemeSegmenter.segment(text)) {
		const end = index + segment.length;
		if (segment === "\n") {
			out.push({ start: index, end, text: segment, width: 0, isNewline: true, isWhitespace: true, isCjk: false });
		} else if (masked) {
			out.push({ start: index, end, text: "•", width: 1, isNewline: false, isWhitespace: false, isCjk: false });
		} else if (segment === "\t") {
			out.push({
				start: index,
				end,
				text: segment,
				width: TAB_WIDTH,
				isNewline: false,
				isWhitespace: true,
				isCjk: false,
			});
		} else {
			out.push({
				start: index,
				end,
				text: segment,
				width: graphemeWidth(segment),
				isNewline: false,
				isWhitespace: isWhitespaceChar(segment),
				isCjk: cjkBreakRegex.test(segment),
			});
		}
	}
	return out;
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
			const subWrapUnits: WrapUnit[] = unit.subUnits.map((g) => ({
				start: g.start,
				end: g.end,
				width: g.width,
				isWhitespace: g.isWhitespace,
				isCjk: g.isCjk,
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

function buildControlLayout(
	text: string,
	width: number,
	singleLine: boolean,
	masked: boolean,
	marks: readonly TextAreaMark[],
): ControlLayout {
	const graphemes = segmentGraphemes(text, masked);
	const safeWidth = Math.max(1, width);
	if (singleLine) {
		let total = 0;
		for (const g of graphemes) total += g.width;
		return {
			text,
			width: safeWidth,
			singleLine: true,
			masked,
			graphemes,
			rows: [{ start: 0, end: text.length, width: total, hardBreak: true }],
			maxLineWidth: total,
		};
	}

	const atomicMarks = marks.filter((m) => m.atomic && m.start < m.end);
	const rows: VisualRow[] = [];
	let maxLineWidth = 0;
	let gIndex = 0;
	let lineStart = 0;

	for (;;) {
		const lineGraphemes: GraphemeInfo[] = [];
		let lineWidth = 0;
		while (gIndex < graphemes.length && !graphemes[gIndex]!.isNewline) {
			const g = graphemes[gIndex]!;
			lineGraphemes.push(g);
			lineWidth += g.width;
			gIndex++;
		}
		const lineEnd = gIndex < graphemes.length ? graphemes[gIndex]!.start : text.length;
		maxLineWidth = Math.max(maxLineWidth, lineWidth);

		const units: WrapUnit[] = [];
		let mIdx = 0;
		for (let i = 0; i < lineGraphemes.length; ) {
			const g = lineGraphemes[i]!;
			while (mIdx < atomicMarks.length && atomicMarks[mIdx]!.end <= g.start) mIdx++;
			const mark = mIdx < atomicMarks.length ? atomicMarks[mIdx] : undefined;
			if (mark && g.start >= mark.start && g.start < mark.end) {
				const sub: GraphemeInfo[] = [];
				let atomicWidth = 0;
				while (i < lineGraphemes.length && lineGraphemes[i]!.start < mark.end) {
					sub.push(lineGraphemes[i]!);
					atomicWidth += lineGraphemes[i]!.width;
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
					start: g.start,
					end: g.end,
					width: g.width,
					isWhitespace: g.isWhitespace,
					isCjk: g.isCjk,
					isAtomic: false,
				});
				i++;
			}
		}

		for (const row of wrapUnitsToRows(units, lineStart, lineEnd, safeWidth)) rows.push(row);

		if (gIndex >= graphemes.length) break;
		lineStart = graphemes[gIndex]!.end;
		gIndex++;
		if (gIndex === graphemes.length) {
			rows.push({ start: lineStart, end: text.length, width: 0, hardBreak: true });
			break;
		}
	}

	return { text, width: safeWidth, singleLine: false, masked, graphemes, rows, maxLineWidth };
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

function positionInLayout(layout: ControlLayout, offset: number): CaretVisualPosition {
	const { rows, graphemes } = layout;
	const lineCount = rows.length;
	let rowIndex = 0;
	for (let i = 0; i < lineCount; i++) {
		const row = rows[i]!;
		if (offset < row.end || (offset === row.end && (row.hardBreak || i === lineCount - 1))) {
			rowIndex = i;
			break;
		}
		rowIndex = i;
	}
	const row = rows[rowIndex]!;
	let column = 0;
	for (let idx = findGraphemeIndex(graphemes, row.start); idx < graphemes.length; idx++) {
		const g = graphemes[idx]!;
		if (g.start >= row.end || g.end > offset) break;
		column += g.width;
	}
	return { line: rowIndex, column, lineCount };
}

function offsetInLayout(
	layout: ControlLayout,
	visualLine: number,
	visualCol: number,
	marks: readonly TextAreaMark[],
): number {
	const { rows, graphemes } = layout;
	const clampedLine = Math.max(0, Math.min(rows.length - 1, visualLine));
	const row = rows[clampedLine]!;
	let x = 0;
	for (let idx = findGraphemeIndex(graphemes, row.start); idx < graphemes.length; idx++) {
		const g = graphemes[idx]!;
		if (g.start >= row.end) break;
		if (visualCol < x + g.width) {
			for (const mark of marks) {
				if (mark.atomic && g.start >= mark.start && g.end <= mark.end) {
					let markX = x;
					let markWidth = 0;
					for (let back = idx - 1; back >= 0 && graphemes[back]!.start >= Math.max(row.start, mark.start); back--) {
						markX -= graphemes[back]!.width;
					}
					for (
						let fwd = findGraphemeIndex(graphemes, Math.max(row.start, mark.start));
						fwd < graphemes.length && graphemes[fwd]!.start < Math.min(row.end, mark.end);
						fwd++
					) {
						markWidth += graphemes[fwd]!.width;
					}
					return 2 * (visualCol - markX) < markWidth ? mark.start : mark.end;
				}
			}
			return 2 * (visualCol - x) < g.width ? g.start : g.end;
		}
		x += g.width;
	}
	if (!row.hardBreak && row.end > row.start) {
		const lastIdx = findGraphemeIndex(graphemes, row.end) - 1;
		if (lastIdx >= 0 && graphemes[lastIdx]!.start >= row.start) {
			const candidate = graphemes[lastIdx]!.start;
			for (const mark of marks) {
				if (mark.atomic && mark.start < candidate && candidate < mark.end) return mark.start;
			}
			return candidate;
		}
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

interface KilledMark {
	readonly offset: number;
	readonly length: number;
	readonly style?: CharStyle;
	readonly expandedText?: string;
}

function finiteInt(value: number, fallback: number): number {
	if (Number.isNaN(value)) return fallback;
	if (!Number.isFinite(value)) return value > 0 ? 0x3fffffff : 0;
	return Math.floor(value);
}

export abstract class TextControl extends Element {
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
	};

	protected rawValue = "";
	private currentPlaceholder = "";
	private currentGhostText = "";
	protected anchorOffset = 0;
	protected focusOffset = 0;
	protected currentScrollTop = 0;
	protected currentScrollLeft = 0;
	protected lastWrapWidth = 80;
	private cachedLayout: ControlLayout | undefined;
	private cachedMarksRef: readonly TextAreaMark[] | undefined;
	protected markList: readonly TextAreaMark[] = EMPTY_MARKS;
	private readonly undoStack: TextSnapshot[] = [];
	private readonly redoStack: TextSnapshot[] = [];
	private readonly killRing = new KillRing();
	private readonly killRingMarks: (readonly KilledMark[])[] = [];
	private nextYankedMarkCounter = 0;
	private lastEditKind: "word" | "kill" | "yank" | "programmatic-range" | null = null;
	private yankStart = 0;
	private yankEnd = 0;
	private preferredColumn: number | null = null;
	private dragMode: "char" | "word" | "line" = "char";
	private dragOriginStart = 0;
	private dragOriginEnd = 0;
	private pendingCaretReveal = false;
	private readonly rowCells = new ControlRowCells();

	constructor() {
		super();
		this[layoutSymbol].focusable = true;
	}

	protected abstract isSingleLine(): boolean;
	protected abstract isPassword(): boolean;

	get value(): string {
		return this.rawValue;
	}

	set value(next: string) {
		const normalized = this.normalizeText(next);
		const changed = normalized !== this.rawValue;
		this.rawValue = normalized;
		this.undoStack.length = 0;
		this.redoStack.length = 0;
		this.markList = EMPTY_MARKS;
		this.lastEditKind = null;
		this.preferredColumn = null;
		this.anchorOffset = normalized.length;
		this.focusOffset = normalized.length;
		this.invalidateControlLayout();
		this.ensureCaretVisible();
		if (changed) invalidateLayout(this)?.requestRender();
		else hostOf(this)?.requestRender();
	}

	get placeholder(): string {
		return this.currentPlaceholder;
	}

	set placeholder(next: string) {
		if (next === this.currentPlaceholder) return;
		this.currentPlaceholder = next;
		invalidateLayout(this)?.requestRender();
	}

	get ghostText(): string {
		return this.currentGhostText;
	}

	set ghostText(next: string) {
		if (next === this.currentGhostText) return;
		this.currentGhostText = next;
		hostOf(this)?.requestRender();
	}

	get selectionStart(): number {
		return Math.min(this.anchorOffset, this.focusOffset);
	}

	get selectionEnd(): number {
		return Math.max(this.anchorOffset, this.focusOffset);
	}

	get scrollTop(): number {
		return this.currentScrollTop;
	}

	set scrollTop(next: number) {
		this.pendingCaretReveal = false;
		const clamped = Math.max(0, finiteInt(next, this.currentScrollTop));
		if (clamped === this.currentScrollTop) return;
		this.currentScrollTop = clamped;
		invalidateLayout(this)?.requestRender();
	}

	get scrollLeft(): number {
		return this.currentScrollLeft;
	}

	set scrollLeft(next: number) {
		this.pendingCaretReveal = false;
		const clamped = Math.max(0, finiteInt(next, this.currentScrollLeft));
		if (clamped === this.currentScrollLeft) return;
		this.currentScrollLeft = clamped;
		invalidateLayout(this)?.requestRender();
	}

	get scrollHeight(): number {
		return Math.max(0, this[scrollMetricsSymbol].contentHeight - this.borderRows());
	}

	get scrollWidth(): number {
		return Math.max(0, this[scrollMetricsSymbol].contentWidth - this.borderColumns());
	}

	get clientHeight(): number {
		return Math.max(0, this[scrollMetricsSymbol].viewportHeight - this.borderRows());
	}

	get clientWidth(): number {
		return Math.max(0, this[scrollMetricsSymbol].viewportWidth - this.borderColumns());
	}

	setSelectionRange(start: number, end: number): void {
		const safeStart = finiteInt(start, this.selectionStart);
		const safeEnd = finiteInt(end, safeStart);
		const low = Math.min(safeStart, safeEnd);
		const high = Math.max(safeStart, safeEnd);
		if (low === high) {
			const snapped = this.snapOffset(low, 0);
			this.anchorOffset = snapped;
			this.focusOffset = snapped;
		} else {
			this.anchorOffset = this.snapOffset(low, -1);
			this.focusOffset = this.snapOffset(high, 1);
		}
		this.lastEditKind = null;
		this.preferredColumn = null;
		this.ensureCaretVisible();
		hostOf(this)?.requestRender();
	}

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
		const s = orderedStart === orderedEnd ? this.snapOffset(orderedStart, 0) : this.snapOffset(orderedStart, -1);
		const e = orderedStart === orderedEnd ? s : Math.max(s, this.snapOffset(orderedEnd, 1));
		const clean = this.normalizeText(replacement);

		this.pushUndoSnapshot();
		this.lastEditKind = "programmatic-range";
		this.preferredColumn = null;

		const oldSelStart = this.selectionStart;
		const oldSelEnd = this.selectionEnd;
		const wasBackward = this.focusOffset < this.anchorOffset;

		this.applySplice(s, e, clean);
		const newEnd = s + clean.length;
		const delta = clean.length - (e - s);

		switch (selectMode) {
			case "select":
				this.anchorOffset = s;
				this.focusOffset = newEnd;
				break;
			case "start":
				this.anchorOffset = s;
				this.focusOffset = s;
				break;
			case "end":
				this.anchorOffset = newEnd;
				this.focusOffset = newEnd;
				break;
			case "preserve": {
				let nextStart = oldSelStart;
				if (oldSelStart > e) nextStart = oldSelStart + delta;
				else if (oldSelStart > s) nextStart = s;

				let nextEnd = oldSelEnd;
				if (oldSelEnd > e) nextEnd = oldSelEnd + delta;
				else if (oldSelEnd > s) nextEnd = newEnd;

				const clampedStart = this.snapOffset(nextStart, -1);
				const clampedEnd = Math.max(clampedStart, this.snapOffset(nextEnd, 1));
				this.anchorOffset = wasBackward ? clampedEnd : clampedStart;
				this.focusOffset = wasBackward ? clampedStart : clampedEnd;
				break;
			}
		}

		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
	}

	getCaretPosition(): CaretVisualPosition {
		return positionInLayout(this.getLayout(), this.focusOffset);
	}

	override getClientRects(start?: number, end?: number): readonly Rect[] {
		if (start === undefined && end === undefined) return super.getClientRects();
		if (!rendered(this) || this[layoutSymbol].rect === EMPTY_RECT) return [];
		const boxRect = this.getBoundingClientRect();
		if (boxRect.width === 0 || boxRect.height === 0) return [];
		const insets = insetsOf(this[layoutSymbol].style);
		const metrics = this[scrollMetricsSymbol];
		const innerWidth = Math.max(0, metrics.viewportWidth - insets.left - insets.right);
		const innerHeight = Math.max(0, metrics.viewportHeight - insets.top - insets.bottom);
		if (innerWidth <= 0 || innerHeight <= 0) return [];

		const wrapWidth = this.wrapWidthFor(innerWidth);
		const layout = this.getLayout(wrapWidth);
		const len = this.rawValue.length;
		const s = Math.max(0, Math.min(len, finiteInt(start ?? 0, 0)));
		const e = Math.max(0, Math.min(len, finiteInt(end ?? s, s)));
		const from = Math.min(s, e);
		const to = Math.max(s, e);
		const contentLeft = boxRect.x + insets.left;
		const contentTop = boxRect.y + insets.top;
		const caretLimit = innerWidth + (!this.isSingleLine() && this.hasRightPadding() ? 1 : 0);

		if (from === to) {
			const pos = positionInLayout(layout, from);
			const relY = pos.line - this.currentScrollTop;
			const relX = pos.column - this.currentScrollLeft;
			if (relY < 0 || relY >= innerHeight || relX < 0 || relX > innerWidth) return [];
			const x = contentLeft + Math.min(Math.max(0, caretLimit - 1), relX);
			return [{ x, y: contentTop + relY, width: 1, height: 1 }];
		}

		const rects: Rect[] = [];
		const { rows, graphemes } = layout;
		for (let line = 0; line < rows.length; line++) {
			const row = rows[line]!;
			if (row.end <= from && !(row.start === from && row.end === from)) continue;
			if (row.start >= to) break;
			const relY = line - this.currentScrollTop;
			if (relY < 0 || relY >= innerHeight) continue;

			let x = 0;
			let left = Number.POSITIVE_INFINITY;
			let right = 0;
			for (let idx = findGraphemeIndex(graphemes, row.start); idx < graphemes.length; idx++) {
				const g = graphemes[idx]!;
				if (g.start >= row.end) break;
				if (g.start < to && g.end > from && g.width > 0) {
					left = Math.min(left, x);
					right = Math.max(right, x + g.width);
				}
				x += g.width;
			}
			if (left < right) {
				const visLeft = Math.max(0, left - this.currentScrollLeft);
				const visRight = Math.min(innerWidth, right - this.currentScrollLeft);
				if (visLeft < visRight) {
					rects.push({
						x: contentLeft + visLeft,
						y: contentTop + relY,
						width: visRight - visLeft,
						height: 1,
					});
				}
			}
		}
		return rects;
	}

	undo(): boolean {
		const snapshot = this.undoStack.pop();
		if (!snapshot) return false;
		this.redoStack.push(this.captureSnapshot());
		const valueChanged = snapshot.value !== this.rawValue;
		this.restoreSnapshot(snapshot);
		if (valueChanged) dispatchEvent(this, new TuiEvent("input"), true);
		return true;
	}

	redo(): boolean {
		const snapshot = this.redoStack.pop();
		if (!snapshot) return false;
		this.undoStack.push(this.captureSnapshot());
		const valueChanged = snapshot.value !== this.rawValue;
		this.restoreSnapshot(snapshot);
		if (valueChanged) dispatchEvent(this, new TuiEvent("input"), true);
		return true;
	}

	override addEventListener<K extends keyof TextControlEventMap<this>>(
		type: K,
		listener: (event: TextControlEventMap<this>[K]) => void,
		options?: ListenerOptions,
	): void {
		super.addEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	override removeEventListener<K extends keyof TextControlEventMap<this>>(
		type: K,
		listener: (event: TextControlEventMap<this>[K]) => void,
		options?: { readonly capture?: boolean },
	): void {
		super.removeEventListener(type as keyof ElementEventMap<this>, listener as never, options);
	}

	/** @internal */
	[collapseSelectionSymbol](): boolean {
		if (this.anchorOffset === this.focusOffset) return false;
		this.anchorOffset = this.focusOffset;
		this.lastEditKind = null;
		this.preferredColumn = null;
		hostOf(this)?.requestRender();
		return true;
	}

	/** @internal */
	[handlePasteSymbol](pastedText: string): boolean {
		const clean = stripDisallowedControls(pastedText, this.isSingleLine());
		if (clean.length === 0 && this.selectionStart === this.selectionEnd) return false;
		this.pushUndoSnapshot();
		this.lastEditKind = null;
		this.preferredColumn = null;
		const s = this.selectionStart;
		const e = this.selectionEnd;
		const prev = this.rawValue;
		this.applySplice(s, e, clean);
		this.anchorOffset = s + clean.length;
		this.focusOffset = this.anchorOffset;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		if (this.rawValue !== prev) dispatchEvent(this, new TuiEvent("input"), true);
		return true;
	}

	/** @internal */
	[handleKeySymbol](event: TuiKeyboardEvent): boolean {
		const data = event.sequence;
		const kb = getKeybindings();

		if (kb.matches(data, "tui.editor.undo")) {
			this.undo();
			return true;
		}
		if (kb.matches(data, "tui.editor.redo")) {
			this.redo();
			return true;
		}

		if (matchesKey(data, "super+a") || matchesKey(data, "ctrl+shift+a")) {
			this.anchorOffset = 0;
			this.focusOffset = this.rawValue.length;
			this.lastEditKind = null;
			this.preferredColumn = null;
			hostOf(this)?.requestRender();
			return true;
		}

		const hasSelection = this.selectionStart < this.selectionEnd;
		if (
			hasSelection &&
			(kb.matches(data, "tui.input.copy") ||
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

		if (!this.isSingleLine() && (kb.matches(data, "tui.input.newLine") || matchesKey(data, "enter") || data === "\n")) {
			this.insertTextByUser("\n", false);
			return true;
		}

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
				if (hasSelection) this.focusOffset = this.selectionStart;
				this.moveVertically(-1, false);
				return true;
			}
			if (kb.matches(data, "tui.editor.cursorDown")) {
				if (hasSelection) this.focusOffset = this.selectionEnd;
				this.moveVertically(1, false);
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

		if (kb.matches(data, "tui.editor.deleteCharBackward")) {
			if (hasSelection) this.deleteRangeByUser(this.selectionStart, this.selectionEnd);
			else if (this.focusOffset > 0) this.deleteRangeByUser(this.prevCursorStop(this.focusOffset), this.focusOffset);
			return true;
		}
		if (kb.matches(data, "tui.editor.deleteCharForward")) {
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

		const decoded = decodePrintableKey(data);
		if (decoded !== undefined) {
			const clean = stripDisallowedControls(decoded, this.isSingleLine());
			if (clean.length > 0) {
				this.insertTextByUser(clean, true);
				return true;
			}
			return false;
		}

		if (!event.ctrlKey && !event.altKey && !event.metaKey && data.length > 0) {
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
		const offset = this.offsetFromScreen(screenX, screenY, false);
		if (clickCount >= 3) {
			const bounds = logicalLineBounds(this.rawValue, offset);
			this.dragMode = "line";
			this.dragOriginStart = bounds.start;
			this.dragOriginEnd = bounds.end;
			this.anchorOffset = bounds.start;
			this.focusOffset = bounds.end;
		} else if (clickCount === 2) {
			const word = this.wordBoundsAt(offset);
			this.dragMode = "word";
			this.dragOriginStart = word.start;
			this.dragOriginEnd = word.end;
			this.anchorOffset = word.start;
			this.focusOffset = word.end;
		} else {
			this.dragMode = "char";
			if (!shiftKey) this.anchorOffset = offset;
			this.focusOffset = offset;
			this.dragOriginStart = this.anchorOffset;
			this.dragOriginEnd = this.anchorOffset;
		}
		this.ensureCaretVisible();
		hostOf(this)?.requestRender();
	}

	/** @internal */
	[pointerDragSymbol](screenX: number, screenY: number): void {
		const offset = this.offsetFromScreen(screenX, screenY, true);
		if (this.dragMode === "line") {
			const bounds = logicalLineBounds(this.rawValue, offset);
			if (bounds.start < this.dragOriginStart) {
				this.anchorOffset = this.dragOriginEnd;
				this.focusOffset = bounds.start;
			} else {
				this.anchorOffset = this.dragOriginStart;
				this.focusOffset = bounds.end;
			}
		} else if (this.dragMode === "word") {
			const word = this.wordBoundsAt(offset);
			if (word.start < this.dragOriginStart) {
				this.anchorOffset = this.dragOriginEnd;
				this.focusOffset = word.start;
			} else {
				this.anchorOffset = this.dragOriginStart;
				this.focusOffset = word.end;
			}
		} else {
			this.focusOffset = offset;
		}
		if (this.isSingleLine()) this.ensureCaretVisible();
		hostOf(this)?.requestRender();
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
		if (this.isSingleLine() || deltaY === 0 || !Number.isFinite(deltaY)) return false;
		this.pendingCaretReveal = false;
		const metrics = this[scrollMetricsSymbol];
		const maxTop = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
		const nextTop = Math.max(0, Math.min(maxTop, this.currentScrollTop + deltaY));
		if (nextTop === this.currentScrollTop) return false;
		this.currentScrollTop = nextTop;
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("scroll"), false);
		return true;
	}

	/** @internal */
	[userScrollSymbol](nextTop: number): void {
		this.pendingCaretReveal = false;
		const metrics = this[scrollMetricsSymbol];
		const maxTop = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
		const clamped = Math.max(0, Math.min(maxTop, finiteInt(nextTop, this.currentScrollTop)));
		if (clamped === this.currentScrollTop) return;
		this.currentScrollTop = clamped;
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("scroll"), false);
	}

	protected normalizeText(text: string): string {
		return stripDisallowedControls(text, this.isSingleLine());
	}

	protected getSelectedCopyText(): string {
		return this.rawValue.slice(this.selectionStart, this.selectionEnd);
	}

	protected invalidateControlLayout(): void {
		this.cachedLayout = undefined;
	}

	protected getLayout(wrapWidth = this.lastWrapWidth): ControlLayout {
		const width = Math.max(1, wrapWidth);
		const cached = this.cachedLayout;
		if (
			cached &&
			cached.text === this.rawValue &&
			(this.isSingleLine() || cached.width === width) &&
			cached.masked === this.isPassword() &&
			this.cachedMarksRef === this.markList
		) {
			return cached;
		}
		const built = buildControlLayout(this.rawValue, width, this.isSingleLine(), this.isPassword(), this.markList);
		this.cachedLayout = built;
		this.cachedMarksRef = this.markList;
		return built;
	}

	protected snapOffset(offset: number, bias: -1 | 0 | 1): number {
		const clamped = Math.max(0, Math.min(this.rawValue.length, finiteInt(offset, 0)));
		const { graphemes } = this.getLayout();
		let snapped = clamped;
		const idx = findGraphemeIndex(graphemes, clamped);
		const g = graphemes[idx];
		if (g && g.start < clamped && clamped < g.end) {
			if (bias < 0) snapped = g.start;
			else if (bias > 0) snapped = g.end;
			else snapped = clamped - g.start <= g.end - clamped ? g.start : g.end;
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
		const { graphemes } = this.getLayout();
		const idx = findGraphemeIndex(graphemes, offset) - 1;
		const prev = idx >= 0 ? graphemes[idx]!.start : 0;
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
		const { graphemes } = this.getLayout();
		const idx = findGraphemeIndex(graphemes, offset + 1);
		const current = graphemes[findGraphemeIndex(graphemes, offset)];
		const next = current && current.start === offset ? current.end : idx < graphemes.length ? graphemes[idx]!.end : this.rawValue.length;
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
		const atomic = this.markList.filter((m) => m.atomic && m.end > baseOffset);
		if (atomic.length === 0) return undefined;
		const atomicTexts = new Set<string>();
		for (const m of atomic) atomicTexts.add(this.rawValue.slice(m.start, m.end));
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
		const word = wordAround(lineText, rel, (s) => s.length);
		if (!word) return { start: offset, end: offset };
		return {
			start: this.snapOffset(line.start + word.start, -1),
			end: this.snapOffset(line.start + word.end, 1),
		};
	}

	private moveCaretTo(nextOffset: number, extendSelection: boolean): void {
		this.lastEditKind = null;
		this.preferredColumn = null;
		if (!extendSelection) this.anchorOffset = nextOffset;
		this.focusOffset = nextOffset;
		this.ensureCaretVisible();
		hostOf(this)?.requestRender();
	}

	private moveVertically(deltaRows: number, extendSelection: boolean): void {
		this.lastEditKind = null;
		const layout = this.getLayout();
		const pos = positionInLayout(layout, this.focusOffset);
		const targetCol = this.preferredColumn ?? pos.column;
		let nextOffset: number;
		if (deltaRows < 0 && pos.line === 0) {
			nextOffset = 0;
			this.preferredColumn = null;
		} else if (deltaRows > 0 && pos.line >= layout.rows.length - 1) {
			nextOffset = this.rawValue.length;
			this.preferredColumn = null;
		} else {
			const targetLine = Math.max(0, Math.min(layout.rows.length - 1, pos.line + deltaRows));
			nextOffset = offsetInLayout(layout, targetLine, targetCol, this.markList);
			this.preferredColumn = targetCol;
		}
		if (!extendSelection) this.anchorOffset = nextOffset;
		this.focusOffset = nextOffset;
		this.ensureCaretVisible();
		hostOf(this)?.requestRender();
	}

	private pageRows(): number {
		const insets = insetsOf(this[layoutSymbol].style);
		const innerHeight = this[scrollMetricsSymbol].viewportHeight - insets.top - insets.bottom;
		return Math.max(1, (innerHeight > 0 ? innerHeight : 5) - 1);
	}

	private insertTextByUser(text: string, coalesceWord: boolean): void {
		const s = this.selectionStart;
		const e = this.selectionEnd;
		const isWordPiece = coalesceWord && !hasWhitespaceText(text);
		if (s !== e || !isWordPiece || this.lastEditKind !== "word") {
			this.pushUndoSnapshot();
		} else {
			this.redoStack.length = 0;
		}
		this.lastEditKind = isWordPiece ? "word" : null;
		this.preferredColumn = null;
		this.applySplice(s, e, text);
		this.anchorOffset = s + text.length;
		this.focusOffset = this.anchorOffset;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("input"), true);
	}

	private deleteRangeByUser(start: number, end: number): void {
		if (start >= end) return;
		this.pushUndoSnapshot();
		this.lastEditKind = null;
		this.preferredColumn = null;
		this.applySplice(start, end, "");
		this.anchorOffset = start;
		this.focusOffset = start;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("input"), true);
	}

	private killRange(start: number, end: number, prepend: boolean): void {
		if (start >= end) return;
		const killed = this.rawValue.slice(start, end);
		if (!killed) return;
		const captured: KilledMark[] = [];
		for (const mark of this.markList) {
			if (!mark.atomic || mark.start < start || mark.end > end) continue;
			captured.push({
				offset: mark.start - start,
				length: mark.end - mark.start,
				...(mark.style === undefined ? {} : { style: { ...mark.style } }),
				...(mark.expandedText === undefined ? {} : { expandedText: mark.expandedText }),
			});
		}
		const accumulate = this.lastEditKind === "kill";
		const prevLen = accumulate ? (this.killRing.peek()?.length ?? 0) : 0;
		this.pushUndoSnapshot();
		this.killRing.push(killed, { prepend, accumulate });
		if (accumulate && this.killRingMarks.length > 0) {
			const prev = this.killRingMarks.pop()!;
			const merged = prepend
				? [...captured, ...prev.map((m) => ({ ...m, offset: m.offset + killed.length }))]
				: [...prev, ...captured.map((m) => ({ ...m, offset: m.offset + prevLen }))];
			this.killRingMarks.push(merged);
		} else {
			this.killRingMarks.push(captured);
		}
		this.lastEditKind = "kill";
		this.preferredColumn = null;
		this.applySplice(start, end, "");
		this.anchorOffset = start;
		this.focusOffset = start;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("input"), true);
	}

	private restoreYankedMarks(insertStart: number, insertedLength: number): void {
		if (this.isSingleLine()) return;
		const entryMarks = this.killRingMarks.at(-1);
		if (!entryMarks || entryMarks.length === 0) return;
		const nextMarks = [...this.markList];
		let added = false;
		for (const item of entryMarks) {
			if (item.length <= 0 || item.offset < 0 || item.offset + item.length > insertedLength) continue;
			const start = insertStart + item.offset;
			const end = start + item.length;
			if (nextMarks.some((entry) => entry.atomic && entry.start < end && entry.end > start)) continue;
			nextMarks.push(
				Object.freeze({
					id: `yank-mark-${++this.nextYankedMarkCounter}`,
					start,
					end,
					atomic: true,
					...(item.style === undefined ? {} : { style: { ...item.style } }),
					...(item.expandedText === undefined ? {} : { expandedText: item.expandedText }),
				}),
			);
			added = true;
		}
		if (!added) return;
		nextMarks.sort((a, b) => a.start - b.start);
		this.markList = Object.freeze(nextMarks);
		this.invalidateControlLayout();
	}

	private yank(): void {
		const raw = this.killRing.peek();
		if (!raw) return;
		const clean = this.normalizeText(raw);
		if (clean.length === 0 && this.selectionStart === this.selectionEnd) return;
		const s = this.selectionStart;
		const e = this.selectionEnd;
		this.pushUndoSnapshot();
		this.applySplice(s, e, clean);
		this.restoreYankedMarks(s, clean.length);
		this.yankStart = s;
		this.yankEnd = s + clean.length;
		this.anchorOffset = this.yankEnd;
		this.focusOffset = this.yankEnd;
		this.lastEditKind = "yank";
		this.preferredColumn = null;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("input"), true);
	}

	private yankPop(): void {
		if (this.lastEditKind !== "yank" || this.killRing.length <= 1) return;
		this.pushUndoSnapshot();
		this.killRing.rotate();
		if (this.killRingMarks.length > 1) {
			const lastMarks = this.killRingMarks.pop()!;
			this.killRingMarks.unshift(lastMarks);
		}
		const clean = this.normalizeText(this.killRing.peek() ?? "");
		this.applySplice(this.yankStart, this.yankEnd, clean);
		this.restoreYankedMarks(this.yankStart, clean.length);
		this.yankEnd = this.yankStart + clean.length;
		this.anchorOffset = this.yankEnd;
		this.focusOffset = this.yankEnd;
		this.lastEditKind = "yank";
		this.preferredColumn = null;
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
		dispatchEvent(this, new TuiEvent("input"), true);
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
					nextMarks.push(Object.freeze({ ...mark, start: mark.start + delta, end: mark.end + delta }));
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
		this.invalidateControlLayout();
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
		this.anchorOffset = snapshot.anchor;
		this.focusOffset = snapshot.focus;
		this.lastEditKind = null;
		this.preferredColumn = null;
		this.invalidateControlLayout();
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
	}

	private offsetFromScreen(screenX: number, screenY: number, autoScroll: boolean): number {
		const boxRect = this.getBoundingClientRect();
		const insets = insetsOf(this[layoutSymbol].style);
		const metrics = this[scrollMetricsSymbol];
		const innerWidth = Math.max(1, metrics.viewportWidth - insets.left - insets.right);
		const innerHeight = Math.max(1, metrics.viewportHeight - insets.top - insets.bottom);
		const contentLeft = boxRect.x + insets.left;
		const contentTop = boxRect.y + insets.top;

		if (autoScroll && !this.isSingleLine()) {
			if (screenY < contentTop && this.currentScrollTop > 0) {
				this[userScrollSymbol](this.currentScrollTop - 1);
			} else if (screenY >= contentTop + innerHeight) {
				this[userScrollSymbol](this.currentScrollTop + 1);
			}
		}

		const layout = this.getLayout(this.wrapWidthFor(innerWidth));
		const relRow = Math.max(0, Math.min(innerHeight - 1, screenY - contentTop));
		const visualRow = this.isSingleLine() ? 0 : this.currentScrollTop + relRow;
		const visualCol = Math.max(0, this.currentScrollLeft + (screenX - contentLeft));
		return offsetInLayout(layout, visualRow, visualCol, this.markList);
	}

	protected ensureCaretVisible(emitScrollEvent = true, fromLayout = false): void {
		this.pendingCaretReveal = !fromLayout;
		const insets = insetsOf(this[layoutSymbol].style);
		const metrics = this[scrollMetricsSymbol];
		const innerWidth = metrics.viewportWidth - insets.left - insets.right;
		const innerHeight = metrics.viewportHeight - insets.top - insets.bottom;
		const layout = this.getLayout(innerWidth > 0 ? this.wrapWidthFor(innerWidth) : this.lastWrapWidth);
		const pos = positionInLayout(layout, this.focusOffset);

		if (this.isSingleLine()) {
			this.currentScrollTop = 0;
			if (innerWidth <= 0) {
				this.currentScrollLeft = 0;
				return;
			}
			const totalWidth = layout.rows[0]?.width ?? 0;
			if (totalWidth < innerWidth) {
				this.currentScrollLeft = 0;
				return;
			}
			const focusIdx = findGraphemeIndex(layout.graphemes, this.focusOffset);
			const focusGrapheme = layout.graphemes[focusIdx];
			const caretSpan = Math.min(
				innerWidth,
				focusGrapheme && focusGrapheme.start === this.focusOffset ? Math.max(1, focusGrapheme.width) : 1,
			);
			let nextLeft = this.currentScrollLeft;
			if (pos.column < nextLeft) nextLeft = pos.column;
			else if (pos.column + caretSpan > nextLeft + innerWidth) nextLeft = pos.column + caretSpan - innerWidth;
			nextLeft = Math.max(0, Math.min(nextLeft, Math.max(0, totalWidth + 1 - innerWidth)));

			let col = 0;
			for (const g of layout.graphemes) {
				if (col >= nextLeft) break;
				if (col + g.width > nextLeft && innerWidth >= g.width) {
					nextLeft = col + g.width;
					break;
				}
				col += g.width;
			}
			this.currentScrollLeft = nextLeft;
			return;
		}

		this.currentScrollLeft = 0;
		if (innerHeight <= 0) {
			return;
		}
		let nextTop = this.currentScrollTop;
		if (pos.line < nextTop) nextTop = pos.line;
		else if (pos.line >= nextTop + innerHeight) nextTop = pos.line - innerHeight + 1;
		nextTop = Math.max(0, Math.min(nextTop, Math.max(0, layout.rows.length - innerHeight)));
		if (nextTop !== this.currentScrollTop) {
			this.currentScrollTop = nextTop;
			if (emitScrollEvent) dispatchEvent(this, new TuiEvent("scroll"), false);
		}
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

	private wrapWidthFor(innerWidth: number): number {
		if (this.isSingleLine()) return Math.max(1, innerWidth);
		return Math.max(1, innerWidth - (this.hasRightPadding() ? 0 : 1));
	}

	private measureWidth(_availableWidth: number): number {
		const insets = insetsOf(this[layoutSymbol].style);
		const layout = this.getLayout(0x3fffffff);
		let placeholderWidth = 0;
		if (this.currentPlaceholder.length > 0) {
			for (const line of this.currentPlaceholder.split(/\r\n|\r|\n/)) {
				let w = 0;
				for (const g of segmentGraphemes(line, false)) w += g.width;
				placeholderWidth = Math.max(placeholderWidth, w);
			}
		}
		const content = Math.max(1, layout.maxLineWidth + 1, placeholderWidth);
		return insets.left + content + insets.right;
	}

	private measureHeight(width: number): number {
		const insets = insetsOf(this[layoutSymbol].style);
		if (this.isSingleLine()) return insets.top + 1 + insets.bottom;
		const innerWidth = Math.max(1, width - insets.left - insets.right);
		const wrapWidth = this.wrapWidthFor(innerWidth);
		this.lastWrapWidth = wrapWidth;
		const layout = this.getLayout(wrapWidth);
		let rows = layout.rows.length;
		if (this.rawValue.length === 0 && this.currentPlaceholder.length > 0) {
			const placeholderLayout = buildControlLayout(this.currentPlaceholder, innerWidth, false, false, []);
			rows = Math.max(rows, placeholderLayout.rows.length);
		}
		return insets.top + Math.max(1, rows) + insets.bottom;
	}

	private beforeLayout(rect: Rect): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const insets = insetsOf(style);
		const metrics = this[scrollMetricsSymbol];

		if (this.isSingleLine()) {
			const widthChanged = metrics.viewportWidth !== rect.width;
			const innerWidth = Math.max(1, rect.width - insets.left - insets.right);
			this.lastWrapWidth = innerWidth;
			const layout = this.getLayout(innerWidth);
			metrics.viewportWidth = rect.width;
			metrics.viewportHeight = rect.height;
			metrics.contentWidth = insets.left + (layout.rows[0]?.width ?? 0) + insets.right;
			metrics.contentHeight = insets.top + 1 + insets.bottom;
			if (this.pendingCaretReveal || widthChanged) {
				this.ensureCaretVisible(false, true);
			}
			return;
		}

		const fullInnerWidth = Math.max(1, rect.width - insets.left - insets.right);
		let wrapWidth = this.wrapWidthFor(fullInnerWidth);
		let layout = this.getLayout(wrapWidth);
		let viewportWidth = rect.width;
		const scrollbarMode = style.scrollbarWidth ?? "auto";
		if (
			scrollbarMode === "auto" &&
			insets.top + layout.rows.length + insets.bottom > rect.height &&
			rect.width - insets.left - insets.right > 1
		) {
			viewportWidth = rect.width - 1;
			wrapWidth = this.wrapWidthFor(Math.max(1, viewportWidth - insets.left - insets.right));
			layout = this.getLayout(wrapWidth);
		}
		this.lastWrapWidth = wrapWidth;
		metrics.viewportWidth = viewportWidth;
		metrics.viewportHeight = rect.height;
		metrics.contentWidth = insets.left + layout.maxLineWidth + insets.right;
		metrics.contentHeight = insets.top + layout.rows.length + insets.bottom;
		if (this.pendingCaretReveal) {
			this.ensureCaretVisible(false, true);
		}
		const maxScrollTop = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
		this.currentScrollTop = Math.max(0, Math.min(this.currentScrollTop, maxScrollTop));
		this.currentScrollLeft = 0;
	}

	private paint(context: PaintContext): void {
		const style = this[layoutSymbol].style as TextControlStyle;
		const borders = bordersOf(style);
		const insets = insetsOf(style);
		const metrics = this[scrollMetricsSymbol];
		const viewportWidth = metrics.viewportWidth || context.width;
		const viewportHeight = metrics.viewportHeight || context.height;
		const innerWidth = Math.max(0, viewportWidth - insets.left - insets.right);
		const innerHeight = Math.max(0, viewportHeight - insets.top - insets.bottom);
		const baseStyle = resolveCellStyle(PLAIN_STYLE, style);
		const { rowCells } = this;

		if (baseStyle.bg !== 0) {
			const fillWidth = Math.max(0, viewportWidth - borders.left - borders.right);
			if (fillWidth > 0) {
				rowCells.reserve(fillWidth);
				rowCells.width = fillWidth;
				for (let x = 0; x < fillWidth; x++) rowCells.set(x, SPACE, 0, baseStyle.bg, 0);
				for (let y = borders.top; y < viewportHeight - borders.bottom; y++) {
					context.writeLine(rowCells, borders.left, y);
				}
			}
		}

		if (innerWidth <= 0 || innerHeight <= 0) return;

		const wrapWidth = this.wrapWidthFor(innerWidth);
		const layout = this.getLayout(wrapWidth);
		const hasThaiAm = !this.isPassword() && THAI_LAO_AM_REGEX.test(this.rawValue);
		const selStart = this.selectionStart;
		const selEnd = this.selectionEnd;
		const hasSelection = selStart < selEnd;
		const customSelection = style.selectionColor !== undefined || style.selectionBackgroundColor !== undefined;
		const selFg = style.selectionColor === undefined ? undefined : cellColor(style.selectionColor);
		const selBg = style.selectionBackgroundColor === undefined ? undefined : cellColor(style.selectionBackgroundColor);

		const focused = this.isFocused;
		const caretPos = positionInLayout(layout, this.focusOffset);
		const caretRelY = caretPos.line - this.currentScrollTop;
		const caretRelX = caretPos.column - this.currentScrollLeft;
		const caretAreaWidth = innerWidth + (!this.isSingleLine() && this.hasRightPadding() ? 1 : 0);
		const caretVisible =
			focused &&
			caretRelY >= 0 &&
			caretRelY < innerHeight &&
			caretRelX >= 0 &&
			(caretRelX < caretAreaWidth || (caretAreaWidth === 1 && caretRelX >= 1));
		const shownCaretX = Math.min(Math.max(0, caretAreaWidth - 1), caretRelX);
		const drawFakeCaret = caretVisible && !hasSelection && hostOf(this)?.showHardwareCursor?.() === false;

		if (this.rawValue.length === 0) {
			const hintSource =
				focused && this.currentGhostText.length > 0 ? this.currentGhostText : this.currentPlaceholder;
			const isGhost = focused && this.currentGhostText.length > 0;
			const hintColor = isGhost ? style.ghostTextColor : style.placeholderColor;
			const hintStyle: CellStyle =
				hintColor !== undefined
					? { fg: cellColor(hintColor), bg: baseStyle.bg, attrs: baseStyle.attrs }
					: { fg: baseStyle.fg, bg: baseStyle.bg, attrs: baseStyle.attrs | CellAttr.Dim };
			const hintText = isGhost ? (hintSource.split(/\r\n|\r|\n/)[0] ?? "") : hintSource;
			const hintLayout =
				hintText.length > 0 ? buildControlLayout(hintText, innerWidth, this.isSingleLine(), false, []) : undefined;
			const hintThai = hintText.length > 0 && THAI_LAO_AM_REGEX.test(hintText);

			for (let rowOffset = 0; rowOffset < innerHeight; rowOffset++) {
				const hintRow = hintLayout?.rows[rowOffset];
				if (!hintRow && !(drawFakeCaret && rowOffset === 0)) continue;
				rowCells.reserve(innerWidth);
				let x = 0;
				if (hintLayout && hintRow) {
					for (
						let idx = findGraphemeIndex(hintLayout.graphemes, hintRow.start);
						idx < hintLayout.graphemes.length;
						idx++
					) {
						const g = hintLayout.graphemes[idx]!;
						if (g.start >= hintRow.end || x + g.width > innerWidth) break;
						x += rowCells.writeGrapheme(x, innerWidth, g.text, g.width, hintStyle, hintThai);
					}
				}
				if (drawFakeCaret && rowOffset === 0) {
					if (x === 0) {
						rowCells.set(0, SPACE, baseStyle.fg, baseStyle.bg, baseStyle.attrs | CellAttr.Inverse);
						x = 1;
					} else {
						rowCells.attrs[0]! |= CellAttr.Inverse;
						for (let c = 1; c < x && rowCells.chars[c] === CONTINUATION; c++) {
							rowCells.attrs[c]! |= CellAttr.Inverse;
						}
					}
				}
				rowCells.width = x;
				if (x > 0) context.writeLine(rowCells, insets.left, insets.top + rowOffset);
			}
			if (caretVisible) context.setHardwareCursor(insets.left, insets.top);
			return;
		}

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
			const row = layout.rows[lineIndex];
			const isCaretRow = caretVisible && rowOffset === caretRelY;
			if (!row && !isCaretRow) continue;

			rowCells.reserve(caretAreaWidth);
			for (let col = 0; col < innerWidth; col++) rowCells.set(col, SPACE, baseStyle.fg, baseStyle.bg, 0);
			let maxWritten = 0;

			if (row) {
				let lineCol = 0;
				for (let idx = findGraphemeIndex(layout.graphemes, row.start); idx < layout.graphemes.length; idx++) {
					const g = layout.graphemes[idx]!;
					if (g.start >= row.end) break;
					const drawX = lineCol - this.currentScrollLeft;
					if (drawX >= innerWidth) break;
					if (drawX + g.width > 0 && g.width > 0) {
						let cellStyle = baseStyle;
						for (const mark of this.markList) {
							if (mark.style && g.start >= mark.start && g.start < mark.end) {
								cellStyle = resolveCellStyle(cellStyle, mark.style);
							}
						}
						if (hasSelection && g.start < selEnd && g.end > selStart) {
							cellStyle = customSelection
								? {
										fg: selFg ?? cellStyle.fg,
										bg: selBg ?? cellStyle.bg,
										attrs: cellStyle.attrs,
									}
								: { fg: cellStyle.fg, bg: cellStyle.bg, attrs: cellStyle.attrs | CellAttr.Inverse };
						}
						rowCells.writeGrapheme(drawX, innerWidth, g.text, g.width, cellStyle, hasThaiAm);
						maxWritten = Math.max(maxWritten, Math.min(innerWidth, drawX + g.width));
					}
					lineCol += g.width;
				}

				if (row.hardBreak && hasSelection && row.end >= selStart && row.end < selEnd) {
					const newlineX = row.width - this.currentScrollLeft;
					if (newlineX >= 0 && newlineX < innerWidth) {
						const nlStyle: CellStyle = customSelection
							? { fg: selFg ?? baseStyle.fg, bg: selBg ?? baseStyle.bg, attrs: baseStyle.attrs }
							: { fg: baseStyle.fg, bg: baseStyle.bg, attrs: baseStyle.attrs | CellAttr.Inverse };
						rowCells.set(newlineX, SPACE, nlStyle.fg, nlStyle.bg, nlStyle.attrs);
						maxWritten = Math.max(maxWritten, newlineX + 1);
					}
				}

				if (singleLineGhost.length > 0 && lineIndex === caretPos.line && caretPos.column === row.width) {
					let gx = caretRelX;
					const ghostThai = THAI_LAO_AM_REGEX.test(singleLineGhost);
					for (const g of segmentGraphemes(singleLineGhost, false)) {
						if (gx < 0) {
							gx += g.width;
							continue;
						}
						if (gx + g.width > innerWidth) break;
						gx += rowCells.writeGrapheme(gx, innerWidth, g.text, g.width, ghostStyle, ghostThai);
						maxWritten = Math.max(maxWritten, gx);
					}
				}
			}

			if (drawFakeCaret && rowOffset === caretRelY) {
				if (shownCaretX >= maxWritten) {
					for (let fill = maxWritten; fill < shownCaretX; fill++) {
						rowCells.set(fill, SPACE, baseStyle.fg, baseStyle.bg, 0);
					}
					rowCells.set(shownCaretX, SPACE, baseStyle.fg, baseStyle.bg, baseStyle.attrs | CellAttr.Inverse);
					maxWritten = shownCaretX + 1;
				} else {
					rowCells.attrs[shownCaretX]! |= CellAttr.Inverse;
					for (let c = shownCaretX + 1; c < maxWritten && rowCells.chars[c] === CONTINUATION; c++) {
						rowCells.attrs[c]! |= CellAttr.Inverse;
					}
				}
			}

			rowCells.width = baseStyle.bg !== 0 ? Math.max(innerWidth, maxWritten) : maxWritten;
			if (rowCells.width > 0) context.writeLine(rowCells, insets.left, insets.top + rowOffset);
		}

		if (caretVisible) {
			context.setHardwareCursor(insets.left + shownCaretX, insets.top + caretRelY);
		}
	}
}

export class Input extends TextControl {
	private currentType: "text" | "password" = "text";

	get type(): "text" | "password" {
		return this.currentType;
	}

	set type(next: "text" | "password") {
		if (next === this.currentType) return;
		this.currentType = next;
		this.invalidateControlLayout();
		this.ensureCaretVisible();
		invalidateLayout(this)?.requestRender();
	}

	protected override isSingleLine(): boolean {
		return true;
	}

	protected override isPassword(): boolean {
		return this.currentType === "password";
	}
}

export class TextArea extends TextControl {
	private nextMarkCounter = 0;

	get marks(): readonly TextAreaMark[] {
		return this.markList;
	}

	addMark(init: TextAreaMarkInit): TextAreaMark {
		const len = this.rawValue.length;
		const a = finiteInt(init.start, 0);
		const b = finiteInt(init.end, a);
		const rawStart = Math.max(0, Math.min(len, Math.min(a, b)));
		const rawEnd = Math.max(rawStart, Math.min(len, Math.max(a, b)));
		const start = this.snapGraphemeOnly(rawStart, -1);
		const end = Math.max(start, this.snapGraphemeOnly(rawEnd, 1));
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
		this.invalidateControlLayout();
		if (mark.atomic && start < end) {
			this.anchorOffset = this.snapOffset(this.anchorOffset, 0);
			this.focusOffset = this.snapOffset(this.focusOffset, 0);
		}
		invalidateLayout(this)?.requestRender();
		return mark;
	}

	removeMark(markOrId: TextAreaMark | string): boolean {
		const id = typeof markOrId === "string" ? markOrId : markOrId.id;
		const index = this.markList.findIndex((entry) => entry.id === id);
		if (index < 0) return false;
		this.markList = Object.freeze([...this.markList.slice(0, index), ...this.markList.slice(index + 1)]);
		this.invalidateControlLayout();
		invalidateLayout(this)?.requestRender();
		return true;
	}

	clearMarks(): void {
		if (this.markList.length === 0) return;
		this.markList = EMPTY_MARKS;
		this.invalidateControlLayout();
		invalidateLayout(this)?.requestRender();
	}

	getExpandedValue(start = 0, end = this.rawValue.length): string {
		const len = this.rawValue.length;
		const a = finiteInt(start, 0);
		const b = finiteInt(end, len);
		const s = Math.max(0, Math.min(len, Math.min(a, b)));
		const e = Math.max(s, Math.min(len, Math.max(a, b)));
		if (this.markList.length === 0) return this.rawValue.slice(s, e);
		let out = "";
		let cursor = s;
		for (const mark of this.markList) {
			if (mark.expandedText === undefined) continue;
			if (mark.start < cursor || mark.end > e) continue;
			out += this.rawValue.slice(cursor, mark.start) + mark.expandedText;
			cursor = mark.end;
		}
		out += this.rawValue.slice(cursor, e);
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
		const graphemes = segmentGraphemes(this.rawValue, false);
		const idx = findGraphemeIndex(graphemes, offset);
		const g = graphemes[idx];
		if (g && g.start < offset && offset < g.end) return bias < 0 ? g.start : g.end;
		return offset;
	}
}
