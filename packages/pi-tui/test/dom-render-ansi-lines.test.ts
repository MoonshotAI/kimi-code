import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { indexedColor, oklchColor, rgbColor } from "../src/colors.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, renderElementToAnsiLines, TuiDocument } from "../src/dom/document.ts";
import { Box, CellCanvas, type Element, type PaintContext, type Rect, ScrollView, type SpanStyle } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { encodeKitty, resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { type Component, CURSOR_MARKER, SEGMENT_RESET } from "../src/tui.ts";
import { visibleWidth } from "../src/utils.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";
import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

interface Cell {
	readonly char: string;
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
}

function cellsOf(buffer: CellBuffer): Cell[][] {
	return Array.from({ length: buffer.height }, (_, y) =>
		Array.from({ length: buffer.width }, (_, x) => {
			const index = y * buffer.width + x;
			return {
				char: buffer.chars[index]!,
				fg: buffer.fg[index]!,
				bg: buffer.bg[index]!,
				attrs: buffer.attrs[index]!,
				link: buffer.links[index]!,
			};
		}),
	);
}

function cellsOfLines(lines: readonly string[], width: number): Cell[][] {
	const buffer = new CellBuffer(width, lines.length);
	lines.forEach((line, y) => buffer.writeLine(parseAnsiLine(line), 0, y, 0, width));
	return cellsOf(buffer);
}

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const paint = (): Cell[][] => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return cellsOf(buffer);
	};
	return { document, paint };
}

function paintedCells(element: Element, width: number, height: number): Cell[][] {
	const { document, paint } = createDocument(width, height);
	document.root.append(element);
	return paint();
}

function block(...nodes: (Span | string)[]): TextBlock {
	const text = new TextBlock();
	text.append(...nodes);
	return text;
}

function span(text: string, style: SpanStyle = {}, href?: string): Span {
	const node = new Span(text);
	Object.assign(node.style, style);
	node.href = href;
	return node;
}

function box(style: Box["style"], ...children: Element[]): Box {
	const node = new Box();
	Object.assign(node.style, style);
	node.append(...children);
	return node;
}

const STYLED_SPANS = (): Element =>
	block(
		"plain ",
		span("bold", { bold: true }),
		" ",
		span("dim", { dim: true }),
		" ",
		span("italic", { italic: true }),
		" ",
		span("underline", { underline: true }),
		" ",
		span("inverse", { inverse: true }),
		" ",
		span("struck", { strikethrough: true }),
		" ",
		span("red", { color: indexedColor(1) }),
		span(" bright", { color: indexedColor(9), backgroundColor: indexedColor(4) }),
		span(" 256", { color: indexedColor(214), backgroundColor: indexedColor(236) }),
		span(" rgb", { color: rgbColor(200, 120, 50), backgroundColor: rgbColor(1, 2, 3) }),
		span(" oklch", { color: oklchColor(0.7, 0.15, 150), bold: true, italic: true }),
		span(" all", { bold: true, dim: true, italic: true, underline: true, inverse: true, strikethrough: true }),
	);

const NESTED_SPANS = (): Element => {
	const inner = span("inner text", { bold: false, color: indexedColor(13) });
	inner.append(span(" deepest", { underline: true }));
	const outer = span("outer text ", { italic: true, bold: true, color: indexedColor(2) });
	outer.append(inner, " outer again");
	const text = block("before ", outer, " after");
	text.style.color = indexedColor(3);
	text.style.underline = true;
	return text;
};

const LINKS = (): Element =>
	block(
		"read ",
		span("the linked words wrap over rows", { underline: true }, "https://example.com/linked"),
		" then ",
		span("another", {}, "https://example.com/other"),
		span(" right after", { color: indexedColor(4) }, "https://example.com/third"),
		" and ",
		span(`https://example.com/${"long/".repeat(12)}`, {}, `https://example.com/${"long/".repeat(12)}`),
	);

const WIDE_CHARACTERS = (): Element =>
	block(
		"中文段落，包含全角标点。",
		span("背景色跨越多行的一段中文文字", { backgroundColor: indexedColor(4) }),
		" family 👨‍👩‍👧‍👦 flags 🇯🇵🇺🇸 ",
		span("skin 👍🏽 dev 👨‍💻", { bold: true }),
		" ภาษาไทย น้ำ ทำ ລາວ ນ້ຳ é zero​width かな",
	);

const TABS = (): Element =>
	block("col1\tcol2\t\tcol3\n\tindented ", span("styled\ttab", { underline: true }), "\ttrailing tab\t");

const QUOTE = (): Element => {
	const inner = box(
		{ borderLeftStyle: "solid", borderLeftColor: indexedColor(5), paddingLeft: 1 },
		block(span("nested quote that wraps across rows", { italic: true })),
	);
	return box(
		{ borderLeftStyle: "solid", borderLeftColor: rgbColor(90, 90, 90), paddingLeft: 1, gap: 1 },
		block("quoted words that wrap"),
		inner,
		block("after the nested quote"),
	);
};

const NESTED_BOXES = (): Element => {
	const marker = block("● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, color: indexedColor(2), userSelect: "none" });
	const cells = box(
		{ flexDirection: "row", gap: 1, alignItems: "center" },
		block("left cell that wraps"),
		box({ paddingTop: 1, paddingBottom: 1 }, block("mid")),
		block(span("end", { inverse: true })),
	);
	const end = box({ flexDirection: "row", alignItems: "end" }, block("tall\nend"), block("low"));
	const sized = block("fixed size block that is clipped");
	Object.assign(sized.style, { width: 9, height: 2 });
	const body = box(
		{ flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingRight: 1, gap: 1 },
		block("first paragraph of the body"),
		cells,
		end,
		sized,
	);
	return box({ flexDirection: "row", paddingTop: 1, paddingLeft: 1, paddingBottom: 1 }, marker, body);
};

const HIDDEN = (): Element => {
	const hiddenSpan = span("hidden span ", { bold: true });
	hiddenSpan.hidden = true;
	const hiddenBlock = block("hidden block");
	hiddenBlock.hidden = true;
	const hiddenBox = box({ paddingLeft: 2 }, block("inside a hidden box"));
	hiddenBox.hidden = true;
	return box({}, block("shown ", hiddenSpan, "text"), hiddenBlock, hiddenBox, block("last"));
};

const BACKGROUNDS = (): Element => {
	const filled = block("filled block ", span("with a span", { backgroundColor: indexedColor(1) }));
	Object.assign(filled.style, { backgroundColor: indexedColor(4), color: indexedColor(15), height: 4 });
	const code = block("const x = 1;\n\nreturn x;");
	code.style.backgroundColor = rgbColor(40, 40, 40);
	return box(
		{ gap: 1 },
		filled,
		code,
		block("plain ", span("   ", { backgroundColor: indexedColor(2) }), " ", span("   ", { underline: true })),
	);
};

const CLIPPED_WIDE = (): Element => {
	const narrow = block(span("汉字", { color: indexedColor(1), backgroundColor: indexedColor(2) }), "x");
	Object.assign(narrow.style, { width: 1, flexShrink: 0 });
	return box({ flexDirection: "row" }, narrow, block("中文 rest"));
};

const BLANK_ROWS = (): Element =>
	box({ paddingTop: 2, paddingBottom: 2 }, block("a\n\n\nb   "), new TextBlock(), block("   "), block("\n\n"));

function componentOf(...lines: string[]): Component {
	return { render: () => lines, invalidate() {} };
}

const LEGACY_COMPONENTS = (): Element => {
	const marker = block("● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, color: indexedColor(2) });
	const diagram = new AnsiComponentElement(
		new Text("\x1b[36m┌──┐ boxes\x1b[39m\n\x1b[1;44m bold on blue \x1b[0m 中文", 0, 0),
	);
	const narrow = new AnsiComponentElement(componentOf("\x1b[42mopen", "\x1b[4m中文\x1b[24m", "abcdefgh"));
	Object.assign(narrow.style, { width: 6, flexShrink: 0 });
	const beside = box({ flexDirection: "row", gap: 1 }, narrow, block(span("text to the right", { italic: true })));
	const body = box(
		{ flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 1 },
		block("before"),
		diagram,
		beside,
		block("after"),
	);
	return box({ flexDirection: "row" }, marker, body);
};

const TREES: Record<string, () => Element> = {
	"styled spans": STYLED_SPANS,
	"nested spans": NESTED_SPANS,
	links: LINKS,
	"wide characters": WIDE_CHARACTERS,
	tabs: TABS,
	"left borders": QUOTE,
	"nested boxes": NESTED_BOXES,
	"hidden elements": HIDDEN,
	"background fill": BACKGROUNDS,
	"clipped wide characters": CLIPPED_WIDE,
	"blank rows": BLANK_ROWS,
};

const WIDTHS = [1, 2, 3, 4, 10, 24, 40, 80];

describe("renderElementToAnsiLines", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("returns lines that show the cells a document paints for the same tree", () => {
		for (const [name, build] of Object.entries(TREES)) {
			for (const width of WIDTHS) {
				const lines = renderElementToAnsiLines(build(), width);
				const label = `${name} at ${width} columns`;
				assert.ok(lines.every((line) => visibleWidth(line) <= width), label);
				assert.deepStrictEqual(cellsOfLines(lines, width), paintedCells(build(), width, lines.length), label);
			}
		}
	});

	it("returns the cells an element paints in the document it is in", () => {
		for (const [name, build] of Object.entries(TREES)) {
			for (const width of WIDTHS) {
				const element = build();
				const { document, paint } = createDocument(width, 200);
				document.root.append(element);
				const painted = paint();
				const height = element.getBoundingClientRect().height;
				const lines = renderElementToAnsiLines(element, width);
				assert.deepStrictEqual(cellsOfLines(lines, width), painted.slice(0, height), `${name} at ${width} columns`);
			}
		}
	});

	it("writes no link where the terminal does not show links", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		try {
			const lines = renderElementToAnsiLines(LINKS(), 30);
			assert.ok(lines.every((line) => !line.includes("\x1b]8;")));
			assert.deepStrictEqual(cellsOfLines(lines, 30), paintedCells(LINKS(), 30, lines.length));
		} finally {
			setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		}
	});

	it("ends each row at its last cell that shows something, and keeps styled blanks", () => {
		const filled = new TextBlock("code");
		filled.style.backgroundColor = indexedColor(4);
		const text = block("ab  ", span("  ", { underline: true }), "  \n\nc");
		const linkedSpace = block("x", span(" ", {}, "https://example.com"), "   ");
		assert.deepStrictEqual(renderElementToAnsiLines(box({ paddingTop: 1, paddingLeft: 2 }, text), 12), [
			"",
			"  ab  \x1b[4m  \x1b[0m",
			"",
			"  c",
		]);
		assert.deepStrictEqual(renderElementToAnsiLines(filled, 8), ["\x1b[44mcode    \x1b[0m"]);
		assert.deepStrictEqual(renderElementToAnsiLines(linkedSpace, 8), [
			"x\x1b]8;;https://example.com\x1b\\ \x1b]8;;\x1b\\",
		]);
	});

	it("returns no lines for a hidden element, an empty block or a span on its own", () => {
		const hidden = block("hidden");
		hidden.hidden = true;
		assert.deepStrictEqual(renderElementToAnsiLines(hidden, 10), []);
		assert.deepStrictEqual(renderElementToAnsiLines(new TextBlock(), 10), []);
		assert.deepStrictEqual(renderElementToAnsiLines(new Box(), 10), []);
		assert.deepStrictEqual(renderElementToAnsiLines(span("text"), 10), []);
	});

	it("passes the lines of a legacy component on as it rendered them, after the cells before it in each row", () => {
		const rendered = [
			encodeKitty("AAAA", { columns: 4, rows: 2, imageId: 7, moveCursor: false }),
			"",
			`\x1b[31mred\x1b[0m${CURSOR_MARKER} at the cursor`,
			"\x1b]8;;https://example.com\x07link\x1b]8;;\x07 \x1b[44mopen background",
		];
		const marker = block("● ");
		Object.assign(marker.style, { width: 2, flexShrink: 0, color: indexedColor(2) });
		const body = box(
			{ flexGrow: 1, flexShrink: 1, flexBasis: 0 },
			block("text"),
			new AnsiComponentElement(componentOf(...rendered)),
		);
		assert.deepStrictEqual(renderElementToAnsiLines(box({ flexDirection: "row" }, marker, body), 40), [
			"\x1b[32m● \x1b[39mtext",
			`  ${rendered[0]}`,
			"",
			`  ${rendered[2]}`,
			`  ${rendered[3]}`,
		]);
		assert.deepStrictEqual(renderElementToAnsiLines(new AnsiComponentElement(componentOf(...rendered)), 40), rendered);
	});

	it("fills a legacy component's box when the row goes on after it, and cuts lines wider than the box", () => {
		const replaced = new AnsiComponentElement(componentOf("\x1b[42mab", "abcdefgh", "abcdef"));
		Object.assign(replaced.style, { width: 6, flexShrink: 0 });
		const element = box({ flexDirection: "row" }, replaced, block("right\nmore"));
		assert.deepStrictEqual(renderElementToAnsiLines(element, 12), [
			`\x1b[42mab    ${SEGMENT_RESET}right`,
			`abcdef${SEGMENT_RESET}more`,
			"abcdef",
		]);
	});

	it("clips lines of a legacy component inside a view scrolled sideways", () => {
		const replaced = new AnsiComponentElement(componentOf("0123456789", "012好56789", "abc"));
		Object.assign(replaced.style, { width: 10, flexShrink: 0 });
		const view = new ScrollView();
		Object.assign(view.style, { overflowX: "auto" });
		withoutScrollbars(view);
		view.append(replaced);
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(view);
		layoutDocument(document, 6, 4);
		view.scrollLeft = 4;
		assert.deepStrictEqual(renderElementToAnsiLines(view, 6), ["456789", " 56789", ""]);
	});

	it("lets go of the element once nothing else holds it", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const rendered = ((): WeakRef<Box> => {
			const element = box({}, block("rendered"));
			assert.deepStrictEqual(renderElementToAnsiLines(element, 10), ["rendered"]);
			return new WeakRef(element);
		})();
		// A WeakRef keeps its target alive until the current job ends; async GC runs after it.
		await gc({ execution: "async" });
		assert.strictEqual(rendered.deref(), undefined);
	});

	it("lays the element out one column wide when the width is less than one", () => {
		assert.deepStrictEqual(renderElementToAnsiLines(block("ab"), 0), ["a", "b"]);
		assert.deepStrictEqual(renderElementToAnsiLines(block("ab"), -3), ["a", "b"]);
	});

	it("sizes the element by its flex basis and its min and max heights, as a column with no height limit does", () => {
		const sized = (style: TextBlock["style"]): string[] => {
			const element = block("1\n2\n3\n4");
			Object.assign(element.style, style);
			return renderElementToAnsiLines(element, 5);
		};
		assert.deepStrictEqual(sized({ maxHeight: 2 }), ["1", "2"]);
		assert.deepStrictEqual(sized({ flexBasis: 2 }), ["1", "2"]);
		assert.deepStrictEqual(sized({ flexBasis: 2, minHeight: 3 }), ["1", "2", "3"]);
		assert.deepStrictEqual(sized({ minHeight: 6 }), ["1", "2", "3", "4", "", ""]);
		assert.deepStrictEqual(sized({ height: -2 }), ["1", "2", "3", "4"]);
	});

	it("lays the element out at the width rounded down to whole columns", () => {
		assert.deepStrictEqual(renderElementToAnsiLines(block("abc"), 2.5), ["ab", "c"]);
	});

	it("lays the element out at its own width when it sets one, and as tall as it sets", () => {
		const element = block("a block of text");
		Object.assign(element.style, { width: 6, height: 4, backgroundColor: indexedColor(1) });
		const lines = renderElementToAnsiLines(element, 10);
		assert.deepStrictEqual(lines, [
			"\x1b[41ma     \x1b[0m",
			"\x1b[41mblock \x1b[0m",
			"\x1b[41mof    \x1b[0m",
			"\x1b[41mtext  \x1b[0m",
		]);
	});
});

class ElementComponent implements DomComponent {
	readonly box = new Box();

	constructor(element: Element) {
		this.box.append(element);
	}

	[DOM_ELEMENT](): Box {
		return this.box;
	}

	render(width: number): readonly string[] {
		return renderElementToAnsiLines(this.box, width);
	}

	invalidate(): void {}
}

function terminalCells(terminal: VirtualTerminal): VirtualTerminalCell[][] {
	return Array.from({ length: terminal.rows }, (_, y) =>
		Array.from({ length: terminal.columns }, (_, x) => terminal.getCell(x, y)),
	);
}

async function cellsOnTerminal(
	lines: readonly string[],
	columns: number,
	rows: number,
): Promise<VirtualTerminalCell[][]> {
	const terminal = new VirtualTerminal(columns, rows, { matchVisibleWidth: true });
	terminal.write(lines.map((line, y) => `\x1b[${y + 1};1H${line}${SEGMENT_RESET}`).join(""));
	await terminal.flush();
	return terminalCells(terminal);
}

describe("renderElementToAnsiLines on TuiDomScreen", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("returns lines a terminal shows as TuiDomScreen draws the element, and leaves its frames alone", async () => {
		for (const [name, create] of Object.entries({ ...TREES, "legacy components": LEGACY_COMPONENTS })) {
			for (const width of [1, 3, 10, 40]) {
				const component = new ElementComponent(create());
				const lines = component.render(width);
				const rows = lines.length + 1;
				const tui = new TestTui(width, rows);
				await tui.start();
				tui.host.setLayoutRoot(new LegacyScrollView(component, { scrollbar: "hidden" }));
				await tui.draw();
				const drawn = terminalCells(tui.terminal);
				assert.deepStrictEqual(drawn, await cellsOnTerminal(lines, width, rows), `${name} at ${width} columns`);

				assert.deepStrictEqual(component.render(width), lines);
				component.render(width + 7);
				component.render(3);
				tui.host.requestRender(true);
				await tui.draw();
				assert.deepStrictEqual(terminalCells(tui.terminal), drawn, `${name} at ${width} columns, drawn again`);
				tui.stop();
			}
		}
	});
});

class LinesCanvas extends CellCanvas {
	lines: string[];

	constructor(...lines: string[]) {
		super();
		this.lines = lines;
	}

	protected override measureWidth(): number {
		return Math.max(0, ...this.lines.map((line) => visibleWidth(line)));
	}

	protected override measureHeight(width: number): number {
		return this.wrap(width).length;
	}

	protected override paint(context: PaintContext): void {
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

class CountingCanvas extends LinesCanvas {
	static override readonly reportsLayoutChanges = true;
	measurements = 0;

	protected override measureHeight(width: number): number {
		this.measurements++;
		return super.measureHeight(width);
	}
}

class FailingCanvas extends LinesCanvas {
	static override readonly reportsLayoutChanges = true;
	failingStep: "measure" | "layout" | "paint" | undefined = undefined;
	failingWidth = 0;

	protected override measureHeight(width: number): number {
		this.fail("measure", width);
		return super.measureHeight(width);
	}

	protected override beforeLayout(rect: Rect): void {
		this.fail("layout", rect.width);
	}

	protected override paint(context: PaintContext): void {
		this.fail("paint", context.width);
		super.paint(context);
	}

	private fail(step: string, width: number): void {
		if (step === this.failingStep && width === this.failingWidth) throw new Error(`${step} failed`);
	}
}

function message(index: number, paragraphs: number): Box {
	const marker = block(index % 2 === 0 ? "❯ " : "● ");
	Object.assign(marker.style, { width: 2, flexShrink: 0, userSelect: "none" });
	const body = new Box();
	Object.assign(body.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 1 });
	for (let paragraph = 0; paragraph < paragraphs; paragraph++) {
		body.append(
			block(
				`Message ${index} paragraph ${paragraph} has `,
				span("styled words", { bold: true, color: indexedColor(2 + (paragraph % 5)) }),
				" and ",
				span("a link", { underline: true }, `https://example.com/${index}/${paragraph}`),
				" with 中文 text that wraps.",
			),
		);
	}
	return box({ flexDirection: "row", paddingTop: 1 }, marker, body);
}

function transcript(messages: number) {
	const { document, paint } = createDocument(40, 12);
	const items = Array.from({ length: messages }, (_, index) => message(index, 1 + (index % 3)));
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1, paddingLeft: 1, paddingRight: 1 });
	view.append(box({}, ...items));
	document.root.append(view);
	return { document, paint, view, items };
}

function elementsOf(element: Element, into: Element[] = []): Element[] {
	into.push(element);
	for (const child of element.children) elementsOf(child, into);
	return into;
}

function rectsOf(root: Element) {
	return elementsOf(root).map((element) => element.getBoundingClientRect());
}

describe("renderElementToAnsiLines on an element in a document", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("leaves the document's next frame as it would be without it, at the element's own width or another", () => {
		const live = transcript(30);
		const twin = transcript(30);
		for (const view of [live.view, twin.view]) view.scrollTop = 40;
		assert.deepStrictEqual(live.paint(), twin.paint());

		const target = live.items[10]!;
		const width = target.getBoundingClientRect().width;
		const before = rectsOf(live.document.root);
		const own = renderElementToAnsiLines(target, width);
		assert.deepStrictEqual(own, renderElementToAnsiLines(message(10, 2), width));
		assert.deepStrictEqual(rectsOf(live.document.root), before);

		for (const [index, otherWidth] of [
			[10, 25],
			[11, 60],
			[12, 5],
		] as const) {
			assert.deepStrictEqual(
				renderElementToAnsiLines(live.items[index]!, otherWidth),
				renderElementToAnsiLines(message(index, 1 + (index % 3)), otherWidth),
			);
		}
		assert.deepStrictEqual(rectsOf(live.document.root), before, "rects before the next frame");
		assert.deepStrictEqual(live.paint(), twin.paint());
		assert.deepStrictEqual(rectsOf(live.document.root), rectsOf(twin.document.root));
	});

	it("leaves an element that changed since the last frame for the next frame to lay out", () => {
		const live = transcript(30);
		const twin = transcript(30);
		for (const view of [live.view, twin.view]) view.scrollTop = 40;
		live.paint();
		twin.paint();

		for (const [step, width] of [38, 17, 38, 70].entries()) {
			for (const { items } of [live, twin]) {
				const paragraph = items[11]!.children[1]!.children[0] as TextBlock;
				paragraph.append(span(` streamed words ${step} that make the paragraph longer`, { italic: true }));
			}
			renderElementToAnsiLines(live.items[11]!, width);
			renderElementToAnsiLines(live.items[11]!.children[1]!, width);
			assert.deepStrictEqual(live.paint(), twin.paint(), `step ${step} at ${width} columns`);
			assert.deepStrictEqual(rectsOf(live.document.root), rectsOf(twin.document.root));
		}
	});

	it("leaves the document's layout as it was when rendering the element throws", () => {
		const build = () => {
			const canvas = new FailingCanvas("some text that wraps", "second line");
			canvas.failingWidth = 9;
			const element = box({ paddingLeft: 1 }, canvas, block("and a block"));
			const { document, paint } = createDocument(20, 8);
			document.root.append(box({ height: 3 }), element);
			return { document, paint, canvas, element };
		};
		const live = build();
		const twin = build();
		assert.deepStrictEqual(live.paint(), twin.paint());
		const before = rectsOf(live.document.root);
		for (const step of ["measure", "layout", "paint"] as const) {
			live.canvas.failingStep = step;
			assert.throws(() => renderElementToAnsiLines(live.element, 10), { message: `${step} failed` });
			live.canvas.failingStep = undefined;
			assert.deepStrictEqual(rectsOf(live.document.root), before, step);
			assert.deepStrictEqual(live.paint(), twin.paint(), step);
			assert.deepStrictEqual(rectsOf(live.document.root), before, step);
		}
	});

	it("measures nothing again for an element that did not change, at the width it was last laid out at", () => {
		const canvas = new CountingCanvas("some text that wraps", "second line");
		const element = box({ paddingLeft: 1 }, canvas, block("and a block"));
		const lines = renderElementToAnsiLines(element, 10);
		canvas.measurements = 0;
		assert.deepStrictEqual(renderElementToAnsiLines(element, 10), lines);
		assert.strictEqual(canvas.measurements, 0);

		const { document, paint } = createDocument(10, 10);
		document.root.append(element);
		paint();
		canvas.measurements = 0;
		assert.deepStrictEqual(renderElementToAnsiLines(element, 10), lines);
		assert.strictEqual(canvas.measurements, 0);
	});

	it("renders what a canvas that never reports changes shows now, in a branch the document has no room to show", () => {
		const live = new LinesCanvas("ab");
		const branch = box({}, live);
		const { document, paint } = createDocument(4, 4);
		document.root.append(box({ paddingLeft: 4 }, branch));
		paint();

		live.lines = ["abcd"];
		assert.deepStrictEqual(renderElementToAnsiLines(branch, 1), ["a", "b", "c", "d"]);
	});
});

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

const WORDS = ["alpha", "beta", "中文", "👍🏽", "a\tb", "x", "longerword", "\n", " ", "  "];
const COLORS = [indexedColor(1), indexedColor(12), indexedColor(200), rgbColor(10, 200, 30)];

function randomText(random: Random): string {
	let text = "";
	for (let count = random.int(0, 6); count > 0; count--) text += `${random.pick(WORDS)} `;
	return text;
}

function randomSpan(random: Random): Span {
	const node = span(randomText(random));
	if (random.chance(0.3)) node.style.color = random.pick(COLORS);
	if (random.chance(0.2)) node.style.backgroundColor = random.pick(COLORS);
	if (random.chance(0.2)) node.style.bold = true;
	if (random.chance(0.1)) node.href = "https://example.com";
	if (random.chance(0.1)) node.hidden = true;
	return node;
}

function randomTree(random: Random, depth: number): Element {
	if (depth >= 3 || random.chance(0.4)) {
		if (random.chance(0.15)) return new LinesCanvas(...randomText(random).split("\n"));
		const text = new TextBlock();
		for (let count = random.int(0, 3); count > 0; count--) text.append(randomSpan(random));
		if (random.chance(0.2)) text.style.backgroundColor = random.pick(COLORS);
		if (random.chance(0.1)) text.style.width = random.int(1, 12);
		if (random.chance(0.1)) text.style.height = random.int(0, 4);
		return text;
	}
	const node = new Box();
	if (random.chance(0.3)) node.style.flexDirection = "row";
	if (random.chance(0.3)) node.style.alignItems = random.pick(["stretch", "start", "center", "end"] as const);
	if (random.chance(0.4)) node.style.gap = random.int(0, 2);
	if (random.chance(0.4)) node.style.paddingTop = random.int(0, 2);
	if (random.chance(0.4)) node.style.paddingLeft = random.int(0, 2);
	if (random.chance(0.3)) node.style.paddingRight = random.int(0, 2);
	if (random.chance(0.3)) node.style.paddingBottom = random.int(0, 2);
	if (random.chance(0.2)) node.style.borderLeftStyle = "solid";
	for (let count = random.int(0, 4); count > 0; count--) {
		const child = randomTree(random, depth + 1);
		if (random.chance(0.3)) child.style.flexGrow = random.int(0, 2);
		if (random.chance(0.2)) child.style.flexShrink = random.int(0, 1);
		if (random.chance(0.2)) child.style.flexBasis = random.chance(0.5) ? "auto" : random.int(0, 6);
		if (random.chance(0.1)) child.hidden = true;
		node.append(child);
	}
	return node;
}

function withLookOf<T extends Element>(copy: T, element: Element): T {
	Object.assign(copy.style, element.style);
	copy.hidden = element.hidden;
	return copy;
}

function copySpan(span: Span): Span {
	const copy = new Span(span.textContent);
	copy.href = span.href;
	return withLookOf(copy, span);
}

function copyOf(element: Element): Element {
	if (element instanceof LinesCanvas) return withLookOf(new LinesCanvas(...element.lines), element);
	if (element instanceof Span) return copySpan(element);
	if (element instanceof TextBlock) {
		const text = new TextBlock();
		text.append(...element.children.filter((child) => child instanceof Span).map(copySpan));
		return withLookOf(text, element);
	}
	if (element instanceof ScrollView) {
		const view = new ScrollView();
		view.append(...element.children.map(copyOf));
		view.scrollTop = element.scrollTop;
		return withLookOf(view, element);
	}
	const box = new Box();
	box.append(...element.children.map(copyOf));
	return withLookOf(box, element);
}

function mutate(random: Random, root: Element): void {
	const elements = elementsOf(root);
	const element = random.pick(elements);
	const boxes = elements.filter((candidate) => candidate instanceof Box);
	switch (random.int(0, 6)) {
		case 0:
			if (element instanceof Span) element.append(randomText(random));
			else if (element instanceof TextBlock) element.append(randomSpan(random));
			return;
		case 1:
			if (element !== root) element.hidden = !element.hidden;
			return;
		case 2:
			if (element !== root && !(element instanceof Span)) element.remove();
			return;
		case 3:
			if (boxes.length > 0) random.pick(boxes).append(randomTree(random, 2));
			return;
		case 4:
			if (element instanceof Box) element.style.paddingLeft = random.int(0, 2);
			return;
		case 5:
			if (element instanceof TextBlock) element.style.width = random.chance(0.5) ? undefined : random.int(1, 12);
			return;
		default:
			if (element instanceof Span) element.style.color = random.pick(COLORS);
	}
}

function renderRandomElement(random: Random, root: Element): void {
	const elements = elementsOf(root).filter((element) => !(element instanceof Span));
	const element = random.pick(elements);
	const placed = element.getBoundingClientRect().width;
	const width = placed > 0 && random.chance(0.5) ? placed : random.int(1, 50);
	assert.deepStrictEqual(renderElementToAnsiLines(element, width), renderElementToAnsiLines(copyOf(element), width));
}

describe("renderElementToAnsiLines on random trees in a document", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("leaves every frame as a layout from scratch paints it, with renders of random elements between frames", () => {
		const random = createRandom(0x51ab);
		for (let tree = 0; tree < 300; tree++) {
			const columns = random.int(1, 40);
			const rows = random.int(1, 20);
			const root = randomTree(random, 0);
			const { document, paint } = createDocument(columns, rows);
			const view = random.chance(0.5) ? new ScrollView() : undefined;
			if (view) {
				Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
				view.append(root);
				view.scrollTop = random.int(0, 10);
				document.root.append(view);
			} else {
				root.style.flexGrow = 1;
				document.root.append(root);
			}
			for (let frame = 0; frame < 10; frame++) {
				const label = `tree ${tree} frame ${frame} at ${columns}x${rows}`;
				const painted = paint();
				const fresh = createDocument(columns, rows);
				const top = copyOf(view ?? root);
				fresh.document.root.append(top);
				assert.deepStrictEqual(painted, fresh.paint(), label);
				const rects = rectsOf(view ?? root);
				assert.deepStrictEqual(rects, rectsOf(top), label);

				for (let count = random.int(0, 2); count > 0; count--) renderRandomElement(random, root);
				assert.deepStrictEqual(rectsOf(view ?? root), rects, `${label}, before the next frame`);
				for (let count = random.int(0, 2); count > 0; count--) mutate(random, root);
				for (let count = random.int(0, 2); count > 0; count--) renderRandomElement(random, root);
			}
		}
	});
});
