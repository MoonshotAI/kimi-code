import { resetAfter, serializeCells, shownWidth } from "./ansi-line.ts";
import { CellBuffer } from "./cell-buffer.ts";

const BEGIN_SYNCHRONIZED_OUTPUT = "\x1b[?2026h";
const END_SYNCHRONIZED_OUTPUT = "\x1b[?2026l";
const CLEAR_SCREEN = "\x1b[2J";
const CLEAR_LINE = "\x1b[2K";

export interface PresentOptions {
	readonly fullRedraw: boolean;
	readonly rewriteRows?: boolean;
	readonly before?: string;
	readonly rawLines?: ReadonlyMap<number, string>;
	readonly rawLinesLast?: boolean;
	readonly cursor: { readonly row: number; readonly col: number } | null;
	readonly showHardwareCursor: boolean;
}

export class FramePresenter {
	private previous: CellBuffer | null = null;

	present(next: CellBuffer, options: PresentOptions): string {
		const previous = this.previousFrameFor(next, options.fullRedraw);
		let output = BEGIN_SYNCHRONIZED_OUTPUT + (options.before ?? "");
		if (options.fullRedraw && !options.rewriteRows) output += CLEAR_SCREEN;
		let lastLines = "";
		for (let y = 0; y < next.height; y++) {
			if (!options.rewriteRows && !rowChanged(previous, next, y)) continue;
			output += writeRow(next, y);
			const raw = options.rawLines?.get(y);
			if (raw === undefined) continue;
			const line = `\x1b[${y + 1};1H${raw}${resetAfter(raw)}`;
			if (options.rawLinesLast) lastLines += line;
			else output += line;
		}
		output += lastLines;
		const { cursor } = options;
		if (cursor) {
			output += `\x1b[${cursor.row + 1};${Math.min(next.width, cursor.col) + 1}H`;
			output += options.showHardwareCursor ? "\x1b[?25h" : "\x1b[?25l";
		} else {
			output += "\x1b[?25l";
		}
		output += END_SYNCHRONIZED_OUTPUT;
		previous.copyFrom(next);
		return output;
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

function rowChanged(previous: CellBuffer, next: CellBuffer, y: number): boolean {
	const row = y * next.width;
	for (let index = row; index < row + next.width; index++) {
		if (
			previous.chars[index] !== next.chars[index] ||
			previous.fg[index] !== next.fg[index] ||
			previous.bg[index] !== next.bg[index] ||
			previous.attrs[index] !== next.attrs[index] ||
			previous.links[index] !== next.links[index]
		) {
			return true;
		}
	}
	return false;
}

function writeRow(buffer: CellBuffer, y: number): string {
	// Rows are written from column 1: moving the cursor to a column inside the row would rely on the terminal
	// measuring every grapheme before it the way visibleWidth() does.
	return `\x1b[${y + 1};1H${CLEAR_LINE}${serializeCells(buffer, y, 0, shownWidth(buffer, y))}`;
}
