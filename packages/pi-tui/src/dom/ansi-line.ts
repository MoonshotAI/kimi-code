import { CURSOR_MARKER } from "../tui.ts";
import { ansiCodeLength, graphemesOf, graphemeWidth, normalizeTerminalOutput, parseOsc8Hyperlink } from "../utils.ts";
import { CellAttr, type CellPools, ColorMode, CONTINUATION, GRAPHEME_BASE, packColor } from "./cell-buffer.ts";

export interface ParsedLine {
	readonly width: number;
	readonly chars: Uint32Array;
	readonly fg: Uint32Array;
	readonly bg: Uint32Array;
	readonly attrs: Uint8Array;
	readonly links: Uint32Array;
	readonly cursorColumn: number | null;
}

export const SGR_ATTRIBUTES: ReadonlyMap<number, number> = new Map([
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
	link: number;
}

interface EscapeCode {
	readonly offset: number;
	readonly code: string;
}

export function parseAnsiLine(line: string, pools: CellPools): ParsedLine {
	const { text, codes } = separateEscapeCodes(normalizeTerminalOutput(line));
	const pen: Pen = { fg: 0, bg: 0, attrs: 0, link: 0 };
	const chars: number[] = [];
	const fg: number[] = [];
	const bg: number[] = [];
	const attrs: number[] = [];
	const links: number[] = [];
	let cursorColumn: number | null = null;
	let nextCode = 0;
	const applyCodesUpTo = (offset: number): void => {
		for (; nextCode < codes.length && codes[nextCode]!.offset <= offset; nextCode++) {
			const { code } = codes[nextCode]!;
			if (code === CURSOR_MARKER) cursorColumn ??= chars.length;
			else applyEscapeCode(pen, code, pools);
		}
	};

	let offset = 0;
	for (const grapheme of graphemesOf(text)) {
		applyCodesUpTo(offset);
		offset += grapheme.length;
		const width = graphemeWidth(grapheme);
		if (width === 0) continue;
		const codePoint = grapheme.codePointAt(0)!;
		const isSingleCodePoint = grapheme.length === (codePoint > 0xffff ? 2 : 1);
		chars.push(isSingleCodePoint ? codePoint : GRAPHEME_BASE + pools.graphemes.intern(grapheme));
		for (let cell = 1; cell < width; cell++) chars.push(CONTINUATION);
		for (let cell = 0; cell < width; cell++) {
			fg.push(pen.fg);
			bg.push(pen.bg);
			attrs.push(pen.attrs);
			links.push(pen.link);
		}
	}
	applyCodesUpTo(Number.POSITIVE_INFINITY);

	return {
		width: chars.length,
		chars: Uint32Array.from(chars),
		fg: Uint32Array.from(fg),
		bg: Uint32Array.from(bg),
		attrs: Uint8Array.from(attrs),
		links: Uint32Array.from(links),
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

function applyEscapeCode(pen: Pen, code: string, pools: CellPools): void {
	const hyperlink = parseOsc8Hyperlink(code);
	if (hyperlink !== undefined) {
		pen.link = hyperlink === null ? 0 : pools.links.intern(code);
	} else if (code.endsWith("m")) {
		applySgr(pen, code);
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
