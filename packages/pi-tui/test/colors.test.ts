import assert from "node:assert";
import { describe, it } from "node:test";
import { Chalk } from "chalk";
import {
	backgroundAnsi,
	colorToHex,
	colorToOkhsl,
	colorToRgb,
	indexedColor,
	okhslColor,
	oklchColor,
	parseColor,
	rgbColor,
	styleText,
	type TerminalColorMode,
} from "../src/index.ts";

const CHALK_LEVELS: readonly [TerminalColorMode, 1 | 2 | 3][] = [
	["16color", 1],
	["256color", 2],
	["truecolor", 3],
];

/** The parameters of the first SGR sequence in `text`. */
function openingParams(text: string): string {
	return /^\x1b\[([\d;]+)m/.exec(text)![1]!;
}

/** RGB values on and between the 256-color cube steps, grays near both ends, and a fixed spread of others. */
function sampleRgb(): [number, number, number][] {
	const steps = [0, 7, 8, 47, 48, 95, 114, 115, 135, 175, 215, 248, 249, 255];
	const samples: [number, number, number][] = [];
	for (const r of steps) for (const g of steps) for (const b of steps) samples.push([r, g, b]);
	for (let gray = 0; gray < 256; gray++) samples.push([gray, gray, gray]);
	let seed = 1;
	const next = () => {
		seed = (seed * 48271) % 2147483647;
		return seed % 256;
	};
	for (let index = 0; index < 2000; index++) samples.push([next(), next(), next()]);
	return samples;
}

describe("colors", () => {
	it("parses hex and OKLCH colors and rejects everything else", () => {
		assert.deepStrictEqual(parseColor("#abc"), { kind: "rgb", r: 170, g: 187, b: 204 });
		assert.deepStrictEqual(parseColor("oklch(62% 0.1 200)"), { kind: "oklch", l: 0.62, c: 0.1, h: 200 });
		assert.throws(() => parseColor(""), /Invalid color value/);
		assert.throws(() => parseColor("red"), /Invalid color value/);
	});

	it("gamut-maps OKLCH to sRGB, including the lightness limits", () => {
		assert.deepStrictEqual(colorToRgb(oklchColor(0.627955, 0.257683, 29.2339)), { r: 255, g: 0, b: 0 });
		assert.deepStrictEqual(colorToRgb(oklchColor(1, 0.3, 150)), { r: 255, g: 255, b: 255 });
		assert.deepStrictEqual(colorToRgb(oklchColor(0, 0.3, 150)), { r: 0, g: 0, b: 0 });
	});

	it("parses OKHSL colors and round-trips them", () => {
		// Full saturation at the red cusp is pure sRGB red.
		assert.deepStrictEqual(parseColor("okhsl(29.23 100% 56.8%)"), rgbColor(255, 0, 0));
		assert.deepStrictEqual(parseColor("OKHSL(250deg 60% 55%)"), okhslColor(250, 0.6, 0.55));
		assert.throws(() => parseColor("okhsl(250 160% 55%)"), /s must be between 0 and 1/);
		for (const hex of ["#4f8eb3", "#20242a", "#f8f9fa"]) {
			const { h, s, l } = colorToOkhsl(parseColor(hex));
			assert.strictEqual(colorToHex(okhslColor(h, s, l)), hex);
		}
	});

	it("styles text and closes sequences in reverse order", () => {
		assert.strictEqual(
			styleText("Ready", { fg: rgbColor(18, 52, 86), bg: indexedColor(9), bold: true, italic: true }, "truecolor"),
			"\x1b[38;2;18;52;86m\x1b[48;5;9m\x1b[1m\x1b[3mReady\x1b[23m\x1b[22m\x1b[49m\x1b[39m",
		);
		assert.match(styleText("Ready", { fg: rgbColor(18, 52, 86) }, "256color"), /^\x1b\[38;5;\d+mReady\x1b\[39m$/);
	});

	it("writes the color chalk writes for the same RGB color at each color depth", () => {
		for (const [mode, level] of CHALK_LEVELS) {
			const chalk = new Chalk({ level });
			for (const [r, g, b] of sampleRgb()) {
				const color = rgbColor(r, g, b);
				assert.strictEqual(
					styleText("x", { fg: color }, mode),
					chalk.rgb(r, g, b)("x"),
					`fg ${r},${g},${b} ${mode}`,
				);
				assert.strictEqual(
					styleText("x", { bg: color }, mode),
					chalk.bgRgb(r, g, b)("x"),
					`bg ${r},${g},${b} ${mode}`,
				);
			}
		}
	});

	it("writes a 256-color index as chalk does on terminals with 256 colors or more", () => {
		for (const [mode, level] of CHALK_LEVELS.slice(1)) {
			const chalk = new Chalk({ level });
			for (let index = 0; index < 256; index++) {
				assert.strictEqual(styleText("x", { fg: indexedColor(index) }, mode), chalk.ansi256(index)("x"));
				assert.strictEqual(styleText("x", { bg: indexedColor(index) }, mode), chalk.bgAnsi256(index)("x"));
			}
		}
	});

	it("writes a 256-color index on a 16-color terminal as the basic color chalk writes for the colors of that index", () => {
		const chalk = new Chalk({ level: 1 });
		const rgbOfIndex = new Map<number, [number, number, number]>();
		const grid = Array.from({ length: 16 }, (_, step) => step * 17);
		for (const r of grid) for (const g of grid) for (const b of grid) {
			const own = openingParams(new Chalk({ level: 2 }).rgb(r, g, b)("x"));
			const index = Number(own.split(";")[2]);
			if (!rgbOfIndex.has(index)) rgbOfIndex.set(index, [r, g, b]);
		}
		for (let gray = 0; gray < 256; gray++) {
			const index = Number(openingParams(new Chalk({ level: 2 }).rgb(gray, gray, gray)("x")).split(";")[2]);
			if (!rgbOfIndex.has(index)) rgbOfIndex.set(index, [gray, gray, gray]);
		}
		assert.strictEqual(rgbOfIndex.size, 240);
		for (const [index, [r, g, b]] of rgbOfIndex) {
			assert.strictEqual(styleText("x", { fg: indexedColor(index) }, "16color"), chalk.rgb(r, g, b)("x"), `${index}`);
			assert.strictEqual(styleText("x", { bg: indexedColor(index) }, "16color"), chalk.bgRgb(r, g, b)("x"), `${index}`);
		}
		for (let index = 0; index < 16; index++) {
			const code = index < 8 ? 30 + index : 90 + index - 8;
			assert.strictEqual(styleText("x", { fg: indexedColor(index) }, "16color"), `\x1b[${code}mx\x1b[39m`);
			assert.strictEqual(styleText("x", { bg: indexedColor(index) }, "16color"), `\x1b[${code + 10}mx\x1b[49m`);
		}
	});

	it("writes no color on a terminal without colors, and keeps the other attributes", () => {
		assert.strictEqual(styleText("x", { fg: rgbColor(1, 2, 3), bg: indexedColor(4), bold: true }, "none"), "\x1b[1mx\x1b[22m");
		assert.strictEqual(backgroundAnsi(rgbColor(1, 2, 3), "none"), "");
	});
});
