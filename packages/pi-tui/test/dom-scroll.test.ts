import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { ScrollView as LegacyScrollView } from "../src/components/scroll-view.ts";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element, ScrollView, type ScrollStyle, type TextBlockStyle } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { hitTest } from "../src/dom/pointer.ts";
import { TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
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

function scrollView(style: Partial<ScrollStyle>, ...children: Element[]): ScrollView {
	const view = new ScrollView();
	Object.assign(view.style, style);
	view.append(...children);
	return view;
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
			{ height: 3, borderStyle: "solid", paddingLeft: 1, paddingRight: 1, scrollbarWidth: "none" },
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
		const view = scrollView({ height: 1 }, text("0123456789", { width: 10 }));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["0123456"]);
		assert.deepStrictEqual([view.scrollWidth, view.clientWidth], [10, 7]);

		view.scrollLeft = 3;
		assert.deepStrictEqual(render(), ["3456789"]);
	});

	it("paints its children, finds them under the pointer and reports their boxes where scrollLeft moves them", () => {
		const { document, render } = createDocument(6, 1);
		const blocks = ["aaaa", "bbbb", "cccc"].map((content) => text(content, { flexShrink: 0 }));
		const view = scrollView({ flexDirection: "row", height: 1, scrollbarWidth: "none" }, ...blocks);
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
		const view = scrollView({ flexDirection: "row", height: 1, scrollbarWidth: "none" }, ...blocks);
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
		const view = scrollView({ height: 3, scrollbarWidth: "none" }, ...rows);
		document.root.append(view);
		render();

		rows[4]!.scrollIntoView({ block: "end", inline: "end" });
		assert.deepStrictEqual([view.scrollLeft, view.scrollTop], [4, 2]);
		assert.deepStrictEqual(render(), ["222222", "333333", "444444"]);
	});

	describe("on TuiDomScreen", () => {
		before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
		after(() => resetCapabilitiesCache());

		it("selects and copies the text where scrollLeft moved it", async () => {
			const copied: string[] = [];
			const view = scrollView({ height: 1, scrollbarWidth: "none" }, text("alpha beta gamma delta", { width: 22 }));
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
			const view = scrollView({ width: 8, height: 2, scrollbarWidth: "none" }, lines);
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
