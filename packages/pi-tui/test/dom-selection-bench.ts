import assert from "node:assert";
import { performance } from "node:perf_hooks";
import type { SelectionRange } from "../src/alt-screen-selection.ts";
import { CellAttr, CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { type ElementPoint, ElementSelectionModel } from "../src/dom/selection.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { setCapabilities } from "../src/terminal-image.ts";

const COLUMNS = 80;
const ROWS = 50;
const MESSAGES = 2500;
const SELECTED_ROWS = 500;
const ROUNDS = 7;
const FRAMES = 200;
const POINTS = 2000;

const WORDS = ["the", "layout", "wraps", "text", "between", "tokens", "and", "keeps", "offsets", "for", "selection"];
const CJK = "中文段落包含全角标点。还有更多的文字，测试折行行为！日本語のテキストとカタカナが混ざっています。";

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

function paragraph(next: () => number): TextBlock {
	const block = new TextBlock();
	const rows = 1 + Math.floor(next() * 5);
	if (next() < 0.3) {
		const start = Math.floor(next() * CJK.length);
		block.append(CJK.repeat(6).slice(start, start + rows * 36));
		return block;
	}
	for (let index = 0; index < rows * 10; index++) {
		const word = WORDS[Math.floor(next() * WORDS.length)]!;
		if (next() < 0.1) {
			const span = new Span(word);
			span.href = `https://example.com/${word}`;
			block.append(span, " ");
		} else block.append(`${word} `);
	}
	return block;
}

function message(next: () => number): Box {
	const marker = new TextBlock("● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, userSelect: "none" });
	const body = new Box();
	Object.assign(body.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
	const paragraphs = 1 + Math.floor(next() * 4);
	for (let index = 0; index < paragraphs; index++) body.append(paragraph(next));
	const row = new Box();
	Object.assign(row.style, { flexDirection: "row", paddingBottom: 1 });
	row.append(marker, body);
	return row;
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function invertedCells(buffer: CellBuffer): number {
	return buffer.attrs.reduce((count, attrs) => count + ((attrs & CellAttr.Inverse) !== 0 ? 1 : 0), 0);
}

function main(): void {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const next = random(20261213);
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
	for (let index = 0; index < MESSAGES; index++) view.append(message(next));
	document.root.append(view);
	const buffer = new CellBuffer(COLUMNS, ROWS);
	const model = new ElementSelectionModel(document, () => buffer, () => false);
	const frame = () => {
		layoutDocument(document, COLUMNS, ROWS);
		buffer.clear();
		paintDocument(document, buffer);
	};

	frame();
	const contentHeight = view.children.reduce((sum, child) => sum + child.getBoundingClientRect().height, 0);
	const first = Math.floor(contentHeight / 2);
	view.scrollTop = first;
	frame();
	const anchor = model.pressAt(10, 0, false);
	view.scrollTop = first + SELECTED_ROWS - ROWS;
	frame();
	const focus = anchor && model.pointAt(COLUMNS - 1, ROWS - 1, anchor);
	assert.ok(anchor && focus);
	assert.ok((model.compare(anchor, focus) ?? 0) < 0);
	const range: SelectionRange<ElementPoint> = { start: anchor, end: focus };
	const text = model.textOf(range);
	assert.ok(text);

	const paint: number[] = [];
	const highlight: number[] = [];
	const hit: number[] = [];
	const copy: number[] = [];
	let inverted = 0;
	for (let round = 0; round < ROUNDS; round++) {
		let painting = 0;
		let elapsed = 0;
		for (let index = 0; index < FRAMES; index++) {
			view.scrollTop = first + (index % (SELECTED_ROWS - ROWS));
			const paintStart = performance.now();
			frame();
			const start = performance.now();
			model.highlight(range, buffer, 0);
			elapsed += performance.now() - start;
			painting += start - paintStart;
			inverted = Math.max(inverted, invertedCells(buffer));
		}
		paint.push(painting / FRAMES);
		highlight.push(elapsed / FRAMES);

		const pointer = random(round + 1);
		const hitStart = performance.now();
		for (let index = 0; index < POINTS; index++) {
			model.pointAt(Math.floor(pointer() * COLUMNS), Math.floor(pointer() * ROWS), anchor);
		}
		hit.push(((performance.now() - hitStart) / POINTS) * 1000);

		const copyStart = performance.now();
		for (let index = 0; index < 20; index++) assert.strictEqual(model.textOf(range), text);
		copy.push((performance.now() - copyStart) / 20);
	}

	const fmt = (value: number) => value.toFixed(3);
	console.log(
		`node ${process.version}, viewport ${COLUMNS}x${ROWS}, ${MESSAGES} messages, ${contentHeight} content rows, ` +
			`selection of ${SELECTED_ROWS} rows (${text.length} code units), ${ROUNDS} rounds`,
	);
	console.log(`layout and paint ${fmt(median(paint))} ms/frame, for scale`);
	console.log(
		`highlight ${fmt(median(highlight))} ms/frame (round means ${fmt(Math.min(...highlight))}-${fmt(Math.max(...highlight))}), up to ${inverted} cells inverted`,
	);
	console.log(
		`hit test ${fmt(median(hit))} µs/point (round means ${fmt(Math.min(...hit))}-${fmt(Math.max(...hit))}), ${POINTS} points per round`,
	);
	console.log(`copy text ${fmt(median(copy))} ms (round means ${fmt(Math.min(...copy))}-${fmt(Math.max(...copy))})`);
}

main();
