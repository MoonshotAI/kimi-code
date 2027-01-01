import type { TerminalColorMode } from "../colors.ts";
import { isErased, serializeCells, shownWidth } from "./ansi-line.ts";
import { CellBuffer, CONTINUATION } from "./cell-buffer.ts";

const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const CLEAR_SCREEN = "\x1b[2J";
const ERASE_TO_END_OF_LINE = "\x1b[K";
const ERASE_LINE = "\x1b[2K";
const RESET_SCROLL_REGION = "\x1b[r";
/** In the last row of a scroll region, moves the region's rows up one. */
const LINE_FEED = "\n";
/** In the first row of a scroll region, moves the region's rows down one. */
const REVERSE_INDEX = "\x1bM";

const MOVE_COSTS_CELLS = 4;

/** A scroll that changes fewer rows than this saves too little to look for. */
const FEWEST_CHANGED_ROWS_OF_A_SCROLL = 3;

const PIECE_CELLS = 16;

/** Terminals disagree on how many cells an emoji takes. */
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;

export interface PresentedImage {
	readonly row: number;
	readonly column: number;
	readonly sequence: string;
}

export interface PresentOptions {
	readonly fullRedraw: boolean;
	readonly rewriteRows?: boolean;
	/** The only rows that can differ from the frame presented last. Every row is compared when this is left out. */
	readonly dirtyRows?: readonly number[];
	/** Kitty frees the data of an image that has no placement when the screen is cleared. */
	readonly screenClearFreesImages?: boolean;
	readonly before?: string;
	/** While the frame shows any image, no rows are scrolled: terminals differ in what that moves. */
	readonly images?: readonly PresentedImage[];
	readonly imagesLast?: boolean;
	readonly cursor: { readonly row: number; readonly col: number } | null;
	readonly showHardwareCursor: boolean;
}

export interface RowRun {
	readonly column: number;
	readonly text: string;
}

/**
 * A terminal may show the output of a frame at any point within it, so a frame of the size it shows erases nothing to
 * write it again: cells are written over, and what is left of a longer row is erased after. Only a row that scrolling
 * the terminal uncovers is blank before it is written, and rows are scrolled one at a time so that it is never more
 * than one row.
 */
export class FramePresenter {
	private shown: CellBuffer | null = null;
	private cursor = "";
	private readonly colorMode: TerminalColorMode;
	private readonly scrollsRows: boolean;

	/**
	 * Writes frames for a terminal that shows colors as `colorMode` says. Rows that moved are written over in place
	 * unless the terminal `scrollsRows`.
	 */
	constructor(colorMode: TerminalColorMode = "truecolor", scrollsRows = true) {
		this.colorMode = colorMode;
		this.scrollsRows = scrollsRows;
	}

	present(next: CellBuffer, options: PresentOptions): string {
		const lastShown = this.shown;
		const hasNewSize = lastShown?.width !== next.width || lastShown.height !== next.height;
		if (hasNewSize && !options.fullRedraw) {
			const last = lastShown ? `a ${lastShown.width}x${lastShown.height} frame` : "no frame";
			throw new Error(`A ${next.width}x${next.height} frame after ${last} needs fullRedraw`);
		}
		const shown = hasNewSize ? new CellBuffer(next.width, next.height) : lastShown;
		this.shown = shown;
		const rewrite = options.fullRedraw || options.rewriteRows === true;
		const images = options.images ?? [];
		let output = options.before ?? "";
		// What a terminal shows after its size changes is not known, so only then is anything erased before it is written.
		let eraseRowFirst = "";
		if (hasNewSize && options.screenClearFreesImages) eraseRowFirst = ERASE_LINE;
		else if (hasNewSize) output += CLEAR_SCREEN;

		const changed = rewrite ? rowsOf(next) : changedRows(shown, next, options.dirtyRows);
		const canScroll = this.scrollsRows && !rewrite && images.length === 0;
		const scroll = canScroll ? findRowScroll(shown, next, changed) : undefined;
		if (scroll) output += applyRowScroll(shown, next, scroll, this.colorMode);

		const imageCommands = rewrite ? imageCommandsByRow(images) : undefined;
		let lastImages = "";
		for (const y of scroll ? changedRows(shown, next) : changed) {
			const runs = rewrite ? [rewriteRow(next, y, this.colorMode)] : patchRow(shown, next, y, this.colorMode);
			for (const { column, text } of runs) output += moveTo(y, column) + eraseRowFirst + text;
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
}

/**
 * A changed row with a grapheme whose width terminals disagree on is written whole instead, since a write past it
 * could land in another column than here.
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

function changedRows(shown: CellBuffer, next: CellBuffer, rows: readonly number[] = rowsOf(next)): number[] {
	const changed: number[] = [];
	for (const y of rows) {
		const row = y * next.width;
		for (let index = row; index < row + next.width; index++) {
			if (sameCell(shown, index, next, index)) continue;
			changed.push(y);
			break;
		}
	}
	return changed;
}

function differingCells(shown: CellBuffer, shownY: number, next: CellBuffer, y: number): number {
	let count = 0;
	for (let x = 0; x < next.width; x++) {
		if (!sameCell(shown, shownY * next.width + x, next, y * next.width + x)) count++;
	}
	return count;
}

interface Rows {
	readonly firstRow: number;
	readonly lastRow: number;
}

interface RowScroll extends Rows {
	readonly rowsUp: number;
}

function findRowScroll(shown: CellBuffer, next: CellBuffer, changed: readonly number[]): RowScroll | undefined {
	const rowsUp = rowsMovedUp(shown, next, changed);
	if (rowsUp === 0) return undefined;
	const saved = cellsSavedPerRow(shown, next, rowsUp);
	const moved = trimUncoveredSideToMovedRow(shown, next, rowsUp, mostSavingRows(saved));
	if (!moved) return undefined;
	const scroll =
		rowsUp > 0
			? { rowsUp, firstRow: moved.firstRow, lastRow: moved.lastRow + rowsUp }
			: { rowsUp, firstRow: moved.firstRow + rowsUp, lastRow: moved.lastRow };

	let cellsSaved = 0;
	for (let y = moved.firstRow; y <= moved.lastRow; y++) cellsSaved += saved[y]!;
	for (const y of rowsUncoveredInOrder(scroll)) cellsSaved += differingCells(shown, y, next, y) - shownCells(next, y);
	return cellsSaved > scrollSequencesLength(scroll) ? scroll : undefined;
}

function applyRowScroll(shown: CellBuffer, next: CellBuffer, scroll: RowScroll, mode: TerminalColorMode): string {
	const uncovered = rowsUncoveredInOrder(scroll);
	const rowLeftBlank = rowLeftBlankBy(scroll);
	shown.scrollRows(scroll.firstRow, scroll.lastRow, scroll.rowsUp);
	let output = scrollRegion(scroll);
	for (const y of uncovered) {
		output += scrollOneRow(scroll);
		for (const { column, text } of patchRow(shown, next, y, mode)) {
			output += (column === 0 ? "" : moveTo(rowLeftBlank, column)) + text;
		}
	}
	shown.copyRowsFrom(next, Math.min(...uncovered), Math.max(...uncovered));
	return output + RESET_SCROLL_REGION;
}

/**
 * Scrolls as printing a line at the edge of a region does, which every terminal has to get right; the sequences that
 * scroll by a count are missing from some. The cursor is left in the first column of the row that is uncovered.
 */
function scrollOneRow(scroll: RowScroll): string {
	return moveTo(rowLeftBlankBy(scroll), 0) + (scroll.rowsUp > 0 ? LINE_FEED : REVERSE_INDEX);
}

function scrollSequencesLength(scroll: RowScroll): number {
	const scrolls = Math.abs(scroll.rowsUp) * scrollOneRow(scroll).length;
	return scrollRegion(scroll).length + scrolls + RESET_SCROLL_REGION.length;
}

function scrollRegion({ firstRow, lastRow }: Rows): string {
	return `\x1b[${firstRow + 1};${lastRow + 1}r`;
}

function rowLeftBlankBy({ rowsUp, firstRow, lastRow }: RowScroll): number {
	return rowsUp > 0 ? lastRow : firstRow;
}

function rowsUncoveredInOrder({ rowsUp, firstRow, lastRow }: RowScroll): number[] {
	const count = Math.abs(rowsUp);
	return Array.from({ length: count }, (_, step) =>
		rowsUp > 0 ? lastRow - count + 1 + step : firstRow + count - 1 - step,
	);
}

function cellsSavedPerRow(shown: CellBuffer, next: CellBuffer, rowsUp: number): number[] {
	return rowsOf(next).map((y) => {
		const isOnScreen = y + rowsUp >= 0 && y + rowsUp < shown.height;
		if (!isOnScreen) return Number.NEGATIVE_INFINITY;
		return differingCells(shown, y, next, y) - differingCells(shown, y + rowsUp, next, y);
	});
}

function mostSavingRows(saved: readonly number[]): Rows | undefined {
	let most = 0;
	let rows: Rows | undefined;
	let run = 0;
	let runFirstRow = 0;
	for (const [y, cells] of saved.entries()) {
		if (run <= 0) {
			run = 0;
			runFirstRow = y;
		}
		run += cells;
		if (run > most) {
			most = run;
			rows = { firstRow: runFirstRow, lastRow: y };
		}
	}
	return rows;
}

function trimUncoveredSideToMovedRow(
	shown: CellBuffer,
	next: CellBuffer,
	rowsUp: number,
	rows: Rows | undefined,
): Rows | undefined {
	if (!rows) return undefined;
	const hasMoved = (y: number) => 2 * differingCells(shown, y + rowsUp, next, y) < shownCells(next, y);
	let { firstRow, lastRow } = rows;
	if (rowsUp > 0) while (lastRow >= firstRow && !hasMoved(lastRow)) lastRow--;
	else while (firstRow <= lastRow && !hasMoved(firstRow)) firstRow++;
	return firstRow <= lastRow ? { firstRow, lastRow } : undefined;
}

function shownCells(buffer: CellBuffer, y: number): number {
	let count = 0;
	for (let index = y * buffer.width; index < (y + 1) * buffer.width; index++) {
		if (!isErased(buffer, index)) count++;
	}
	return count;
}

function rowsMovedUp(shown: CellBuffer, next: CellBuffer, changed: readonly number[]): number {
	if (changed.length < FEWEST_CHANGED_ROWS_OF_A_SCROLL) return 0;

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
	let rowsUp = 0;
	let most = 0;
	for (const [candidate, count] of found) {
		if (count > most || (count === most && Math.abs(candidate) < Math.abs(rowsUp))) {
			rowsUp = candidate;
			most = count;
		}
	}
	return rowsUp;
}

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

function moveTo(row: number, column: number): string {
	return `\x1b[${row + 1};${column + 1}H`;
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
