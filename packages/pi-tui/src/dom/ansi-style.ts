import { type Color, indexedColor, rgbColor } from "../colors.ts";
import { ansiCodeLength, parseOsc8Hyperlink } from "../utils.ts";
import { applyEscapeCode, type Pen, parseAnsiLine } from "./ansi-line.ts";
import { ColorMode, colorMode, colorValue } from "./cell-buffer.ts";
import type { CharStyle } from "./element.ts";
import { Span, TEXT_ATTRIBUTES } from "./text.ts";

const PROBE = "\u0000";

const COLOR_CACHE_SIZE = 4096;
const colors = new Map<number, Color>();

function colorOf(cell: number): Color | undefined {
	if (colorMode(cell) === ColorMode.Default) return undefined;
	let color = colors.get(cell);
	if (color === undefined) {
		const value = colorValue(cell);
		color =
			colorMode(cell) === ColorMode.Rgb
				? rgbColor(value >> 16, (value >> 8) & 0xff, value & 0xff)
				: indexedColor(value);
		if (colors.size >= COLOR_CACHE_SIZE) {
			const oldest = colors.keys().next().value;
			if (oldest !== undefined) colors.delete(oldest);
		}
		colors.set(cell, color);
	}
	return color;
}

function charStyleOf(fg: number, bg: number, attrs: number): CharStyle {
	const style: CharStyle = {};
	const color = colorOf(fg);
	if (color) style.color = color;
	const backgroundColor = colorOf(bg);
	if (backgroundColor) style.backgroundColor = backgroundColor;
	for (const [key, attr] of TEXT_ATTRIBUTES) {
		if ((attrs & attr) !== 0) style[key] = true;
	}
	return style;
}

/**
 * The style a chalk-like function gives the start of its text, read from the codes it writes before a probe. An
 * RGB color stays RGB and a palette color keeps its index, so the engine writes the color back with the code the
 * function used, except that a 256-color index below 16 comes back as 30-37 or 90-97. Blink and hidden are dropped.
 */
export function charStyleFromAnsi(style: (text: string) => string): CharStyle {
	const styled = style(PROBE);
	const end = styled.indexOf(PROBE);
	const line = parseAnsiLine(`${end < 0 ? "" : styled.slice(0, end)}x`);
	const last = line.width - 1;
	return charStyleOf(line.fg[last]!, line.bg[last]!, line.attrs[last]!);
}

function inlineNode(text: string, pen: Readonly<Pen>): Span | string {
	if (pen.fg === 0 && pen.bg === 0 && pen.attrs === 0 && pen.link === "") return text;
	const span = new Span(text);
	Object.assign(span.style, charStyleOf(pen.fg, pen.bg, pen.attrs));
	if (pen.link !== "") span.href = parseOsc8Hyperlink(pen.link)?.url;
	return span;
}

/**
 * Text with SGR and OSC 8 codes as the strings and spans that show it in a TextBlock without a style of its own.
 * Neighbouring text written with the same colors, attributes and link becomes one span, unstyled text a string, and
 * other escape codes are dropped.
 */
export function spansFromAnsi(ansi: string): (Span | string)[] {
	const nodes: (Span | string)[] = [];
	const pen: Pen = { fg: 0, bg: 0, attrs: 0, link: "" };
	const run: Pen = { ...pen };
	let text = "";
	const add = (part: string): void => {
		if (part === "") return;
		if (pen.fg !== run.fg || pen.bg !== run.bg || pen.attrs !== run.attrs || pen.link !== run.link) {
			if (text !== "") nodes.push(inlineNode(text, run));
			Object.assign(run, pen);
			text = "";
		}
		text += part;
	};
	let from = 0;
	let index = ansi.indexOf("\x1b");
	while (index !== -1) {
		const length = ansiCodeLength(ansi, index);
		if (length === 0) {
			index = ansi.indexOf("\x1b", index + 1);
			continue;
		}
		add(ansi.slice(from, index));
		applyEscapeCode(pen, ansi.slice(index, index + length));
		from = index + length;
		index = ansi.indexOf("\x1b", from);
	}
	add(ansi.slice(from));
	if (text !== "") nodes.push(inlineNode(text, run));
	return nodes;
}
