import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type BoxStyle, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { TextBlock } from "../src/dom/text.ts";

function screen(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const paint = (): string[] => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, row) => buffer.rowText(row));
	};
	return { document, paint };
}

function box(style: BoxStyle, ...children: (Box | TextBlock)[]): Box {
	const element = new Box();
	Object.assign(element.style, style);
	element.append(...children);
	return element;
}

function text(content: string, style: TextBlock["style"] = {}): TextBlock {
	const block = new TextBlock(content);
	Object.assign(block.style, style);
	return block;
}

describe("justifyContent", () => {
	it('packs the children of a column at the end of its content box with "end", and at the start by default', () => {
		const { document, paint } = screen(4, 5);
		const column = box({ height: 5, paddingBottom: 1 }, text("a"), text("b"));
		document.root.append(column);
		assert.deepStrictEqual(paint(), ["a   ", "b   ", "    ", "    ", "    "]);
		column.style.justifyContent = "end";
		assert.deepStrictEqual(paint(), ["    ", "    ", "a   ", "b   ", "    "]);
	});

	it("cuts off the start of children that do not fit and do not shrink, and shrinks the others to fit", () => {
		const { document, paint } = screen(3, 3);
		const lines = text("1\n2\n3\n4", { flexShrink: 0 });
		const clip = box({ height: 2, justifyContent: "end" }, lines);
		document.root.append(clip, text("x"));
		assert.deepStrictEqual(paint(), ["3  ", "4  ", "x  "]);
		lines.style.flexShrink = 1;
		assert.deepStrictEqual(paint(), ["1  ", "2  ", "x  "]);
	});

	it("moves every child when one before them changes height", () => {
		const { document, paint } = screen(2, 4);
		const first = text("a");
		const second = text("b");
		document.root.append(box({ height: 4, justifyContent: "end" }, first, second));
		assert.deepStrictEqual(paint(), ["  ", "  ", "a ", "b "]);
		first.textContent = "a\nA";
		assert.deepStrictEqual(paint(), ["  ", "a ", "A ", "b "]);
		second.textContent = "b\nB";
		assert.deepStrictEqual(paint(), ["a ", "A ", "b ", "B "]);
		first.textContent = "a";
		assert.deepStrictEqual(paint(), ["  ", "a ", "b ", "B "]);
	});

	it("leaves the natural height of a column as it is", () => {
		const { document, paint } = screen(2, 4);
		document.root.append(box({ justifyContent: "end" }, text("a"), text("b")), text("c"));
		assert.deepStrictEqual(paint(), ["a ", "b ", "c ", "  "]);
	});

	it("packs the children of a row at its end, and each line of a row that wraps on its own", () => {
		const { document, paint } = screen(6, 2);
		const row = box({ flexDirection: "row", justifyContent: "end", columnGap: 1 }, text("ab"), text("cd"));
		document.root.append(row);
		assert.deepStrictEqual(paint(), [" ab cd", "      "]);

		row.replaceChildren(text("abc"), text("de"), text("fgh"));
		Object.assign(row.style, { flexWrap: "wrap", columnGap: 0, width: 5 });
		assert.deepStrictEqual(paint(), ["abcde ", "  fgh "]);
	});

	it("puts an absolutely positioned child without an inset along the box at its end", () => {
		const { document, paint } = screen(5, 4);
		const column = box({ height: 3, justifyContent: "end" }, text("x", { position: "absolute" }));
		const row = box({ flexDirection: "row", height: 1, justifyContent: "end" }, text("y", { position: "absolute" }));
		document.root.append(column, row);
		assert.deepStrictEqual(paint(), ["     ", "     ", "x    ", "    y"]);
	});

	it("packs a ScrollView's children at its end only while they fit, so all of them can be scrolled to", () => {
		const { document, paint } = screen(4, 3);
		const lines = text("1");
		const view = new ScrollView();
		Object.assign(view.style, { height: 3, justifyContent: "end" });
		view.append(lines);
		document.root.append(view);
		assert.deepStrictEqual(paint(), ["    ", "    ", "1   "]);

		lines.textContent = "1\n2\n3\n4\n5";
		const shown = paint();
		assert.deepStrictEqual(
			shown.map((row) => row.slice(0, 3)),
			["1  ", "2  ", "3  "],
		);
		view.scrollTop = 2;
		assert.deepStrictEqual(
			paint().map((row) => row.slice(0, 3)),
			["3  ", "4  ", "5  "],
		);
	});

	it("moves the earlier children of a ScrollView down when a later one gets shorter", () => {
		const { document, paint } = screen(3, 4);
		const first = text("a");
		const second = text("b");
		const view = new ScrollView();
		Object.assign(view.style, { height: 4, justifyContent: "end" });
		view.append(first, second);
		document.root.append(view);
		assert.deepStrictEqual(
			paint().map((row) => row[0]),
			[" ", " ", "a", "b"],
		);
		second.textContent = "";
		assert.deepStrictEqual(
			paint().map((row) => row[0]),
			[" ", " ", " ", "a"],
		);
	});

	it("ends the children of a ScrollView above the bar that scrolls it sideways", () => {
		const { document, paint } = screen(4, 4);
		const view = new ScrollView();
		Object.assign(view.style, { height: 4, justifyContent: "end", overflowX: "auto", overflowY: "hidden" });
		const wide = text("abcdefgh", { textWrap: "nowrap" });
		view.append(wide);
		document.root.append(view);
		const rows = paint();
		assert.strictEqual(rows[2], "abcd");
		assert.notStrictEqual(rows[3]?.trim(), "");
	});
});
