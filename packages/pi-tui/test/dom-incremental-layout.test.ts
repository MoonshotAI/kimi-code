import assert from "node:assert";
import { describe, it } from "node:test";
import { MarkdownQuote, MarkdownTable, WidthSwitch } from "../src/components/markdown-elements.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, CellCanvas, type Element, type PaintContext, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { TextBlock } from "../src/dom/text.ts";
import { visibleWidth } from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

/** A canvas that wraps its lines, and says so when they change. */
class TextCanvas extends CellCanvas {
	static override readonly reportsLayoutChanges: boolean = true;
	measurements = 0;
	paints = 0;
	lines: readonly string[];

	constructor(...lines: string[]) {
		super();
		this.lines = lines;
	}

	setLines(...lines: string[]): void {
		this.lines = lines;
		this.requestLayout();
	}

	protected override measureWidth(): number {
		return Math.max(0, ...this.lines.map((line) => visibleWidth(line)));
	}

	protected override measureHeight(width: number): number {
		this.measurements++;
		return this.wrap(width).length;
	}

	protected override paint(context: PaintContext): void {
		this.paints++;
		const wrapped = this.wrap(context.width);
		const { visible } = context;
		for (let y = visible.y; y < visible.y + visible.height; y++) {
			const line = wrapped[y];
			if (line !== undefined) context.writeLine(parseAnsiLine(line), 0, y);
		}
	}

	private wrap(width: number): string[] {
		const wrapped: string[] = [];
		for (const line of this.lines) {
			for (let at = 0; at === 0 || at < line.length; at += width) wrapped.push(line.slice(at, at + width));
		}
		return wrapped;
	}
}

class LiveCanvas extends TextCanvas {
	static override readonly reportsLayoutChanges = false;
}

class FailingCanvas extends TextCanvas {
	failingStep: "measure" | "layout" | undefined = undefined;

	protected override measureHeight(width: number): number {
		if (this.failingStep === "measure") throw new Error("measure failed");
		return super.measureHeight(width);
	}

	protected override beforeLayout(): void {
		if (this.failingStep === "layout") throw new Error("layout failed");
	}
}

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const render = (width = columns) => {
		layoutDocument(document, width, rows);
		const buffer = new CellBuffer(width, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render };
}

function column(...children: (Box | CellCanvas)[]): Box {
	const box = new Box();
	box.append(...children);
	return box;
}

function scrollView(...children: (Box | CellCanvas)[]): ScrollView {
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
	withoutScrollbars(view);
	view.append(...children);
	return view;
}

function measurements(canvases: readonly TextCanvas[]): number {
	return canvases.reduce((sum, canvas) => sum + canvas.measurements, 0);
}

function createRandom(seed: number) {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
	return {
		int,
		chance: (probability: number): boolean => next() < probability,
		pick: <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!,
	};
}

type Random = ReturnType<typeof createRandom>;

function linesOfTheSameWidths(lines: readonly string[]): string[] {
	return lines.map((line) => "y".repeat(line.length));
}

function randomLines(random: Random): string[] {
	return Array.from({ length: random.int(0, 4) }, () => "x".repeat(random.int(0, 30)));
}

function randomText(random: Random): TextBlock {
	const block = new TextBlock(randomWords(random));
	if (random.chance(0.7)) block.style.textWrap = "nowrap";
	if (random.chance(0.2)) block.style.textOverflow = "ellipsis";
	if (random.chance(0.1)) block.style.width = random.int(0, 20);
	return block;
}

function randomWords(random: Random): string {
	return randomLines(random)
		.map((line) => line.replaceAll("xxxxx", "words "))
		.join("\n");
}

const switchChoices = new WeakMap<WidthSwitch, readonly (readonly [Element, number])[]>();
const tableCells = new WeakMap<MarkdownTable, readonly (readonly string[])[]>();

function tableOf(cells: readonly (readonly string[])[]): MarkdownTable {
	const columns = cells[0]!.length;
	const bars = 3 * columns + 1;
	const columnWidths = (width: number): number[] | undefined => {
		const room = Math.floor((width - bars) / columns);
		if (room < 1) return undefined;
		return Array.from({ length: columns }, (_, column) =>
			Math.min(room, Math.max(1, ...cells.map((row) => row[column]!.length))),
		);
	};
	const element = new MarkdownTable(cells, columnWidths, (line) => line);
	tableCells.set(element, cells);
	return element;
}

function randomTree(random: Random, depth: number): Element {
	if (depth >= 3 || random.chance(0.45)) {
		if (random.chance(0.1)) {
			const columns = random.int(1, 3);
			const cell = () => Array.from({ length: random.int(0, 3) }, () => "x".repeat(random.int(1, 5))).join(" ");
			return tableOf(Array.from({ length: random.int(1, 3) }, () => Array.from({ length: columns }, cell)));
		}
		if (random.chance(0.4)) return randomText(random);
		return random.chance(0.3) ? new LiveCanvas(...randomLines(random)) : new TextCanvas(...randomLines(random));
	}
	if (random.chance(0.15)) {
		const choices = Array.from({ length: random.int(1, 3) }, () => [randomTree(random, 3), random.int(0, 30)] as const);
		const widthSwitch = new WidthSwitch(choices);
		switchChoices.set(widthSwitch, choices);
		return widthSwitch;
	}
	if (random.chance(0.15)) {
		return new MarkdownQuote(Array.from({ length: random.int(0, 3) }, () => randomTree(random, depth + 1)));
	}
	const box = random.chance(0.25) ? new ScrollView() : new Box();
	if (random.chance(0.3)) box.style.flexDirection = "row";
	if (random.chance(0.3)) box.style.flexWrap = "wrap";
	if (random.chance(0.5)) box.style.gap = random.int(0, 2);
	if (random.chance(0.4)) box.style.paddingTop = random.int(0, 2);
	if (random.chance(0.4)) box.style.paddingLeft = random.int(0, 2);
	if (random.chance(0.3)) box.style.paddingRight = random.int(0, 2);
	if (random.chance(0.4)) box.style.paddingBottom = random.int(0, 2);
	if (box instanceof ScrollView) {
		if (random.chance(0.7)) Object.assign(box.style, { flexBasis: 0, flexGrow: 1 });
		if (random.chance(0.5)) box.style.overflowX = "auto";
	}
	for (let count = random.int(0, 4); count > 0; count--) {
		const child = randomTree(random, depth + 1);
		if (random.chance(0.3)) child.style.flexGrow = random.int(0, 2);
		if (random.chance(0.3)) child.style.flexBasis = random.chance(0.5) ? "auto" : random.int(0, 6);
		if (random.chance(0.2)) child.style.maxHeight = random.int(0, 6);
		if (random.chance(0.3)) child.style.flexShrink = random.int(0, 2);
		if (random.chance(0.2)) child.style.minHeight = random.int(0, 3);
		if (random.chance(0.2)) child.style[random.pick(["width", "maxWidth"])] = random.int(0, 30);
		if (random.chance(0.1)) child.hidden = true;
		box.append(child);
	}
	return box;
}

function styledLike<T extends Element>(copy: T, element: Element): T {
	Object.assign(copy.style, element.style);
	copy.hidden = element.hidden;
	return copy;
}

/** Builds the same tree out of fresh elements, which a document then has to lay out from scratch. */
function copyOf(element: Element): Element {
	if (element instanceof WidthSwitch) {
		const choices = switchChoices.get(element)!.map(([choice, minWidth]) => [copyOf(choice), minWidth] as const);
		return styledLike(new WidthSwitch(choices), element);
	}
	if (element instanceof MarkdownTable) return styledLike(tableOf(tableCells.get(element)!), element);
	if (element instanceof MarkdownQuote) {
		const content = element.children[0]!;
		const copy = styledLike(new MarkdownQuote(content.children.map((block) => copyOf(block))), element);
		styledLike(copy.children[0]!, content);
		return copy;
	}
	if (element instanceof TextCanvas) {
		const canvas = element instanceof LiveCanvas ? new LiveCanvas(...element.lines) : new TextCanvas(...element.lines);
		return styledLike(canvas, element);
	}
	if (element instanceof TextBlock) return styledLike(new TextBlock(element.textContent), element);
	const box = element as Box;
	const copy = styledLike(box instanceof ScrollView ? new ScrollView() : new Box(), box);
	if (copy instanceof ScrollView) {
		copy.scrollLeft = (box as ScrollView).scrollLeft;
		copy.scrollTop = (box as ScrollView).scrollTop;
	}
	copy.append(...box.children.map((child) => copyOf(child)));
	return copy;
}

function elementsOf(element: Element, into: Element[] = []): Element[] {
	into.push(element);
	for (const child of element.children) elementsOf(child, into);
	return into;
}

/** The elements a change can pick: copyOf builds a table again from its cells, so nothing inside one changes. */
function changeableElementsOf(element: Element, into: Element[] = []): Element[] {
	into.push(element);
	if (element instanceof MarkdownTable) return into;
	for (const child of element.children) changeableElementsOf(child, into);
	return into;
}

function rectsOf(root: Element) {
	return elementsOf(root).map((element) => element.getBoundingClientRect());
}

/** What each view that shows says about its scrolling; one that does not show keeps what it said last. */
function scrollsOf(root: Element) {
	return elementsOf(root).flatMap((element) =>
		element instanceof ScrollView && element.getBoundingClientRect().width > 0
			? [[element.scrollLeft, element.scrollWidth, element.scrollTop, element.scrollHeight]]
			: [],
	);
}

function mutate(random: Random, root: Element): void {
	const elements = changeableElementsOf(root);
	for (const element of elements) {
		if (!(element instanceof LiveCanvas) || !random.chance(0.5)) continue;
		element.lines = random.chance(0.5) ? linesOfTheSameWidths(element.lines) : randomLines(random);
	}
	// A WidthSwitch, a table and a quote keep the children they were made with.
	const keepsChildren = (element: Element) =>
		element instanceof WidthSwitch || element instanceof MarkdownTable || element instanceof MarkdownQuote;
	const boxes = elements.filter((element): element is Box => element instanceof Box && !keepsChildren(element));
	if (boxes.length === 0) return;
	const element = random.pick(elements);
	const moves =
		element !== root && !(element.parentElement instanceof WidthSwitch || element.parentElement instanceof MarkdownQuote);
	switch (random.int(0, 10)) {
		case 0:
			if (element instanceof TextCanvas) element.setLines(...randomLines(random));
			if (element instanceof TextBlock) element.textContent = randomWords(random);
			return;
		case 1:
			if (element !== root) element.hidden = !element.hidden;
			return;
		case 2:
			random.pick(boxes).append(randomTree(random, 2));
			return;
		case 3:
			if (moves) element.remove();
			return;
		case 4: {
			const box = random.pick(boxes);
			if (moves && !elementsOf(element).includes(box)) {
				box.insertBefore(element, box.children[random.int(0, Math.max(0, box.children.length - 1))] ?? null);
			}
			return;
		}
		case 5:
			element.style.flexGrow = random.int(0, 2);
			return;
		case 6:
			if (element instanceof Box) element.style[random.pick(["gap", "rowGap", "columnGap"])] = random.int(0, 2);
			return;
		case 7:
			if (element instanceof ScrollView) element.scrollTop = random.int(0, 20);
			if (element instanceof ScrollView) element.scrollLeft = random.int(0, 20);
			return;
		case 8:
			element.style.flexShrink = random.chance(0.3) ? undefined : random.int(0, 2);
			if (moves) element.style.width = random.chance(0.6) ? undefined : random.int(0, 30);
			return;
		case 9:
			if (element instanceof ScrollView) element.style.overflowX = random.pick(["auto", "hidden"]);
			if (element instanceof TextBlock) element.style.textWrap = random.pick(["wrap", "nowrap"]);
			if (element instanceof TextBlock) element.style.textOverflow = random.pick(["clip", "ellipsis"]);
			return;
		default:
			if (element instanceof Box) element.style.paddingTop = random.int(0, 2);
	}
}

describe("incremental layout", () => {
	it("moves the elements after a change deep in the tree, and leaves the ones before it alone", () => {
		const { document, render } = createDocument(10, 8);
		const first = new TextCanvas("first");
		const deep = new TextCanvas("deep");
		const last = new TextCanvas("last");
		const branch = column(column(first), column(deep));
		document.root.append(branch, last);
		assert.deepStrictEqual(render(), ["first", "deep", "last", "", "", "", "", ""]);

		const before = [first.getBoundingClientRect(), branch.getBoundingClientRect()];
		first.measurements = 0;
		deep.setLines("deep", "deeper");
		assert.deepStrictEqual(render(), ["first", "deep", "deeper", "last", "", "", "", ""]);
		assert.deepStrictEqual(before[0], first.getBoundingClientRect());
		assert.deepStrictEqual(last.getBoundingClientRect(), { x: 0, y: 3, width: 10, height: 1 });
		assert.deepStrictEqual(branch.getBoundingClientRect(), { ...before[1], height: 3 });
		assert.strictEqual(first.measurements, 0);
	});

	it("measures nothing again when a frame changes no layout", () => {
		const { document, render } = createDocument(10, 4);
		const canvases = [new TextCanvas("one"), new TextCanvas("two")];
		document.root.append(scrollView(column(...canvases)));
		render();

		for (const canvas of canvases) canvas.measurements = 0;
		assert.deepStrictEqual(render(), ["one", "two", "", ""]);
		assert.strictEqual(measurements(canvases), 0);
		assert.deepStrictEqual(
			canvases.map((canvas) => canvas.paints),
			[2, 2],
		);
	});

	it("keeps the layout of a subtree that is added while the rest stays as it is", () => {
		const { document, render } = createDocument(10, 6);
		const first = new TextCanvas("first");
		document.root.append(first);
		render();

		first.measurements = 0;
		const added = new TextCanvas("added", "lines");
		document.root.append(column(added));
		assert.deepStrictEqual(render(), ["first", "added", "lines", "", "", ""]);
		assert.strictEqual(first.measurements, 0);
		assert.strictEqual(added.measurements, 1);

		added.measurements = 0;
		assert.deepStrictEqual(render(), ["first", "added", "lines", "", "", ""]);
		assert.strictEqual(measurements([first, added]), 0);
	});

	it("scrolls without laying the content out again, and reports where the content ends up", () => {
		const { document, render } = createDocument(6, 3);
		const canvases = [new TextCanvas("a0", "a1"), new TextCanvas("b0", "b1"), new TextCanvas("c0", "c1")];
		const view = scrollView(...canvases);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["a0", "a1", "b0"]);
		assert.deepStrictEqual(canvases[1]!.getBoundingClientRect(), { x: 0, y: 2, width: 6, height: 2 });

		for (const canvas of canvases) canvas.measurements = 0;
		view.scrollTop = 3;
		assert.deepStrictEqual(render(), ["b1", "c0", "c1"]);
		assert.strictEqual(measurements(canvases), 0);
		assert.deepStrictEqual(canvases[1]!.getBoundingClientRect(), { x: 0, y: -1, width: 6, height: 2 });
		assert.deepStrictEqual(canvases[2]!.getBoundingClientRect(), { x: 0, y: 1, width: 6, height: 2 });
	});

	it("keeps a scroll view's scrollTop within content that shrinks under it", () => {
		const { document, render } = createDocument(6, 3);
		const tail = new TextCanvas("c0", "c1", "c2", "c3");
		const view = scrollView(new TextCanvas("a0", "a1"), tail);
		document.root.append(view);
		view.scrollTop = 3;
		assert.deepStrictEqual(render(), ["c1", "c2", "c3"]);

		tail.setLines("c0");
		assert.deepStrictEqual(render(), ["a0", "a1", "c0"]);
		assert.strictEqual(view.scrollTop, 0);
	});

	it("measures a box again after a change deep inside it", () => {
		const { document, render } = createDocument(12, 4);
		const deep = new TextCanvas("deep");
		const sized = column(column(deep));
		const row = new Box();
		row.style.flexDirection = "row";
		row.style.alignItems = "start";
		row.append(sized);
		document.root.append(row);
		render();
		assert.deepStrictEqual(sized.getBoundingClientRect(), { x: 0, y: 0, width: 4, height: 1 });

		deep.setLines("deep", "and deeper");
		assert.deepStrictEqual(render(), ["deep", "and deeper", "", ""]);
		assert.deepStrictEqual(sized.getBoundingClientRect(), { x: 0, y: 0, width: 10, height: 2 });
	});

	it("measures a box again after a canvas that never reports changes grows in a branch the box has no room to show", () => {
		const { document, render } = createDocument(4, 6);
		const live = new LiveCanvas("ab");
		const squeezed = column(column(live));
		squeezed.style.paddingLeft = 4;
		document.root.append(squeezed, new TextCanvas("next"));
		assert.deepStrictEqual(render(), ["", "", "next", "", "", ""]);

		live.lines = ["abcd"];
		assert.deepStrictEqual(render(), ["", "", "", "", "next", ""]);
	});

	it("sizes a row again after a canvas that never reports changes widens in a box with no room for it", () => {
		const { document, render } = createDocument(3, 1);
		document.root.style.flexDirection = "row";
		const live = new LiveCanvas("a");
		const squeezed = column(live);
		squeezed.style.paddingLeft = 2;
		document.root.append(squeezed, new TextCanvas("s"));
		assert.deepStrictEqual(render(), ["  s"]);

		live.lines = ["aaaa"];
		assert.deepStrictEqual(render(), ["  a"]);
	});

	it("measures a canvas that never reports changes again when the hidden box around it shows", () => {
		const { document, render } = createDocument(4, 6);
		const live = new LiveCanvas("ab");
		const squeezed = column(live);
		squeezed.style.paddingLeft = 4;
		const folded = column(squeezed);
		document.root.append(folded, new TextCanvas("next"));
		assert.deepStrictEqual(render(), ["", "", "next", "", "", ""]);
		folded.hidden = true;
		assert.deepStrictEqual(render(), ["next", "", "", "", "", ""]);

		live.lines = ["abcd"];
		folded.hidden = false;
		assert.deepStrictEqual(render(), ["", "", "", "", "next", ""]);
	});

	it("measures a canvas that never reports changes again when a WidthSwitch shows it as the switch is laid out", () => {
		const { document, render } = createDocument(10, 3);
		const live = new LiveCanvas("wide 1");
		const sized = column(new WidthSwitch([[live, 8], [new TextCanvas("narrow"), 0]]));
		document.root.append(sized, new TextCanvas("next"));
		assert.deepStrictEqual(render(), ["wide 1", "next", ""]);
		sized.style.width = 7;
		assert.deepStrictEqual(render(), ["narrow", "next", ""]);

		live.lines = ["wide A", "wide B"];
		sized.style.width = 10;
		assert.deepStrictEqual(render(), ["wide A", "wide B", "next"]);
	});

	it("measures the width of a WidthSwitch by the choice it makes at that width, whichever choice it showed last", () => {
		const { document, render } = createDocument(20, 1);
		const row = new Box();
		row.style.flexDirection = "row";
		row.append(new WidthSwitch([[new TextCanvas("123456789"), 9], [new TextCanvas("123"), 0]]), new TextCanvas("x"));
		document.root.append(row);
		assert.deepStrictEqual(render(), ["123456789x"]);
		row.style.width = 8;
		assert.deepStrictEqual(render(), ["123x"]);
		row.style.width = 20;
		assert.deepStrictEqual(render(), ["123456789x"]);
	});

	it("measures a canvas that never reports changes again when a WidthSwitch measured its width", () => {
		const { document, render } = createDocument(20, 1);
		const live = new LiveCanvas("123");
		const row = new Box();
		row.style.flexDirection = "row";
		row.append(new WidthSwitch([[live, 0]]), new TextCanvas("x"));
		document.root.append(row);
		assert.deepStrictEqual(render(), ["123x"]);
		live.lines = ["12"];
		assert.deepStrictEqual(render(), ["12x"]);
	});

	it("moves what follows a canvas that never reports changes after it grows scrolled out of view", () => {
		const { document, render } = createDocument(6, 2);
		const live = new LiveCanvas("a0");
		const view = scrollView(live, new TextCanvas("b0", "b1", "b2"));
		document.root.append(view);
		view.scrollTop = 2;
		assert.deepStrictEqual(render(), ["b1", "b2"]);

		live.lines = ["a0", "a1", "a2"];
		assert.deepStrictEqual(render(), ["a2", "b0"]);
	});

	it("paints the rows a long column shows after it is scrolled to the middle", () => {
		const { document, render } = createDocument(80, 50);
		const canvases = Array.from(
			{ length: 2500 },
			(_, index) => new TextCanvas(`item ${index}`, `body ${index}`, `tail ${index}`),
		);
		const view = scrollView(column(...canvases));
		document.root.append(view);
		render();

		for (const canvas of canvases) canvas.paints = 0;
		view.scrollTop = 3600;
		const rows = render();
		assert.deepStrictEqual(rows.slice(0, 4), ["item 1200", "body 1200", "tail 1200", "item 1201"]);
		assert.strictEqual(rows.length, 50);
		assert.deepStrictEqual(rows.at(-1), "body 1216");
		assert.deepStrictEqual(canvases[1200]!.getBoundingClientRect(), { x: 0, y: 0, width: 80, height: 3 });
		assert.deepStrictEqual(
			canvases.flatMap((canvas, index) => (canvas.paints > 0 ? [index] : [])),
			Array.from({ length: 17 }, (_, index) => 1200 + index),
			"paints the children that show, and no others",
		);
	});

	it("lays out and paints random trees through random changes exactly as a layout from scratch does", () => {
		const random = createRandom(0x7b2);
		for (let tree = 0; tree < 300; tree++) {
			let columns = random.int(1, 40);
			const rows = random.int(1, 20);
			const root = randomTree(random, 0);
			root.style.flexGrow = 1;
			const { document, render } = createDocument(columns, rows);
			document.root.append(root);
			for (let frame = 0; frame < 12; frame++) {
				if (frame > 0) mutate(random, root);
				if (frame > 0 && random.chance(0.3)) columns = Math.max(1, columns + random.int(-3, 3));
				const label = `tree ${tree} frame ${frame} at ${columns}x${rows}`;
				const incremental = render(columns);
				const fresh = createDocument(columns, rows);
				const copy = copyOf(root);
				fresh.document.root.append(copy);
				assert.deepStrictEqual(incremental, fresh.render(), label);
				assert.deepStrictEqual(rectsOf(root), rectsOf(copy), label);
				assert.deepStrictEqual(scrollsOf(root), scrollsOf(copy), label);
			}
		}
	});

	it("lays out on the next frame what a frame that threw partway left out", () => {
		for (const step of ["measure", "layout"] as const) {
			const { document, render } = createDocument(8, 4);
			const failing = new FailingCanvas("middle");
			failing.failingStep = step;
			document.root.append(column(new TextCanvas("first"), failing, new TextCanvas("last")));
			assert.throws(render, { message: `${step} failed` });
			failing.failingStep = undefined;
			assert.deepStrictEqual(render(), ["first", "middle", "last", ""], step);
		}
	});

	it("reports an empty rect for an element that is not laid out in a document", () => {
		const { document, render } = createDocument(8, 4);
		const canvas = new TextCanvas("text");
		const view = scrollView(canvas);
		const empty = { x: 0, y: 0, width: 0, height: 0 };
		assert.deepStrictEqual(canvas.getBoundingClientRect(), empty);

		document.root.style.paddingLeft = 2;
		document.root.style.paddingTop = 1;
		document.root.append(view);
		assert.deepStrictEqual(canvas.getBoundingClientRect(), empty);

		render();
		assert.deepStrictEqual(canvas.getBoundingClientRect(), { x: 2, y: 1, width: 6, height: 1 });

		canvas.hidden = true;
		render();
		assert.deepStrictEqual(canvas.getBoundingClientRect(), empty);

		canvas.hidden = false;
		render();
		view.remove();
		assert.deepStrictEqual(canvas.getBoundingClientRect(), empty);
	});
});
