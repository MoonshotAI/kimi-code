import type { TerminalColorMode } from "../colors.ts";
import { serializeCells, shownWidth } from "./ansi-line.ts";
import { CellBuffer, CONTINUATION } from "./cell-buffer.ts";

const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const CLEAR_SCREEN = "\x1b[2J";
const ERASE_TO_END_OF_LINE = "\x1b[K";
const RESET_SCROLL_REGION = "\x1b[r";

/** Moving the cursor takes about as many bytes as writing this many cells. */
const MOVE_COSTS_CELLS = 4;

/**
 * Rows are looked for at other rows in pieces this many cells wide: a column that changes in every row, as one does
 * when a scrollbar shows up, leaves the other pieces of each row to be found.
 */
const PIECE_CELLS = 16;

/** Terminals disagree on how many cells an emoji takes. */
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;

export interface PresentedImage {
	readonly row: number;
	readonly column: number;
	readonly sequence: string;
}

export interface PresentOptions {
	/** The terminal shows nothing the presenter knows of: the first frame, or the first after a resize. */
	readonly fullRedraw: boolean;
	/** Write every row whole and draw `images`, as after the sequences in `before` took the images off the screen. */
	readonly rewriteRows?: boolean;
	readonly before?: string;
	/** The images the frame shows. While it shows any, no rows are scrolled: terminals differ in what that moves. */
	readonly images?: readonly PresentedImage[];
	readonly imagesLast?: boolean;
	readonly cursor: { readonly row: number; readonly col: number } | null;
	readonly showHardwareCursor: boolean;
}

/** Text to write from a column of a row. */
export interface RowRun {
	readonly column: number;
	readonly text: string;
}

/**
 * Turns each frame into what to write for a terminal that shows the frame before to show it.
 *
 * A terminal may show the output of a frame at any point within it, so nothing is erased to be written again: cells
 * are written over, and what is left of a longer row is erased after. Only a row that scrolling the terminal uncovers
 * is blank before it is written, and rows are scrolled one at a time so that it is never more than one row.
 */
export class FramePresenter {
	private shown: CellBuffer | null = null;
	private cursor = "";
	private readonly colorMode: TerminalColorMode;

	/** Writes frames for a terminal that shows colors as `colorMode` says. */
	constructor(colorMode: TerminalColorMode = "truecolor") {
		this.colorMode = colorMode;
	}

	/** What to write for the terminal to show `next`: nothing when it shows that already, cursor included. */
	present(next: CellBuffer, options: PresentOptions): string {
		const shown = this.shownFrameFor(next, options.fullRedraw);
		const rewrite = options.rewriteRows === true;
		const images = options.images ?? [];
		let output = options.before ?? "";
		if (options.fullRedraw && !rewrite) output += CLEAR_SCREEN;

		const changed = rewrite ? undefined : changedRows(shown, next);
		const scroll =
			changed === undefined || options.fullRedraw || images.length > 0
				? undefined
				: scrollRows(shown, next, changed, this.colorMode);
		if (scroll) output += scroll.output;

		const imageCommands = rewrite ? imageCommandsByRow(images) : undefined;
		let lastImages = "";
		// A scroll changes which rows differ from what the terminal shows.
		for (const y of changed === undefined || scroll ? rowsOf(next) : changed) {
			if (scroll && y >= scroll.written && y < scroll.written + scroll.count) continue;
			const runs = rewrite ? [rewriteRow(next, y, this.colorMode)] : patchRow(shown, next, y, this.colorMode);
			for (const { column, text } of runs) output += `\x1b[${y + 1};${column + 1}H${text}`;
			const commands = imageCommands?.get(y);
			if (commands === undefined) continue;
			if (options.imagesLast) lastImages += commands;
			else output += commands;
		}
		output += lastImages;

		const cursor = cursorSequence(options, next.width);
		if (output === "" && cursor === this.cursor) return "";
		this.cursor = cursor;
		shown.copyFrom(next);
		return BEGIN_SYNCHRONIZED_OUTPUT + output + cursor + END_SYNCHRONIZED_OUTPUT;
	}

	private shownFrameFor(next: CellBuffer, fullRedraw: boolean): CellBuffer {
		const shown = this.shown;
		const sameSize = shown !== null && shown.width === next.width && shown.height === next.height;
		if (!fullRedraw) {
			if (!sameSize) {
				const last = shown ? `a ${shown.width}x${shown.height} frame` : "no frame";
				throw new Error(`A ${next.width}x${next.height} frame after ${last} needs fullRedraw`);
			}
			return shown;
		}
		if (sameSize) {
			shown.clear();
			return shown;
		}
		this.shown = new CellBuffer(next.width, next.height);
		return this.shown;
	}
}

/**
 * What to write over row `y`, which shows the cells of `shown`, for it to show those of `next`: the cells that differ,
 * then an erase of what a shorter row leaves. A changed row with a grapheme whose width terminals disagree on is
 * written whole instead, since a write past it could land in another column than here.
 */
export function patchRow(shown: CellBuffer, next: CellBuffer, y: number, mode: TerminalColorMode): RowRun[] {
	const row = y * next.width;
	const end = shownWidth(next, y);
	const shorter = shownWidth(shown, y) > end;
	let x = 0;
	while (x < end && sameCell(shown, row + x, next, row + x)) x++;
	if (x === end && !shorter) return [];
	if (hasUnsureWidth(shown, y) || hasUnsureWidth(next, y)) return [rewriteRow(next, y, mode)];

	const runs: RowRun[] = [];
	let erased = false;
	while (x < end) {
		if (sameCell(shown, row + x, next, row + x)) {
			x++;
			continue;
		}
		let from = x;
		while (from > 0 && next.chars[row + from] === CONTINUATION) from--;
		let to = x + 1;
		for (let ahead = to; ahead < end && ahead - to < MOVE_COSTS_CELLS; ahead++) {
			if (!sameCell(shown, row + ahead, next, row + ahead)) to = ahead + 1;
		}
		while (to < end && next.chars[row + to] === CONTINUATION) to++;
		erased = shorter && to === end;
		runs.push({ column: from, text: serializeCells(next, y, from, to, mode) + (erased ? ERASE_TO_END_OF_LINE : "") });
		x = to;
	}
	if (shorter && !erased) runs.push({ column: end, text: ERASE_TO_END_OF_LINE });
	return runs;
}

/** Row `y` from its first column, and an erase of whatever the terminal shows after it. */
export function rewriteRow(next: CellBuffer, y: number, mode: TerminalColorMode): RowRun {
	const end = shownWidth(next, y);
	// The cursor stays in the last column after a cell is written there, and an erase from it would take that cell.
	const erase = end < next.width ? ERASE_TO_END_OF_LINE : "";
	return { column: 0, text: serializeCells(next, y, 0, end, mode) + erase };
}

function hasUnsureWidth(buffer: CellBuffer, y: number): boolean {
	const row = y * buffer.width;
	for (let index = row; index < row + buffer.width; index++) {
		const grapheme = buffer.chars[index]!;
		const code = grapheme.codePointAt(0);
		if (code === undefined || code < 0xa9) continue;
		if (grapheme.length > (code > 0xffff ? 2 : 1) || EMOJI.test(grapheme)) return true;
	}
	return false;
}

function sameCell(a: CellBuffer, at: number, b: CellBuffer, bt: number): boolean {
	return (
		a.chars[at] === b.chars[bt] &&
		a.fg[at] === b.fg[bt] &&
		a.bg[at] === b.bg[bt] &&
		a.attrs[at] === b.attrs[bt] &&
		a.links[at] === b.links[bt]
	);
}

function rowsOf(buffer: CellBuffer): number[] {
	return Array.from({ length: buffer.height }, (_, y) => y);
}

/** The rows of `next` that differ from the same row of `shown`. */
function changedRows(shown: CellBuffer, next: CellBuffer): number[] {
	const changed: number[] = [];
	for (let y = 0; y < next.height; y++) {
		const row = y * next.width;
		for (let index = row; index < row + next.width; index++) {
			if (sameCell(shown, index, next, index)) continue;
			changed.push(y);
			break;
		}
	}
	return changed;
}

/** How many cells of row `y` of `next` differ from row `shownY` of `shown`. */
function differingCells(shown: CellBuffer, shownY: number, next: CellBuffer, y: number): number {
	let count = 0;
	for (let x = 0; x < next.width; x++) {
		if (!sameCell(shown, shownY * next.width + x, next, y * next.width + x)) count++;
	}
	return count;
}

interface Scroll {
	/** Scrolls the rows and writes the rows that uncovers. */
	readonly output: string;
	/** The first of the `count` rows the output has written. */
	readonly written: number;
	readonly count: number;
}

/**
 * Scrolls a region of `shown` as the returned output scrolls it on the terminal, when that leaves fewer cells to write
 * for the terminal to show `next` than writing them in place does.
 */
function scrollRows(
	shown: CellBuffer,
	next: CellBuffer,
	changed: readonly number[],
	mode: TerminalColorMode,
): Scroll | undefined {
	const by = commonRowShift(shown, next, changed);
	if (by === 0) return undefined;
	const count = Math.abs(by);
	const first = Math.max(0, -by);
	// How many fewer cells are left to write in each row once it shows the row `by` rows below it.
	const gains: number[] = [];
	for (let y = first; y < Math.min(next.height, next.height - by); y++) {
		gains.push(differingCells(shown, y, next, y) - differingCells(shown, y + by, next, y));
	}

	// The run of rows that gain the most.
	let most = 0;
	let top = first;
	let end = first;
	let run = 0;
	let runTop = first;
	for (const [index, gain] of gains.entries()) {
		if (run <= 0) {
			run = 0;
			runTop = first + index;
		}
		run += gain;
		if (run > most) {
			most = run;
			top = runTop;
			end = first + index + 1;
		}
	}
	// The region ends with the last row that takes most of its text from the row the scroll moves there. A row past
	// that is not one of those that moved, and may show the same text before and after: scrolled, it would be blank in
	// between. A blank row is past that too, and the terminal leaves it blank where it belongs.
	const blank = new CellBuffer(next.width, 1);
	const moved = (y: number) => 2 * differingCells(shown, y + by, next, y) < differingCells(blank, 0, next, y);
	if (by > 0) while (end > top && !moved(end - 1)) end--;
	else while (top < end && !moved(top)) top++;
	if (top === end) return undefined;

	const written = by > 0 ? end : top - count;
	const regionTop = Math.min(top, written);
	const regionBottom = Math.max(end, written + count) - 1;
	// The terminal leaves the row at this edge of the region blank each time it scrolls a row.
	const edge = by > 0 ? regionBottom : regionTop;
	const region = `\x1b[${regionTop + 1};${regionBottom + 1}r`;
	const scrollOneRow = by > 0 ? "\x1b[1S" : "\x1b[1T";
	const toEdge = `\x1b[${edge + 1};1H`;
	let saved = -(region.length + count * (scrollOneRow.length + toEdge.length) + RESET_SCROLL_REGION.length);
	for (let y = top; y < end; y++) saved += gains[y - first]!;
	for (let y = written; y < written + count; y++) {
		saved += differingCells(shown, y, next, y) - differingCells(blank, 0, next, y);
	}
	if (saved <= 0) return undefined;

	shown.scrollRows(regionTop, regionBottom, by);
	// Each row is written before the next is scrolled, in the order that the scrolls after it take it to its place.
	let output = region;
	for (let step = 0; step < count; step++) {
		const y = by > 0 ? written + step : written + count - 1 - step;
		output += scrollOneRow;
		for (const { column, text } of patchRow(shown, next, y, mode)) output += `\x1b[${edge + 1};${column + 1}H${text}`;
	}
	return { output: output + RESET_SCROLL_REGION, written, count };
}

/**
 * How many rows down in `shown` most pieces of the `changed` rows of `next` are found, 0 when none is found elsewhere.
 * Negative when they are found above.
 */
function commonRowShift(shown: CellBuffer, next: CellBuffer, changed: readonly number[]): number {
	if (changed.length < 2) return 0;

	const shownRows = new Map<number, number[]>();
	for (let y = 0; y < shown.height; y++) {
		for (let x = 0; x < shown.width; x += PIECE_CELLS) {
			const hash = pieceHash(shown, y, x);
			if (hash === undefined) continue;
			const rows = shownRows.get(hash);
			if (rows) rows.push(y);
			else shownRows.set(hash, [y]);
		}
	}
	const found = new Map<number, number>();
	for (const y of changed) {
		for (let x = 0; x < next.width; x += PIECE_CELLS) {
			const hash = pieceHash(next, y, x);
			if (hash === undefined) continue;
			for (const shownY of shownRows.get(hash) ?? []) {
				if (shownY !== y) found.set(shownY - y, (found.get(shownY - y) ?? 0) + 1);
			}
		}
	}
	let common = 0;
	let most = 0;
	for (const [by, count] of found) {
		if (count > most || (count === most && Math.abs(by) < Math.abs(common))) {
			common = by;
			most = count;
		}
	}
	return common;
}

/** A number that the pieces from column `x` with the same cells share, undefined for a blank piece. */
function pieceHash(buffer: CellBuffer, y: number, x: number): number | undefined {
	const row = y * buffer.width;
	let hash = x;
	let isBlank = true;
	for (let index = row + x; index < row + Math.min(buffer.width, x + PIECE_CELLS); index++) {
		const char = buffer.chars[index]!;
		const code = char === "" ? 0 : char.charCodeAt(0);
		const style = buffer.fg[index]! * 7 + buffer.bg[index]! * 13 + buffer.attrs[index]!;
		if (code !== 32 || style !== 0) isBlank = false;
		hash = (Math.imul(hash, 31) + code + style) | 0;
	}
	return isBlank ? undefined : hash;
}

function cursorSequence({ cursor, showHardwareCursor }: PresentOptions, width: number): string {
	if (!cursor) return "\x1b[?25l";
	const position = `\x1b[${cursor.row + 1};${Math.min(width, cursor.col) + 1}H`;
	return position + (showHardwareCursor ? "\x1b[?25h" : "\x1b[?25l");
}

function imageCommandsByRow(images: readonly PresentedImage[]): Map<number, string> {
	const rows = new Map<number, string>();
	for (const { row, column, sequence } of images) {
		rows.set(row, `${rows.get(row) ?? ""}\x1b[${row + 1};${column + 1}H${sequence}`);
	}
	return rows;
}
