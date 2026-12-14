import { cjkBreakRegex, getGraphemeSegmenter, graphemeWidth } from "../utils.ts";

/** One row of laid-out text. Offsets are UTF-16 indices into the text. */
export interface VisualLine {
	readonly start: number;
	/** Whitespace dropped at a soft wrap lies between `end` and the next line's `start`. */
	readonly end: number;
	readonly width: number;
	/** The row ends its logical line: a line break or the end of the text follows, not a soft wrap. */
	readonly hardBreak: boolean;
}

export interface TextPosition {
	readonly line: number;
	readonly column: number;
}

interface MutableLine {
	start: number;
	end: number;
	width: number;
	hardBreak: boolean;
}

const WORD = 0;
const SPACE = 1;
const CJK = 2;
const NEWLINE = 3;
const KIND = 3;
const WHITESPACE = 4;
const WIDTH_SHIFT = 3;

const ALL_WHITESPACE = /^\s+$/;

/**
 * Line-breaking class and width of a grapheme, mirroring splitIntoTokensWithAnsi: a lone space is a space,
 * a grapheme matching cjkBreakRegex is a token of its own, anything else is part of a word. A tab is laid out
 * as the three spaces the text components replace it with before wrapping.
 */
function classify(segment: string): number {
	if (segment === " ") return SPACE | WHITESPACE | (1 << WIDTH_SHIFT);
	if (segment === "\t") return SPACE | WHITESPACE | (3 << WIDTH_SHIFT);
	if (segment === "\n" || segment === "\r" || segment === "\r\n") return NEWLINE;
	const kind = cjkBreakRegex.test(segment) ? CJK : WORD;
	const whitespace = ALL_WHITESPACE.test(segment) ? WHITESPACE : 0;
	return kind | whitespace | (graphemeWidth(segment) << WIDTH_SHIFT);
}

/** Class of each single-unit grapheme plus one, so that zero means "not classified yet". */
const unitClasses = new Uint8Array(0x10000);

function classifyUnit(code: number): number {
	const cached = unitClasses[code]!;
	if (cached !== 0) return cached - 1;
	const info = classify(String.fromCharCode(code));
	unitClasses[code] = info + 1;
	return info;
}

/**
 * Units that no grapheme rule can join to a standalone neighbour, so a unit with standalone neighbours on both sides
 * is a grapheme on its own and only the stretches around other units need Intl.Segmenter, which costs about 15x more
 * than the work it serves. Hangul jamo, marks, joiners, surrogates and the variation selectors are all left out; the
 * boundaries this produces are checked against Intl.Segmenter in dom-text-layout.test.ts.
 */
const standaloneUnits = new Uint8Array(0x10000);
for (const [first, last] of [
	[0x09, 0x0a],
	[0x20, 0x7e],
	[0xa0, 0xac],
	[0xae, 0x2ff],
	[0x2010, 0x2027],
	[0x202f, 0x205f],
	[0x2070, 0x20cf],
	[0x2100, 0x2bff],
	[0x2e80, 0x3029],
	[0x3030, 0x3098],
	[0x309b, 0x9fff],
	[0xff01, 0xff60],
] as const) {
	standaloneUnits.fill(1, first, last + 1);
}

/**
 * Where the greedy wrap of one logical line stands between two graphemes. The pending row runs from
 * `pendingStart` up to the open token, or up to the current grapheme while `breaking` an over-wide word.
 */
interface WrapState {
	pendingStart: number;
	pendingWidth: number;
	tokenStart: number;
	tokenKind: number;
	tokenWidth: number;
	tokenHasText: boolean;
	breaking: boolean;
}

/**
 * Wrap state just before the last grapheme of the text. Appending can only merge into that grapheme, so every
 * row emitted before it stays as it is.
 */
interface Checkpoint {
	readonly lineCount: number;
	readonly widthBefore: number;
	readonly state: WrapState;
}

function freshState(): WrapState {
	return {
		pendingStart: 0,
		pendingWidth: 0,
		tokenStart: -1,
		tokenKind: WORD,
		tokenWidth: 0,
		tokenHasText: false,
		breaking: false,
	};
}

function copyState(state: WrapState): WrapState {
	return {
		pendingStart: state.pendingStart,
		pendingWidth: state.pendingWidth,
		tokenStart: state.tokenStart,
		tokenKind: state.tokenKind,
		tokenWidth: state.tokenWidth,
		tokenHasText: state.tokenHasText,
		breaking: state.breaking,
	};
}

/**
 * Plain text split into graphemes and wrapped to a width the way wrapTextWithAnsi wraps it: a logical line
 * that fits stays whole, trailing whitespace included; a longer one breaks greedily between tokens, an
 * over-wide word breaks between graphemes, and each wrapped row drops its trailing whitespace.
 */
export class TextLayout {
	private currentText = "";
	private currentWidth: number;
	private count = 0;
	private starts = new Uint32Array(64);
	private classes = new Uint32Array(64);
	private readonly rows: MutableLine[] = [];
	private lastHardLineStart = 0;
	private lastHardLineFirstRow = 0;
	private lastHardLineWidth = 0;
	private maxWidthBeforeLastHardLine = 0;
	private checkpoint: Checkpoint | undefined;

	constructor(text: string, width: number) {
		this.currentWidth = width;
		this.currentText = text;
		this.segment(0);
		this.layoutFrom(0);
	}

	get text(): string {
		return this.currentText;
	}

	get width(): number {
		return this.currentWidth;
	}

	get lines(): readonly VisualLine[] {
		return this.rows;
	}

	get graphemeCount(): number {
		return this.count;
	}

	get maxHardLineWidth(): number {
		return Math.max(this.maxWidthBeforeLastHardLine, this.lastHardLineWidth);
	}

	graphemeStart(index: number): number {
		return this.starts[index]!;
	}

	graphemeEnd(index: number): number {
		return this.starts[index + 1]!;
	}

	graphemeWidth(index: number): number {
		return this.classes[index]! >>> WIDTH_SHIFT;
	}

	/** Index of the grapheme that contains `offset`, or `graphemeCount` at the end of the text. */
	graphemeIndexAt(offset: number): number {
		const starts = this.starts;
		let low = 0;
		let high = this.count;
		while (low < high) {
			const mid = (low + high + 1) >>> 1;
			if (starts[mid]! <= offset) low = mid;
			else high = mid - 1;
		}
		return low;
	}

	/** Index of the visual line that shows `offset`: the last line starting at or before it. */
	lineIndexAt(offset: number): number {
		const rows = this.rows;
		let low = 0;
		let high = rows.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >>> 1;
			if (rows[mid]!.start <= offset) low = mid;
			else high = mid - 1;
		}
		return low;
	}

	/** Visual line and column of the caret before `offset`. Offsets in whitespace dropped at a wrap sit at the row end. */
	positionAt(offset: number): TextPosition {
		const line = this.lineIndexAt(offset);
		const row = this.rows[line]!;
		if (offset >= row.end) return { line, column: row.width };
		let column = 0;
		for (let index = this.graphemeIndexAt(row.start); this.starts[index + 1]! <= offset; index++) {
			column += this.graphemeWidth(index);
		}
		return { line, column };
	}

	/**
	 * Offset under a cell of a visual line. A grapheme maps to its start from its left half and to its end from its
	 * right half, so the right cell of a wide character selects the character. Cells past the row end map to `end`.
	 */
	offsetAt(line: number, column: number): number {
		const row = this.rows[Math.max(0, Math.min(line, this.rows.length - 1))]!;
		let x = 0;
		for (let index = this.graphemeIndexAt(row.start); this.starts[index]! < row.end; index++) {
			const width = this.graphemeWidth(index);
			if (column < x + width) return 2 * (column - x) < width ? this.starts[index]! : this.starts[index + 1]!;
			x += width;
		}
		return row.end;
	}

	/**
	 * Lays out new text or a new width. When the text only grows at the end and the width is unchanged, rows
	 * before the wrap checkpoint of the last logical line are kept and wrapping resumes there.
	 */
	update(text: string, width: number): void {
		const previous = this.currentText;
		if (text === previous && width === this.currentWidth) return;
		const merged = this.mergeStart();
		const appended = merged >= 0 && text.length > previous.length && text.slice(0, previous.length) === previous;
		this.currentText = text;
		if (appended) {
			this.count = merged;
			this.segment(this.starts[merged]!);
		} else if (text !== previous) {
			this.count = 0;
			this.segment(0);
		}
		if (appended && width === this.currentWidth) {
			this.layoutAppended(merged);
			return;
		}
		this.currentWidth = width;
		this.rows.length = 0;
		this.layoutFrom(0);
	}

	/**
	 * First grapheme that appended text can change: the last one, which later code points may extend, or the one
	 * before a dangling high surrogate, whose completed code point may join the grapheme before it.
	 */
	private mergeStart(): number {
		const text = this.currentText;
		const last = text.charCodeAt(text.length - 1);
		return this.count >= 2 && last >= 0xd800 && last <= 0xdbff ? this.count - 2 : this.count - 1;
	}

	private layoutAppended(merged: number): void {
		const checkpoint = this.checkpoint;
		if (checkpoint !== undefined) {
			let end = merged;
			let width = checkpoint.widthBefore;
			while (end < this.count && (this.classes[end]! & KIND) !== NEWLINE) {
				width += this.classes[end]! >>> WIDTH_SHIFT;
				end++;
			}
			if (width > this.currentWidth) {
				this.rows.length = checkpoint.lineCount;
				this.wrapHardLine(copyState(checkpoint.state), merged, end, width);
				if (end === this.count) {
					this.lastHardLineWidth = width;
					return;
				}
				this.maxWidthBeforeLastHardLine = Math.max(this.maxWidthBeforeLastHardLine, width);
				this.layoutFrom(end + 1);
				return;
			}
		}
		this.rows.length = this.lastHardLineFirstRow;
		this.layoutFrom(this.lastHardLineStart);
	}

	private segment(from: number): void {
		const text = this.currentText;
		const length = text.length;
		this.reserve(this.count + length - from + 1);
		const starts = this.starts;
		const classes = this.classes;
		let count = this.count;
		const standalone = (index: number) => index >= length || standaloneUnits[text.charCodeAt(index)] === 1;
		let index = from;
		let previous = true;
		let current = standalone(index);
		while (index < length) {
			const next = standalone(index + 1);
			if (previous && current && next) {
				starts[count] = index;
				classes[count++] = classifyUnit(text.charCodeAt(index));
				index++;
				previous = current;
				current = next;
				continue;
			}
			let end = index + 1;
			while (end < length && !(standalone(end - 1) && standalone(end) && standalone(end + 1))) end++;
			for (const { segment, index: offset } of getGraphemeSegmenter().segment(text.slice(index, end))) {
				starts[count] = index + offset;
				classes[count++] = segment.length === 1 ? classifyUnit(segment.charCodeAt(0)) : classify(segment);
			}
			index = end;
			previous = true;
			current = true;
		}
		starts[count] = length;
		this.count = count;
	}

	private reserve(capacity: number): void {
		if (capacity <= this.starts.length) return;
		const size = Math.max(capacity, this.starts.length * 2);
		const starts = new Uint32Array(size);
		const classes = new Uint32Array(size);
		starts.set(this.starts.subarray(0, this.count));
		classes.set(this.classes.subarray(0, this.count));
		this.starts = starts;
		this.classes = classes;
	}

	private layoutFrom(hardLineStart: number): void {
		const classes = this.classes;
		const count = this.count;
		if (hardLineStart === 0) this.maxWidthBeforeLastHardLine = 0;
		let start = hardLineStart;
		for (;;) {
			let end = start;
			let width = 0;
			while (end < count && (classes[end]! & KIND) !== NEWLINE) {
				width += classes[end]! >>> WIDTH_SHIFT;
				end++;
			}
			const firstRow = this.rows.length;
			if (end === count) this.checkpoint = undefined;
			if (start === end || width <= this.currentWidth) {
				this.rows.push({ start: this.starts[start]!, end: this.starts[end]!, width, hardBreak: true });
			} else {
				const state = freshState();
				state.pendingStart = start;
				this.wrapHardLine(state, start, end, width);
			}
			if (end === count) {
				this.lastHardLineStart = start;
				this.lastHardLineFirstRow = firstRow;
				this.lastHardLineWidth = width;
				return;
			}
			this.maxWidthBeforeLastHardLine = Math.max(this.maxWidthBeforeLastHardLine, width);
			start = end + 1;
		}
	}

	/**
	 * Wraps graphemes [from, end) of a logical line `width` columns wide, from a state reached before `from`. On the
	 * last logical line it records the checkpoint that the next append resumes from.
	 */
	private wrapHardLine(state: WrapState, from: number, end: number, width: number): void {
		let checkpointAt = end === this.count ? this.mergeStart() : -1;
		let widthBefore = width;
		if (checkpointAt < from) {
			checkpointAt = -1;
			this.checkpoint = undefined;
		} else {
			for (let index = checkpointAt; index < end; index++) widthBefore -= this.graphemeWidth(index);
		}
		this.wrap(state, from, end, checkpointAt, widthBefore);
		this.finishHardLine(state, end);
	}

	/** Runs the token rules of wrapSingleLine over graphemes [from, end) of one logical line. */
	private wrap(state: WrapState, from: number, end: number, checkpointAt: number, widthBefore: number): void {
		const classes = this.classes;
		const maxWidth = this.currentWidth;
		for (let index = from; index < end; index++) {
			if (index === checkpointAt) {
				this.checkpoint = { lineCount: this.rows.length, widthBefore, state: copyState(state) };
			}
			const info = classes[index]!;
			const kind = info & KIND;
			const width = info >>> WIDTH_SHIFT;
			if (state.tokenStart >= 0 && kind === state.tokenKind && kind !== CJK) {
				if (state.breaking) {
					if (state.pendingWidth + width > maxWidth) {
						this.emit(state.pendingStart, index, state.pendingWidth);
						state.pendingStart = index;
						state.pendingWidth = 0;
					}
					state.pendingWidth += width;
					continue;
				}
				state.tokenWidth += width;
				if ((info & WHITESPACE) === 0) state.tokenHasText = true;
			} else {
				if (state.tokenStart >= 0) this.closeToken(state, index);
				state.tokenStart = index;
				state.tokenKind = kind;
				state.tokenWidth = width;
				state.tokenHasText = (info & WHITESPACE) === 0;
				state.breaking = false;
			}
			if (state.tokenHasText && state.tokenWidth > maxWidth) this.breakWord(state, index + 1);
		}
	}

	/** An over-wide word ends the pending row and breaks between graphemes, as breakLongWord does. */
	private breakWord(state: WrapState, wordEnd: number): void {
		const classes = this.classes;
		const maxWidth = this.currentWidth;
		if (state.pendingStart < state.tokenStart) {
			this.emit(state.pendingStart, state.tokenStart, state.pendingWidth);
		}
		state.pendingStart = state.tokenStart;
		state.pendingWidth = 0;
		for (let index = state.tokenStart; index < wordEnd; index++) {
			const width = classes[index]! >>> WIDTH_SHIFT;
			if (state.pendingWidth + width > maxWidth) {
				this.emit(state.pendingStart, index, state.pendingWidth);
				state.pendingStart = index;
				state.pendingWidth = 0;
			}
			state.pendingWidth += width;
		}
		state.breaking = true;
	}

	private closeToken(state: WrapState, tokenEnd: number): void {
		if (state.breaking) return;
		if (state.pendingWidth > 0 && state.pendingWidth + state.tokenWidth > this.currentWidth) {
			this.emit(state.pendingStart, state.tokenStart, state.pendingWidth);
			if (state.tokenHasText) {
				state.pendingStart = state.tokenStart;
				state.pendingWidth = state.tokenWidth;
			} else {
				state.pendingStart = tokenEnd;
				state.pendingWidth = 0;
			}
			return;
		}
		state.pendingWidth += state.tokenWidth;
	}

	private finishHardLine(state: WrapState, end: number): void {
		if (state.tokenStart >= 0) this.closeToken(state, end);
		if (state.pendingStart < end) this.emit(state.pendingStart, end, state.pendingWidth);
		this.rows[this.rows.length - 1]!.hardBreak = true;
	}

	/** Emits graphemes [from, to) as a row without their trailing whitespace. */
	private emit(from: number, to: number, width: number): void {
		const classes = this.classes;
		while (to > from && (classes[to - 1]! & WHITESPACE) !== 0) {
			to--;
			width -= classes[to]! >>> WIDTH_SHIFT;
		}
		this.rows.push({ start: this.starts[from]!, end: this.starts[to]!, width, hardBreak: false });
	}
}
