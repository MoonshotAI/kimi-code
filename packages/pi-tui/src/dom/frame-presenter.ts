import { type Pen, SGR_ATTRIBUTES } from "./ansi-line.ts";
import { CellBuffer, type CellPools, ColorMode, CONTINUATION, colorMode, colorValue, SPACE } from "./cell-buffer.ts";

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
			const line = `\x1b[${y + 1};1H${raw}`;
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
		this.previous = new CellBuffer(next.width, next.height, next.pools);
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
	const row = y * buffer.width;
	let end = row + buffer.width;
	while (end > row && isErased(buffer, end - 1)) end--;
	const pen: Pen = { fg: 0, bg: 0, attrs: 0, link: 0 };
	// Rows are written from column 1: moving the cursor to a column inside the row would rely on the terminal
	// measuring every grapheme before it the way visibleWidth() does.
	let output = `\x1b[${y + 1};1H${CLEAR_LINE}`;
	for (let index = row; index < end; index++) {
		if (buffer.chars[index] === CONTINUATION) continue;
		output += penTransition(pen, buffer, index) + buffer.graphemeAt(index);
	}
	return output + resetPen(pen, buffer.pools);
}

function isErased(buffer: CellBuffer, index: number): boolean {
	return (
		buffer.chars[index] === SPACE &&
		buffer.fg[index] === 0 &&
		buffer.bg[index] === 0 &&
		buffer.attrs[index] === 0 &&
		buffer.links[index] === 0
	);
}

function penTransition(pen: Pen, buffer: CellBuffer, index: number): string {
	let output = "";
	const link = buffer.links[index]!;
	if (link !== pen.link) {
		if (pen.link !== 0) output += closeLink(buffer.pools.links.get(pen.link));
		output += buffer.pools.links.get(link);
		pen.link = link;
	}

	const fg = buffer.fg[index]!;
	const bg = buffer.bg[index]!;
	const attrs = buffer.attrs[index]!;
	if (fg === pen.fg && bg === pen.bg && attrs === pen.attrs) return output;
	const params: string[] = [];
	if ((pen.attrs & ~attrs) !== 0) {
		params.push("0");
		pen.fg = 0;
		pen.bg = 0;
		pen.attrs = 0;
	}
	for (const [param, attr] of SGR_ATTRIBUTES) {
		if ((attrs & attr) !== 0 && (pen.attrs & attr) === 0) params.push(String(param));
	}
	if (fg !== pen.fg) params.push(colorParams(fg, 30));
	if (bg !== pen.bg) params.push(colorParams(bg, 40));
	pen.fg = fg;
	pen.bg = bg;
	pen.attrs = attrs;
	return `${output}\x1b[${params.join(";")}m`;
}

function colorParams(color: number, base: 30 | 40): string {
	const value = colorValue(color);
	switch (colorMode(color)) {
		case ColorMode.Default:
			return String(base + 9);
		case ColorMode.Palette16:
			return String(value < 8 ? base + value : base + 60 + value - 8);
		case ColorMode.Palette256:
			return `${base + 8};5;${value}`;
		case ColorMode.Rgb:
			return `${base + 8};2;${value >> 16};${(value >> 8) & 0xff};${value & 0xff}`;
	}
}

function resetPen(pen: Pen, pools: CellPools): string {
	let output = "";
	if (pen.fg !== 0 || pen.bg !== 0 || pen.attrs !== 0) output += "\x1b[0m";
	if (pen.link !== 0) output += closeLink(pools.links.get(pen.link));
	return output;
}

/** Close a link with the terminator its open sequence used; some terminals only make BEL-terminated links clickable. */
function closeLink(open: string): string {
	return open.endsWith("\x07") ? "\x1b]8;;\x07" : "\x1b]8;;\x1b\\";
}
