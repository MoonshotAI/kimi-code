import type { TerminalColorMode } from "../colors.ts";
import { CLEAR_TO_LINE_END } from "../tui.ts";
import { serializeCells, shownWidth } from "./ansi-line.ts";
import { CellBuffer, CONTINUATION, SPACE } from "./cell-buffer.ts";

const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const CLEAR_SCREEN = "\x1b[2J";
const CLEAR_LINE = "\x1b[2K";
/** About the characters it takes to move the cursor to a cell. */
const CURSOR_MOVE_LENGTH = 8;
const MIN_SCROLLED_ROWS = 4;
/** A row that differs by no more cells than this from one that moved is that row, with its scroll bar repainted. */
const SCROLLED_ROW_DIFFERENCES = 2;
/** What redrawing a row counts at most, so that comparing two rows that have little in common stops early. */
const MAX_ROW_COST = 64;
const UNCERTAIN_WIDTH = /[\p{Extended_Pictographic}\p{Mark}\p{Private_Use}\p{Unassigned}]/u;

export interface PresentedImage {
	readonly row: number;
	readonly column: number;
	readonly sequence: string;
}

export interface PresentOptions {
	readonly fullRedraw: boolean;
	readonly rewriteRows?: boolean;
	readonly before?: string;
	readonly images?: readonly PresentedImage[];
	readonly imagesLast?: boolean;
	readonly cursor: { readonly row: number; readonly col: number } | null;
	readonly showHardwareCursor: boolean;
}

/** Rows from `top` to `bottom` whose content moved up by `rows`, or down when that is negative. */
interface ScrolledRows {
	readonly top: number;
	readonly bottom: number;
	readonly rows: number;
}

export class FramePresenter {
	private previous: CellBuffer | null = null;
	/** The cursor sequence of the last frame, or undefined once something else may have moved or hidden the cursor. */
	private cursor: string | undefined;
	private showsImages = false;
	private readonly colorMode: TerminalColorMode;

	/** Writes frames for a terminal that shows colors as `colorMode` says. */
	constructor(colorMode: TerminalColorMode = "truecolor") {
		this.colorMode = colorMode;
	}

	/** Has the next frame place the cursor again, though it may be where the last frame left it. */
	forgetCursor(): void {
		this.cursor = undefined;
	}

	/** What to write to show the frame, or an empty string when the terminal shows it already. */
	present(next: CellBuffer, options: PresentOptions): string {
		const previous = this.previousFrameFor(next, options.fullRedraw);
		const incremental = !options.fullRedraw && !options.rewriteRows;
		if (!incremental) this.showsImages = false;
		if (options.images?.length) this.showsImages = true;

		let content = this.rows(previous, next, options);
		// Terminals disagree on whether an image scrolls with the rows it covers.
		const scrolled = incremental && !this.showsImages ? findScrolledRows(previous, next) : undefined;
		if (scrolled) {
			scrollRows(previous, scrolled);
			const afterScroll = scrollSequence(scrolled) + this.rows(previous, next, options);
			content = shorter(afterScroll, content);
		}
		previous.copyFrom(next);

		content = (options.before ?? "") + (options.fullRedraw && !options.rewriteRows ? CLEAR_SCREEN : "") + content;
		const cursor = cursorSequence(next, options);
		if (content === "" && cursor === this.cursor) return "";
		this.cursor = cursor;
		return BEGIN_SYNCHRONIZED_OUTPUT + content + cursor + END_SYNCHRONIZED_OUTPUT;
	}

	private rows(previous: CellBuffer, next: CellBuffer, options: PresentOptions): string {
		const { colorMode } = this;
		const images = imageCommandsByRow(options.images ?? []);
		let output = "";
		let lastImages = "";
		for (let y = 0; y < next.height; y++) {
			if (options.rewriteRows) output += wholeRow(next, y, colorMode);
			else if (!rowChanged(previous, next, y)) continue;
			else if (options.fullRedraw) output += rowOnClearedScreen(next, y, colorMode);
			else output += changedRow(previous, next, y, colorMode);
			const commands = images.get(y);
			if (commands === undefined) continue;
			if (options.imagesLast) lastImages += commands;
			else output += commands;
		}
		return output + lastImages;
	}

	private previousFrameFor(next: CellBuffer, fullRedraw: boolean): CellBuffer {
		const previous = this.previous;
		const sameSize = previous !== null && previous.width === next.width && previous.height === next.height;
		if (!fullRedraw) {
			if (!sameSize) {
				const last = previous ? `a ${previous.width}x${previous.height} frame` : "no frame";
				throw new Error(`A ${next.width}x${next.height} frame after ${last} needs fullRedraw`);
			}
			return previous;
		}
		if (sameSize) {
			previous.clear();
			return previous;
		}
		this.previous = new CellBuffer(next.width, next.height);
		return this.previous;
	}
}

function imageCommandsByRow(images: readonly PresentedImage[]): Map<number, string> {
	const rows = new Map<number, string>();
	for (const { row, column, sequence } of images) {
		rows.set(row, (rows.get(row) ?? "") + moveTo(row, column) + sequence);
	}
	return rows;
}

function cursorSequence(buffer: CellBuffer, { cursor, showHardwareCursor }: PresentOptions): string {
	if (!cursor) return "\x1b[?25l";
	return moveTo(cursor.row, Math.min(buffer.width, cursor.col)) + (showHardwareCursor ? "\x1b[?25h" : "\x1b[?25l");
}

function moveTo(row: number, column: number): string {
	return `\x1b[${row + 1};${column + 1}H`;
}

function shorter(a: string, b: string): string {
	return Buffer.byteLength(a) < Buffer.byteLength(b) ? a : b;
}

function sameCell(a: CellBuffer, aIndex: number, b: CellBuffer, bIndex: number): boolean {
	return (
		a.chars[aIndex] === b.chars[bIndex] &&
		a.fg[aIndex] === b.fg[bIndex] &&
		a.bg[aIndex] === b.bg[bIndex] &&
		a.attrs[aIndex] === b.attrs[bIndex] &&
		a.links[aIndex] === b.links[bIndex]
	);
}

function rowChanged(previous: CellBuffer, next: CellBuffer, y: number): boolean {
	const row = y * next.width;
	for (let index = row; index < row + next.width; index++) {
		if (!sameCell(previous, index, next, index)) return true;
	}
	return false;
}

function rowOnClearedScreen(buffer: CellBuffer, y: number, colorMode: TerminalColorMode): string {
	return moveTo(y, 0) + CLEAR_LINE + serializeCells(buffer, y, 0, shownWidth(buffer, y), colorMode);
}

/**
 * Writes the row over what the terminal shows there, and erases only what is left past its end: erasing the row first
 * would show as a blank row on a terminal without synchronized output.
 */
function wholeRow(buffer: CellBuffer, y: number, colorMode: TerminalColorMode): string {
	return moveTo(y, 0) + cellsAndRest(buffer, y, 0, buffer.width, colorMode);
}

/** Writes the cells from `from` to `to`, and erases the rest of the row instead of the blank cells that end it. */
function cellsAndRest(buffer: CellBuffer, y: number, from: number, to: number, colorMode: TerminalColorMode): string {
	const end = shownWidth(buffer, y);
	if (to <= end) return serializeCells(buffer, y, from, to, colorMode);
	return serializeCells(buffer, y, from, end, colorMode) + CLEAR_TO_LINE_END;
}

/** Writes the cells of the row that changed, or the whole row where that is shorter or the only safe way. */
function changedRow(previous: CellBuffer, next: CellBuffer, y: number, colorMode: TerminalColorMode): string {
	const whole = wholeRow(next, y, colorMode);
	// Moving the cursor to a column inside the row relies on the terminal measuring every grapheme before it the way
	// visibleWidth() does.
	if (!hasCertainWidths(previous, y) || !hasCertainWidths(next, y)) return whole;
	const { width } = next;
	const row = y * width;
	const end = shownWidth(next, y);
	const insideGrapheme = (column: number): boolean =>
		previous.chars[row + column] === CONTINUATION || next.chars[row + column] === CONTINUATION;
	let output = "";
	for (let column = 0; column < width; column++) {
		if (sameCell(previous, row + column, next, row + column)) continue;
		let from = column;
		while (from > 0 && insideGrapheme(from)) from--;
		let to = column + 1;
		// Writing a few cells that did not change takes less than moving the cursor over them.
		for (let at = to; at < width && at - to < CURSOR_MOVE_LENGTH; at++) {
			if (!sameCell(previous, row + at, next, row + at)) to = at + 1;
		}
		while (to < width && insideGrapheme(to)) to++;
		output += moveTo(y, from) + cellsAndRest(next, y, Math.min(from, end), to, colorMode);
		if (to > end) break;
		column = to - 1;
	}
	return shorter(output, whole);
}

/** Whether terminals agree on the width of all that the row shows, which they do not for emoji and icons. */
function hasCertainWidths(buffer: CellBuffer, y: number): boolean {
	const row = y * buffer.width;
	for (let index = row; index < row + buffer.width; index++) {
		const char = buffer.chars[index]!;
		if (char.length > 1 || (char > "~" && UNCERTAIN_WIDTH.test(char))) return false;
	}
	return true;
}

/** About what it takes to turn row `aRow` of `a` into row `bRow` of `b`. */
function rowCost(a: CellBuffer, aRow: number, b: CellBuffer, bRow: number): number {
	const { width } = b;
	let cost = 0;
	for (let column = 0; column < width && cost < MAX_ROW_COST; column++) {
		if (sameCell(a, aRow * width + column, b, bRow * width + column)) continue;
		cost += cost === 0 ? CURSOR_MOVE_LENGTH + 1 : 1;
	}
	return cost;
}

/**
 * Finds the rows whose content moved up or down together, by the distance that leaves the least to redraw. Undefined
 * when moving rows saves nothing.
 */
function findScrolledRows(previous: CellBuffer, next: CellBuffer): ScrolledRows | undefined {
	const costs = Array.from({ length: next.height }, (_, y) => rowCost(previous, y, next, y));
	const first = costs.findIndex((cost) => cost > 0);
	const last = costs.findLastIndex((cost) => cost > 0);
	const changed = last - first + 1;
	if (first < 0 || changed < MIN_SCROLLED_ROWS) return undefined;
	const blankCosts = costs.map((_, y) => {
		const shown = shownWidth(next, y);
		return shown === 0 ? 0 : Math.min(MAX_ROW_COST, CURSOR_MOVE_LENGTH + shown);
	});
	let best: ScrolledRows | undefined;
	let mostSaved = 0;
	for (let distance = 1; distance <= Math.floor(changed / 2); distance++) {
		for (const rows of [distance, -distance]) {
			const run = bestRun(Math.max(first, first - rows), Math.min(last, last - rows), (y) => {
				const cost = rowCost(previous, y + rows, next, y);
				return { saved: costs[y]! - cost, moved: cost <= CURSOR_MOVE_LENGTH + SCROLLED_ROW_DIFFERENCES };
			});
			if (!run) continue;
			const top = Math.min(run.start, run.start + rows);
			const bottom = Math.max(run.end, run.end + rows);
			const height = bottom - top + 1;
			if (height < MIN_SCROLLED_ROWS || distance > Math.floor(height / 2)) continue;
			let { saved } = run;
			// The rows that scroll in are blank until they are drawn.
			for (let row = 0; row < distance; row++) {
				const y = rows > 0 ? bottom - row : top + row;
				saved += costs[y]! - blankCosts[y]!;
			}
			if (saved <= mostSaved) continue;
			mostSaved = saved;
			best = { top, bottom, rows };
		}
	}
	return best;
}

/** The rows from `from` to `to` that together save the most, when more than half of them moved. */
function bestRun(
	from: number,
	to: number,
	measure: (y: number) => { readonly saved: number; readonly moved: boolean },
): { readonly start: number; readonly end: number; readonly saved: number } | undefined {
	let best = { start: 0, end: 0, saved: 0, moved: 0 };
	let run = { start: from, saved: 0, moved: 0 };
	for (let y = from; y <= to; y++) {
		if (run.saved <= 0) run = { start: y, saved: 0, moved: 0 };
		const { saved, moved } = measure(y);
		run.saved += saved;
		if (moved) run.moved++;
		if (run.saved > best.saved) best = { ...run, end: y };
	}
	return best.saved > 0 && best.moved * 2 > best.end - best.start + 1 ? best : undefined;
}

function scrollSequence({ top, bottom, rows }: ScrolledRows): string {
	return `\x1b[${top + 1};${bottom + 1}r\x1b[${Math.abs(rows)}${rows > 0 ? "S" : "T"}\x1b[r`;
}

/** Moves the rows of the buffer as the terminal does for scrollSequence(), which blanks the rows that scroll in. */
function scrollRows(buffer: CellBuffer, { top, bottom, rows }: ScrolledRows): void {
	const start = top * buffer.width;
	const end = (bottom + 1) * buffer.width;
	const distance = Math.abs(rows) * buffer.width;
	const [to, from, stop] = rows > 0 ? [start, start + distance, end] : [start + distance, start, end - distance];
	const [blankFrom, blankTo] = rows > 0 ? [end - distance, end] : [start, start + distance];
	buffer.chars.copyWithin(to, from, stop).fill(SPACE, blankFrom, blankTo);
	buffer.links.copyWithin(to, from, stop).fill("", blankFrom, blankTo);
	for (const cells of [buffer.fg, buffer.bg, buffer.attrs]) {
		cells.copyWithin(to, from, stop).fill(0, blankFrom, blankTo);
	}
}
