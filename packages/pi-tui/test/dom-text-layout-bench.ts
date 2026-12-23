/**
 * TextLayout benchmark.
 *
 * - full: lays out about 10 KB of text from scratch at 80 columns, against wrapTextWithAnsi on the same text.
 * - append: streams a few words per frame onto a message that already wraps to 2,000 rows at 80 columns, and
 *   times TextLayout.update against laying out the whole message again and against wrapTextWithAnsi. A caller that
 *   builds its text by concatenation pays for V8 flattening the result once, so the append rows come in two forms:
 *   over the concatenated string, and over the same string already flattened.
 *
 * Every sample times one call. Rounds alternate the compared paths so background load hits them alike.
 *
 * Run from packages/pi-tui: node test/dom-text-layout-bench.ts
 */

import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { TextLayout } from "../src/dom/text-layout.ts";
import { wrapTextWithAnsi } from "../src/utils.ts";

const WIDTH = 80;
const ROUNDS = 7;
const FULL_ITERATIONS = 200;
const APPEND_FRAMES = 400;
const REWRAP_FRAMES = 20;
const MESSAGE_ROWS = 2000;

const WORDS = [
	"the",
	"layout",
	"wraps",
	"text",
	"between",
	"tokens",
	"and",
	"keeps",
	"offsets",
	"for",
	"selection",
	"copy",
	"while",
	"streaming",
	"appends",
	"a",
	"few",
	"words",
	"per",
	"frame,",
	"https://example.com/some/long/path?with=query",
];
const CJK = "中文段落包含全角标点。还有更多的文字，测试折行行为！日本語のテキストとカタカナが混ざっています。";
const EMOJI = ["👍🏽", "👨‍👩‍👧", "🇯🇵", "✅", "é"];

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

function prose(length: number, paragraphWords: number, seed: number): string {
	const next = random(seed);
	let text = "";
	let words = 0;
	while (text.length < length) {
		text += WORDS[Math.floor(next() * WORDS.length)];
		words++;
		text += paragraphWords > 0 && words % paragraphWords === 0 ? "\n\n" : " ";
	}
	return text.slice(0, length);
}

function cjk(length: number): string {
	let text = "";
	while (text.length < length) text += `${CJK}${CJK}${CJK}\n`;
	return text.slice(0, length);
}

function mixed(length: number, seed: number): string {
	const next = random(seed);
	let text = "";
	while (text.length < length) {
		const roll = next();
		if (roll < 0.1) text += EMOJI[Math.floor(next() * EMOJI.length)];
		else if (roll < 0.3) text += CJK.slice(0, 1 + Math.floor(next() * 6));
		else text += WORDS[Math.floor(next() * WORDS.length)];
		text += next() < 0.02 ? "\n" : " ";
	}
	return text;
}

function median(values: readonly number[]): number {
	const sorted = values.toSorted((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

function percentile(values: readonly number[], fraction: number): number {
	const sorted = values.toSorted((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!;
}

function timeFull(text: string, run: (text: string) => unknown): number[] {
	const samples: number[] = [];
	let sink = 0;
	for (let iteration = 0; iteration < FULL_ITERATIONS; iteration++) {
		const start = performance.now();
		const result = run(text);
		samples.push(performance.now() - start);
		sink += result instanceof TextLayout ? result.lines.length : (result as string[]).length;
	}
	assert.ok(sink > 0);
	return samples;
}

/** Text that wraps to MESSAGE_ROWS rows, as one paragraph or as short logical lines. */
function message(paragraph: boolean): string {
	const step = paragraph ? 4000 : 800;
	let text = paragraph ? prose(step, 0, 3) : "";
	for (let seed = 4; new TextLayout(text, WIDTH).lines.length < MESSAGE_ROWS; seed++) {
		text += paragraph ? ` ${prose(step, 0, seed)}` : `${prose(step, 12, seed).replaceAll("\n\n", "\n")}\n`;
	}
	return text;
}

function chunks(frames: number, seed: number): string[] {
	const next = random(seed);
	return Array.from({ length: frames }, () => {
		let chunk = "";
		const words = 1 + Math.floor(next() * 4);
		for (let index = 0; index < words; index++) chunk += ` ${WORDS[Math.floor(next() * WORDS.length)]}`;
		return chunk;
	});
}

function timeAppend(base: string, frames: readonly string[], flatten: boolean): { samples: number[]; rows: number } {
	const layout = new TextLayout(base, WIDTH);
	let text = base;
	const samples: number[] = [];
	for (const chunk of frames) {
		text += chunk;
		if (flatten) text.charCodeAt(text.length - 1);
		const start = performance.now();
		layout.update(text, WIDTH);
		samples.push(performance.now() - start);
	}
	assert.deepStrictEqual(layout.lines, new TextLayout(text, WIDTH).lines);
	return { samples, rows: layout.lines.length };
}

function timeRewrap(base: string, frames: readonly string[], run: (text: string) => unknown): number[] {
	let text = base;
	const samples: number[] = [];
	for (const chunk of frames.slice(0, REWRAP_FRAMES)) {
		text += chunk;
		const flat = `${text}`;
		flat.charCodeAt(flat.length - 1);
		const start = performance.now();
		run(flat);
		samples.push(performance.now() - start);
	}
	return samples;
}

function report(label: string, rounds: number[][], unit: "µs" | "ms"): void {
	const scale = unit === "µs" ? 1000 : 1;
	const medians = rounds.map((samples) => median(samples) * scale);
	const p90 = rounds.map((samples) => percentile(samples, 0.9) * scale);
	const max = Math.max(...rounds.flat()) * scale;
	const fmt = (value: number) => value.toFixed(unit === "µs" ? 1 : 3);
	console.log(
		`${label.padEnd(44)} median ${fmt(median(medians))} ${unit} (round medians ${fmt(Math.min(...medians))}–${fmt(Math.max(...medians))}), p90 ${fmt(median(p90))} ${unit}, max ${fmt(max)} ${unit}`,
	);
}

const fullTexts = {
	latin: prose(10240, 60, 1),
	cjk: cjk(10240),
	mixed: mixed(10240, 2),
};
const paragraph = message(true);
const lines = message(false);
const frames = chunks(APPEND_FRAMES, 5);

console.log(`node ${process.version}, width ${WIDTH}, ${ROUNDS} rounds`);
for (const [name, text] of Object.entries(fullTexts)) {
	console.log(`full ${name}: ${text.length} UTF-16 units, ${Buffer.byteLength(text)} UTF-8 bytes, ${new TextLayout(text, WIDTH).lines.length} rows`);
}
console.log(`append paragraph: ${paragraph.length} units, ${new TextLayout(paragraph, WIDTH).lines.length} rows in 1 logical line`);
console.log(`append lines: ${lines.length} units, ${new TextLayout(lines, WIDTH).lines.length} rows in ${lines.split("\n").length} logical lines`);

const results = new Map<string, number[][]>();
const record = (label: string, samples: number[]) => {
	const rounds = results.get(label) ?? [];
	rounds.push(samples);
	results.set(label, rounds);
};

for (let round = 0; round < ROUNDS; round++) {
	for (const [name, text] of Object.entries(fullTexts)) {
		record(`full ${name}: TextLayout`, timeFull(text, (value) => new TextLayout(value, WIDTH)));
		record(`full ${name}: wrapTextWithAnsi`, timeFull(text, (value) => wrapTextWithAnsi(value, WIDTH)));
	}
	for (const [name, base] of [
		["paragraph", paragraph],
		["lines", lines],
	] as const) {
		const append = timeAppend(base, frames, false);
		assert.ok(append.rows >= MESSAGE_ROWS);
		record(`append ${name}: TextLayout.update`, append.samples);
		record(`append ${name}: TextLayout.update, text flat`, timeAppend(base, frames, true).samples);
		record(`append ${name}: new TextLayout`, timeRewrap(base, frames, (value) => new TextLayout(value, WIDTH)));
		record(`append ${name}: wrapTextWithAnsi`, timeRewrap(base, frames, (value) => wrapTextWithAnsi(value, WIDTH)));
	}
}

for (const [label, rounds] of results) report(label, rounds, label.includes(".update") ? "µs" : "ms");
