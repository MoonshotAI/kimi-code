import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, renderElementToAnsiLines, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { setCapabilities } from "../src/terminal-image.ts";

const COLUMNS = 80;
const OTHER_COLUMNS = 60;
const ROUNDS = 7;
const SAMPLES = 50;
const WARMUP = 200;

const WORDS = ["the", "layout", "wraps", "text", "between", "tokens", "and", "keeps", "offsets", "for", "selection"];
const BOLD: Span["style"] = { bold: true, color: rgbColor(220, 120, 60) };
const HIGHLIGHT: Span["style"] = { color: indexedColor(214), backgroundColor: indexedColor(236) };
const CJK = "中文段落包含全角标点。还有更多的文字，测试折行行为！日本語のテキストとカタカナが混ざっています。";

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

function styled(text: string, style: Span["style"], href?: string): Span {
	const span = new Span(text);
	Object.assign(span.style, style);
	span.href = href;
	return span;
}

function paragraph(next: () => number, words: number): TextBlock {
	const block = new TextBlock();
	for (let index = 0; index < words; index++) {
		const word = WORDS[Math.floor(next() * WORDS.length)]!;
		const kind = Math.floor(next() * 10);
		if (kind === 0) block.append(styled(word, BOLD), " ");
		else if (kind === 1) block.append(styled(word, { underline: true }, `https://example.com/${word}`), " ");
		else if (kind === 2) block.append(styled(word, HIGHLIGHT), " ");
		else block.append(`${word} `);
	}
	return block;
}

function message(): Box {
	const next = random(20261213);
	const body = new Box();
	Object.assign(body.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 1 });
	for (let section = 0; section < 8; section++) {
		body.append(paragraph(next, 60), paragraph(next, 40));
		body.append(new TextBlock(CJK.repeat(3)));
		const quote = new Box();
		Object.assign(quote.style, { borderLeftStyle: "solid", borderLeftColor: indexedColor(8), paddingLeft: 1 });
		quote.append(paragraph(next, 30));
		const code = new TextBlock(
			Array.from({ length: 4 }, (_, line) => `  const value${line} = compute(${line}, "${WORDS[line]}");`).join("\n"),
		);
		code.style.backgroundColor = rgbColor(30, 30, 30);
		body.append(quote, code);
	}
	const marker = new TextBlock("● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, color: indexedColor(2) });
	const root = new Box();
	root.style.flexDirection = "row";
	root.append(marker, body);
	return root;
}

function lastParagraph(root: Box): TextBlock {
	const block = root.children[1]!.children.at(-3);
	assert.ok(block instanceof TextBlock);
	return block;
}

function mounted(element: Box): () => void {
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
	view.append(element);
	document.root.append(view);
	const buffer = new CellBuffer(COLUMNS, 50);
	return () => {
		layoutDocument(document, COLUMNS, 50);
		buffer.clear();
		paintDocument(document, buffer);
	};
}

function time(run: () => string[]): number {
	const start = performance.now();
	const lines = run();
	const elapsed = performance.now() - start;
	assert.ok(lines.length > 0);
	return elapsed;
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function main(): void {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const detached = message();
	const live = message();
	const frame = mounted(live);
	frame();
	const rows = renderElementToAnsiLines(message(), COLUMNS).length;
	const expected = renderElementToAnsiLines(message(), COLUMNS).join("\n");
	const expectedOther = renderElementToAnsiLines(message(), OTHER_COLUMNS).join("\n");
	let streamed = message();
	let streamFrame = mounted(streamed);
	let appended = 0;
	const restartStream = (): void => {
		streamed = message();
		streamFrame = mounted(streamed);
		streamFrame();
		appended = 0;
	};

	const scenarios: Record<string, () => number> = {
		"first render": () => {
			const element = message();
			return time(() => renderElementToAnsiLines(element, COLUMNS));
		},
		"render again": () => time(() => renderElementToAnsiLines(detached, COLUMNS)),
		"in a document": () => time(() => renderElementToAnsiLines(live, COLUMNS)),
		"other width": () => time(() => renderElementToAnsiLines(live, OTHER_COLUMNS)),
		"after append": () => {
			lastParagraph(streamed).append(`${WORDS[appended++ % WORDS.length]} `);
			const elapsed = time(() => renderElementToAnsiLines(streamed, COLUMNS));
			streamFrame();
			return elapsed;
		},
	};

	restartStream();
	for (let index = 0; index < WARMUP; index++) for (const run of Object.values(scenarios)) run();

	const rounds = new Map<string, number[]>();
	for (let round = 0; round < ROUNDS; round++) {
		restartStream();
		const elapsed = new Map<string, number>();
		for (let sample = 0; sample < SAMPLES; sample++) {
			for (const [name, run] of Object.entries(scenarios)) elapsed.set(name, (elapsed.get(name) ?? 0) + run());
		}
		for (const [name, total] of elapsed) rounds.set(name, [...(rounds.get(name) ?? []), total / SAMPLES]);
		frame();
		assert.strictEqual(renderElementToAnsiLines(detached, COLUMNS).join("\n"), expected);
		assert.strictEqual(renderElementToAnsiLines(live, COLUMNS).join("\n"), expected);
		assert.strictEqual(renderElementToAnsiLines(live, OTHER_COLUMNS).join("\n"), expectedOther);
		const fresh = message();
		lastParagraph(fresh).textContent = lastParagraph(streamed).textContent;
		assert.strictEqual(
			renderElementToAnsiLines(streamed, COLUMNS).length,
			renderElementToAnsiLines(fresh, COLUMNS).length,
		);
	}

	const fmt = (value: number) => value.toFixed(3);
	console.log(`node ${process.version}; a message of ${rows} rows at ${COLUMNS} columns`);
	console.log(`${SAMPLES} calls x ${ROUNDS} rounds, scenarios interleaved; median of the round means`);
	for (const [name, values] of rounds) {
		const range = `${fmt(Math.min(...values))}-${fmt(Math.max(...values))}`;
		console.log(`${name.padEnd(14)} ${fmt(median(values))} ms (round means ${range})`);
	}
}

main();
