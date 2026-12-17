import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { TextLayout } from "../src/dom/text-layout.ts";
import { setCapabilities } from "../src/terminal-image.ts";

const COLUMNS = 80;
const ROWS = 50;
const MESSAGES = 2500;
const ROUNDS = 7;
const FRAMES = 200;
const WARMUP_FRAMES = 300;

const WORDS = ["the", "layout", "wraps", "text", "between", "tokens", "and", "keeps", "offsets", "for", "selection"];
const CJK = "中文段落包含全角标点。还有更多的文字，测试折行行为！日本語のテキストとカタカナが混ざっています。";

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

function prose(next: () => number, words: number): (Span | string)[] {
	const nodes: (Span | string)[] = [];
	for (let index = 0; index < words; index++) {
		const word = WORDS[Math.floor(next() * WORDS.length)]!;
		const kind = Math.floor(next() * 8);
		if (kind === 0) {
			const span = new Span(word);
			Object.assign(span.style, { bold: true, color: rgbColor(220, 120, 60) });
			nodes.push(span, " ");
		} else if (kind === 1) {
			const span = new Span(`https://example.com/${word}`);
			span.href = `https://example.com/${word}`;
			span.style.underline = true;
			nodes.push(span, " ");
		} else {
			nodes.push(`${word} `);
		}
	}
	return nodes;
}

function cjk(next: () => number, length: number): (Span | string)[] {
	const start = Math.floor(next() * CJK.length);
	const text = CJK.repeat(4).slice(start, start + length);
	const span = new Span(text.slice(0, 8));
	span.style.backgroundColor = indexedColor(236);
	return [span, text.slice(8)];
}

function message(next: () => number): Box {
	for (;;) {
		const blocks: TextBlock[] = [];
		const target = 5 + Math.floor(next() * 16);
		for (let planned = 0; planned < target; ) {
			const rows = 1 + Math.floor(next() * Math.min(target - planned, 6));
			const block = new TextBlock();
			block.append(...(next() < 0.35 ? cjk(next, rows * 39) : prose(next, rows * 10)));
			blocks.push(block);
			planned += rows;
		}
		const rows = blocks.reduce((sum, block) => sum + new TextLayout(block.textContent, COLUMNS).lines.length, 0);
		if (rows < 5 || rows > 20) continue;
		const box = new Box();
		box.style.paddingBottom = 1;
		box.append(...blocks);
		return box;
	}
}

interface Transcript {
	readonly document: TuiDocument;
	readonly view: ScrollView;
	readonly status: TextBlock;
	readonly streamed: TextBlock;
}

function buildTranscript(): Transcript {
	const next = random(20261213);
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
	for (let index = 0; index < MESSAGES; index++) view.append(message(next));
	const status = new TextBlock("status");
	document.root.append(view, status);
	const streamed = view.children.at(-1)!.children.at(-1);
	assert.ok(streamed instanceof TextBlock);
	return { document, view, status, streamed };
}

function frame(document: TuiDocument, buffer: CellBuffer): number {
	const start = performance.now();
	layoutDocument(document, COLUMNS, ROWS);
	buffer.clear();
	paintDocument(document, buffer);
	return performance.now() - start;
}

function screenOf(buffer: CellBuffer): string {
	return Array.from({ length: ROWS }, (_, y) => buffer.rowText(y)).join("\n");
}

function expectedScreen(measured: Transcript): string {
	const oracle = buildTranscript();
	oracle.streamed.textContent = measured.streamed.textContent;
	oracle.status.textContent = measured.status.textContent;
	oracle.view.scrollTop = measured.view.scrollTop;
	const buffer = new CellBuffer(COLUMNS, ROWS);
	frame(oracle.document, buffer);
	return screenOf(buffer);
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function main(): void {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const transcript = buildTranscript();
	const { document, view, status, streamed } = transcript;
	const buffer = new CellBuffer(COLUMNS, ROWS);
	const streamedStart = streamed.textContent;

	const layoutStart = performance.now();
	layoutDocument(document, COLUMNS, ROWS);
	const firstLayout = performance.now() - layoutStart;
	const heights = view.children.map((child) => child.getBoundingClientRect().height);
	const contentHeight = heights.reduce((sum, height) => sum + height, 0);
	const textRows = heights.map((height) => height - 1).sort((a, b) => a - b);

	const scenarios: Record<string, (index: number) => void> = {
		stream: (index) => {
			streamed.append(index % 7 === 0 ? "\n新的一行 " : `${WORDS[index % WORDS.length]} `);
			view.scrollTop = Number.MAX_SAFE_INTEGER;
		},
		scroll: (index) => {
			view.scrollTop = Math.floor(contentHeight / 2) + (index % 500);
		},
		repaint: (index) => {
			status.textContent = `status ${index}`;
		},
	};

	for (const run of Object.values(scenarios)) {
		for (let index = 0; index < WARMUP_FRAMES; index++) {
			run(index);
			frame(document, buffer);
		}
	}

	const rounds = new Map<string, number[]>();
	for (let round = 0; round < ROUNDS; round++) {
		streamed.textContent = streamedStart;
		view.scrollTop = Number.MAX_SAFE_INTEGER;
		frame(document, buffer);
		for (const [name, run] of Object.entries(scenarios)) {
			let elapsed = 0;
			for (let index = 0; index < FRAMES; index++) {
				run(index);
				elapsed += frame(document, buffer);
			}
			assert.strictEqual(screenOf(buffer), expectedScreen(transcript), `${name} paints the state it reaches`);
			rounds.set(name, [...(rounds.get(name) ?? []), elapsed / FRAMES]);
		}
	}

	const fmt = (value: number) => value.toFixed(3);
	console.log(`node ${process.version}, viewport ${COLUMNS}x${ROWS}, ${MESSAGES} messages, ${FRAMES} frames x ${ROUNDS} rounds`);
	console.log(
		`content ${contentHeight} rows; text rows per message min ${textRows[0]}, median ${median(textRows)}, max ${textRows.at(-1)}; first layout ${firstLayout.toFixed(1)} ms`,
	);
	console.log(`streamed block after each round: ${streamed.textContent.length} code units`);
	for (const [name, values] of rounds) {
		console.log(
			`${name.padEnd(8)} ${fmt(median(values))} ms/frame (round means ${fmt(Math.min(...values))}-${fmt(Math.max(...values))})`,
		);
	}
}

main();
