import { performance } from "node:perf_hooks";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { ResizeObserver } from "../src/dom/resize-observer.ts";
import { TextBlock } from "../src/dom/text.ts";

const COLUMNS = 80;
const ROWS = 50;
const BLOCKS = 3000;
const CHANGING = 1500;
const COUNTS = [0, 100, 1000, 3000];
const ROUNDS = 7;
const WARMUP_FRAMES = 30;
const FRAMES = 300;

function run(observed: number): { perFrame: number; reported: number } {
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	const blocks = Array.from({ length: BLOCKS }, (_, index) => new TextBlock(`block ${index}`));
	view.append(...blocks);
	document.root.append(view);
	let reported = 0;
	const observer = new ResizeObserver((entries) => {
		reported += entries.length;
	});
	const changing = blocks[CHANGING]!;
	if (observed > 0) observer.observe(changing);
	let others = observed - 1;
	for (let index = 0; index < BLOCKS && others > 0; index++) {
		if (index === CHANGING) continue;
		observer.observe(blocks[index]!);
		others--;
	}
	const frame = (step: number): void => {
		changing.textContent = step % 2 === 0 ? "one row" : "two\nrows";
		layoutDocument(document, COLUMNS, ROWS);
		paintDocument(document, new CellBuffer(COLUMNS, ROWS));
	};
	frame(0);
	for (let step = 1; step <= WARMUP_FRAMES; step++) frame(step);
	reported = 0;
	const started = performance.now();
	for (let step = 1; step <= FRAMES; step++) frame(WARMUP_FRAMES + step);
	return { perFrame: (performance.now() - started) / FRAMES, reported };
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

const times = new Map<number, number[]>(COUNTS.map((count) => [count, []]));
for (let round = 0; round < ROUNDS; round++) {
	const order = round % 2 === 0 ? COUNTS : [...COUNTS].reverse();
	for (const count of order) {
		const { perFrame, reported } = run(count);
		const expected = count === 0 ? 0 : FRAMES;
		if (reported !== expected) throw new Error(`${count} observed: ${reported} reports, expected ${expected}`);
		times.get(count)!.push(perFrame);
	}
}

const baseline = median(times.get(0)!);
for (const count of COUNTS) {
	const values = times.get(count)!;
	const middle = median(values);
	console.log(
		`${String(count).padStart(4)} observed: ${middle.toFixed(4)} ms/frame median ` +
			`(${Math.min(...values).toFixed(4)}–${Math.max(...values).toFixed(4)}), ${(middle / baseline).toFixed(3)}× of 0`,
	);
}
