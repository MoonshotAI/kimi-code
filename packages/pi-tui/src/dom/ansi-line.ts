import { ansi256ToAnsi16, rgbToAnsi16, rgbToAnsi256, type TerminalColorMode } from "../colors.ts";
import { CURSOR_MARKER } from "../tui.ts";
import { ansiCodeLength, graphemesOf, graphemeWidth, normalizeTerminalOutput, parseOsc8Hyperlink } from "../utils.ts";
import {
	CellAttr,
	type CellBuffer,
	ColorMode,
	CONTINUATION,
	colorMode,
	colorValue,
	packColor,
	SPACE,
} from "./cell-buffer.ts";

export interface ParsedLine {
	readonly width: number;
	readonly chars: readonly string[];
	readonly fg: Uint32Array;
	readonly bg: Uint32Array;
	readonly attrs: Uint8Array;
	readonly links: readonly string[];
	readonly hrefs: readonly string[];
	readonly cursorColumn: number | null;
}

const SGR_ATTRIBUTES: ReadonlyMap<number, number> = new Map([
	[1, CellAttr.Bold],
	[2, CellAttr.Dim],
	[3, CellAttr.Italic],
	[4, CellAttr.Underline],
	[5, CellAttr.Blink],
	[7, CellAttr.Inverse],
	[8, CellAttr.Hidden],
	[9, CellAttr.Strikethrough],
]);

const SGR_ATTRIBUTES_OFF: ReadonlyMap<number, number> = new Map([
	[21, CellAttr.Bold],
	[22, CellAttr.Bold | CellAttr.Dim],
	[23, CellAttr.Italic],
	[24, CellAttr.Underline],
	[25, CellAttr.Blink],
	[27, CellAttr.Inverse],
	[28, CellAttr.Hidden],
	[29, CellAttr.Strikethrough],
]);

export interface Pen {
	fg: number;
	bg: number;
	attrs: number;
	link: string;
}

interface EscapeCode {
	readonly offset: number;
	readonly code: string;
}

export function parseAnsiLine(line: string, stopColumn = Number.POSITIVE_INFINITY): ParsedLine {
	const { text, codes } = separateEscapeCodes(normalizeTerminalOutput(line));
	const pen: Pen = { fg: 0, bg: 0, attrs: 0, link: "" };
	const chars: string[] = [];
	const fg: number[] = [];
	const bg: number[] = [];
	const attrs: number[] = [];
	const links: string[] = [];
	const hrefs: string[] = [];
	let parsedLink = "";
	let href = "";
	let cursorColumn: number | null = null;
	let nextCode = 0;
	const applyCodesUpTo = (offset: number): void => {
		for (; nextCode < codes.length && codes[nextCode]!.offset <= offset; nextCode++) {
			const { code } = codes[nextCode]!;
			if (code === CURSOR_MARKER) cursorColumn ??= chars.length;
			else applyEscapeCode(pen, code);
		}
	};

	let offset = 0;
	for (const grapheme of graphemesOf(text)) {
		// Checks where a grapheme starts rather than where it ends, so a wide one that starts in the last column stays
		// whole: TuiDomScreen tells a grapheme cut at the screen edge by the continuation cell past that column.
		if (chars.length >= stopColumn) break;
		applyCodesUpTo(offset);
		offset += grapheme.length;
		const width = graphemeWidth(grapheme);
		if (width === 0) continue;
		chars.push(grapheme);
		for (let cell = 1; cell < width; cell++) chars.push(CONTINUATION);
		if (pen.link !== parsedLink) {
			parsedLink = pen.link;
			href = parseOsc8Hyperlink(parsedLink)?.url ?? "";
		}
		for (let cell = 0; cell < width; cell++) {
			fg.push(pen.fg);
			bg.push(pen.bg);
			attrs.push(pen.attrs);
			links.push(pen.link);
			hrefs.push(href);
		}
	}
	applyCodesUpTo(offset);

	return {
		width: chars.length,
		chars,
		fg: Uint32Array.from(fg),
		bg: Uint32Array.from(bg),
		attrs: Uint8Array.from(attrs),
		links,
		hrefs,
		cursorColumn,
	};
}

function separateEscapeCodes(line: string): { text: string; codes: EscapeCode[] } {
	let text = "";
	const codes: EscapeCode[] = [];
	let copyFrom = 0;
	let index = line.indexOf("\x1b");
	while (index !== -1) {
		const length = ansiCodeLength(line, index);
		if (length === 0) {
			index = line.indexOf("\x1b", index + 1);
			continue;
		}
		text += line.slice(copyFrom, index);
		codes.push({ offset: text.length, code: line.slice(index, index + length) });
		copyFrom = index + length;
		index = line.indexOf("\x1b", copyFrom);
	}
	return { text: text + line.slice(copyFrom), codes };
}

export function applyEscapeCode(pen: Pen, code: string): void {
	const hyperlink = parseOsc8Hyperlink(code);
	if (hyperlink !== undefined) {
		pen.link = hyperlink === null ? "" : code;
	} else if (code.endsWith("m")) {
		applySgr(pen, code);
	}
}

export function applyEscapeCodes(pen: Pen, text: string): void {
	let index = text.indexOf("\x1b");
	while (index !== -1) {
		const length = ansiCodeLength(text, index);
		if (length > 0) applyEscapeCode(pen, text.slice(index, index + length));
		index = text.indexOf("\x1b", index + Math.max(1, length));
	}
}

function applySgr(pen: Pen, code: string): void {
	const params = /\x1b\[([\d;]*)m/.exec(code)?.[1];
	if (params === undefined) return;
	if (params === "" || params === "0") {
		applySgrParam(pen, 0);
		return;
	}
	const parts = params.split(";");
	let i = 0;
	while (i < parts.length) {
		const param = Number.parseInt(parts[i]!, 10);
		if ((param === 38 || param === 48) && parts[i + 1] === "5" && parts[i + 2] !== undefined) {
			setColor(pen, param, packColor(ColorMode.Palette256, byte(parts[i + 2])));
			i += 3;
		} else if ((param === 38 || param === 48) && parts[i + 1] === "2" && parts[i + 4] !== undefined) {
			const rgb = (byte(parts[i + 2]) << 16) | (byte(parts[i + 3]) << 8) | byte(parts[i + 4]);
			setColor(pen, param, packColor(ColorMode.Rgb, rgb));
			i += 5;
		} else {
			applySgrParam(pen, param);
			i++;
		}
	}
}

function applySgrParam(pen: Pen, param: number): void {
	if (param === 0) {
		pen.fg = 0;
		pen.bg = 0;
		pen.attrs = 0;
	} else if (param === 39) {
		pen.fg = 0;
	} else if (param === 49) {
		pen.bg = 0;
	} else if (param >= 30 && param <= 37) {
		pen.fg = packColor(ColorMode.Palette16, param - 30);
	} else if (param >= 90 && param <= 97) {
		pen.fg = packColor(ColorMode.Palette16, param - 90 + 8);
	} else if (param >= 40 && param <= 47) {
		pen.bg = packColor(ColorMode.Palette16, param - 40);
	} else if (param >= 100 && param <= 107) {
		pen.bg = packColor(ColorMode.Palette16, param - 100 + 8);
	} else {
		pen.attrs = (pen.attrs | (SGR_ATTRIBUTES.get(param) ?? 0)) & ~(SGR_ATTRIBUTES_OFF.get(param) ?? 0);
	}
}

function setColor(pen: Pen, param: 38 | 48, color: number): void {
	if (param === 38) pen.fg = color;
	else pen.bg = color;
}

/** Terminals keep the low byte of an out-of-range color component, and read an empty one as 0. */
function byte(part: string | undefined): number {
	return Number.parseInt(part ?? "", 10) & 0xff;
}

export function shownWidth(buffer: CellBuffer, y: number): number {
	const row = y * buffer.width;
	let end = buffer.width;
	while (end > 0 && isErased(buffer, row + end - 1)) end--;
	return end;
}

/** Writes cells `from` to `to` of row `y`, with each color as `mode` shows it. */
export function serializeCells(
	buffer: CellBuffer,
	y: number,
	from: number,
	to: number,
	mode: TerminalColorMode = "truecolor",
): string {
	const row = y * buffer.width;
	const pen: Pen = { fg: 0, bg: 0, attrs: 0, link: "" };
	let output = "";
	for (let index = row + from; index < row + to; index++) {
		if (buffer.chars[index] === CONTINUATION) continue;
		output += penTransition(pen, buffer, index, mode) + buffer.chars[index];
	}
	return output + resetPen(pen);
}

function colorIn(mode: TerminalColorMode, color: number): number {
	if (mode === "truecolor") return color;
	if (mode === "none") return 0;
	const kind = colorMode(color);
	if (kind === ColorMode.Default || kind === ColorMode.Palette16) return color;
	const value = colorValue(color);
	if (kind === ColorMode.Rgb) {
		const red = value >> 16;
		const green = (value >> 8) & 0xff;
		const blue = value & 0xff;
		return mode === "256color"
			? packColor(ColorMode.Palette256, rgbToAnsi256(red, green, blue))
			: packColor(ColorMode.Palette16, rgbToAnsi16(red, green, blue));
	}
	if (mode === "256color") return packColor(ColorMode.Palette256, value);
	return packColor(ColorMode.Palette16, ansi256ToAnsi16(value));
}

function isErased(buffer: CellBuffer, index: number): boolean {
	return (
		buffer.chars[index] === SPACE &&
		buffer.fg[index] === 0 &&
		buffer.bg[index] === 0 &&
		buffer.attrs[index] === 0 &&
		buffer.links[index] === ""
	);
}

function penTransition(pen: Pen, buffer: CellBuffer, index: number, mode: TerminalColorMode): string {
	let output = "";
	const link = buffer.links[index]!;
	if (link !== pen.link) {
		if (pen.link !== "") output += closeLink(pen.link);
		output += link;
		pen.link = link;
	}

	const fg = colorIn(mode, buffer.fg[index]!);
	const bg = colorIn(mode, buffer.bg[index]!);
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

function resetPen(pen: Pen): string {
	let output = "";
	if (pen.fg !== 0 || pen.bg !== 0 || pen.attrs !== 0) output += "\x1b[0m";
	if (pen.link !== "") output += closeLink(pen.link);
	return output;
}

/** Close a link with the terminator its open sequence used; some terminals only make BEL-terminated links clickable. */
function closeLink(open: string): string {
	return open.endsWith("\x07") ? "\x1b]8;;\x07" : "\x1b]8;;\x1b\\";
}
