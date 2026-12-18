import { type Color, colorToRgb } from "../colors.ts";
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

export function cellColor(color: Color | undefined): number {
	if (color === undefined) return 0;
	if (color.kind === "indexed") {
		return packColor(color.index < 16 ? ColorMode.Palette16 : ColorMode.Palette256, color.index);
	}
	const { r, g, b } = colorToRgb(color);
	return packColor(ColorMode.Rgb, (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b));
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

export const CONTINUATION = "";
export const SPACE = " ";

export class CellBuffer {
	readonly width: number;
	readonly height: number;
	readonly chars: string[];
	readonly fg: Uint32Array;
	readonly bg: Uint32Array;
	readonly attrs: Uint8Array;
	readonly links: string[];

	constructor(width: number, height: number) {
		this.width = width;
		this.height = height;
		const size = width * height;
		this.chars = new Array<string>(size).fill(SPACE);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
		this.links = new Array<string>(size).fill("");
	}

	clear(): void {
		this.chars.fill(SPACE);
		this.fg.fill(0);
		this.bg.fill(0);
		this.attrs.fill(0);
		this.links.fill("");
	}

	copyFrom(source: CellBuffer): void {
		for (let index = 0; index < source.chars.length; index++) {
			this.chars[index] = source.chars[index]!;
			this.links[index] = source.links[index]!;
		}
		this.fg.set(source.fg);
		this.bg.set(source.bg);
		this.attrs.set(source.attrs);
	}

	writeLine(line: ParsedLine, x: number, y: number, clipStart: number, clipEnd: number): void {
		const start = Math.max(clipStart, x, 0);
		const end = Math.min(clipEnd, x + line.width, this.width);
		if (y < 0 || y >= this.height || start >= end) return;
		const row = y * this.width;
		this.blankPartlyOverwrittenGraphemes(row, start, end);

		for (let column = start; column < end; column++) {
			const cell = row + column;
			const source = column - x;
			this.chars[cell] = line.chars[source]!;
			this.links[cell] = line.links[source]!;
			this.fg[cell] = line.fg[source]!;
			this.bg[cell] = line.bg[source]!;
			this.attrs[cell] = line.attrs[source]!;
		}

		for (let column = start; column < end && line.chars[column - x] === CONTINUATION; column++) {
			this.chars[row + column] = SPACE;
		}
		if (end - x < line.width && line.chars[end - x] === CONTINUATION) {
			let column = end - 1;
			while (column > start && line.chars[column - x] === CONTINUATION) column--;
			for (; column < end; column++) this.chars[row + column] = SPACE;
		}
	}

	rowText(y: number): string {
		const row = y * this.width;
		return this.chars.slice(row, row + this.width).join("");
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
