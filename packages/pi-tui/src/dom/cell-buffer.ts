import { type Color, colorToRgb, indexedColor } from "../colors.ts";
import type { RgbColor, TerminalColors } from "../terminal-colors.ts";
import type { ParsedLine } from "./ansi-line.ts";
import type { StyleColor, Theme } from "./color.ts";
import type { Element } from "./element.ts";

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

function packRgb(r: number, g: number, b: number): number {
	return packColor(ColorMode.Rgb, (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b));
}

const THEME_REFERENCE = 4 << 24;
const MIX_REFERENCE = 5 << 24;
const ALPHA_REFERENCE = 6 << 24;

const mixes: { readonly a: number; readonly b: number; readonly ratio: number }[] = [];
const mixIds = new Map<string, number>();
const MIX_TABLE_RESET_SIZE = 4096;
let mixGeneration = 0;

function isMixReference(color: number): boolean {
	return color >= MIX_REFERENCE && color < ALPHA_REFERENCE;
}

function isAlphaReference(color: number): boolean {
	return color >= ALPHA_REFERENCE;
}

function mixReference(a: number, b: number, ratio: number): number {
	const key = `${a}/${b}/${ratio}`;
	let id = mixIds.get(key);
	if (id === undefined) {
		id = mixes.push({ a, b, ratio }) - 1;
		mixIds.set(key, id);
	}
	return MIX_REFERENCE | id;
}

export function mixTableGeneration(): number {
	return mixGeneration;
}

export function refersToMix(color: number): boolean {
	if (isAlphaReference(color)) return refersToMix(alphaColors[colorValue(color)]!.under);
	return isMixReference(color);
}

export function resetFullMixTable(): void {
	if (mixes.length < MIX_TABLE_RESET_SIZE) return;
	mixes.length = 0;
	mixIds.clear();
	mixGeneration++;
}

const themeNames: string[] = [];
const themeNameIds = new Map<string, number>();
/** A color with an opacity, painted over `under`, or over the cell it is written into when `under` is 0. */
const alphaColors: { readonly color: number; readonly alpha: number; readonly under: number }[] = [];
const alphaColorIds = new Map<string, number>();

function alphaReference(color: number, alpha: number, under: number): number {
	const key = `${color}/${alpha}/${under}`;
	let id = alphaColorIds.get(key);
	if (id === undefined) {
		id = alphaColors.push({ color, alpha, under }) - 1;
		alphaColorIds.set(key, id);
	}
	return ALPHA_REFERENCE | id;
}

export function cellColor(color: StyleColor | undefined): number {
	if (color === undefined) return 0;
	switch (color.kind) {
		case "theme": {
			let id = themeNameIds.get(color.name);
			if (id === undefined) {
				id = themeNames.push(color.name) - 1;
				themeNameIds.set(color.name, id);
			}
			return THEME_REFERENCE | id;
		}
		case "alpha":
			return alphaReference(cellColor(color.color), color.alpha, 0);
		case "mix":
			return mixReference(cellColor(color.a), cellColor(color.b), color.ratio);
		case "indexed":
			return packColor(color.index < 16 ? ColorMode.Palette16 : ColorMode.Palette256, color.index);
		default: {
			const { r, g, b } = colorToRgb(color);
			return packRgb(r, g, b);
		}
	}
}

/** A background that leaves the one of the cell it is written into. */
export const TRANSPARENT = alphaReference(0, 0, 0);

/** The background `color` set inside text with the background `under`, which an opacity then mixes with. */
export function backgroundOver(color: number, under: number): number {
	if (color < ALPHA_REFERENCE || under === 0) return color;
	const { color: base, alpha } = alphaColors[colorValue(color)]!;
	return alphaReference(base, alpha, under);
}

/** Mixes `amount` of `over` into `under`. */
export function mixRgb(over: RgbColor, under: RgbColor, amount: number): number {
	const blend = (top: number, bottom: number) => top * amount + bottom * (1 - amount);
	return packRgb(blend(over.r, under.r), blend(over.g, under.g), blend(over.b, under.b));
}

/** Resolves the cell colors of a frame with the document's theme and the colors the terminal reported. */
export class CellColors {
	readonly theme: Theme | null;
	readonly terminal: TerminalColors;
	private readonly themeCells: number[] = [];
	private readonly mixCells: number[] = [];
	private mixCellsGeneration = mixGeneration;

	constructor(theme: Theme | null, terminal: TerminalColors) {
		this.theme = theme;
		this.terminal = terminal;
	}

	/** The background `color` paints over the cell background `cell`; what is under it when that is not known. */
	background(color: number, cell: number): number {
		if (color < ALPHA_REFERENCE) return this.opaque(color);
		const { color: base, alpha, under } = alphaColors[colorValue(color)]!;
		const below = under === 0 ? cell : this.background(under, cell);
		if (alpha === 0) return below;
		const shown = this.rgb(below, this.terminal.background);
		return shown === undefined ? below : mixRgb(this.shown(this.opaque(base)), shown, alpha);
	}

	/** The foreground `color` paints over the cell background `background`, opaque when that is not known. */
	foreground(color: number, background: number): number {
		if (color < ALPHA_REFERENCE) return this.opaque(color);
		const { color: base, alpha } = alphaColors[colorValue(color)]!;
		const below = this.rgb(background, this.terminal.background);
		const top = this.opaque(base);
		return below === undefined ? top : mixRgb(this.shown(top), below, alpha);
	}

	/** The RGB value a resolved cell color shows, or `fallback` for the terminal's default color. */
	rgb(color: number, fallback: RgbColor | undefined): RgbColor | undefined {
		return colorMode(color) === ColorMode.Default ? fallback : this.shown(color);
	}

	private shown(color: number): RgbColor {
		const value = colorValue(color);
		if (colorMode(color) === ColorMode.Rgb) return { r: value >> 16, g: (value >> 8) & 0xff, b: value & 0xff };
		return (value < 16 ? this.terminal.palette?.[value] : undefined) ?? colorToRgb(indexedColor(value));
	}

	private opaque(color: number): number {
		if (color < THEME_REFERENCE) return color;
		if (isMixReference(color)) return this.mixed(colorValue(color));
		const id = colorValue(color);
		const cached = this.themeCells[id];
		if (cached !== undefined) return cached;
		const name = themeNames[id]!;
		if (this.theme === null) throw new Error(`No document theme to paint the color "${name}" with`);
		const value: Color | undefined = this.theme.colors[name];
		if (value === undefined) throw new Error(`The document theme has no color "${name}"`);
		const cell = cellColor(value);
		this.themeCells[id] = cell;
		return cell;
	}

	private mixed(id: number): number {
		if (this.mixCellsGeneration !== mixGeneration) {
			this.mixCells.length = 0;
			this.mixCellsGeneration = mixGeneration;
		}
		const cached = this.mixCells[id];
		if (cached !== undefined) return cached;
		const { a, b, ratio } = mixes[id]!;
		const from = this.shown(this.opaque(a));
		const to = this.shown(this.opaque(b));
		const channel = (start: number, end: number): number => Math.round(start + (end - start) * ratio);
		const cell = packRgb(channel(from.r, to.r), channel(from.g, to.g), channel(from.b, to.b));
		this.mixCells[id] = cell;
		return cell;
	}
}

/** Paints with no theme and no known terminal colors. */
export const PLAIN_CELL_COLORS = new CellColors(null, {});

/** How much of each color under a modal dialog's backdrop still shows; the rest is the terminal's background. */
const BACKDROP_SHOWS = 0.4;
/** How much of a faint foreground shows over its background, as terminals show faint text. */
const FAINT_SHOWS = 0.55;
const DARK_TEXT: RgbColor = { r: 0, g: 0, b: 0 };
const LIGHT_TEXT: RgbColor = { r: 229, g: 229, b: 229 };

/**
 * Fades every cell toward the terminal's background, as the backdrop of a modal dialog does: its foreground and a
 * background it sets, while a default background stays default, so a translucent terminal stays translucent. Faint
 * text first gets the color it shows and loses the attribute, so the terminal does not dim it again. Links under the
 * backdrop stop working. Does nothing until the terminal reported its background.
 */
export function paintBackdrop(buffer: CellBuffer): void {
	const { colors } = buffer;
	const { background } = colors.terminal;
	if (background === undefined) return;
	const foreground = defaultForeground(colors, background);
	const { fg, bg, links, hrefs } = buffer;
	for (let cell = 0; cell < fg.length; cell++) {
		const under = colors.rgb(bg[cell]!, background)!;
		fg[cell] = mixRgb(shownForeground(buffer, cell, foreground, under), background, BACKDROP_SHOWS);
		if (colorMode(bg[cell]!) !== ColorMode.Default) bg[cell] = mixRgb(under, background, BACKDROP_SHOWS);
		links[cell] = "";
		hrefs[cell] = "";
	}
}

/** The cells of a rectangle of a buffer: from column `x` and row `y`, `width` columns by `height` rows. */
export interface CellArea {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/** The cells of an area of a buffer as they were before more was painted over them. */
export interface CoveredCells {
	readonly area: CellArea;
	/** The area's cells, `area.width` by `area.height`. */
	readonly before: CellBuffer;
}

/** Keeps the area's cells as they are, for fadeOver() once more is painted over them. */
export function coveredCells(buffer: CellBuffer, area: CellArea): CoveredCells {
	const x = Math.max(0, area.x);
	const y = Math.max(0, area.y);
	const width = Math.max(0, Math.min(buffer.width, area.x + area.width) - x);
	const height = Math.max(0, Math.min(buffer.height, area.y + area.height) - y);
	const before = new CellBuffer(width, height);
	for (let row = 0; row < height; row++) {
		const start = (y + row) * buffer.width + x;
		const to = row * width;
		before.fg.set(buffer.fg.subarray(start, start + width), to);
		before.bg.set(buffer.bg.subarray(start, start + width), to);
		before.attrs.set(buffer.attrs.subarray(start, start + width), to);
		for (let column = 0; column < width; column++) {
			before.chars[to + column] = buffer.chars[start + column]!;
			before.links[to + column] = buffer.links[start + column]!;
		}
	}
	return { area: { x, y, width, height }, before };
}

/**
 * Lets `shows` of what was painted over the cells show, as CSS opacity does: each foreground mixes with the background
 * that was under it, and so does a background painted over it. Cells that nothing changed stay as they were. Faint
 * text first gets the color it shows. Until the terminal reported its background, makes the cells faint instead.
 */
export function fadeOver(buffer: CellBuffer, { area, before }: CoveredCells, shows: number): void {
	const { colors, chars, fg, bg, attrs, links } = buffer;
	const { background } = colors.terminal;
	const foreground = background && defaultForeground(colors, background);
	for (let row = 0; row < area.height; row++) {
		for (let column = 0; column < area.width; column++) {
			const cell = (area.y + row) * buffer.width + area.x + column;
			const kept = row * area.width + column;
			const covered = before.bg[kept]!;
			if (
				chars[cell] === before.chars[kept] &&
				fg[cell] === before.fg[kept] &&
				bg[cell] === covered &&
				attrs[cell] === before.attrs[kept] &&
				links[cell] === before.links[kept]
			) {
				continue;
			}
			if (!background || !foreground) {
				attrs[cell]! |= CellAttr.Dim;
				continue;
			}
			const behind = colors.rgb(covered, background)!;
			const own = colors.rgb(bg[cell]!, background)!;
			fg[cell] = mixRgb(shownForeground(buffer, cell, foreground, own), behind, shows);
			if (bg[cell] !== covered) bg[cell] = mixRgb(own, behind, shows);
		}
	}
}

/** The color a default foreground shows in: the terminal's, or black or white text for its background. */
function defaultForeground(colors: CellColors, background: RgbColor): RgbColor {
	return (
		colors.terminal.foreground ??
		(0.299 * background.r + 0.587 * background.g + 0.114 * background.b > 127.5 ? DARK_TEXT : LIGHT_TEXT)
	);
}

/** The color the cell's text shows in over `background`; faint text gets that color and loses the attribute. */
function shownForeground(buffer: CellBuffer, cell: number, foreground: RgbColor, background: RgbColor): RgbColor {
	const { colors, fg, attrs } = buffer;
	const shown = colors.rgb(fg[cell]!, foreground)!;
	if ((attrs[cell]! & CellAttr.Dim) === 0) return shown;
	attrs[cell]! &= ~CellAttr.Dim;
	return colors.rgb(mixRgb(shown, background, FAINT_SHOWS), undefined)!;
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

/** `cells.copyWithin(to, from, fromEnd)`, which takes many times as long on an array that is not a typed one. */
function moveCells<T>(cells: T[], to: number, from: number, fromEnd: number): T[] {
	if (to < from) {
		for (let index = from; index < fromEnd; index++) cells[index + to - from] = cells[index]!;
	} else {
		for (let index = fromEnd - 1; index >= from; index--) cells[index + to - from] = cells[index]!;
	}
	return cells;
}

export class CellBuffer {
	readonly width: number;
	readonly height: number;
	readonly chars: string[];
	readonly fg: Uint32Array;
	readonly bg: Uint32Array;
	readonly attrs: Uint8Array;
	readonly links: string[];
	/** The URL each cell links to, which a click opens also where `links` writes no OSC 8 for it. */
	readonly hrefs: string[];
	/** The element that last painted each cell, recorded while `recordsPainters` is on. */
	private readonly painters: (Element | undefined)[];
	/** Whether writes record their painter, which only `paintedOver` reads. */
	recordsPainters = true;
	private paintersRecorded = false;
	/** Resolves the theme colors and the colors with an opacity that lines written into the buffer paint. */
	colors = PLAIN_CELL_COLORS;

	constructor(width: number, height: number) {
		this.width = width;
		this.height = height;
		const size = width * height;
		this.chars = new Array<string>(size).fill(SPACE);
		this.fg = new Uint32Array(size);
		this.bg = new Uint32Array(size);
		this.attrs = new Uint8Array(size);
		this.links = new Array<string>(size).fill("");
		this.hrefs = new Array<string>(size).fill("");
		this.painters = new Array<Element | undefined>(size).fill(undefined);
	}

	clear(): void {
		this.chars.fill(SPACE);
		this.fg.fill(0);
		this.bg.fill(0);
		this.attrs.fill(0);
		this.links.fill("");
		this.hrefs.fill("");
		this.forgetPainters();
	}

	clearRow(y: number): void {
		const start = y * this.width;
		const end = start + this.width;
		this.chars.fill(SPACE, start, end);
		this.fg.fill(0, start, end);
		this.bg.fill(0, start, end);
		this.attrs.fill(0, start, end);
		this.links.fill("", start, end);
		this.hrefs.fill("", start, end);
		if (this.paintersRecorded) this.painters.fill(undefined, start, end);
	}

	copyFrom(source: CellBuffer): void {
		this.copyRowsFrom(source, 0, source.height - 1);
	}

	copyRowsFrom(source: CellBuffer, firstRow: number, lastRow: number): void {
		const start = firstRow * this.width;
		const end = (lastRow + 1) * this.width;
		for (let index = start; index < end; index++) {
			this.chars[index] = source.chars[index]!;
			this.links[index] = source.links[index]!;
			this.hrefs[index] = source.hrefs[index]!;
		}
		this.fg.set(source.fg.subarray(start, end), start);
		this.bg.set(source.bg.subarray(start, end), start);
		this.attrs.set(source.attrs.subarray(start, end), start);
	}

	writeLine(line: ParsedLine, x: number, y: number, clipStart: number, clipEnd: number, painter?: Element): void {
		const start = Math.max(clipStart, x, 0);
		const end = Math.min(clipEnd, x + line.width, this.width);
		if (y < 0 || y >= this.height || start >= end) return;
		const row = y * this.width;
		this.blankPartlyOverwrittenGraphemes(row, start, end);
		this.recordPainter(painter, row + start, row + end);

		const { colors } = this;
		for (let column = start; column < end; column++) {
			const cell = row + column;
			const source = column - x;
			this.chars[cell] = line.chars[source]!;
			this.links[cell] = line.links[source]!;
			this.hrefs[cell] = line.hrefs[source]!;
			let bg = line.bg[source]!;
			if (bg === TRANSPARENT) bg = this.bg[cell]!;
			else if (bg >= THEME_REFERENCE) bg = colors.background(bg, this.bg[cell]!);
			const fg = line.fg[source]!;
			this.fg[cell] = fg >= THEME_REFERENCE ? colors.foreground(fg, bg) : fg;
			this.bg[cell] = bg;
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

	paintBackground(color: number, area: CellArea, painter: Element): void {
		const opaque = !isAlphaReference(color) || alphaColors[colorValue(color)]!.alpha >= 1;
		const start = Math.max(0, area.x);
		const end = Math.min(this.width, area.x + area.width);
		const { colors } = this;
		for (let y = Math.max(0, area.y); y < Math.min(this.height, area.y + area.height); y++) {
			const row = y * this.width;
			if (opaque && start < end) {
				this.blankPartlyOverwrittenGraphemes(row, start, end);
				this.recordPainter(painter, row + start, row + end);
			}
			for (let cell = row + start; cell < row + end; cell++) {
				this.bg[cell] = colors.background(color, this.bg[cell]!);
				if (!opaque) continue;
				this.chars[cell] = SPACE;
				this.fg[cell] = 0;
				this.attrs[cell] = 0;
				this.links[cell] = "";
				this.hrefs[cell] = "";
			}
		}
	}

	paintedOver(cell: number, element: Element): boolean {
		const painter = this.painters[cell];
		return painter !== undefined && painter !== element;
	}

	forgetPainters(): void {
		if (!this.paintersRecorded) return;
		this.painters.fill(undefined);
		this.paintersRecorded = false;
	}

	scrollRows(firstRow: number, lastRow: number, rowsUp: number): void {
		const start = firstRow * this.width;
		const end = (lastRow + 1) * this.width;
		const offset = Math.min(Math.abs(rowsUp), lastRow + 1 - firstRow) * this.width;
		if (offset === 0) return;
		const [to, from, blankFrom] = rowsUp > 0 ? [start, start + offset, end - offset] : [start + offset, start, start];
		const fromEnd = from + end - start - offset;
		const blankTo = blankFrom + offset;
		moveCells(this.chars, to, from, fromEnd).fill(SPACE, blankFrom, blankTo);
		moveCells(this.links, to, from, fromEnd).fill("", blankFrom, blankTo);
		moveCells(this.hrefs, to, from, fromEnd).fill("", blankFrom, blankTo);
		if (this.paintersRecorded) moveCells(this.painters, to, from, fromEnd).fill(undefined, blankFrom, blankTo);
		this.fg.copyWithin(to, from, fromEnd).fill(0, blankFrom, blankTo);
		this.bg.copyWithin(to, from, fromEnd).fill(0, blankFrom, blankTo);
		this.attrs.copyWithin(to, from, fromEnd).fill(0, blankFrom, blankTo);
	}

	private recordPainter(painter: Element | undefined, start: number, end: number): void {
		if (!this.recordsPainters) return;
		this.painters.fill(painter, start, end);
		this.paintersRecorded = true;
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
