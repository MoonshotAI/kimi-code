/**
 * Element tree layout and paint benchmark.
 *
 * Measures layout plus paint time per frame for a scroll view with 2500 multi-line children, on the three kinds
 * of frame a streaming session goes through:
 * - repaint: nothing changes
 * - scroll: only scrollTop changes
 * - stream: the last child gains a line
 *
 * Run from packages/pi-tui: node test/dom-incremental-layout-bench.ts
 */

import { performance } from "node:perf_hooks";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { CellCanvas, type PaintContext, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { visibleWidth } from "../src/utils.ts";

const COLUMNS = 80;
const ROWS = 50;
const CHILDREN = 2500;
const WARMUP_FRAMES = 20;
const FRAMES = 200;

/** A canvas that reports its own layout changes, as a canvas with cached content does. */
class LineCanvas extends CellCanvas {
	static override readonly reportsLayoutChanges = true;
	private readonly lines: string[];

	constructor(lines: string[]) {
		super();
		this.lines = lines;
	}

	addLine(line: string): void {
		this.lines.push(line);
		this.requestLayout?.();
	}

	protected override measureWidth(): number {
		return Math.max(0, ...this.lines.map((line) => visibleWidth(line)));
	}

	protected override measureHeight(): number {
		return this.lines.length;
	}

	protected override paint(context: PaintContext): void {
		const { visible } = context;
		for (let y = visible.y; y < visible.y + visible.height; y++) {
			const line = this.lines[y];
			if (line !== undefined) context.writeLine(parseAnsiLine(line), 0, y);
		}
	}
}

function buildDocument(): { document: TuiDocument; view: ScrollView; last: LineCanvas } {
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	view.style.flexBasis = 0;
	view.style.flexGrow = 1;
	let last: LineCanvas | undefined;
	for (let index = 0; index < CHILDREN; index++) {
		last = new LineCanvas([
			`\x1b[1muser ${index}\x1b[22m asks a question about the layout of a long transcript`,
			`assistant ${index} answers with a line that is long enough to be representative`,
			`assistant ${index} keeps going for a second line of the same answer`,
		]);
		view.append(last);
	}
	document.root.append(view);
	return { document, view, last: last! };
}

function measure(document: TuiDocument, buffer: CellBuffer, frame: (index: number) => void): number {
	let elapsed = 0;
	for (let index = 0; index < FRAMES; index++) {
		frame(index);
		const start = performance.now();
		layoutDocument(document, COLUMNS, ROWS);
		buffer.clear();
		paintDocument(document, buffer);
		elapsed += performance.now() - start;
	}
	return elapsed / FRAMES;
}

function main(): void {
	const { document, view, last } = buildDocument();
	const buffer = new CellBuffer(COLUMNS, ROWS);
	for (let index = 0; index < WARMUP_FRAMES; index++) {
		view.scrollTop = index;
		layoutDocument(document, COLUMNS, ROWS);
		buffer.clear();
		paintDocument(document, buffer);
	}

	view.scrollTop = 3000;
	layoutDocument(document, COLUMNS, ROWS);
	const repaint = measure(document, buffer, () => {});
	const scroll = measure(document, buffer, (index) => {
		view.scrollTop = 3000 + (index % 500);
	});
	view.scrollTop = Number.MAX_SAFE_INTEGER;
	const stream = measure(document, buffer, (index) => {
		last.addLine(`assistant ${CHILDREN - 1} streams line ${index}`);
		view.scrollTop = Number.MAX_SAFE_INTEGER;
	});

	console.log(`frames=${FRAMES} viewport=${COLUMNS}x${ROWS} children=${CHILDREN}`);
	for (const [name, msPerFrame] of [
		["repaint", repaint],
		["scroll", scroll],
		["stream", stream],
	] as const) {
		console.log(`${name.padEnd(8)} ${msPerFrame.toFixed(3).padStart(8)} ms/frame`);
	}
}

main();
