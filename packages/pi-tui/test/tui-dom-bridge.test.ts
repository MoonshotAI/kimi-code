import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { Box } from "../src/components/box.ts";
import { HStack } from "../src/components/h-stack.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import type { StackEntry, StackEntryOptions } from "../src/components/stack.ts";
import { VStack } from "../src/components/v-stack.ts";
import { DOM_ELEMENT } from "../src/dom/ansi-component-element.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { TuiDocument } from "../src/dom/document.ts";
import { CellCanvas, type Element, Box as ElementBox, type PaintContext } from "../src/dom/element.ts";
import { LegacyComponentBridge } from "../src/dom/legacy-bridge.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input } from "../src/dom/text-control.ts";
import {
	type LayoutBox,
	type LayoutFrame,
	type LayoutRenderCache,
	paintBox,
	renderLayoutFrame,
} from "../src/layout.ts";
import { getLayoutNode } from "../src/layout-node.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import {
	type Component,
	CURSOR_MARKER,
	renderFakeCursor,
	type TuiBase,
	type ViewportTUI,
} from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { graphemesOf, visibleWidth } from "../src/utils.ts";
import { RecordingTerminal, TestTui } from "./test-tui.ts";
import type { VirtualTerminalCell } from "./virtual-terminal.ts";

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

const WORDS = ["a", "bc", "def", "ghij", " ", "中", "文字", "漢字かな", "カナ", "x\ty", "12345", "🙂", "é"];
const STYLES = ["\x1b[31m", "\x1b[1m", "\x1b[44m", "\x1b[38;5;208m", "\x1b[38;2;10;200;30m", "\x1b[4;3m"];
const OSC133 = "\x1b]133;A\x07";
const MAX_DEPTH = 4;

class TextLeaf implements Component {
	readonly renders: number[] = [];
	readonly wraps: boolean;
	private lines: readonly string[];
	private readonly decorate: (line: string) => string;

	constructor(lines: readonly string[], wraps: boolean, decorate: (line: string) => string) {
		this.lines = lines;
		this.wraps = wraps;
		this.decorate = decorate;
	}

	setLines(lines: readonly string[]): void {
		this.lines = lines;
	}

	render(width: number): readonly string[] {
		this.renders.push(width);
		if (!this.wraps) return this.lines;
		return this.lines.flatMap((line) => wrapGraphemes(line, width)).map((line) => this.decorate(line));
	}

	invalidate(): void {}
}

function wrapGraphemes(text: string, width: number): string[] {
	const lines: string[] = [];
	let line = "";
	let lineWidth = 0;
	for (const grapheme of graphemesOf(text)) {
		const cells = visibleWidth(grapheme);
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

interface Tree {
	readonly root: Component;
	readonly leaves: TextLeaf[];
	readonly scrolls: ScrollView[];
	readonly boxes: Box[];
}

class TreeBuilder {
	readonly leaves: TextLeaf[] = [];
	readonly scrolls: ScrollView[] = [];
	readonly boxes: Box[] = [];
	private readonly random: Random;
	private readonly columns: number;

	constructor(random: Random, columns: number) {
		this.random = random;
		this.columns = columns;
	}

	node(depth: number): Component {
		const kinds = ["leaf", "leaf", "vstack", "vstack", "hstack", "box", "box", "scroll"] as const;
		const kind = depth >= MAX_DEPTH ? "leaf" : this.random.pick(kinds);
		switch (kind) {
			case "vstack":
			case "hstack":
				return this.stack(kind, depth);
			case "box":
				return this.box(depth);
			case "scroll":
				return this.scroll(depth);
			case "leaf":
				return this.leaf();
		}
	}

	private stack(kind: "vstack" | "hstack", depth: number): Component {
		const row = kind === "hstack";
		const gap = this.random.int(0, 2);
		const align = this.random.pick(["stretch", "start", "center", "end"] as const);
		const entries: StackEntry[] = [];
		for (let index = this.random.int(0, 4); index > 0; index--) {
			const component = this.node(depth + 1);
			const visible = !this.random.chance(0.15);
			entries.push({ component, ...this.entryOptions(row), visible: () => visible });
		}
		return row ? new HStack(entries, { gap, align }) : new VStack(entries, { gap });
	}

	private entryOptions(row: boolean): StackEntryOptions {
		const { random } = this;
		const options: StackEntryOptions = {};
		if (random.chance(0.6)) options.basis = random.chance(0.5) ? "auto" : random.int(0, row ? this.columns : 6);
		if (random.chance(0.5)) options.grow = random.int(0, 2);
		if (random.chance(0.5)) options.shrink = random.int(0, 2);
		if (random.chance(0.4)) options.minSize = random.int(0, 3);
		if (random.chance(0.3)) options.maxSize = random.int(0, row ? this.columns : 8);
		return options;
	}

	private box(depth: number): Component {
		const { random } = this;
		const border = random.chance(0.5)
			? random.chance(0.7)
			: { top: random.chance(0.5), right: random.chance(0.5), bottom: random.chance(0.5), left: random.chance(0.5) };
		const box = new Box({
			border,
			...(random.chance(0.4) ? { borderStyle: random.pick(["single", "rounded"] as const) } : {}),
			...(random.chance(0.4) ? { title: random.pick(["t", "title", "長いタイトル"]) } : {}),
			...(random.chance(0.6) ? { borderColor: (text: string) => `\x1b[36m${text}\x1b[39m` } : {}),
			padding: { top: random.int(0, 2), right: random.int(0, 2), bottom: random.int(0, 2), left: random.int(0, 2) },
		});
		for (let index = random.int(0, 3); index > 0; index--) box.addChild(this.node(depth + 1));
		this.boxes.push(box);
		return box;
	}

	private scroll(depth: number): Component {
		const { random } = this;
		const view = new ScrollView(this.node(depth + 1), {
			scrollbar: random.pick(["hidden", "auto", "always"] as const),
			follow: random.chance(0.5) ? "end" : "none",
			primary: random.chance(0.3),
			overscroll: random.chance(0.5) ? "chain" : "contain",
		});
		if (random.chance(0.5)) view.setScrollbarActive(true);
		this.scrolls.push(view);
		return view;
	}

	private leaf(): Component {
		const { random } = this;
		const wraps = random.chance(0.3);
		const decorate = this.decoration();
		const texts: string[] = [];
		for (let index = random.int(0, 5); index > 0; index--) texts.push(this.text(wraps ? 60 : 45));
		const markerLine = random.int(0, texts.length * 3);
		if (!wraps && markerLine < texts.length) texts[markerLine] = this.withCursorMarker(texts[markerLine]!);
		const leaf = new TextLeaf(wraps ? texts : texts.map((text) => decorate(text)), wraps, decorate);
		this.leaves.push(leaf);
		return leaf;
	}

	private decoration(): (line: string) => string {
		const { random } = this;
		const style = random.chance(0.3) ? random.pick(STYLES) : undefined;
		const link = random.chance(0.15) ? `\x1b]8;;https://example.com/${random.int(0, 9)}\x07` : undefined;
		const prompt = random.chance(0.1);
		const fakeCursor = random.chance(0.15);
		const focused = random.chance(0.5);
		return (text) => {
			let line = style === undefined ? text : `${style}${text}\x1b[0m`;
			if (link !== undefined) line = `${link}${line}\x1b]8;;\x07`;
			if (prompt) line = `${OSC133}${line}`;
			if (fakeCursor) line = `${line}${focused ? CURSOR_MARKER : ""}${renderFakeCursor("X")}`;
			return line;
		};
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

function buildTree(seed: number, columns: number): Tree {
	const random = createRandom(seed);
	const builder = new TreeBuilder(random, columns);
	const root = builder.node(0);
	return { root, leaves: builder.leaves, scrolls: builder.scrolls, boxes: builder.boxes };
}

type Host = TuiBase & ViewportTUI;

interface Run {
	readonly terminal: RecordingTerminal;
	readonly tui: Host;
	readonly tree: Tree;
}

function createRun(
	create: (terminal: RecordingTerminal) => Host,
	seed: number,
	columns: number,
	rows: number,
	narrowest: number,
): Run {
	const terminal = new RecordingTerminal(columns, rows, { matchVisibleWidth: true });
	const tui = create(terminal);
	const tree = buildTree(seed, narrowest);
	tui.start();
	return { terminal, tui, tree };
}

interface CursorOutput {
	readonly row: number | null;
	readonly col: number | null;
	readonly visible: boolean;
}

function cursorOutput(writes: readonly string[]): CursorOutput {
	for (let index = writes.length - 1; index >= 0; index--) {
		const match = /(?:\x1b\[(\d+);(\d+)H)?\x1b\[\?25([hl])\x1b\[\?2026l$/.exec(writes[index] ?? "");
		if (!match) continue;
		return {
			row: match[1] === undefined ? null : Number(match[1]),
			col: match[2] === undefined ? null : Number(match[2]),
			visible: match[3] === "h",
		};
	}
	return { row: null, col: null, visible: false };
}

function showsOnlyBackground(cell: VirtualTerminalCell): boolean {
	return cell.chars === " " && !cell.inverse && !cell.underline && !cell.strikethrough;
}

function cellsLookDifferent(a: VirtualTerminalCell, b: VirtualTerminalCell): boolean {
	if (
		a.chars !== b.chars ||
		a.width !== b.width ||
		a.bgMode !== b.bgMode ||
		a.bg !== b.bg ||
		a.inverse !== b.inverse ||
		a.underline !== b.underline ||
		a.strikethrough !== b.strikethrough
	) {
		return true;
	}
	if (showsOnlyBackground(a)) return false;
	return (
		a.fgMode !== b.fgMode ||
		a.fg !== b.fg ||
		a.bold !== b.bold ||
		a.dim !== b.dim ||
		a.italic !== b.italic ||
		a.blink !== b.blink ||
		a.invisible !== b.invisible
	);
}

type Cells = VirtualTerminalCell[][];

function cellsOf(terminal: RecordingTerminal): Cells {
	return Array.from({ length: terminal.rows }, (_, y) =>
		Array.from({ length: terminal.columns }, (_, x) => terminal.getCell(x, y)),
	);
}

function screenText(cells: Cells): string[] {
	return cells.map((row) => row.map((cell) => cell.chars).join("").trimEnd());
}

async function compare(alt: Run, dom: Run, where: string): Promise<void> {
	await alt.terminal.flush();
	await dom.terminal.flush();
	const expected = cellsOf(alt.terminal);
	const actual = cellsOf(dom.terminal);
	assert.deepStrictEqual(screenText(actual), screenText(expected), `${where}: screen text`);
	expected.forEach((cells, y) => {
		cells.forEach((cell, x) => {
			if (cellsLookDifferent(cell, actual[y]![x]!)) {
				assert.deepStrictEqual(actual[y]![x], cell, `${where}: cell ${x},${y}`);
			}
		});
	});
	const cursor = cursorOutput(alt.terminal.writes);
	assert.deepStrictEqual(cursorOutput(dom.terminal.writes), cursor, `${where}: cursor output`);
	if (cursor.row !== null) {
		assert.deepStrictEqual(dom.terminal.getCursorPosition(), alt.terminal.getCursorPosition(), `${where}: cursor`);
	}
}

async function compareTree(seed: number, tree: number): Promise<void> {
	const random = createRandom(seed);
	const columns = random.int(1, 40);
	const rows = random.int(1, 16);
	const nextColumns = random.int(1, 40);
	const nextRows = random.int(1, 16);
	const showHardwareCursor = random.chance(0.5);
	const create = (host: "alt" | "dom") => (terminal: RecordingTerminal): Host => {
		const tui: Host = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
		tui.setShowHardwareCursor(showHardwareCursor);
		return tui;
	};
	const narrowest = Math.min(columns, nextColumns);
	const alt = createRun(create("alt"), seed, columns, rows, narrowest);
	const dom = createRun(create("dom"), seed, columns, rows, narrowest);
	const label = `tree ${tree} (seed ${seed}) ${columns}x${rows}`;
	const runs = [alt, dom];

	const asLayoutRoot = random.chance(0.5);
	for (const run of runs) {
		if (asLayoutRoot) run.tui.setLayoutRoot(run.tree.root);
		else run.tui.addChild(run.tree.root);
		run.tui.renderNow();
	}
	await compare(alt, dom, `${label} first frame`);

	const changed = random.int(0, 3);
	const text = "changed".slice(0, narrowest);
	const style = random.pick(STYLES);
	const count = random.int(0, 4);
	for (const run of runs) {
		const leaf = run.tree.leaves[changed % Math.max(1, run.tree.leaves.length)];
		leaf?.setLines(Array.from({ length: count }, () => (leaf.wraps ? text : `${style}${text}\x1b[0m`)));
		run.tui.renderNow();
	}
	await compare(alt, dom, `${label} after a content change`);

	const scrolled = random.int(0, 3);
	const lines = random.int(-4, 8);
	for (const run of runs) {
		run.tree.scrolls[scrolled % Math.max(1, run.tree.scrolls.length)]?.scrollBy(lines);
		run.tui.renderNow();
	}
	await compare(alt, dom, `${label} after scrolling`);

	for (const run of runs) {
		run.terminal.resize(nextColumns, nextRows);
		run.tui.renderNow();
	}
	await compare(alt, dom, `${label} after a resize to ${nextColumns}x${nextRows}`);

	for (const run of runs) run.tui.stop();
}

function recordingLeaf(name: string, log: string[], lines: readonly string[]): Component {
	let content = lines;
	return {
		render: (width: number) => {
			log.push(`${name}@${width}`);
			return content;
		},
		invalidate: () => {},
		setLines: (next: readonly string[]) => {
			content = next;
		},
	} as Component & { setLines(lines: readonly string[]): void };
}

interface CountedRun {
	readonly terminal: RecordingTerminal;
	readonly tui: Host;
	readonly log: string[];
	readonly body: Component & { setLines(lines: readonly string[]): void };
	readonly transcript: ScrollView;
}

function createCountedRun(host: "alt" | "dom", columns: number, rows: number): CountedRun {
	const terminal = new RecordingTerminal(columns, rows, { matchVisibleWidth: true });
	const tui: Host = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
	const log: string[] = [];
	const body = recordingLeaf("body", log, ["b1", "b2", "b3", "b4", "b5", "b6"]) as CountedRun["body"];
	const transcript = new ScrollView(body, { follow: "end", primary: true, scrollbar: "always" });
	const header = recordingLeaf("header", log, ["head"]);
	const status = recordingLeaf("status", log, ["status"]);
	const footer = new Box({ border: true, padding: { left: 1 } });
	footer.addChild(recordingLeaf("footer", log, ["foot"]));
	const root = new VStack([
		{ component: header, basis: 1, shrink: 0 },
		{ component: transcript, basis: 0, grow: 1 },
		{ component: new HStack([{ component: status, basis: 4 }, footer]), basis: "auto" },
	]);
	tui.start();
	tui.setLayoutRoot(root);
	return { terminal, tui, log, body, transcript };
}


const STATIC_CASES: {
	readonly name: string;
	readonly columns: number;
	readonly rows: number;
	readonly build: () => Component;
	readonly screen: readonly string[];
}[] = [
	{
		name: "allocates vertical grow space deterministically",
		columns: 10,
		rows: 4,
		build: () =>
			new VStack([
				{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
				{ component: new Text("body", 0, 0), basis: 0, grow: 1 },
			]),
		screen: ["top", "body", "", ""],
	},
	{
		name: "shrinks entries to their minimum sizes",
		columns: 10,
		rows: 4,
		build: () =>
			new VStack([
				{ component: new Text("a1\na2\na3", 0, 0), shrink: 1, minSize: 1 },
				{ component: new Text("b1\nb2\nb3", 0, 0), shrink: 0 },
			]),
		screen: ["a1", "b1", "b2", "b3"],
	},
	{
		name: "includes nested minimum sizes in intrinsic stack measurement",
		columns: 10,
		rows: 9,
		build: () =>
			new VStack([
				{ component: new Text("body", 0, 0), basis: 0, grow: 1, minSize: 1 },
				{
					component: new VStack([
						new Text("top1\ntop2\ntop3", 0, 0),
						{ component: new Text("selector", 0, 0), minSize: 3 },
						new Text("below", 0, 0),
						{ component: new Text("footer", 0, 0), minSize: 1 },
					]),
					basis: "auto",
					minSize: 1,
				},
			]),
		screen: ["body", "top1", "top2", "top3", "selector", "", "", "below", "footer"],
	},
	{
		name: "omits gaps around invisible entries",
		columns: 10,
		rows: 3,
		build: () =>
			new VStack(
				[
					new Text("one", 0, 0),
					{ component: new Text("hidden", 0, 0), visible: () => false },
					new Text("two", 0, 0),
				],
				{ gap: 1 },
			),
		screen: ["one", "", "two"],
	},
	{
		name: "composes horizontal children at allocated widths",
		columns: 12,
		rows: 1,
		build: () =>
			new HStack([
				{ component: new Text("left", 0, 0), basis: 6, shrink: 0 },
				{ component: new Text("right", 0, 0), basis: 6, shrink: 0 },
			]),
		screen: ["left  right"],
	},
	{
		name: "does not paint zero-width horizontal children",
		columns: 5,
		rows: 1,
		build: () =>
			new HStack([
				{ component: new Text("hidden", 0, 0), basis: 0, shrink: 0 },
				{ component: new Text("shown", 0, 0), basis: 0, grow: 1 },
			]),
		screen: ["shown"],
	},
	{
		name: "paints only clipped rows from very large scroll content",
		columns: 10,
		rows: 3,
		build: () => {
			const lineCount = 1_000_000_000;
			const lines: string[] = [];
			lines.length = lineCount;
			lines[lineCount - 4] = "before";
			lines[lineCount - 3] = "visible 1";
			lines[lineCount - 2] = "visible 2";
			lines[lineCount - 1] = "visible 3";
			return new ScrollView({ render: () => lines, invalidate: () => {} }, { follow: "end" });
		},
		screen: ["visible 1", "visible 2", "visible 3"],
	},
	{
		name: "renders a full-height bordered Box even when empty",
		columns: 10,
		rows: 4,
		build: () => new Box({ border: true, borderStyle: "rounded", title: " Empty " }),
		screen: ["╭ Empty ─╮", "│        │", "│        │", "╰────────╯"],
	},
];

class TextCanvas extends CellCanvas {
	private readonly text: string;

	constructor(text: string) {
		super();
		this.text = text;
	}

	protected measureWidth(): number {
		return visibleWidth(this.text);
	}

	protected measureHeight(): number {
		return 1;
	}

	protected paint(context: PaintContext): void {
		context.writeLine(parseAnsiLine(this.text), 0, 0);
	}
}

class SplitRow extends HStack {
	setFirstBasis(basis: number): void {
		this.entries[0]!.basis = basis;
	}
}

class CappedColumn extends VStack {
	setFirstMaxSize(maxSize: number): void {
		this.entries[0]!.maxSize = maxSize;
	}
}

function fill(char: string): Component {
	return { render: (width) => [char.repeat(width)], invalidate: () => {} };
}

async function screensAt(
	build: (terminal: RecordingTerminal) => Component,
	sizes: readonly (readonly [number, number])[],
): Promise<Record<"alt" | "dom", string[][]>> {
	const screens: Record<"alt" | "dom", string[][]> = { alt: [], dom: [] };
	for (const host of ["alt", "dom"] as const) {
		const [columns, rows] = sizes[0]!;
		const terminal = new RecordingTerminal(columns, rows, { matchVisibleWidth: true });
		const tui: Host = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
		tui.setLayoutRoot(build(terminal));
		tui.start();
		for (const [index, [width, height]] of sizes.entries()) {
			if (index > 0) terminal.resize(width, height);
			await terminal.waitForRender();
			screens[host].push(terminal.getViewport().map((line) => line.trimEnd()));
		}
		tui.stop({ preserveScreen: true });
	}
	return screens;
}

describe("TuiDomScreen component bridge", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());


	for (const testCase of STATIC_CASES) {
		it(testCase.name, async () => {
			const tui = new TestTui(testCase.columns, testCase.rows);
			await tui.start();
			tui.host.setLayoutRoot(testCase.build());
			assert.deepStrictEqual(await tui.draw(), [...testCase.screen]);
			tui.stop({ preserveScreen: true });
		});
	}

	it("lays out a ScrollView inside a bordered Box with scrollbar inside the right border", async () => {
		const scrolled: number[] = [];
		const view = new ScrollView(new Text("l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8", 0, 0), {
			scrollbar: "always",
			onScroll: (top) => scrolled.push(top),
		});
		const box = new Box({ border: true, title: "─ Logs ", padding: { left: 1 } });
		box.addChild(view);
		const tui = new TestTui(12, 5);
		await tui.start();
		tui.host.setLayoutRoot(box);

		assert.deepStrictEqual(await tui.draw(), [
			"┌─ Logs ───┐",
			"│ l1      ┃│",
			"│ l2      ┃│",
			"│ l3      ││",
			"└──────────┘",
		]);
		assert.strictEqual(view.viewportHeight, 3);

		view.scrollToEnd();
		assert.deepStrictEqual(scrolled, [5]);
		assert.deepStrictEqual(await tui.draw(), [
			"┌─ Logs ───┐",
			"│ l6      ││",
			"│ l7      ┃│",
			"│ l8      ┃│",
			"└──────────┘",
		]);
		tui.stop();
	});

	it("draws a proportional scrollbar over the content background and expands the active thumb", async () => {
		const sourceLines = ["abcd界", "abcde2", "abcde3", "abcde4", "abcde5", "abcde6", "abcde7", "abcde8"];
		const content = new Text(sourceLines.join("\n"), 0, 0, (text) => `\x1b[42m${text}\x1b[49m`);
		const view = new ScrollView(content, {
			scrollbar: "auto",
			scrollbarTrackStyle: (text) => `\x1b[38;5;2m${text}\x1b[39m`,
			scrollbarThumbStyle: (text) => `\x1b[38;5;1m${text}\x1b[39m`,
		});
		const tui = new TestTui(6, 4);
		await tui.start();
		tui.host.setLayoutRoot(view);
		assert.deepStrictEqual(await tui.draw(), sourceLines.slice(0, 4));

		view.scrollBy(2);
		assert.deepStrictEqual(await tui.draw(), ["abcde│", "abcde┃", "abcde┃", "abcde│"]);
		assert.deepStrictEqual(tui.cell(5, 1), { ...tui.cell(5, 1), fgMode: 2, fg: 1, bgMode: 1, bg: 2, chars: "┃" });

		view.setScrollbarActive(true);
		assert.deepStrictEqual(await tui.draw(), ["abcde│", "abcde█", "abcde█", "abcde│"]);
		tui.stop();
	});

	it("scrolls the implicit viewport and tells the host where it stands", async () => {
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.addChild(new Text("1\n2\n3\n4\n5\n6", 0, 0));
		assert.deepStrictEqual(await tui.draw(), ["4", "5", "6"]);
		assert.strictEqual(tui.host.viewportTop, 3);
		assert.strictEqual(tui.host.isFollowingOutput, true);

		tui.host.scrollToTop();
		assert.deepStrictEqual(await tui.draw(), ["1", "2", "3"]);
		assert.strictEqual(tui.host.viewportTop, 0);
		assert.strictEqual(tui.host.isFollowingOutput, false);

		tui.host.scrollBy(2);
		assert.deepStrictEqual(await tui.draw(), ["3", "4", "5"]);
		tui.host.scrollToBottom();
		assert.deepStrictEqual(await tui.draw(), ["4", "5", "6"]);
		assert.strictEqual(tui.host.isFollowingOutput, true);
		tui.stop();
	});

	it("keeps the elements of a tree and makes the primary scroll view the document's scrolling element", async () => {
		const view = new ScrollView(new Text("1\n2\n3\n4\n5\n6", 0, 0), { primary: true });
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(new VStack([{ component: view, basis: 0, grow: 1 }]));
		await tui.draw();

		const element = tui.document.scrollingElement;
		assert.ok(element, "the document has no scrolling element");
		assert.strictEqual(element.scrollTop, 0);
		element.scrollTop = 2;
		assert.strictEqual(view.scrollTop, 2);
		assert.deepStrictEqual(await tui.draw(), ["3", "4", "5"]);
		assert.strictEqual(tui.document.scrollingElement, element);
		await tui.draw();
		assert.strictEqual(tui.document.scrollingElement, element);
		tui.stop();
	});

	it("draws a component that appears twice in the tree in both places on every frame, as TuiAltScreen does", async () => {
		const shared = new Text("twice", 0, 0);
		const screens = await screensAt(
			() =>
				new VStack([
					{ component: shared, basis: 1 },
					{ component: fill("-"), basis: 1 },
					{ component: shared, basis: 1 },
				]),
			[
				[10, 4],
				[12, 4],
				[10, 5],
				[11, 5],
			],
		);
		assert.deepStrictEqual(screens.dom, screens.alt);
	});

	it("keeps the element of a component that moves into an earlier stack in the document", async () => {
		const moving = new Text("x", 0, 0);
		const first = new VStack([]);
		const second = new VStack([{ component: moving, basis: 1 }]);
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{ component: first, basis: 1 },
				{ component: second, basis: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["", "x", ""]);
		second.removeChild(moving);
		first.addChild(moving, { basis: 1 });
		assert.deepStrictEqual(await tui.draw(), ["x", "", ""]);
		const [tree] = tui.document.root.children;
		const [firstElement] = tree!.children;
		const [movedElement] = firstElement!.children;
		assert.strictEqual(movedElement!.parentElement, firstElement);
		assert.ok(movedElement!.isConnected);
		tui.stop();
	});

	it("keeps the element of the root, once in the document, when the next root holds that root", async () => {
		const old = new Text("old", 0, 0);
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(old);
		assert.deepStrictEqual(await tui.draw(), ["old", "", ""]);
		const [element] = tui.document.root.children;
		tui.host.setLayoutRoot(
			new VStack([
				{ component: new Text("new", 0, 0), basis: 1 },
				{ component: old, basis: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["new", "old", ""]);
		const [tree, ...others] = tui.document.root.children;
		assert.deepStrictEqual(others, []);
		assert.strictEqual(tree!.children[1], element);
		assert.ok(element!.isConnected);
		tui.host.setLayoutRoot(old);
		assert.deepStrictEqual(await tui.draw(), ["old", "", ""]);
		assert.deepStrictEqual(tui.document.root.children, [element]);
		tui.stop();
	});

	it("keeps the element of a stack entry in the document, hidden, while its visible predicate leaves it out", async () => {
		let shown = true;
		const item = new ElementBox();
		item.append(new TextBlock("item"));
		const hovers: string[] = [];
		item.addEventListener("pointerenter", () => hovers.push("enter"));
		item.addEventListener("pointerleave", () => hovers.push("leave"));
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{
					component: { [DOM_ELEMENT]: () => item, render: () => ["item"], invalidate: () => {} },
					basis: 1,
					visible: () => shown,
				},
				{ component: new Text("below", 0, 0), basis: 1 },
			]),
		);
		assert.deepStrictEqual(await tui.draw(), ["item", "below", ""]);
		tui.terminal.sendInput("\x1b[<35;1;1M");
		await tui.draw();
		shown = false;
		assert.deepStrictEqual(await tui.draw(), ["below", "", ""]);
		assert.ok(item.isConnected);
		tui.terminal.sendInput("\x1b[<35;1;3M");
		shown = true;
		assert.deepStrictEqual(await tui.draw(), ["item", "below", ""]);
		assert.deepStrictEqual(hovers, ["enter", "leave"]);
		tui.stop();
	});

	it("takes the focus from a field in a stack entry that its visible predicate leaves out, and keeps it away once the entry shows, as a browser does", async () => {
		let shown = true;
		const field = new Input();
		const item = new ElementBox();
		item.append(field);
		const tui = new TestTui(10, 3);
		const nameOf = (element: Element | null): string =>
			element === null ? "none" : element === field ? "field" : element === tui.document.root ? "root" : "other";
		const seen: string[] = [];
		for (const type of ["blur", "focusout"] as const) {
			field.addEventListener(type, (event) => {
				seen.push(`${type}, relatedTarget ${nameOf(event.relatedTarget)}, focus ${nameOf(tui.document.activeElement)}`);
			});
		}
		tui.document.root.addEventListener("keydown", (event) => seen.push(`keydown ${event.key} at ${nameOf(event.target)}`));
		await tui.start();
		tui.host.setLayoutRoot(
			new VStack([
				{
					component: { [DOM_ELEMENT]: () => item, render: () => [], invalidate: () => {} },
					basis: 1,
					visible: () => shown,
				},
				{ component: new Text("below", 0, 0), basis: 1 },
			]),
		);
		await tui.draw();
		field.focus();
		shown = false;
		await tui.draw();
		tui.terminal.sendInput("a");
		shown = true;
		await tui.draw();
		tui.terminal.sendInput("b");
		assert.deepStrictEqual(
			[seen, nameOf(tui.document.activeElement), field.value],
			[
				[
					"blur, relatedTarget none, focus none",
					"focusout, relatedTarget none, focus none",
					"keydown a at root",
					"keydown b at root",
				],
				"none",
				"",
			],
		);
		tui.stop();
	});

	it("shows a component that moves out of a collapsed box into a scroll view right away, as TuiAltScreen does", async () => {
		const screens: Record<"alt" | "dom", string[][]> = { alt: [], dom: [] };
		for (const host of ["alt", "dom"] as const) {
			const text = new Text("hello", 0, 0);
			const collapsed = new Box({ padding: { top: 1 } });
			collapsed.addChild(text);
			const terminal = new RecordingTerminal(10, 3, { matchVisibleWidth: true });
			const tui: Host = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
			tui.start();
			tui.setLayoutRoot(
				new VStack([
					{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
					{ component: collapsed, basis: 0, shrink: 0 },
				]),
			);
			for (const root of [undefined, new ScrollView(text, { primary: true }), undefined]) {
				if (root) tui.setLayoutRoot(root);
				tui.renderNow();
				await terminal.flush();
				screens[host].push(terminal.getViewport().map((line) => line.trimEnd()));
			}
			tui.stop({ preserveScreen: true });
		}
		assert.deepStrictEqual(screens.dom, screens.alt);
		assert.deepStrictEqual(screens.dom[1], ["hello", "", ""]);
	});

	it("puts the component tree back after the host replaces the children of the root", async () => {
		const text = new Text("1\n2\n3\n4", 0, 0);
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.host.setLayoutRoot(text);
		assert.deepStrictEqual(await tui.draw(), ["1", "2", "3"]);
		tui.document.root.replaceChildren(new TextCanvas("native"));
		assert.deepStrictEqual(await tui.draw(), ["native", "1", "2"]);
		text.setText("a\nb\nc");
		assert.deepStrictEqual(await tui.draw(), ["native", "a", "b"]);
		tui.stop();
	});

	it("draws the component tree below the elements the host added itself", async () => {
		const tui = new TestTui(10, 3);
		await tui.start();
		tui.document.root.append(new TextCanvas("\x1b[31mnative\x1b[39m"));
		tui.host.setLayoutRoot(new Text("1\n2\n3\n4", 0, 0));
		assert.deepStrictEqual(await tui.draw(), ["native", "1", "2"]);
		assert.deepStrictEqual(tui.cell(0, 0), { ...tui.cell(0, 0), chars: "n", fgMode: 1, fg: 1 });
		tui.stop();
	});

	it("keeps the background of a wide character cut at the screen edge under a scroll bar, as TuiAltScreen does", async () => {
		const cells: VirtualTerminalCell[] = [];
		for (const host of ["alt", "dom"] as const) {
			const terminal = new RecordingTerminal(6, 2, { matchVisibleWidth: true });
			const tui: Host = host === "alt" ? new TuiAltScreen(terminal) : new TuiDomScreen(terminal);
			const lines = ["x", "\x1b[44mabcde中\x1b[0m", "y"];
			const view = new ScrollView({ render: () => lines, invalidate: () => {} }, { scrollbar: "auto" });
			tui.setLayoutRoot(view);
			tui.start();
			tui.renderNow();
			view.scrollBy(1);
			tui.renderNow();
			await terminal.flush();
			cells.push(terminal.getCell(5, 0));
			tui.stop();
		}
		assert.strictEqual(cells[0]?.bg, 4);
		assert.deepStrictEqual(cells[1], cells[0]);
	});

	it("draws a scroll bar without erasing the elements the host added to its left", async () => {
		const tui = new TestTui(12, 3);
		await tui.start();
		tui.document.root.style.flexDirection = "row";
		tui.document.root.append(new TextCanvas("left"));
		tui.host.setLayoutRoot(new ScrollView(new Text("1\n2\n3\n4\n5\n6", 0, 0), { scrollbar: "always" }));
		assert.deepStrictEqual(await tui.draw(), ["left1      ┃", "    2      ┃", "    3      │"]);
		tui.stop();
	});

	it("renders each component as often, at the same widths and in the same order, as TuiAltScreen", async () => {
		const alt = createCountedRun("alt", 12, 6);
		const dom = createCountedRun("dom", 12, 6);
		const frames: string[][] = [];
		for (const run of [alt, dom]) {
			const steps: string[] = [];
			const take = () => {
				steps.push(run.log.join(" "), "|");
				run.log.length = 0;
			};
			await run.terminal.waitForRender();
			take();
			run.transcript.scrollBy(-2);
			await run.terminal.waitForRender();
			take();
			run.body.setLines(["c1", "c2"]);
			run.tui.requestRender();
			await run.terminal.waitForRender();
			take();
			run.tui.requestRender(true);
			await run.terminal.waitForRender();
			take();
			frames.push(steps);
			run.tui.stop();
		}
		assert.deepStrictEqual(frames[1], frames[0]);
		assert.ok(frames[0]![0]!.includes("body@11"), `first frame rendered: ${frames[0]![0]}`);
		assert.strictEqual(frames[0]![2], "", `a view-only frame rendered: ${frames[0]![2]}`);
	});

	it("sizes a stack item with the basis an earlier sibling sets while it renders", async () => {
		const build = () => {
			const split = new SplitRow([
				{ component: fill("L"), basis: 5, shrink: 0 },
				{ component: fill("R"), basis: 0, grow: 1 },
			]);
			const header: Component = {
				render: (width) => {
					split.setFirstBasis(Math.floor(width / 2));
					return ["header"];
				},
				invalidate: () => {},
			};
			return new VStack([header, { component: split, basis: 0, grow: 1 }]);
		};
		const screens = await screensAt(build, [
			[20, 2],
			[40, 2],
		]);
		const expected = [
			["header", `${"L".repeat(10)}${"R".repeat(10)}`],
			["header", `${"L".repeat(20)}${"R".repeat(20)}`],
		];
		assert.deepStrictEqual(screens.alt, expected);
		assert.deepStrictEqual(screens.dom, expected);
	});

	it("sizes a stack item with the max size it sets on itself while it renders", async () => {
		const build = (terminal: RecordingTerminal) => {
			const column: CappedColumn = new CappedColumn();
			const body: Component = {
				render: () => {
					column.setFirstMaxSize(Math.floor(terminal.rows / 2));
					return Array.from({ length: 30 }, (_, index) => `b${index}`);
				},
				invalidate: () => {},
			};
			column.addChild(body, { shrink: 1, minSize: 0, maxSize: 1 });
			column.addChild(new Text("footer", 0, 0));
			return column;
		};
		const screens = await screensAt(build, [
			[10, 6],
			[10, 10],
		]);
		const expected = [
			["b0", "b1", "b2", "footer", "", ""],
			["b0", "b1", "b2", "b3", "b4", "footer", "", "", "", ""],
		];
		assert.deepStrictEqual(screens.alt, expected);
		assert.deepStrictEqual(screens.dom, expected);
	});

	it("draws random legacy component trees as TuiAltScreen draws them", async () => {
		const random = createRandom(0x7b16);
		for (let tree = 0; tree < 400; tree++) await compareTree(random.int(0, 0xffffff), tree);
	});
});

function componentNames(root: Component): Map<Component, string> {
	const names = new Map<Component, string>();
	const visit = (component: Component, path: string): void => {
		if (names.has(component)) return;
		names.set(component, path);
		const node = getLayoutNode(component);
		if (node?.type === "box") node.children.forEach((child, index) => visit(child, `${path}.${index}`));
		else if (node?.type === "scroll") visit(node.component, `${path}.content`);
		else node?.entries.forEach((entry, index) => visit(entry.component, `${path}.${index}`));
	};
	visit(root, "root");
	return names;
}

function describeBoxes(frame: LayoutFrame, names: ReadonlyMap<Component, string>): Record<string, unknown>[] {
	const boxes: Record<string, unknown>[] = [];
	const visit = (box: LayoutBox, parent: LayoutBox | undefined, path: string): void => {
		boxes.push({
			path,
			component: names.get(box.component),
			linkedToParent: box.parentElement === parent,
			rect: { ...box.rect },
			clip: { ...box.clip },
			layer: box.layer,
			lines: box.lines,
			lineOffset: box.lineOffset,
			scrollView: box.scrollView && names.get(box.scrollView),
			scrollContentLines: box.scrollContentLines?.(),
			paintsFrame: box.paintFrame !== undefined,
		});
		box.children.forEach((child, index) => visit(child, box, `${path}.${index}`));
	};
	visit(frame.root, undefined, "root");
	return boxes;
}

interface FrameRun {
	readonly tree: Tree;
	readonly names: Map<Component, string>;
	readonly layout: (width: number, height: number, reusableOutput: LayoutRenderCache | undefined) => LayoutFrame;
	frame?: LayoutFrame;
}

function frameRun(seed: number, columns: number, engine: "legacy" | "bridge"): FrameRun {
	const tree = buildTree(seed, columns);
	const bridge = new LegacyComponentBridge({ requestViewRender: () => {} });
	const document = new TuiDocument({ requestRender: () => {} });
	return {
		tree,
		names: componentNames(tree.root),
		layout:
			engine === "legacy"
				? (width, height, reusableOutput) => renderLayoutFrame(tree.root, width, height, () => {}, reusableOutput)
				: (width, height, reusableOutput) => bridge.layout(document, tree.root, width, height, reusableOutput),
	};
}

function compareFrames(
	legacy: FrameRun,
	bridged: FrameRun,
	width: number,
	height: number,
	reuse: boolean,
	where: string,
): void {
	const runs = [legacy, bridged];
	for (const run of runs) run.frame = run.layout(width, height, reuse ? run.frame?.renderCache : undefined);
	const expected = describeBoxes(legacy.frame!, legacy.names);
	const actual = describeBoxes(bridged.frame!, bridged.names);
	const shape = (boxes: Record<string, unknown>[]) => boxes.map((box) => `${box["path"]} ${box["component"]}`);
	assert.deepStrictEqual(shape(actual), shape(expected), `${where}: tree`);
	expected.forEach((box, index) => assert.deepStrictEqual(actual[index], box, `${where}: box ${box["path"]}`));
	const summary = (run: FrameRun, lines: readonly string[]) => ({
		width: run.frame!.width,
		height: run.frame!.height,
		lines,
		primaryScrollView: run.frame!.primaryScrollView && run.names.get(run.frame!.primaryScrollView),
	});
	const legacyLines = Array.from({ length: legacy.frame!.height }, () => "");
	paintBox(legacy.frame!.root, legacyLines, legacy.frame!.width);
	assert.deepStrictEqual(summary(bridged, bridged.frame!.lines), summary(legacy, legacyLines), `${where}: frame`);
}

function compareTreeFrames(seed: number, tree: number): void {
	const random = createRandom(seed);
	const columns = random.int(1, 40);
	const rows = random.int(1, 16);
	const nextColumns = random.int(1, 40);
	const nextRows = random.int(1, 16);
	const narrowest = Math.min(columns, nextColumns);
	const legacy = frameRun(seed, narrowest, "legacy");
	const bridged = frameRun(seed, narrowest, "bridge");
	const label = `tree ${tree} (seed ${seed}) ${columns}x${rows}`;
	const runs = [legacy, bridged];

	compareFrames(legacy, bridged, columns, rows, false, `${label} first frame`);

	const changed = random.int(0, 3);
	const text = "changed".slice(0, narrowest);
	const style = random.pick(STYLES);
	const count = random.int(0, 4);
	for (const run of runs) {
		const leaf = run.tree.leaves[changed % Math.max(1, run.tree.leaves.length)];
		leaf?.setLines(Array.from({ length: count }, () => (leaf.wraps ? text : `${style}${text}\x1b[0m`)));
	}
	compareFrames(legacy, bridged, columns, rows, false, `${label} after a content change`);

	const scrolled = random.int(0, 3);
	const lines = random.int(-4, 8);
	for (const run of runs) run.tree.scrolls[scrolled % Math.max(1, run.tree.scrolls.length)]?.scrollBy(lines);
	compareFrames(legacy, bridged, columns, rows, true, `${label} after scrolling`);
	compareFrames(legacy, bridged, columns, rows, true, `${label} laid out again`);

	compareFrames(legacy, bridged, nextColumns, nextRows, false, `${label} after a resize to ${nextColumns}x${nextRows}`);
}

describe("LegacyComponentBridge layout frames", () => {
	it("builds the frame renderLayoutFrame builds, without scroll bars, for random legacy component trees", () => {
		const random = createRandom(0x1a70);
		for (let tree = 0; tree < 400; tree++) compareTreeFrames(random.int(0, 0xffffff), tree);
	});

	it("builds an empty frame when it projects no component tree", () => {
		const bridge = new LegacyComponentBridge({ requestViewRender: () => {} });
		const frame = bridge.layout(new TuiDocument({ requestRender: () => {} }), undefined, 4, 2, undefined);
		assert.deepStrictEqual(frame.lines, ["", ""]);
		assert.deepStrictEqual(frame.root.children, []);
		assert.strictEqual(frame.primaryScrollView, undefined);
	});
});
