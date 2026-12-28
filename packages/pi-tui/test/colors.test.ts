import assert from "node:assert";
import { describe, it } from "node:test";
import { Chalk } from "chalk";
import { ansi256ToAnsi16, rgbToAnsi16, rgbToAnsi256 } from "../src/colors.ts";
import {
	backgroundAnsi,
	colorToHex,
	colorToOkhsl,
	colorToRgb,
	foregroundAnsi,
	indexedColor,
	okhslColor,
	oklchColor,
	parseColor,
	rgbColor,
	styleText,
	type TerminalColorMode,
} from "../src/index.ts";
import { rgbToOklab, srgbToLinear } from "../src/oklab.ts";

const CHALK_LEVELS: readonly [TerminalColorMode, 1 | 2 | 3][] = [
	["16color", 1],
	["256color", 2],
	["truecolor", 3],
];

const CHROMATIC_16_INDICES = new Set([1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]);

function relativeLuminance(r: number, g: number, b: number): number {
	return 0.2126 * srgbToLinear(r / 255) + 0.7152 * srgbToLinear(g / 255) + 0.0722 * srgbToLinear(b / 255);
}

function contrastWhite(r: number, g: number, b: number): number {
	return 1.05 / (relativeLuminance(r, g, b) + 0.05);
}

function contrastBlack(r: number, g: number, b: number): number {
	return (relativeLuminance(r, g, b) + 0.05) / 0.05;
}

/** RGB values on and between the 256-color cube steps, grays across the full ramp, and a fixed spread of others. */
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

	it("writes exact truecolor SGR sequences for RGB colors", () => {
		for (const [r, g, b] of sampleRgb().slice(0, 200)) {
			const color = rgbColor(r, g, b);
			assert.strictEqual(styleText("x", { fg: color }, "truecolor"), `\x1b[38;2;${r};${g};${b}mx\x1b[39m`);
			assert.strictEqual(styleText("x", { bg: color }, "truecolor"), `\x1b[48;2;${r};${g};${b}mx\x1b[49m`);
		}
	});

	it("round-trips every 256-color palette entry (16..255) through rgbToAnsi256", () => {
		for (let index = 16; index < 256; index++) {
			const { r, g, b } = colorToRgb(indexedColor(index));
			assert.strictEqual(rgbToAnsi256(r, g, b), index, `index ${index} (${r},${g},${b})`);
		}
	});

	it("preserves WCAG 2.2 contrast floors on light and dark backgrounds in rgbToAnsi256", () => {
		for (const [r, g, b] of sampleRgb()) {
			const index = rgbToAnsi256(r, g, b);
			assert.ok(index >= 16 && index <= 255, `out-of-range index ${index} for ${r},${g},${b}`);
			const mapped = colorToRgb(indexedColor(index));

			const inputCw = contrastWhite(r, g, b);
			const mappedCw = contrastWhite(mapped.r, mapped.g, mapped.b);
			if (inputCw >= 4.5) assert.ok(mappedCw >= 4.5, `cw floor 4.5 dropped for ${r},${g},${b} -> ${index} (${mappedCw})`);
			else if (inputCw >= 3.0) {
				assert.ok(mappedCw >= 3.0, `cw floor 3.0 dropped for ${r},${g},${b} -> ${index} (${mappedCw})`);
			}

			const inputCb = contrastBlack(r, g, b);
			const mappedCb = contrastBlack(mapped.r, mapped.g, mapped.b);
			if (inputCb >= 4.5) assert.ok(mappedCb >= 4.5, `cb floor 4.5 dropped for ${r},${g},${b} -> ${index} (${mappedCb})`);
			else if (inputCb >= 3.0) {
				assert.ok(mappedCb >= 3.0, `cb floor 3.0 dropped for ${r},${g},${b} -> ${index} (${mappedCb})`);
			}
		}
	});

	it("keeps chromatic colors from collapsing to pure gray in rgbToAnsi256", () => {
		for (const hex of ["#00838F", "#1565C0", "#4FA8FF", "#5BC0BE", "#E8A838", "#BD93F9", "#4A6B82"]) {
			const { r, g, b } = colorToRgb(parseColor(hex));
			const index = rgbToAnsi256(r, g, b);
			const mapped = colorToRgb(indexedColor(index));
			assert.ok(!(mapped.r === mapped.g && mapped.g === mapped.b), `${hex} collapsed to gray index ${index}`);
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

	it("maps 16-color terminals perceptually in Oklab without collapsing chromatic or mid-gray inputs to black", () => {
		// All 16 basic colors round-trip to themselves.
		for (let index = 0; index < 16; index++) {
			const { r, g, b } = colorToRgb(indexedColor(index));
			assert.strictEqual(rgbToAnsi16(r, g, b), index, `basic index ${index}`);
			assert.strictEqual(ansi256ToAnsi16(index), index);
			const code = index < 8 ? 30 + index : 90 + index - 8;
			assert.strictEqual(styleText("x", { fg: indexedColor(index) }, "16color"), `\x1b[${code}mx\x1b[39m`);
			assert.strictEqual(styleText("x", { bg: indexedColor(index) }, "16color"), `\x1b[${code + 10}mx\x1b[49m`);
		}

		// Achromatic lightness bands.
		assert.strictEqual(rgbToAnsi16(0, 0, 0), 0);
		assert.strictEqual(rgbToAnsi16(26, 26, 26), 0);
		assert.strictEqual(rgbToAnsi16(90, 90, 90), 8);
		assert.strictEqual(rgbToAnsi16(118, 118, 118), 8);
		assert.strictEqual(rgbToAnsi16(136, 136, 136), 8);
		assert.strictEqual(rgbToAnsi16(192, 192, 192), 7);
		assert.strictEqual(rgbToAnsi16(224, 224, 224), 15);
		assert.strictEqual(rgbToAnsi16(255, 255, 255), 15);

		// Chromatic inputs always map to the 12 chromatic indices and never to black (0).
		for (const [r, g, b] of sampleRgb()) {
			const [, a, bVal] = rgbToOklab({ r, g, b });
			if (Math.hypot(a, bVal) < 0.03) continue;
			const index = rgbToAnsi16(r, g, b);
			assert.ok(CHROMATIC_16_INDICES.has(index), `chromatic (${r},${g},${b}) mapped to ${index}`);
		}

		// ansi256ToAnsi16 delegates 16..255 to rgbToAnsi16.
		for (let index = 16; index < 256; index++) {
			const { r, g, b } = colorToRgb(indexedColor(index));
			assert.strictEqual(ansi256ToAnsi16(index), rgbToAnsi16(r, g, b), `index ${index}`);
		}

		// colorAnsi in 16color mode maps directly from RGB via rgbToAnsi16.
		const directIndex = rgbToAnsi16(0x4f, 0xa8, 0xff);
		const expectedFgCode = directIndex < 8 ? 30 + directIndex : 90 + directIndex - 8;
		assert.strictEqual(foregroundAnsi(rgbColor(0x4f, 0xa8, 0xff), "16color"), `\x1b[${expectedFgCode}m`);
	});

	it("writes no color on a terminal without colors, and keeps the other attributes", () => {
		assert.strictEqual(styleText("x", { fg: rgbColor(1, 2, 3), bg: indexedColor(4), bold: true }, "none"), "\x1b[1mx\x1b[22m");
		assert.strictEqual(backgroundAnsi(rgbColor(1, 2, 3), "none"), "");
	});
});
