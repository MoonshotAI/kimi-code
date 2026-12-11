import type { ParsedLine } from "./ansi-line.ts";

export const ColorMode = {
	Default: 0,
	Palette16: 1,
	Palette256: 2,
	Rgb: 3,
} as const;
export type ColorMode = (typeof ColorMode)[keyof typeof ColorMode];

export function packColor(mode: ColorMode, value: number): number {
	return ((mode << 24) | value) >>> 0;
}

export function colorMode(color: number): ColorMode {
	return (color >>> 24) as ColorMode;
}

export function colorValue(color: number): number {
	return color & 0xffffff;
}

export const CellAttr = {
	Bold: 1,
	Dim: 2,
	Italic: 4,
	Underline: 8,
	Blink: 16,
	Inverse: 32,
	Hidden: 64,
	Strikethrough: 128,
} as const;

export const GRAPHEME_BASE = 0x110000;
export const CONTINUATION = 0;
export const SPACE = 0x20;

export class StringPool {
	private readonly ids = new Map<string, number>();
	private readonly values: string[] = [];

	intern(value: string): number {
		let id = this.ids.get(value);
		if (id === undefined) {
			id = this.values.length;
			this.values.push(value);
			this.ids.set(value, id);
		}
		return id;
	}

	get(id: number): string {
		return this.values[id]!;
	}
}

export class CellPools {
	readonly graphemes = new StringPool();
	readonly links = new StringPool();

	constructor() {
		this.links.intern("");
	}
}

export class CellBuffer {
	readonly width: number;
	readonly height: number;
	readonly pools: CellPools;
	readonly chars: Uint32Array;
	readonly fg: Uint32Array;
	readonly bg: Uint32Array;
	readonly attrs: Uint8Array;
	readonly links: Uint32Array;

	constructor(width: number, height: number, pools: CellPools) {
		this.width = width;
		this.height = height;
		this.pools = pools;
		const size = width * height;
		this.chars = new Uint32Array(size).fill(SPACE);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
		this.links = new Uint32Array(size);
	}

	clear(): void {
		this.chars.fill(SPACE);
		this.fg.fill(0);
		this.bg.fill(0);
		this.attrs.fill(0);
		this.links.fill(0);
	}

	copyFrom(source: CellBuffer): void {
		this.chars.set(source.chars);
		this.fg.set(source.fg);
		this.bg.set(source.bg);
		this.attrs.set(source.attrs);
		this.links.set(source.links);
	}

	writeLine(line: ParsedLine, x: number, y: number, clipStart: number, clipEnd: number): void {
		const start = Math.max(clipStart, x, 0);
		const end = Math.min(clipEnd, x + line.width, this.width);
		if (y < 0 || y >= this.height || start >= end) return;
		const row = y * this.width;
		this.blankPartlyOverwrittenGraphemes(row, start, end);

		const from = start - x;
		const to = end - x;
		this.chars.set(line.chars.subarray(from, to), row + start);
		this.fg.set(line.fg.subarray(from, to), row + start);
		this.bg.set(line.bg.subarray(from, to), row + start);
		this.attrs.set(line.attrs.subarray(from, to), row + start);
		this.links.set(line.links.subarray(from, to), row + start);

		for (let column = start; column < end && line.chars[column - x] === CONTINUATION; column++) {
			this.chars[row + column] = SPACE;
		}
		if (to < line.width && line.chars[to] === CONTINUATION) {
			let column = end - 1;
			while (column > start && line.chars[column - x] === CONTINUATION) column--;
			for (; column < end; column++) this.chars[row + column] = SPACE;
		}
	}

	rowText(y: number): string {
		let text = "";
		const row = y * this.width;
		for (let index = row; index < row + this.width; index++) {
			if (this.chars[index] !== CONTINUATION) text += this.graphemeAt(index);
		}
		return text;
	}

	graphemeAt(index: number): string {
		const char = this.chars[index]!;
		return char >= GRAPHEME_BASE ? this.pools.graphemes.get(char - GRAPHEME_BASE) : String.fromCodePoint(char);
	}

	private blankPartlyOverwrittenGraphemes(row: number, start: number, end: number): void {
		if (start > 0 && this.chars[row + start] === CONTINUATION) {
			let column = start - 1;
			while (column > 0 && this.chars[row + column] === CONTINUATION) column--;
			for (; column < start; column++) this.chars[row + column] = SPACE;
		}
		for (let column = end; column < this.width && this.chars[row + column] === CONTINUATION; column++) {
			this.chars[row + column] = SPACE;
		}
	}
}
