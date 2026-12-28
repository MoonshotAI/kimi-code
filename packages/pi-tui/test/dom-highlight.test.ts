import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { AnsiComponentElement } from "../src/dom/ansi-component-element.ts";
import { CellAttr, CellBuffer } from "../src/dom/cell-buffer.ts";
import { endDocumentFrame, paintTree, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element, ScrollView } from "../src/dom/element.ts";
import { type HighlightRange, paintHighlights, setHighlights } from "../src/dom/highlight.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { TextBlock } from "../src/dom/text.ts";
import { encodeKitty, resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

function createDocument() {
	const document = new TuiDocument({ requestRender: () => {} });
	const paint = (columns: number, rows: number): CellBuffer => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintTree(document, buffer, []);
		paintHighlights(document, buffer);
		endDocumentFrame(document);
		return buffer;
	};
	return { document, paint };
}

function cellsWith(buffer: CellBuffer, attrs: number): string[] {
	const rows: string[] = [];
	for (let y = 0; y < buffer.height; y++) {
		let row = "";
		for (let x = 0; x < buffer.width; x++) row += (buffer.attrs[y * buffer.width + x]! & attrs) === attrs ? "^" : " ";
		rows.push(row.trimEnd());
	}
	return rows;
}

function text(range: Omit<HighlightRange, "line" | "attrs">, attrs: number = CellAttr.Underline): HighlightRange {
	return { line: -1, ...range, attrs };
}

describe("search highlights", () => {
	before(() => setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("paints the text of a TextBlock where it shows, as it moves and wraps again", () => {
		const { document, paint } = createDocument();
		const above = new TextBlock("intro");
		const block = new TextBlock("alpha needle beta");
		document.root.append(above, block);
		setHighlights(document, new Map<Element, HighlightRange[]>([[block, [text({ start: 6, end: 12 })]]]));

		let buffer = paint(30, 5);
		assert.deepStrictEqual(buffer.rowText(1).trimEnd(), "alpha needle beta");
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["", "      ^^^^^^", "", "", ""]);

		above.textContent = "intro\nmore";
		buffer = paint(30, 5);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["", "", "      ^^^^^^", "", ""]);

		buffer = paint(8, 5);
		assert.deepStrictEqual(
			[2, 3, 4].map((y) => buffer.rowText(y).trimEnd()),
			["alpha", "needle", "beta"],
		);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["", "", "", "^^^^^^", ""]);
	});

	it("follows the text of a scroll view as it scrolls, and paints none of it outside the view", () => {
		const { document, paint } = createDocument();
		const view = new ScrollView();
		Object.assign(view.style, { height: 2 });
		withoutScrollbars(view);
		const blocks = ["one", "two", "three needle", "four"].map((line) => new TextBlock(line));
		view.append(...blocks);
		document.root.append(view);
		setHighlights(
			document,
			new Map<Element, HighlightRange[]>([[blocks[2]!, [text({ start: 6, end: 12 }, CellAttr.Bold | CellAttr.Inverse)]]]),
		);

		let buffer = paint(20, 3);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Inverse), ["", "", ""]);
		view.scrollTop = 2;
		buffer = paint(20, 3);
		assert.deepStrictEqual(buffer.rowText(0).trimEnd(), "three needle");
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Bold | CellAttr.Inverse), ["      ^^^^^^", "", ""]);
	});

	it("paints each of many ranges where a view shows them, from a range that starts above it", () => {
		const { document, paint } = createDocument();
		const textView = new ScrollView();
		const linesView = new ScrollView();
		for (const view of [textView, linesView]) withoutScrollbars(view).style.height = 3;
		const block = new TextBlock("aa bb\ncc dd\nee ff\ngg hh hh");
		const legacy = new AnsiComponentElement({ render: () => ["aa bb", "cc dd", "ee ff", "gg hh hh"], invalidate: () => {} });
		textView.append(block);
		linesView.append(legacy);
		document.root.append(textView, linesView);
		const current = CellAttr.Bold | CellAttr.Inverse;
		const line = (line: number, start: number, end: number, attrs: number = CellAttr.Underline): HighlightRange => ({
			line,
			start,
			end,
			attrs,
		});
		setHighlights(
			document,
			new Map<Element, HighlightRange[]>([
				[
					block,
					[
						text({ start: 0, end: 2 }),
						text({ start: 3, end: 7 }),
						text({ start: 9, end: 11 }, current),
						text({ start: 21, end: 23 }),
						text({ start: 24, end: 26 }),
					],
				],
				[legacy, [line(0, 0, 2), line(1, 0, 1), line(1, 3, 5, current), line(3, 3, 5), line(3, 6, 8)]],
			]),
		);
		textView.scrollTop = 1;
		linesView.scrollTop = 1;

		const buffer = paint(10, 6);
		assert.deepStrictEqual(
			[0, 1, 2].map((y) => buffer.rowText(y).trimEnd()),
			["cc dd", "ee ff", "gg hh hh"],
		);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["^", "", "   ^^ ^^", "^", "", "   ^^ ^^"]);
		assert.deepStrictEqual(cellsWith(buffer, current), ["   ^^", "", "", "   ^^", "", ""]);
	});

	it("paints columns of the lines a legacy component shows, and never an image line", () => {
		const { document, paint } = createDocument();
		let lines = ["one needle", "two needle"];
		const legacy = new AnsiComponentElement({ render: () => lines, invalidate: () => {} });
		document.root.append(legacy);
		const range: HighlightRange = { line: 1, start: 4, end: 10, attrs: CellAttr.Underline };
		setHighlights(document, new Map<Element, HighlightRange[]>([[legacy, [range]]]));

		let buffer = paint(20, 3);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["", "    ^^^^^^", ""]);
		lines = ["one needle", encodeKitty("AAAA", { columns: 4, rows: 1 })];
		buffer = paint(20, 3);
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["", "", ""]);
	});

	it("leaves the cells of its text that an element painted later covers, such as an absolutely positioned one", () => {
		const { document, paint } = createDocument();
		const block = new TextBlock("alpha needle beta");
		const cover = new TextBlock("[x]");
		Object.assign(cover.style, { position: "absolute", top: 0, left: 8 });
		document.root.append(block, cover);
		setHighlights(document, new Map<Element, HighlightRange[]>([[block, [text({ start: 6, end: 12 })]]]));

		const buffer = paint(20, 1);
		assert.deepStrictEqual(buffer.rowText(0).trimEnd(), "alpha ne[x]e beta");
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["      ^^   ^"]);
	});

	it("keeps the colors of the text and stops where an ellipsis cuts it", () => {
		const { document, paint } = createDocument();
		const block = new TextBlock("alpha needle");
		Object.assign(block.style, { textWrap: "nowrap", textOverflow: "ellipsis", color: { kind: "indexed", index: 1 } });
		document.root.append(block);
		setHighlights(document, new Map<Element, HighlightRange[]>([[block, [text({ start: 6, end: 12 })]]]));

		const buffer = paint(8, 1);
		assert.deepStrictEqual(buffer.rowText(0), "alpha n…");
		assert.deepStrictEqual(cellsWith(buffer, CellAttr.Underline), ["      ^"]);
		assert.strictEqual(buffer.fg[6], buffer.fg[0]);

		setHighlights(document, undefined);
		assert.deepStrictEqual(cellsWith(paint(8, 1), CellAttr.Underline), [""]);
	});
});
