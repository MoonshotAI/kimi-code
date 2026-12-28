import assert from "node:assert";
import { describe, it } from "node:test";
import { Box as LegacyBox } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import type { StackEntry, StackEntryOptions } from "../src/components/stack.ts";
import { VStack } from "../src/components/v-stack.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import {
	Box,
	CellCanvas,
	type Element,
	EMPTY_RECT,
	layoutSymbol,
	type PaintContext,
	type Rect,
	ScrollView,
} from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { type LayoutBox, renderLayoutFrame } from "../src/layout.ts";
import { type Component, CURSOR_MARKER } from "../src/tui.ts";
import {
	graphemesOf,
	graphemeWidth,
	normalizeTerminalOutput,
	sliceByColumn,
	stripTerminalSequences,
	visibleWidth,
} from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

class ComponentCanvas extends CellCanvas {
	private readonly component: Component;

	constructor(component: Component) {
		super();
		this.component = component;
	}

	protected measureWidth(width: number): number {
		return this.component.render(width).reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
	}

	protected measureHeight(width: number): number {
		return this.component.render(width).length;
	}

	protected paint(context: PaintContext): void {
		const lines = this.component.render(context.width);
		const cursorLine = lines.findIndex((line) => line.includes(CURSOR_MARKER));
		const offset =
			lines.length > context.height && context.height > 0 && cursorLine >= context.height
				? cursorLine - context.height + 1
				: 0;
		const { visible } = context;
		for (let y = visible.y; y < visible.y + visible.height; y++) {
			const source = lines[offset + y];
			if (source === undefined) continue;
			const line = parseAnsiLine(source);
			context.writeLine(line, 0, y);
			if (line.cursorColumn !== null) context.setHardwareCursor(line.cursorColumn, y);
		}
	}
}

class LeafComponent implements Component {
	private readonly lines: readonly string[];
	private readonly wraps: boolean;

	constructor(lines: readonly string[], wraps: boolean) {
		this.lines = lines;
		this.wraps = wraps;
	}

	render(width: number): readonly string[] {
		return this.wraps ? this.lines.flatMap((line) => wrapGraphemes(line, width)) : this.lines;
	}

	invalidate(): void {}
}

function wrapGraphemes(text: string, width: number): string[] {
	const lines: string[] = [];
	let line = "";
	let lineWidth = 0;
	for (const grapheme of graphemesOf(text)) {
		const cells = graphemeWidth(grapheme);
		if (lineWidth > 0 && lineWidth + cells > width) {
			lines.push(line);
			line = "";
			lineWidth = 0;
		}
		line += grapheme;
		lineWidth += cells;
	}
	if (lineWidth > 0) lines.push(line);
	return lines;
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
type Parent = "root" | "vstack" | "hstack" | "box" | "scroll";

interface Pair {
	readonly component: Component;
	readonly element: Element;
}

const WORDS = ["a", "bc", "def", "ghij", " ", "中", "文字", "漢字かな", "カナ", "x y", "12345"];
const STYLES = ["\x1b[31m", "\x1b[1m", "\x1b[44m", "\x1b[38;5;208m"];
const MAX_DEPTH = 4;

class TreeBuilder {
	readonly pairs = new Map<Component, Element>();
	readonly scrolls: { component: LegacyScrollView; element: ScrollView; scrollTop: number }[] = [];
	private readonly random: Random;
	private readonly columns: number;

	constructor(random: Random, columns: number) {
		this.random = random;
		this.columns = columns;
	}

	node(depth: number, parent: Parent, inScroll: boolean): Pair {
		const kinds = ["leaf", "leaf", "vstack", "vstack", "hstack", "box", "scroll"] as const;
		let kind = depth >= MAX_DEPTH ? "leaf" : this.random.pick(kinds);
		if (kind === "hstack" && (parent === "box" || parent === "scroll")) kind = "vstack";
		const pair =
			kind === "vstack" || kind === "hstack"
				? this.stack(kind, depth, inScroll)
				: kind === "box"
					? this.box(depth, inScroll)
					: kind === "scroll"
						? this.scroll(depth)
						: this.leaf();
		this.pairs.set(pair.component, pair.element);
		return pair;
	}

	private stack(kind: "vstack" | "hstack", depth: number, inScroll: boolean): Pair {
		const row = kind === "hstack";
		const gap = this.random.int(0, 2);
		const align = this.random.pick(["stretch", "start", "center", "end"] as const);
		const element = new Box();
		element.style.flexDirection = row ? "row" : "column";
		element.style.gap = gap;
		if (row) element.style.alignItems = align;
		const entries: StackEntry[] = [];
		for (let index = this.random.int(0, 4); index > 0; index--) {
			const child = this.node(depth + 1, kind, inScroll);
			const options = this.entryOptions(row, child.element instanceof CellCanvas);
			const visible = !this.random.chance(0.15);
			entries.push({ component: child.component, ...options, visible: () => visible });
			const style = child.element.style;
			if (options.basis !== undefined) style.flexBasis = options.basis;
			if (options.grow !== undefined) style.flexGrow = options.grow;
			if (options.shrink !== undefined) style.flexShrink = options.shrink;
			if (options.minSize !== undefined) style[row ? "minWidth" : "minHeight"] = options.minSize;
			if (options.maxSize !== undefined) style[row ? "maxWidth" : "maxHeight"] = options.maxSize;
			child.element.hidden = !visible;
			element.append(child.element);
		}
		const component = row ? new HStack(entries, { gap, align }) : new VStack(entries, { gap });
		return { component, element };
	}

	private entryOptions(row: boolean, leaf: boolean): StackEntryOptions {
		const { random } = this;
		const options: StackEntryOptions = {};
		if (row && !leaf) options.basis = random.int(0, this.columns + 2);
		else if (random.chance(0.6)) options.basis = random.chance(0.5) ? "auto" : random.int(0, 6);
		if (random.chance(0.5)) options.grow = random.int(0, 2);
		if (row) {
			if (random.chance(0.5)) options.shrink = random.int(1, 2);
			if (random.chance(0.3)) options.minSize = 0;
		} else {
			if (random.chance(0.5)) options.shrink = random.int(0, 2);
			if (random.chance(0.4)) options.minSize = random.int(0, 3);
		}
		if (random.chance(0.3)) options.maxSize = random.int(0, row ? this.columns : 8);
		return options;
	}

	private box(depth: number, inScroll: boolean): Pair {
		const { random } = this;
		const children: Pair[] = [];
		for (let index = random.int(0, 3); index > 0; index--) children.push(this.node(depth + 1, "box", inScroll));
		const padding = {
			top: random.int(0, 2),
			right: random.int(0, 2),
			bottom: inScroll && children.length > 1 ? 0 : random.int(0, 2),
			left: random.int(0, 2),
		};
		const component = new LegacyBox({ padding });
		const element = new Box();
		element.style.paddingTop = padding.top;
		element.style.paddingRight = padding.right;
		element.style.paddingBottom = padding.bottom;
		element.style.paddingLeft = padding.left;
		for (const child of children) {
			component.addChild(child.component);
			child.element.style.flexGrow = children.length === 1 ? 1 : 0;
			child.element.style.flexShrink = children.length === 1 ? 1 : 0;
			element.append(child.element);
		}
		return { component, element };
	}

	private scroll(depth: number): Pair {
		const content = this.node(depth + 1, "scroll", true);
		const component = new LegacyScrollView(content.component);
		const element = new ScrollView();
		withoutScrollbars(element);
		element.append(content.element);
		this.scrolls.push({ component, element, scrollTop: this.random.int(0, 12) });
		return { component, element };
	}

	private leaf(): Pair {
		const { random } = this;
		const wraps = random.chance(0.3);
		const lines: string[] = [];
		for (let index = random.int(0, 5); index > 0; index--) lines.push(this.text(wraps ? 60 : 45));
		const markerLine = random.int(0, lines.length * 3);
		if (!wraps && markerLine < lines.length) lines[markerLine] = this.withCursorMarker(lines[markerLine]!);
		if (!wraps && random.chance(0.4)) {
			const styled = random.int(0, lines.length);
			if (styled < lines.length) lines[styled] = `${random.pick(STYLES)}${lines[styled]}\x1b[0m`;
		}
		const component = new LeafComponent(lines, wraps);
		return { component, element: new ComponentCanvas(component) };
	}

	private text(maxWidth: number): string {
		let text = "";
		const width = this.random.int(0, maxWidth);
		while (visibleWidth(text) < width) text += this.random.pick(WORDS);
		return text;
	}

	private withCursorMarker(line: string): string {
		const graphemes = [...graphemesOf(line)];
		let count = this.random.int(0, graphemes.length);
		while (count > 0 && visibleWidth(graphemes.slice(0, count).join("")) >= this.columns) count--;
		return graphemes.slice(0, count).join("") + CURSOR_MARKER + graphemes.slice(count).join("");
	}
}

function shownText(line: string, columns: number): string {
	let shown = normalizeTerminalOutput(line.replaceAll(CURSOR_MARKER, ""));
	if (visibleWidth(shown) > columns) shown = sliceByColumn(shown, 0, columns, true);
	const text = stripTerminalSequences(shown);
	return text + " ".repeat(columns - visibleWidth(text));
}

function legacyCursor(lines: readonly string[]): { row: number; col: number } | null {
	for (let row = lines.length - 1; row >= 0; row--) {
		const index = lines[row]!.indexOf(CURSOR_MARKER);
		if (index !== -1) return { row, col: visibleWidth(lines[row]!.slice(0, index)) };
	}
	return null;
}

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const render = () => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		const cursor = paintDocument(document, buffer);
		return { rows: Array.from({ length: rows }, (_, y) => buffer.rowText(y)), cursor };
	};
	return { document, render };
}

function compareRandomTree(random: Random, label: string): void {
	const columns = random.int(1, 40);
	const rows = random.int(1, 16);
	const builder = new TreeBuilder(random, columns);
	const tree = builder.node(0, "root", false);

	renderLayoutFrame(tree.component, columns, rows, () => {});
	for (const scroll of builder.scrolls) {
		scroll.component.scrollTo(scroll.scrollTop);
		scroll.element.scrollTop = scroll.scrollTop;
	}
	const frame = renderLayoutFrame(tree.component, columns, rows, () => {});

	const { document, render } = createDocument(columns, rows);
	tree.element.style.flexGrow = 1;
	document.root.append(tree.element);
	const painted = render();

	const compare = (box: LayoutBox): void => {
		const element = builder.pairs.get(box.component)!;
		const where = `${label} ${columns}x${rows}, ${box.component.constructor.name}`;
		assert.deepStrictEqual(element.getBoundingClientRect(), box.rect, `rect of ${where}`);
		for (const child of box.children) compare(child);
	};
	compare(frame.root);
	assert.deepStrictEqual(
		painted.rows,
		frame.lines.map((line) => shownText(line, columns)),
		`${label} ${columns}x${rows}: screen`,
	);
	assert.deepStrictEqual(painted.cursor, legacyCursor(frame.lines), `${label}: hardware cursor`);
}

function lines(...content: string[]): ComponentCanvas {
	return new ComponentCanvas(new LeafComponent(content, false));
}

class ReservingScrollView extends ScrollView {
	readonly layouts: [contentHeight: number, viewportHeight: number][] = [];

	protected override contentWidth(width: number): number {
		return width - 1;
	}

	protected override afterLayout(contentHeight: number, viewportHeight: number): void {
		this.layouts.push([contentHeight, viewportHeight]);
		this.scrollTop = contentHeight - viewportHeight;
	}
}

class UnclippedCanvas extends CellCanvas {
	readonly painted: { width: number; height: number; visible: Rect }[] = [];
	private readonly lines: readonly string[];
	private readonly cursors: readonly [x: number, y: number][];

	constructor(lines: readonly string[], cursors: readonly [x: number, y: number][]) {
		super();
		this.lines = lines;
		this.cursors = cursors;
	}

	protected measureWidth(): number {
		return 0;
	}

	protected measureHeight(): number {
		return this.lines.length;
	}

	protected paint(context: PaintContext): void {
		this.painted.push({ width: context.width, height: context.height, visible: context.visible });
		this.lines.forEach((line, y) => context.writeLine(parseAnsiLine(line), -1, y));
		for (const [x, y] of this.cursors) context.setHardwareCursor(x, y);
	}
}

describe("TuiDocument layout", () => {
	it("lays out and paints random old container trees exactly as the old layout does", () => {
		const random = createRandom(0x7b1);
		for (let tree = 0; tree < 500; tree++) compareRandomTree(random, `tree ${tree}`);
	});

	it("keeps scrollTop within the content after layout and moves the content with it", () => {
		const { document, render } = createDocument(4, 3);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1 });
		withoutScrollbars(view);
		const content = lines("l0", "l1", "l2", "l3", "l4");
		view.append(content);
		document.root.append(view);

		view.scrollTop = 10;
		assert.deepStrictEqual(render().rows, ["l2  ", "l3  ", "l4  "]);
		assert.strictEqual(view.scrollTop, 2);
		assert.deepStrictEqual(content.getBoundingClientRect(), { x: 0, y: -2, width: 4, height: 5 });

		view.scrollTop = -3;
		assert.deepStrictEqual(render().rows, ["l0  ", "l1  ", "l2  "]);
		assert.strictEqual(view.scrollTop, 0);
	});

	it("lays out scroll content at the hook's width and moves it to the scrollTop the layout hook leaves", () => {
		const { document, render } = createDocument(5, 3);
		const view = new ReservingScrollView();
		view.style.flexGrow = 1;
		const content = new ComponentCanvas(new LeafComponent(["abcdefghijklmnopqrst"], true));
		view.append(content);
		document.root.append(view);

		const { rows } = render();
		assert.deepStrictEqual(view.layouts, [[5, 3]]);
		assert.deepStrictEqual(content.getBoundingClientRect(), { x: 0, y: -2, width: 4, height: 5 });
		assert.deepStrictEqual(rows, ["ijkl ", "mnop ", "qrst "]);
	});

	it("does not lay out a scroll view that gets no columns", () => {
		const { document, render } = createDocument(4, 2);
		document.root.style.flexDirection = "row";
		const filler = lines("full");
		filler.style.flexShrink = 0;
		const view = new ReservingScrollView();
		view.style.flexBasis = 0;
		view.append(lines("never"));
		document.root.append(filler, view);

		assert.deepStrictEqual(render().rows, ["full", "    "]);
		assert.deepStrictEqual(view.layouts, []);
		assert.deepStrictEqual(view.getBoundingClientRect(), { x: 4, y: 0, width: 0, height: 2 });
	});

	it("writes no cell and puts no cursor outside the visible part of a canvas", () => {
		const { document, render } = createDocument(8, 5);
		Object.assign(document.root.style, { paddingTop: 1, paddingRight: 2, paddingBottom: 1, paddingLeft: 2 });
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1 });
		withoutScrollbars(view);
		const canvas = new UnclippedCanvas(
			["0aaaaaaa", "1bbbbbbb", "2ccccccc", "3ddddddd", "4eeeeeee", "5fffffff"],
			[
				[2, 4],
				[0, 3],
				[1, 4],
				[3, 4],
				[0, 5],
				[4, 4],
				[0, 1],
			],
		);
		view.append(canvas);
		document.root.append(view);
		view.scrollTop = 2;

		const { rows, cursor } = render();
		assert.deepStrictEqual(rows, ["        ", "  cccc  ", "  dddd  ", "  eeee  ", "        "]);
		assert.deepStrictEqual(canvas.painted, [{ width: 4, height: 6, visible: { x: 0, y: 2, width: 4, height: 3 } }]);
		assert.deepStrictEqual(cursor, { row: 3, col: 3 });
	});

	it("paints nothing while an element is hidden, including the root", () => {
		const { document, render } = createDocument(3, 2);
		const shown = lines("ab");
		const gone = lines("cd");
		gone.hidden = true;
		document.root.append(shown, gone);
		assert.deepStrictEqual(render().rows, ["ab ", "   "]);
		assert.deepStrictEqual(gone[layoutSymbol].rect, EMPTY_RECT);

		document.root.hidden = true;
		const painted = render();
		assert.deepStrictEqual(painted.rows, ["   ", "   "]);
		assert.strictEqual(painted.cursor, null);
		assert.deepStrictEqual(shown[layoutSymbol].rect, EMPTY_RECT);
	});

	it("sizes boxes with auto basis in a row from their children", () => {
		const { document } = createDocument(20, 2);
		document.root.style.flexDirection = "row";
		document.root.style.gap = 1;
		const column = new Box();
		column.style.paddingLeft = 1;
		column.style.paddingRight = 1;
		column.append(lines("abc"), lines("abcde"));
		const row = new Box();
		row.style.flexDirection = "row";
		row.style.gap = 2;
		row.append(lines("ab"), lines("abcd"));
		const leaf = lines("abc");
		document.root.append(column, row, leaf);

		layoutDocument(document, 20, 2);
		assert.deepStrictEqual(
			[column, row, leaf].map((element) => element.getBoundingClientRect()),
			[
				{ x: 0, y: 0, width: 7, height: 2 },
				{ x: 8, y: 0, width: 8, height: 2 },
				{ x: 17, y: 0, width: 3, height: 2 },
			],
		);
	});
});

describe("reading where elements are", () => {
	function page(columns = 10, rows = 6) {
		let requests = 0;
		const document = new TuiDocument({ requestRender: () => void requests++ });
		return { document, layOut: () => layoutDocument(document, columns, rows), requests: () => requests };
	}

	function sized(height: number): Box {
		const box = new Box();
		box.style.height = height;
		return box;
	}

	it("lays a document that changed out again, in the size it had last", () => {
		const { document, layOut } = page();
		const first = sized(1);
		const second = sized(1);
		document.root.append(first, second);
		assert.deepStrictEqual(second.getBoundingClientRect(), { x: 0, y: 0, width: 0, height: 0 });
		layOut();
		assert.deepStrictEqual(second.getBoundingClientRect(), { x: 0, y: 1, width: 10, height: 1 });

		first.style.height = 3;
		assert.strictEqual(second.getBoundingClientRect().y, 3);
		first.hidden = true;
		assert.strictEqual(second.getClientRects()[0]!.y, 0);
		assert.deepStrictEqual(first.getClientRects(), []);
		const third = sized(2);
		second.before(third);
		assert.strictEqual(second.getBoundingClientRect().y, 2);
		third.remove();
		assert.strictEqual(second.getBoundingClientRect().y, 0);
		assert.deepStrictEqual(third.getBoundingClientRect(), { x: 0, y: 0, width: 0, height: 0 });
	});

	it("does so for each size and scroll position of a ScrollView", () => {
		const read = {
			clientWidth: 9,
			clientHeight: 2,
			scrollWidth: 9,
			scrollHeight: 5,
			scrollTop: 3,
			scrollLeft: 0,
		} as const;
		for (const [name, expected] of Object.entries(read)) {
			const { document, layOut } = page();
			const view = new ScrollView();
			view.style.height = 4;
			view.append(sized(1));
			document.root.append(view);
			layOut();
			view.style.height = 2;
			view.append(sized(4));
			view.scrollTop = 99;
			view.scrollLeft = 99;
			assert.strictEqual(view[name as keyof typeof read], expected, name);
		}
	});

	it("reads what the last layout left when nothing changed since", () => {
		const { document, layOut } = page();
		let layouts = 0;
		class Counting extends CellCanvas {
			protected measureWidth(): number {
				return 1;
			}
			protected measureHeight(): number {
				return 1;
			}
			protected override beforeLayout(): void {
				layouts++;
			}
			protected paint(): void {}
		}
		const canvas = new Counting();
		const box = sized(1);
		document.root.append(canvas, box);
		layOut();
		layouts = 0;
		box.getBoundingClientRect();
		box.getClientRects();
		assert.strictEqual(layouts, 0);
	});

	it("does not start a layout from what runs during one", () => {
		const { document, layOut } = page();
		const seen: number[] = [];
		const box = sized(1);
		class Reading extends CellCanvas {
			protected measureWidth(): number {
				return 1;
			}
			protected measureHeight(): number {
				seen.push(box.getBoundingClientRect().height);
				return 1;
			}
			protected paint(): void {}
		}
		document.root.append(box, new Reading());
		layOut();
		box.style.height = 2;
		assert.strictEqual(box.getBoundingClientRect().height, 2);
		assert.ok(seen.length > 0);
	});
});
