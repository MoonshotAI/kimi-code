import assert from "node:assert";
import { after, before, describe, it, type TestContext } from "node:test";
import { indexedColor } from "../src/colors.ts";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { paintDocument, renderElementToAnsiLines, TuiDocument } from "../src/dom/document.ts";
import {
	Box,
	type BoxStyle,
	type Element,
	ScrollView,
	type ScrollStyle,
	type TextBlockStyle,
} from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, hitTest, type PointerInput, scrollByWheel } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";
import { TestTui } from "./test-tui.ts";

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	let buffer = new CellBuffer(columns, rows);
	const render = (): string[] => {
		layoutDocument(document, columns, rows);
		buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render, buffer: () => buffer };
}

function text(content: string, style: Partial<TextBlockStyle> = {}): TextBlock {
	const block = new TextBlock(content);
	Object.assign(block.style, style);
	return block;
}

/** A view with the style and children; `bars: false` leaves out its scroll bars and the room for them. */
function scrollView({ bars, ...style }: Partial<ScrollStyle> & { bars?: false }, ...children: Element[]): ScrollView {
	const view = new ScrollView();
	Object.assign(view.style, style);
	if (bars === false) withoutScrollbars(view);
	view.append(...children);
	return view;
}

/** A popover at the top left corner of the document, `width` by `height`, that shows `children`. */
function shownPopover(document: TuiDocument, width: number, height: number, ...children: Element[]): Popover {
	const popover = new Popover();
	Object.assign(popover.style, { top: 0, left: 0, width, height });
	popover.append(...children);
	document.root.append(popover);
	popover.show();
	return popover;
}

function input(type: PointerInput["type"], x: number, y: number): PointerInput {
	return { type, x, y, button: type === "move" ? "none" : "left", shift: false, alt: false, ctrl: false };
}

/** Turns the wheel at a cell, `deltaX` columns across and `deltaY` rows down, and returns where the event went. */
function turn(pointer: DocumentPointer, x: number, y: number, deltaX: number, deltaY: number) {
	const input = { type: "wheel", x, y, button: "none", shift: false, alt: false, ctrl: false } as const;
	return pointer.handle({ ...input, wheelDeltaX: deltaX, wheelDelta: deltaY }, false);
}

/** Mounts `root` as the content of the primary scroll view of a TuiDomScreen `columns` by `rows`. */
async function mount(root: Box, columns: number, rows: number, options: ConstructorParameters<typeof TestTui>[2] = {}) {
	const tui = new TestTui(columns, rows, options);
	const mounted: DomComponent = { [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {} };
	tui.host.setLayoutRoot(new LegacyScrollView(mounted, { primary: true, scrollbar: "hidden" }));
	await tui.start();
	return tui;
}

describe("ScrollView scrolled sideways", () => {
	it("measures its content and the columns it shows as a browser does, and keeps scrollLeft in range", () => {
		const { document, render } = createDocument(12, 3);
		const view = scrollView(
			{ height: 3, borderStyle: "solid", paddingLeft: 1, paddingRight: 1, bars: false },
			text("0123456789abcdefghij", { width: 20 }),
		);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["┌──────────┐", "│ 01234567 │", "└──────────┘"]);
		assert.deepStrictEqual([view.scrollLeft, view.scrollWidth, view.clientWidth], [0, 22, 10]);

		view.scrollLeft = 5;
		assert.strictEqual(render()[1], "│ 56789abc │");
		view.scrollLeft = 99;
		assert.strictEqual(render()[1], "│ cdefghij │");
		assert.strictEqual(view.scrollLeft, 12);
		view.scrollLeft = -3;
		assert.strictEqual(render()[1], "│ 01234567 │");
		assert.strictEqual(view.scrollLeft, 0);
	});

	it("leaves the column it keeps for the scroll bar out of clientWidth, and shows no content there", () => {
		const { document, render } = createDocument(8, 1);
		const view = scrollView({ height: 1, scrollbarGutter: "stable" }, text("0123456789", { width: 10 }));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["0123456"]);
		assert.deepStrictEqual([view.scrollWidth, view.clientWidth], [10, 7]);

		view.scrollLeft = 3;
		assert.deepStrictEqual(render(), ["3456789"]);
	});

	it("paints its children, finds them under the pointer and reports their boxes where scrollLeft moves them", () => {
		const { document, render } = createDocument(6, 1);
		const blocks = ["aaaa", "bbbb", "cccc"].map((content) => text(content, { flexShrink: 0 }));
		const view = scrollView({ flexDirection: "row", height: 1, bars: false }, ...blocks);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["aaaabb"]);
		assert.strictEqual(view.scrollWidth, 12);

		view.scrollLeft = 3;
		assert.deepStrictEqual(render(), ["abbbbc"]);
		assert.deepStrictEqual(blocks[1]!.getBoundingClientRect(), { x: 1, y: 0, width: 4, height: 1 });
		assert.deepStrictEqual(
			[0, 1, 4, 5].map((x) => hitTest(document, x, 0)?.element),
			[blocks[0], blocks[1], blocks[1], blocks[2]],
		);
	});

	it("scrolls sideways to show an element, as little as it takes by default, now or after the next layout", () => {
		const { document, render } = createDocument(10, 1);
		const blocks = Array.from({ length: 6 }, (_, index) => text(`b${index}`, { width: 4, flexShrink: 0 }));
		const view = scrollView({ flexDirection: "row", height: 1, bars: false }, ...blocks);
		document.root.append(view);
		render();

		blocks[3]!.scrollIntoView();
		assert.strictEqual(view.scrollLeft, 6);
		blocks[1]!.scrollIntoView({ inline: "nearest" });
		assert.strictEqual(view.scrollLeft, 4);
		blocks[4]!.scrollIntoView({ inline: "center" });
		assert.strictEqual(view.scrollLeft, 13);
		blocks[2]!.scrollIntoView({ inline: "end" });
		assert.strictEqual(view.scrollLeft, 2);
		blocks[5]!.scrollIntoView({ inline: "start" });
		assert.strictEqual(view.scrollLeft, 14);
		assert.deepStrictEqual(render(), ["  b4  b5"]);

		const late = text("late", { width: 4, flexShrink: 0 });
		view.append(late);
		late.scrollIntoView({ inline: "start" });
		assert.deepStrictEqual(render(), ["  b5  late"]);
		assert.strictEqual(view.scrollLeft, 18);
	});

	it("scrolls both ways at once to show an element in a view that scrolls both ways", () => {
		const { document, render } = createDocument(6, 3);
		const rows = Array.from({ length: 5 }, (_, index) => text(`${index}`.repeat(9) + `${index}`, { width: 10 }));
		const view = scrollView({ height: 3, bars: false }, ...rows);
		document.root.append(view);
		render();

		rows[4]!.scrollIntoView({ block: "end", inline: "end" });
		assert.deepStrictEqual([view.scrollLeft, view.scrollTop], [4, 2]);
		assert.deepStrictEqual(render(), ["222222", "333333", "444444"]);
	});

	it("scrolls each view around an element in turn to show it", () => {
		const { document, render } = createDocument(10, 4);
		const target = text("target");
		const inner = scrollView({ height: 3, bars: false }, text("a\nb\nc\nd\ne"), target, text("f\ng"));
		const outer = scrollView({ height: 4, bars: false }, text("1\n2\n3\n4\n5"), inner, text("6\n7"));
		document.root.append(outer);
		render();
		target.scrollIntoView({ block: "nearest" });
		assert.deepStrictEqual([inner.scrollTop, outer.scrollTop], [3, 4]);
		assert.deepStrictEqual(render(), ["5", "d", "e", "target"]);
		target.scrollIntoView();
		assert.deepStrictEqual([inner.scrollTop, outer.scrollTop], [5, 5]);
		assert.strictEqual(render()[0], "target");
	});

	it("leaves alone a view that shows all of the view inside it, however tall the element in that is, as in Chrome", () => {
		const { document, render } = createDocument(10, 6);
		const tall = text("a\nb\nc\nd\ne\nf\ng\nh");
		const inner = scrollView({ height: 3, bars: false }, tall);
		const outer = scrollView({ height: 6, bars: false }, text("1\n2"), inner, text("3\n4\n5\n6\n7"));
		document.root.append(outer);
		render();
		tall.scrollIntoView({ block: "nearest" });
		assert.deepStrictEqual([inner.scrollTop, outer.scrollTop], [0, 0]);
		tall.scrollIntoView({ block: "end" });
		assert.deepStrictEqual([inner.scrollTop, outer.scrollTop], [5, 0]);
	});

	it("scrolls in the order it was asked to before a layout, so that the last to ask has its way", () => {
		const { document, render } = createDocument(10, 3);
		const field = new Box();
		field.focusable = true;
		field.style.height = 1;
		const late = text("late");
		const view = scrollView({ height: 3, bars: false }, field, text("a\nb\nc\nd"));
		document.root.append(view);
		field.focus();
		render();
		view.append(late);
		late.scrollIntoView();
		assert.deepStrictEqual(render(), ["c", "d", "late"]);

		const later = text("later");
		view.append(later);
		field.blur();
		later.scrollIntoView();
		field.focus();
		render();
		assert.strictEqual(view.scrollTop, 0);

		const last = text("last");
		view.append(last);
		field.blur();
		field.focus();
		last.scrollIntoView();
		assert.deepStrictEqual(render(), ["late", "later", "last"]);
	});

	describe("on TuiDomScreen", () => {
		before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
		after(() => resetCapabilitiesCache());

		it("selects and copies the text where scrollLeft moved it", async () => {
			const copied: string[] = [];
			const view = scrollView({ height: 1, bars: false }, text("alpha beta gamma delta", { width: 22 }));
			const root = new Box();
			root.append(view);
			const tui = await mount(root, 10, 2, {
				copySelection: async (copiedText) => {
					copied.push(copiedText);
					return true;
				},
			});
			view.scrollLeft = 6;
			assert.strictEqual((await tui.draw())[0], "beta gamma");

			for (const data of ["\x1b[<0;1;1M", "\x1b[<32;4;1M", "\x1b[<0;4;1m"]) tui.terminal.sendInput(data);
			await tui.draw();
			assert.deepStrictEqual(copied, ["beta"]);
			tui.stop();
		});

		it("shows the columns of a legacy component's lines that the view shows, and nothing beside the view", async () => {
			const lines = new AnsiComponentElement({
				render: () => ["0123456789abcdef", "\x1b[1mghijklmnopqrstuv\x1b[22m"],
				invalidate: () => {},
			});
			lines.style.width = 16;
			const view = scrollView({ width: 8, height: 2, bars: false }, lines);
			const root = new Box();
			root.style.flexDirection = "row";
			root.append(text("<"), view, text(">"));
			const tui = await mount(root, 12, 3);
			assert.deepStrictEqual((await tui.draw()).slice(0, 2), ["<01234567>", " ghijklmn"]);

			view.scrollLeft = 5;
			assert.deepStrictEqual((await tui.draw()).slice(0, 2), ["<56789abc>", " lmnopqrs"]);
			assert.deepStrictEqual(
				[0, 1, 8, 9].map((x) => tui.cell(x, 1).bold),
				[false, true, true, false],
			);
			tui.stop();
		});
	});
});

describe("scrollIntoView", () => {
	it("puts the top of the element at the top of the view by default, though the element shows already", () => {
		const { document, render } = createDocument(4, 3);
		const blocks = Array.from({ length: 6 }, (_, index) => text(`${index}`));
		const view = scrollView({ height: 3 }, ...blocks);
		document.root.append(view);
		render();
		blocks[1]!.scrollIntoView({ block: "nearest" });
		assert.strictEqual(view.scrollTop, 0);
		blocks[1]!.scrollIntoView();
		assert.strictEqual(view.scrollTop, 1);
		blocks[5]!.scrollIntoView();
		assert.strictEqual(view.scrollTop, 3);
		blocks[0]!.scrollIntoView({ inline: "nearest" });
		assert.strictEqual(view.scrollTop, 0);
	});
});

describe("ScrollView whose content does not fit", () => {
	const rows = (count: number, style: Partial<TextBlockStyle> = {}): TextBlock =>
		text(Array.from({ length: count }, (_, row) => `${row}`).join("\n"), style);

	it("shrinks the children that set flexShrink down to their minHeight, and then scrolls, as in Chrome", () => {
		const { document, render } = createDocument(10, 12);
		const head = rows(2);
		const body = scrollView({ flexShrink: 1, minHeight: 3 }, rows(8));
		const foot = rows(3);
		const panel = scrollView({ bars: false }, head, body, foot);
		document.root.append(panel);
		const laidOut = (height: number): number[] => {
			panel.style.height = height;
			render();
			const heights = [head, body, foot].map((child) => child.getBoundingClientRect().height);
			return [...heights, panel.scrollHeight - panel.clientHeight];
		};
		assert.deepStrictEqual(laidOut(12), [2, 7, 3, 0]);
		assert.deepStrictEqual(laidOut(8), [2, 3, 3, 0]);
		assert.deepStrictEqual(laidOut(6), [2, 3, 3, 2]);
		assert.deepStrictEqual(laidOut(12), [2, 7, 3, 0]);

		body.style.flexShrink = undefined;
		assert.deepStrictEqual(laidOut(8), [2, 8, 3, 5]);
		body.style.flexShrink = 1;
		assert.deepStrictEqual(laidOut(8), [2, 3, 3, 0]);
		body.remove();
		assert.deepStrictEqual([panel.scrollHeight, panel.clientHeight], [8, 8]);
		panel.style.height = 4;
		assert.deepStrictEqual([panel.scrollHeight, panel.clientHeight], [5, 4]);
	});

	it("does not stretch children that fit", () => {
		const { document, render } = createDocument(10, 12);
		const body = rows(4, { flexShrink: 1 });
		const panel = scrollView({ height: 10 }, rows(2), body);
		document.root.append(panel);
		render();
		assert.strictEqual(body.getBoundingClientRect().height, 4);
		assert.strictEqual(panel.scrollHeight, 10);
	});
});

describe("Text that does not wrap in a ScrollView whose overflowX is auto", () => {
	const LINE = "const total = items.reduce((sum, item) => sum + item.price, 0);";
	const PROSE = "a paragraph that wraps because it is made of many short words, one after another";
	const line = (style: Partial<TextBlockStyle> = {}) => text(LINE, { textWrap: "nowrap", ...style });
	const framed = { borderStyle: "solid", paddingLeft: 1, paddingRight: 1 } as const;

	function box(style: Partial<BoxStyle>, ...children: Element[]): Box {
		const element = new Box();
		Object.assign(element.style, style);
		element.append(...children);
		return element;
	}

	/** Shows the children in a view 30 columns wide without scroll bars, which scrolls sideways. */
	function show(style: Parameters<typeof scrollView>[0], ...children: Element[]) {
		const { document, render } = createDocument(30, 12);
		const view = scrollView({ overflowX: "auto", bars: false, ...style }, ...children);
		document.root.append(view);
		render();
		return { document, render, view };
	}

	it("can be scrolled to its end wherever it is in the view, as in Chrome", () => {
		// Chrome's scrollWidth is 2 less for a box with a frame in a column: the text runs out of it, over its frame.
		const cases: [name: string, style: Partial<ScrollStyle>, child: Element, scrollWidth: number, end: string][] = [
			["in the view", {}, line(), 63, "item.price, 0);"],
			["in a view that is a row", { flexDirection: "row" }, line(), 63, "item.price, 0);"],
			["in a view that lines up its children", { alignItems: "start" }, line(), 63, "item.price, 0);"],
			["in a column", {}, box({}, line()), 63, "item.price, 0);"],
			["in a column with a frame", {}, box(framed, line()), 67, "item.price, 0); │"],
			["in a row", {}, box({ flexDirection: "row" }, text("12 "), line()), 66, "item.price, 0);"],
			["with a flexBasis of 0", {}, box({ flexDirection: "row" }, line({ flexGrow: 1, flexBasis: 0 })), 63, "price, 0);"],
			["in a row that wraps", {}, box({ flexDirection: "row", flexWrap: "wrap" }, line()), 63, "price, 0);"],
			["in boxes in a row", { flexDirection: "row" }, box(framed, box(framed, line())), 71, "item.price, 0); │ │"],
		];
		for (const [name, style, child, scrollWidth, end] of cases) {
			const { render, view } = show(style, child);
			assert.deepStrictEqual([view.scrollWidth, view.clientWidth], [scrollWidth, 30], name);
			view.scrollLeft = 1000;
			assert.ok(
				render().some((row) => row.endsWith(end)),
				`${name}: ${render().join("\n")}`,
			);
			assert.strictEqual(view.scrollLeft, scrollWidth - 30, name);
		}
	});

	it("leaves text that wraps, text with an ellipsis and views inside at the width of the view", () => {
		const paragraph = text(PROSE);
		const cut = line({ textOverflow: "ellipsis" });
		const inner = scrollView({ overflowX: "auto", bars: false }, line());
		const others = [paragraph, cut, inner];
		const widths = () => others.map((element) => element.getBoundingClientRect().width);

		const beside = show({}, ...others);
		assert.strictEqual(beside.view.scrollWidth, 30);
		assert.deepStrictEqual(beside.render().slice(0, 5), [
			"a paragraph that wraps because",
			"it is made of many short",
			"words, one after another",
			"const total = items.reduce((s…",
			"const total = items.reduce((su",
		]);
		beside.view.append(line());
		beside.render();
		assert.deepStrictEqual([beside.view.scrollWidth, inner.scrollWidth, widths()], [63, 63, [30, 30, 30]]);

		// As in Chrome, where a box in a row is as wide as the line needs, and the rest of the box is laid out at that.
		for (const [flexDirection, width, height] of [
			["column", 26, 4],
			["row", 63, 2],
		] as const) {
			const { view } = show({ flexDirection }, box(framed, line(), ...others));
			assert.deepStrictEqual([view.scrollWidth, widths()], [67, [width, width, width]], flexDirection);
			assert.strictEqual(paragraph.getBoundingClientRect().height, height, flexDirection);
		}
	});

	it("shares a row with text that wraps: it keeps its width, and the other text at least 10 columns", () => {
		const widthsBeside = (nowrap: string): number[] => {
			const texts = [text(PROSE), text(nowrap, { textWrap: "nowrap" })];
			const { view } = show({}, box({ flexDirection: "row" }, ...texts));
			return [view.scrollWidth, ...texts.map((element) => element.getBoundingClientRect().width)];
		};
		// In Chrome the paragraph gets 20, 9 and 9 columns: it keeps at least its longest word.
		assert.deepStrictEqual(widthsBeside("0123456789"), [30, 20, 10]);
		assert.deepStrictEqual(widthsBeside("0123456789012345678901"), [32, 10, 22]);
		assert.deepStrictEqual(widthsBeside(LINE), [73, 10, 63]);
	});

	it("lets a maxWidth in a row cut it, and the text beside it", () => {
		const beside = text(PROSE, { flexGrow: 1, flexBasis: 0, maxWidth: 6 });
		const cut = line({ maxWidth: 15 });
		const { view } = show({}, box({ flexDirection: "row" }, beside, text("OK", { textWrap: "nowrap" }), cut));
		assert.deepStrictEqual([beside, cut].map((element) => element.getBoundingClientRect().width), [6, 15]);
		assert.strictEqual(view.scrollWidth, 30);
	});

	it("leaves the children of a row that wraps on the lines they fit on", () => {
		const items = ["1234567890", "2345678901", "3456789012", "4567890123"].map((value) =>
			text(value, { flexBasis: 0, flexGrow: 1 }),
		);
		const wrapping = box({ flexDirection: "row", flexWrap: "wrap" }, ...items, text("x", { textWrap: "nowrap" }));
		const { render, view } = show({}, wrapping);
		assert.deepStrictEqual(render().slice(0, 3), ["123456789023456789013456789012", `4567890123${" ".repeat(19)}x`, ""]);
		assert.strictEqual(view.scrollWidth, 30);
	});

	it("can be scrolled to in a view that the padding and borders of its boxes fill, as in Chrome", () => {
		const view = scrollView({ overflowX: "auto", bars: false }, box(framed, box(framed, line())));
		for (const columns of [8, 4, 1]) {
			const { document, render } = createDocument(columns, 5);
			document.root.append(view);
			render();
			assert.strictEqual(view.scrollWidth, 71);
			view.scrollLeft = 4;
			assert.strictEqual(render()[2], LINE.slice(0, columns), `${columns} columns`);
		}
	});

	it("gets a row for the scroll bar in a view without a height", () => {
		const { document, render } = createDocument(30, 5);
		const long = line();
		const view = scrollView({ overflowX: "auto" }, text("first"), long);
		document.root.append(view, text("after"));
		const bar = "━━━━━━━━━━━━━━────────────────";
		assert.deepStrictEqual(render(), ["first", LINE.slice(0, 30), bar, "after", ""]);
		assert.deepStrictEqual([view.scrollHeight, view.clientHeight], [2, 2]);
		view.style.flexDirection = "row";
		assert.deepStrictEqual(render().slice(1, 3), [`${"━".repeat(13)}${"─".repeat(17)}`, "after"]);
		view.style.flexDirection = "column";

		long.textContent = "short";
		assert.deepStrictEqual(render(), ["first", "short", "after", "", ""]);
	});

	it("keeps scrollWidth and scrollLeft right as the text and the rows change", () => {
		const row = () => box({ flexDirection: "row" }, text("1 ", { flexShrink: 0 }), line());
		const long = line();
		const rows = [row(), row()];
		const { render, view } = show({}, box(framed, long, ...rows), text(PROSE));
		const after = (change: () => void) => {
			change();
			view.scrollLeft = 1000;
			render();
			return [view.scrollWidth, view.scrollLeft];
		};
		assert.deepStrictEqual(after(() => {}), [69, 39]);
		assert.deepStrictEqual(after(() => long.append(" // 1234567")), [78, 48]);
		assert.deepStrictEqual(after(() => (long.textContent = "short")), [69, 39]);
		assert.deepStrictEqual(after(() => rows[0]!.remove()), [69, 39]);
		assert.deepStrictEqual(after(() => rows[1]!.remove()), [30, 0]);
		assert.deepStrictEqual(after(() => (long.textContent = LINE)), [67, 37]);
		assert.deepStrictEqual(after(() => (long.style.textOverflow = "ellipsis")), [30, 0]);
		assert.deepStrictEqual(after(() => (long.style.textOverflow = "clip")), [67, 37]);
		assert.deepStrictEqual(after(() => (long.style.textWrap = "wrap")), [30, 0]);
		assert.deepStrictEqual(after(() => (long.style.textWrap = "nowrap")), [67, 37]);
		assert.deepStrictEqual(after(() => (view.style.overflowX = "hidden")), [30, 0]);
		assert.deepStrictEqual(after(() => (view.style.overflowX = "auto")), [67, 37]);
	});

	it("lays the rows in a box out again when overflowX changes, or the box moves to another view", () => {
		const texts = [text("1234567 1234567 1234567 1234567"), text("0123456789012345", { textWrap: "nowrap" })];
		const rows = box({}, box({ flexDirection: "row" }, ...texts));
		const { document, render, view } = show({}, rows);
		const other = scrollView({ bars: false });
		document.root.append(other);
		const sizes = () => {
			render();
			return [...texts.map((element) => element.getBoundingClientRect().width), rows.getBoundingClientRect().height];
		};
		const [whole, cut] = [
			[14, 16, 4],
			[20, 10, 2],
		];
		assert.deepStrictEqual(sizes(), whole);
		view.style.overflowX = "hidden";
		assert.deepStrictEqual(sizes(), cut);
		view.style.overflowX = "auto";
		assert.deepStrictEqual(sizes(), whole);
		other.append(rows);
		assert.deepStrictEqual(sizes(), cut);
	});

	it("lets the text beside it wrap at the new width when the view gets narrower", () => {
		const paragraph = text("a paragraph that wraps to two rows");
		const { document, view } = show({}, box(framed, line(), paragraph));
		for (const columns of [30, 29]) {
			layoutDocument(document, columns, 12);
			assert.deepStrictEqual([view.scrollWidth, paragraph.getBoundingClientRect().width], [67, columns - 4]);
		}
	});

	it("is cut in a box rendered on its own, as outside the view, which stays as it was", () => {
		for (const [content, width] of [
			["short", 67],
			["short", 30],
			[PROSE, 40],
		] as const) {
			const build = () => {
				const beside = text(content);
				return { beside, around: box(framed, box(framed, line()), box({ flexDirection: "row" }, beside, line())) };
			};
			const { around, beside } = build();
			const { render } = show({}, around);
			const [shown, besideWidth] = [render(), beside.getBoundingClientRect().width];
			assert.deepStrictEqual(renderElementToAnsiLines(around, width), renderElementToAnsiLines(build().around, width));
			assert.deepStrictEqual([render(), beside.getBoundingClientRect().width], [shown, besideWidth], content);
		}
	});

	it("is cut in a view whose overflowX is hidden, and in a box or a block that sets its width", () => {
		const hidden = show({ overflowX: "hidden" }, box(framed, line()), box({ flexDirection: "row" }, text(PROSE), line()));
		assert.strictEqual(hidden.view.scrollWidth, 30);
		const sized = show({}, line({ width: 8 }), box({ width: 12 }, line()));
		assert.strictEqual(sized.view.scrollWidth, 30);
		sized.view.scrollLeft = 1;
		assert.strictEqual(sized.view.scrollLeft, 0);
	});

	it("leaves what is in a box that sets its width as it is outside the view", () => {
		const long = line();
		const inRow = [text(PROSE), line()];
		const fixed = box({ width: 14 }, box(framed, long));
		const { render, view } = show({}, fixed, box({ width: 20, flexDirection: "row" }, ...inRow), line());
		const inAuto = render();
		assert.deepStrictEqual(inAuto.slice(0, 3), ["┌────────────┐", "│ const tota │", "└────────────┘"]);
		view.style.overflowX = "hidden";
		assert.deepStrictEqual(render(), inAuto);

		view.style.overflowX = "auto";
		render();
		long.scrollIntoView({ inline: "end" });
		assert.strictEqual(view.scrollLeft, 0);
		delete fixed.style.width;
		render();
		assert.strictEqual(long.getBoundingClientRect().width, 63);
	});

	it("takes the pointer, and has the borders of its boxes around it, where it is scrolled to", () => {
		const long = line();
		const { document, render, view } = show({}, box(framed, long, text("short")));
		view.scrollLeft = 1000;
		assert.deepStrictEqual(render().slice(0, 4), [
			`${"─".repeat(29)}┐`,
			`${LINE.slice(35)} │`,
			`${" ".repeat(29)}│`,
			`${"─".repeat(29)}┘`,
		]);
		assert.strictEqual(hitTest(document, 27, 1)?.element, long);
	});

	it("is selected and copied where it is scrolled to, without the borders of the box around it", async () => {
		const copied: string[] = [];
		const view = scrollView({ overflowX: "auto", bars: false }, box(framed, line(), line()));
		const tui = await mount(box({}, view), 30, 5, {
			copySelection: async (copiedText) => {
				copied.push(copiedText);
				return true;
			},
		});
		view.scrollLeft = 1000;
		assert.strictEqual((await tui.draw())[1], `${LINE.slice(35)} │`);
		for (const data of ["\x1b[<0;24;2M", "\x1b[<32;30;3M", "\x1b[<0;30;3m"]) tui.terminal.sendInput(data);
		await tui.draw();
		assert.deepStrictEqual(copied, [`${LINE.slice(58)}\n${LINE}`]);
		view.hidden = true;
		assert.deepStrictEqual([view.clientWidth, view.clientHeight, view.scrollWidth, view.scrollHeight], [0, 0, 0, 0]);
		tui.stop();
	});
});

describe("The wheel over a ScrollView", () => {
	it("scrolls the view sideways where its overflowX is auto, and up and down unless its overflowY is hidden", () => {
		const { document, render } = createDocument(10, 4);
		const rows = Array.from({ length: 5 }, (_, index) => text(`row ${index} `.repeat(3), { width: 18 }));
		const view = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...rows);
		shownPopover(document, 8, 3, view);
		render();
		const pointer = new DocumentPointer(document);

		assert.strictEqual(turn(pointer, 1, 1, 3, 0), "document");
		assert.strictEqual(view.scrollLeft, 0);
		view.style.overflowX = "auto";
		render();
		turn(pointer, 1, 1, 3, 0);
		assert.strictEqual(view.scrollLeft, 3);
		assert.deepStrictEqual(render().slice(0, 3), [" 0 row 0", " 1 row 1", " 2 row 2"]);
		turn(pointer, 1, 1, 0, 1);
		assert.strictEqual(view.scrollTop, 1);

		view.style.overflowY = "hidden";
		render();
		turn(pointer, 1, 1, 0, 1);
		assert.deepStrictEqual([view.scrollLeft, view.scrollTop], [3, 1]);
	});

	it("goes to the closest view that can scroll the way it turns, which keeps all of the turn, as in Chrome", () => {
		const { document, render } = createDocument(10, 5);
		const lines = ["a0", "a1", "a2", "a3", "a4"].map((row) => text(row));
		const inner = scrollView({ height: 2, bars: false }, ...lines);
		const strip = scrollView(
			{ height: 1, overflowX: "auto", overflowY: "hidden", bars: false },
			text("s".repeat(20), { width: 20 }),
		);
		const wide = Array.from({ length: 4 }, (_, index) => text(`${index}`.repeat(16), { width: 16 }));
		const outerStyle = { flexGrow: 1, flexBasis: 0, overflowX: "auto", bars: false } as const;
		const outer = scrollView(outerStyle, inner, strip, ...wide);
		shownPopover(document, 8, 4, outer);
		render();
		const pointer = new DocumentPointer(document);
		const positions = () => [outer, inner, strip].map((view) => [view.scrollLeft, view.scrollTop]);
		const wheel = (x: number, y: number, deltaX: number, deltaY: number) => {
			turn(pointer, x, y, deltaX, deltaY);
			render();
		};

		// The inner view scrolls only up and down, so a sideways turn over it scrolls the outer one.
		wheel(1, 0, 3, 0);
		assert.deepStrictEqual(positions(), [[3, 0], [0, 0], [0, 0]]);
		wheel(1, 0, 0, 2);
		assert.deepStrictEqual(positions(), [[3, 0], [0, 2], [0, 0]]);
		// The inner view has one row left: it scrolls that far, and the rest of the turn is lost.
		wheel(1, 0, 0, 5);
		assert.deepStrictEqual(positions(), [[3, 0], [0, 3], [0, 0]]);
		wheel(1, 0, 0, 1);
		assert.deepStrictEqual(positions(), [[3, 1], [0, 3], [0, 0]]);
		// The strip, on row 1 now, scrolls only sideways.
		wheel(1, 1, 0, 1);
		assert.deepStrictEqual(positions(), [[3, 2], [0, 3], [0, 0]]);
		wheel(1, 0, 2, 0);
		assert.deepStrictEqual(positions(), [[3, 2], [0, 3], [2, 0]]);
	});

	it("keeps a turn either way in a view whose overscrollBehavior is contain, though it cannot scroll that way", () => {
		const { document, render } = createDocument(10, 4);
		const inner = scrollView(
			{ height: 2, bars: false, overscrollBehavior: "contain" },
			...["a0", "a1", "a2"].map((row) => text(row)),
		);
		const outer = scrollView(
			{ flexGrow: 1, flexBasis: 0, overflowX: "auto", bars: false },
			inner,
			text("w".repeat(16), { width: 16 }),
		);
		shownPopover(document, 8, 3, outer);
		render();
		const pointer = new DocumentPointer(document);

		turn(pointer, 1, 0, 3, 0);
		render();
		assert.deepStrictEqual([outer.scrollLeft, inner.scrollLeft], [0, 0]);
		inner.style.overscrollBehavior = "auto";
		render();
		turn(pointer, 1, 0, 3, 0);
		assert.strictEqual(outer.scrollLeft, 3);
	});

	it("tells the listeners the columns and the rows of the turn, and scrolls nothing when one cancels it", () => {
		const { document, render } = createDocument(10, 4);
		const view = scrollView(
			{ flexGrow: 1, flexBasis: 0, overflowX: "auto", bars: false },
			...Array.from({ length: 5 }, () => text("x".repeat(16), { width: 16 })),
		);
		shownPopover(document, 8, 3, view);
		render();
		const pointer = new DocumentPointer(document);
		const turns: number[][] = [];
		view.addEventListener("wheel", (event) => turns.push([event.deltaX, event.deltaY]));
		turn(pointer, 1, 1, -2, 0);
		turn(pointer, 1, 1, 4, 0);
		turn(pointer, 1, 1, 0, 1);
		assert.deepStrictEqual(turns, [[-2, 0], [4, 0], [0, 1]]);
		assert.deepStrictEqual([view.scrollLeft, view.scrollTop], [4, 1]);

		view.addEventListener("wheel", (event) => event.preventDefault());
		turn(pointer, 1, 1, 1, 0);
		assert.strictEqual(view.scrollLeft, 4);
	});

	it("scrolls the document's scrolling element sideways when nothing in the popover takes the turn", () => {
		const { document, render } = createDocument(10, 6);
		const lines = ["a0", "a1", "a2"].map((row) => text(row));
		const view = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...lines);
		shownPopover(document, 6, 2, view);
		const page = scrollView(
			{ flexGrow: 1, flexBasis: 0, overflowX: "auto", bars: false },
			...Array.from({ length: 8 }, () => text("p".repeat(20), { width: 20 })),
		);
		document.root.append(page);
		document.scrollingElement = page;
		render();

		assert.strictEqual(scrollByWheel(document, view, view.parentElement!, 3, 0), true);
		assert.strictEqual(page.scrollLeft, 3);
		assert.strictEqual(scrollByWheel(document, view, view.parentElement!, -5, 0), true);
		assert.strictEqual(scrollByWheel(document, view, view.parentElement!, -5, 0), false);
		assert.strictEqual(page.scrollLeft, 0);
		page.style.overflowX = "hidden";
		assert.strictEqual(scrollByWheel(document, view, view.parentElement!, 3, 0), false);
		assert.strictEqual(page.scrollLeft, 0);
	});

	describe("on TuiDomScreen", () => {
		before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
		after(() => resetCapabilitiesCache());

		it("scrolls the legacy scroll views around an element of the page by as many rows as they have left", async () => {
			const blocks = Array.from({ length: 12 }, (_, index) => text(`row ${index}`));
			const root = new Box();
			root.append(...blocks);
			const tui = await mount(root, 10, 4);
			const page = tui.document.scrollingElement!;
			page.scrollTop = 5;
			await tui.draw();
			assert.strictEqual(page.scrollTop, 5);

			assert.strictEqual(scrollByWheel(tui.document, blocks[6]!, undefined, 0, -2), true);
			assert.strictEqual(page.scrollTop, 3);
			assert.strictEqual(scrollByWheel(tui.document, blocks[6]!, undefined, 4, 0), false);
			assert.strictEqual(scrollByWheel(tui.document, blocks[6]!, undefined, 0, -9), true);
			assert.strictEqual(page.scrollTop, 0);
			assert.strictEqual(scrollByWheel(tui.document, blocks[6]!, undefined, 0, -1), false);
			tui.stop();
		});

		it("scrolls the page to an element of it, or to the focus, and says how far the page scrolls", async () => {
			const blocks = Array.from({ length: 12 }, (_, index) => text(`row ${index}`));
			const field = new Box();
			field.focusable = true;
			field.style.height = 1;
			const view = scrollView({ height: 2, bars: false }, text("a\nb\nc"), field);
			const root = new Box();
			root.append(...blocks, view);
			const tui = await mount(root, 10, 4);
			const page = tui.document.scrollingElement!;
			await tui.draw();
			assert.deepStrictEqual([page.scrollHeight, page.clientHeight], [14, 4]);

			page.scrollTop = 8;
			blocks[9]!.scrollIntoView({ block: "nearest" });
			assert.strictEqual(page.scrollTop, 8);
			blocks[3]!.scrollIntoView();
			assert.deepStrictEqual(await tui.draw(), ["row 3", "row 4", "row 5", "row 6"]);

			field.focus();
			await tui.draw();
			assert.deepStrictEqual([page.scrollTop, view.scrollTop], [10, 2]);
			view.scrollTop = 0;
			await tui.draw();
			assert.strictEqual(view.scrollTop, 0);
			tui.stop();
		});
	});
});

describe("ScrollView scroll bars", () => {
	/** `count` rows of `width` columns, each its index and then letters. */
	function wideRows(count: number, width: number): TextBlock[] {
		const letters = "abcdefghijklmnopqrstuvwxyz";
		return Array.from({ length: count }, (_, index) => text(`${index}${letters}`.slice(0, width), { width }));
	}

	it("takes the last row for a bar across while the content is wider than the view, and shows one row less", () => {
		const { document, render, buffer } = createDocument(10, 4);
		const view = scrollView({ height: 4, overflowX: "auto" }, ...wideRows(2, 20));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["0abcdefghi", "1abcdefghi", "", "━━━━━─────"]);
		assert.deepStrictEqual([view.scrollWidth, view.clientWidth, view.clientHeight], [20, 10, 3]);
		const [thumb, track] = [buffer().fg[3 * 10], buffer().fg[3 * 10 + 9]];
		assert.deepStrictEqual([thumb, track], [cellColor(indexedColor(7)), cellColor(indexedColor(8))]);
		view.scrollLeft = 10;
		assert.deepStrictEqual(render(), ["jklmnopqrs", "jklmnopqrs", "", "─────━━━━━"]);

		view.replaceChildren(...wideRows(2, 10));
		assert.deepStrictEqual(render(), ["0abcdefghi", "1abcdefghi", "", ""]);
		assert.strictEqual(view.clientHeight, 4);
		view.replaceChildren(...wideRows(2, 20));
		view.style.overflowX = "hidden";
		assert.deepStrictEqual(render(), ["0abcdefghi", "1abcdefghi", "", ""]);
		assert.strictEqual(view.clientHeight, 4);
	});

	it("leaves the corner blank where the bars meet, and lets the content scroll a row further down", () => {
		const { document, render } = createDocument(10, 4);
		const rows = wideRows(6, 18);
		const view = scrollView({ height: 4, overflowX: "auto" }, ...rows);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["0abcdefgh┃", "1abcdefgh┃", "2abcdefgh│", "━━━━━────"]);
		assert.deepStrictEqual([hitTest(document, 1, 2)?.element, hitTest(document, 1, 3)?.element], [rows[2], view]);
		view.scrollTop = 9;
		assert.deepStrictEqual(render(), ["3abcdefgh│", "4abcdefgh┃", "5abcdefgh┃", "━━━━━────"]);
		assert.strictEqual(view.scrollTop, 3);
	});

	it("draws no bar, and keeps no column for one, down a view whose overflowY is hidden", () => {
		const { document, render } = createDocument(6, 3);
		const view = scrollView({ flexGrow: 1, flexBasis: 0, overflowY: "hidden" }, ...wideRows(9, 6));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["0abcde", "1abcde", "2abcde"]);
		assert.strictEqual(view.clientWidth, 6);
		view.style.scrollbarGutter = "stable";
		assert.deepStrictEqual(render(), ["0abcde", "1abcde", "2abcde"]);
	});

	it("keeps a column for the bar only while the content is taller than the view, or always when it is stable", () => {
		const { document, render } = createDocument(6, 3);
		const block = text("0123456789");
		const view = scrollView({ height: 2 }, block);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["012345", "6789", ""]);
		assert.deepStrictEqual([view.clientWidth, view.clientHeight], [6, 2]);

		// It fits in two rows without the bar, so the bar does not come though beside it the text would take three.
		block.textContent = "0123456789ab";
		assert.deepStrictEqual(render(), ["012345", "6789ab", ""]);
		block.textContent = "0123456789abc";
		assert.deepStrictEqual(render(), ["01234┃", "56789┃", ""]);
		assert.deepStrictEqual([view.clientWidth, view.scrollWidth, view.scrollHeight], [5, 5, 3]);

		block.textContent = "0123";
		assert.deepStrictEqual(render(), ["0123", "", ""]);
		assert.strictEqual(view.clientWidth, 6);
		view.style.scrollbarGutter = "stable";
		assert.deepStrictEqual(render(), ["0123", "", ""]);
		assert.strictEqual(view.clientWidth, 5);
	});

	it("keeps the column as children come, change and go, as a layout from scratch does", () => {
		const { document, render } = createDocument(5, 3);
		const blocks = Array.from({ length: 6 }, (_, index) => text(`${index}`));
		const view = scrollView({ height: 3 });
		document.root.append(view);
		const steps: readonly (() => void)[] = [
			() => view.append(...blocks.slice(0, 3)),
			() => view.append(...blocks.slice(3)),
			() => void (blocks[5]!.textContent = "567\n8"),
			() => void (blocks[0]!.textContent = "01234567"),
			() => blocks[1]!.remove(),
			() => view.replaceChildren(blocks[0]!, blocks[2]!),
			() => void (blocks[0]!.textContent = "0"),
		];
		for (const [index, step] of steps.entries()) {
			step();
			const fresh = createDocument(5, 3);
			const copies = view.children.map((child) => text((child as TextBlock).textContent));
			fresh.document.root.append(scrollView({ height: 3 }, ...copies));
			assert.deepStrictEqual(render(), fresh.render(), `step ${index}`);
		}
	});

	it("says that its content is at least as large as what shows of it", () => {
		const { document, render } = createDocument(8, 4);
		const view = scrollView({ height: 4, borderStyle: "solid", overflowX: "auto" }, text("a", { width: 1 }));
		document.root.append(view);
		render();
		assert.deepStrictEqual([view.scrollWidth, view.clientWidth], [6, 6]);
		assert.deepStrictEqual([view.scrollHeight, view.clientHeight], [2, 2]);
		view.hidden = true;
		render();
		assert.ok(view.scrollWidth >= view.clientWidth && view.scrollHeight >= view.clientHeight);
	});

	it("drags the thumb of a bar across, draws it solid while it is dragged, and jumps to a press on the track", () => {
		const { document, render } = createDocument(10, 4);
		const view = scrollView({ flexGrow: 1, flexBasis: 0, overflowX: "auto" }, ...wideRows(2, 20));
		shownPopover(document, 10, 3, view);
		const pointer = new DocumentPointer(document);
		assert.deepStrictEqual(render().slice(0, 3), ["0abcdefghi", "1abcdefghi", "━━━━━─────"]);
		pointer.handle(input("press", 1, 2), false);
		assert.deepStrictEqual(render()[2], "█████─────");
		pointer.handle(input("drag", 6, 2), false);
		assert.strictEqual(view.scrollLeft, 10);
		assert.deepStrictEqual(render().slice(0, 3), ["jklmnopqrs", "jklmnopqrs", "─────█████"]);
		pointer.handle(input("release", 6, 2), false);
		assert.deepStrictEqual(render()[2], "─────━━━━━");

		pointer.handle(input("press", 1, 2), false);
		pointer.handle(input("release", 1, 2), false);
		assert.strictEqual(view.scrollLeft, 0);
	});
});

describe("The wheel on TuiDomScreen", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	/**
	 * A TuiDomScreen 12 by 6 whose page shows 12 rows, with a popover 10 by 4 at its top left corner that shows
	 * `children`. Times the screen reads go on by `step` milliseconds each, from where `pause` left them.
	 */
	async function screenWith(t: TestContext, options: ConstructorParameters<typeof TestTui>[2], ...children: Element[]) {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const root = new Box();
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, width: 10, height: 4 });
		popover.append(...children);
		root.append(...Array.from({ length: 12 }, (_, index) => text(`page ${index}`)), popover);
		const tui = await mount(root, 12, 6, options);
		popover.show();
		await tui.draw();
		const page = tui.document.scrollingElement!;
		/** Sends a wheel report with button code `button` at a cell, 16 ms after the one before. */
		const wheel = async (button: number, x: number, y: number) => {
			now += 16;
			tui.terminal.sendInput(`\x1b[<${button};${x + 1};${y + 1}M`);
			await tui.draw();
		};
		const pause = (ms: number) => {
			now += ms;
		};
		return { tui, page, wheel, pause };
	}

	function strip(width: number): ScrollView {
		const style = { height: 1, overflowX: "auto", overflowY: "hidden", bars: false } as const;
		return scrollView(style, text("s".repeat(width), { width }));
	}

	it("scrolls sideways a column for each report of the sideways wheel, and two with Shift and the wheel", async (t) => {
		const view = strip(60);
		const { tui, wheel } = await screenWith(t, {}, view);
		const columns: number[] = [];
		const turns: string[] = [];
		view.addEventListener("wheel", (event) => turns.push(`${event.deltaX},${event.deltaY},${event.shiftKey}`));
		for (const button of [67, 67, 66, 69, 68, 71, 75, 77]) {
			await wheel(button, 1, 0);
			columns.push(view.scrollLeft);
		}
		// Right, right, left, Shift and down, Shift and up, Shift and right, Alt and right, Alt and Shift and down.
		assert.deepStrictEqual(columns, [1, 2, 1, 3, 1, 2, 7, 17]);
		assert.deepStrictEqual(turns.slice(2, 5), ["-1,0,false", "2,0,true", "-2,0,true"]);
		tui.stop();
	});

	it("drops the sideways wheel over the page, which scrolls up and down from the next turn", async (t) => {
		const { tui, page, wheel } = await screenWith(t, {});
		const rows: number[] = [];
		for (const button of [67, 65, 65, 66, 65]) {
			await wheel(button, 1, 5);
			rows.push(page.scrollTop);
		}
		assert.deepStrictEqual(rows, [0, 1, 2, 2, 3]);
		tui.stop();
	});

	it("scrolls the page up and down with Shift and the wheel over it, as far as without Shift", async (t) => {
		const { tui, page, wheel, pause } = await screenWith(t, { wheelScrollLines: 2 });
		const rows: number[] = [];
		for (const button of [69, 65]) {
			await wheel(button, 1, 5);
			rows.push(page.scrollTop);
		}
		pause(250);
		for (const button of [68, 64]) {
			await wheel(button, 1, 5);
			rows.push(page.scrollTop);
		}
		assert.deepStrictEqual(rows, [2, 4, 2, 0]);
		tui.stop();
	});

	it("scrolls a view only sideways with Shift and the wheel, and nothing once the view is at its edge", async (t) => {
		const sideways = strip(14);
		const rows = Array.from({ length: 10 }, (_, index) => (index === 1 ? sideways : text(`row ${index}`)));
		const outer = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...rows);
		const { tui, page, wheel, pause } = await screenWith(t, {}, outer);
		const scrolled: number[][] = [];
		const turn = async (button: number) => {
			await wheel(button, 1, 1);
			scrolled.push([sideways.scrollLeft, outer.scrollTop, page.scrollTop]);
		};
		for (const button of [69, 69, 69]) await turn(button);
		// The wheel rests, and starts again over the view at its right edge.
		pause(250);
		for (const button of [69, 69]) await turn(button);
		assert.deepStrictEqual(scrolled, [
			[2, 0, 0],
			[4, 0, 0],
			[4, 0, 0],
			[4, 0, 0],
			[4, 0, 0],
		]);
		tui.stop();
	});

	it("keeps a dominant run of turns steady against stray cross-axis wobble, and breaks out on sustained vertical intent", async (t) => {
		const sideways = strip(40);
		const rows = Array.from({ length: 10 }, (_, index) => (index === 3 ? sideways : text(`row ${index}`)));
		const outer = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...rows);
		const { tui, wheel, pause } = await screenWith(t, {}, outer);

		// The wheel goes down over row 1 of the popover, and the sideways view slides past under it, while the terminal
		// sends a few sideways reports among the others, as it does for a swipe that is not quite straight.
		for (const button of [65, 67, 65, 67, 67, 65, 67, 65]) await wheel(button, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [4, 0]);

		pause(250);
		for (const button of [64, 64, 67]) await wheel(button, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [2, 0]);
		pause(250);
		for (const button of [...Array<number>(10).fill(67), 65, 67]) await wheel(button, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [2, 11]);
		pause(250);
		for (const button of [...Array<number>(10).fill(67), 65, 65, 65]) await wheel(button, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [3, 21]);
		tui.stop();
	});

	it("holds horizontal latch against isolated edge drift while letting a second vertical turn scroll, and chains nested views unless contained", async (t) => {
		const inner = scrollView(
			{ height: 1, overflowX: "auto", bars: false },
			...Array.from({ length: 3 }, (_, index) => text(`${index}${"i".repeat(12)}`, { width: 13 })),
		);
		const wide = scrollView(
			{ height: 2, overflowX: "auto", overflowY: "hidden", bars: false },
			inner,
			text("w".repeat(16), { width: 16 }),
		);
		const rows = Array.from({ length: 10 }, (_, index) => (index === 1 ? wide : text(`row ${index}`)));
		const outer = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...rows);
		const { tui, wheel, pause } = await screenWith(t, {}, outer);

		for (let step = 0; step < 20; step++) await wheel(67, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft, outer.scrollTop], [3, 6, 0]);
		await wheel(65, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft, inner.scrollTop], [3, 6, 0]);
		await wheel(65, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft, inner.scrollTop], [3, 6, 1]);

		pause(250);
		inner.style.overscrollBehavior = "contain";
		for (let step = 0; step < 15; step++) await wheel(66, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft], [0, 6]);
		await wheel(65, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft, inner.scrollTop], [0, 6, 1]);
		await wheel(65, 1, 1);
		assert.deepStrictEqual([inner.scrollLeft, wide.scrollLeft, inner.scrollTop], [0, 6, 2]);
		tui.stop();
	});

	it("treats Shift and the wheel over a sideways view as explicit sideways scrolling even right after vertical scrolling", async (t) => {
		const sideways = strip(14);
		const rows = Array.from({ length: 10 }, (_, index) => (index === 2 ? sideways : text(`row ${index}`)));
		const outer = scrollView({ flexGrow: 1, flexBasis: 0, bars: false }, ...rows);
		const { tui, wheel } = await screenWith(t, {}, outer);

		// Scroll down one row so sideways sits under (1, 1), then press Shift+wheel within 16 ms.
		await wheel(65, 1, 1);
		await wheel(69, 1, 1);
		await wheel(69, 1, 1);
		await wheel(69, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [1, 4]);
		// Releasing Shift at the edge immediately scrolls vertically on the next turn.
		await wheel(65, 1, 1);
		assert.deepStrictEqual([outer.scrollTop, sideways.scrollLeft], [2, 4]);
		tui.stop();
	});

	it("speeds sideways turns up on their own, as it speeds up the others", async (t) => {
		const ssh = process.env["SSH_CONNECTION"];
		process.env["SSH_CONNECTION"] = "test";
		t.after(() => {
			if (ssh === undefined) delete process.env["SSH_CONNECTION"];
			else process.env["SSH_CONNECTION"] = ssh;
		});
		const view = strip(80);
		const { tui, wheel, pause } = await screenWith(t, { wheelScrollLines: "auto" }, view);
		const columns: number[] = [];
		for (const button of [67, 67, 67]) {
			await wheel(button, 1, 0);
			columns.push(view.scrollLeft);
		}
		pause(250);
		for (const button of [69, 69, 69]) {
			await wheel(button, 1, 0);
			columns.push(view.scrollLeft);
		}
		// 16 ms apart, turns after the first speed up to 6 rows each, so to 6 columns, and 12 with Shift.
		assert.deepStrictEqual(columns, [1, 7, 13, 15, 27, 39]);
		tui.stop();
	});
});

describe("A gesture of the wheel over nested ScrollViews", () => {
	function nested(t: TestContext) {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const { document, render } = createDocument(10, 4);
		const rows = (name: string, count: number) => Array.from({ length: count }, (_, index) => text(`${name}${index}`));
		const inner = scrollView({ height: 2, flexShrink: 0, bars: false }, ...rows("i", 6));
		const outer = scrollView(
			{ flexGrow: 1, flexBasis: 0, bars: false },
			...rows("head", 2),
			inner,
			...rows("tail", 9),
		);
		shownPopover(document, 8, 4, outer);
		render();
		const pointer = new DocumentPointer(document);
		const wheel = (after: number, delta = 1, x = 1, y = 0) => {
			now += after;
			turn(pointer, x, y, 0, delta);
			render();
			return [outer.scrollTop, inner.scrollTop];
		};
		return { inner, outer, pointer, render, wheel };
	}

	it("stays with the view it scrolled first until it pauses, turns back or the pointer moves", (t) => {
		const { inner, outer, pointer, render, wheel } = nested(t);
		assert.deepStrictEqual(wheel(0), [1, 0]);
		assert.deepStrictEqual(wheel(200), [2, 0]);
		assert.deepStrictEqual(wheel(200), [3, 0]);
		assert.deepStrictEqual(wheel(201), [3, 1]);
		assert.deepStrictEqual(wheel(16, 1, 1, 3), [4, 1]);
		assert.deepStrictEqual(wheel(16, -1, 1, 3), [3, 1]);
		assert.deepStrictEqual(wheel(16, -1, 1, 0), [3, 0]);

		outer.scrollTop = 0;
		inner.scrollTop = 0;
		render();
		assert.deepStrictEqual(wheel(300), [1, 0]);
		assert.deepStrictEqual(wheel(50), [2, 0]);
		pointer.handle(input("move", 2, 0), false);
		pointer.handle(input("move", 1, 0), false);
		assert.deepStrictEqual(wheel(50), [2, 1]);

		outer.scrollTop = 0;
		inner.scrollTop = 0;
		render();
		assert.deepStrictEqual(wheel(300), [1, 0]);
		assert.deepStrictEqual(wheel(50), [2, 0]);
		pointer.leave();
		assert.deepStrictEqual(wheel(50), [2, 1]);
	});

	it("leaves a view that is at its end, hidden or removed for the one under the pointer", (t) => {
		const { inner, outer, render, wheel } = nested(t);
		assert.deepStrictEqual(wheel(0, 2), [2, 0]);
		outer.scrollTop = 99;
		render();
		assert.strictEqual(outer.scrollTop, 9);
		outer.scrollTop = 2;
		render();
		assert.deepStrictEqual(wheel(201, 9), [2, 4]);
		// The inner view is at its end, so the outer one goes on.
		assert.deepStrictEqual(wheel(16, 1), [3, 4]);

		inner.scrollTop = 0;
		render();
		assert.deepStrictEqual(wheel(201), [3, 1]);
		inner.hidden = true;
		render();
		assert.deepStrictEqual(wheel(16), [4, 1]);
		inner.hidden = false;
		outer.scrollTop = 2;
		render();
		assert.deepStrictEqual(wheel(201), [2, 2]);
		inner.remove();
		render();
		assert.deepStrictEqual(wheel(16), [3, 2]);
	});
});

describe("A gesture of the wheel on TuiDomScreen", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("goes on scrolling the page when a ScrollView of the document slides under the pointer", async (t) => {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const inner = scrollView({ height: 3, flexShrink: 0, bars: false });
		inner.append(...Array.from({ length: 9 }, (_, index) => text(`inner ${index}`)));
		const root = new Box();
		root.append(text("head 0"), text("head 1"), inner, ...Array.from({ length: 12 }, (_, index) => text(`tail ${index}`)));
		const tui = await mount(root, 12, 5, { wheelScrollLines: 1 });
		const page = tui.document.scrollingElement!;
		const wheel = async (after: number) => {
			now += after;
			tui.terminal.sendInput("\x1b[<65;2;1M");
			await tui.draw();
			return [page.scrollTop, inner.scrollTop];
		};
		page.scrollTop = 0;
		await tui.draw();
		assert.deepStrictEqual(await wheel(0), [1, 0]);
		assert.deepStrictEqual(await wheel(100), [2, 0]);
		assert.deepStrictEqual(await wheel(100), [3, 0]);
		assert.deepStrictEqual(await wheel(201), [3, 1]);
		assert.deepStrictEqual(await wheel(100), [3, 2]);
		tui.stop();
	});

	it("ends the wheel latch when the pointer moves away and back or leaves the terminal", async (t) => {
		let now = 1000;
		t.mock.method(performance, "now", () => now);
		const inner = scrollView({ height: 3, flexShrink: 0, scrollbarWidth: "none" });
		inner.append(...Array.from({ length: 9 }, (_, index) => text(`inner ${index}`)));
		const root = new Box();
		root.append(text("head 0"), text("head 1"), inner, ...Array.from({ length: 12 }, (_, index) => text(`tail ${index}`)));
		const tui = await mount(root, 12, 5, { wheelScrollLines: 1 });
		const page = tui.document.scrollingElement!;
		const wheel = async (after: number) => {
			now += after;
			tui.terminal.sendInput("\x1b[<65;2;1M");
			await tui.draw();
			return [page.scrollTop, inner.scrollTop];
		};
		page.scrollTop = 0;
		await tui.draw();

		assert.deepStrictEqual(await wheel(0), [1, 0]);
		assert.deepStrictEqual(await wheel(50), [2, 0]);
		tui.terminal.sendInput("\x1b[<35;5;2M");
		tui.terminal.sendInput("\x1b[<35;2;1M");
		assert.deepStrictEqual(await wheel(50), [2, 1]);

		page.scrollTop = 0;
		inner.scrollTop = 0;
		await tui.draw();
		assert.deepStrictEqual(await wheel(300), [1, 0]);
		assert.deepStrictEqual(await wheel(50), [2, 0]);
		tui.terminal.sendInput("\x1b[O");
		assert.deepStrictEqual(await wheel(50), [2, 1]);
		tui.stop();
	});
});
