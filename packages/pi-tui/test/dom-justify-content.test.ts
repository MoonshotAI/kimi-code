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

	it('centers the children of a column and spreads them with "space-between", in whole cells', () => {
		const { document, paint } = screen(1, 6);
		const column = box({ height: 6, justifyContent: "center" }, text("a"), text("b"), text("c"));
		document.root.append(column);
		const shown = (): string => paint().join("");
		assert.strictEqual(shown(), " abc  ");
		column.style.justifyContent = "space-between";
		assert.strictEqual(shown(), "a  b c");
		column.style.rowGap = 1;
		assert.strictEqual(shown(), "a  b c");
		column.style.justifyContent = "center";
		assert.strictEqual(shown(), "a b c ");
	});

	it('puts a child on its own, and children that do not fit, at the start with "space-between"', () => {
		const { document, paint } = screen(2, 3);
		const lines = text("1\n2\n3\n4", { flexShrink: 0 });
		const column = box({ height: 3, justifyContent: "space-between" }, text("a"));
		document.root.append(column);
		assert.deepStrictEqual(paint(), ["a ", "  ", "  "]);
		column.replaceChildren(lines, text("5"));
		assert.deepStrictEqual(paint(), ["1 ", "2 ", "3 "]);
		column.style.justifyContent = "center";
		lines.textContent = "1\n2\n3\n4\n5";
		column.replaceChildren(lines);
		assert.deepStrictEqual(paint(), ["2 ", "3 ", "4 "]);
	});

	it("centers and spreads each line of a row on its own", () => {
		const { document, paint } = screen(8, 2);
		const row = box({ flexDirection: "row", columnGap: 1, justifyContent: "center" }, text("ab"), text("cd"));
		document.root.append(row);
		assert.deepStrictEqual(paint(), [" ab cd  ", "        "]);
		row.style.justifyContent = "space-between";
		assert.deepStrictEqual(paint(), ["ab    cd", "        "]);
		row.append(text("efg"), text("h"));
		row.style.flexWrap = "wrap";
		assert.deepStrictEqual(paint(), ["ab    cd", "efg    h"]);
		row.style.justifyContent = "center";
		assert.deepStrictEqual(paint(), [" ab cd  ", " efg h  "]);
	});

	it("takes flex-start and flex-end for start and end", () => {
		for (const [name, short] of [
			["flex-start", "start"],
			["flex-end", "end"],
		] as const) {
			for (const flexDirection of ["row", "column"] as const) {
				const shown = [name, short].map((value) => {
					const { document, paint } = screen(6, 4);
					const style = { flexDirection, height: 4, justifyContent: value, alignItems: value };
					document.root.append(box(style, text("a"), text("bc")));
					return paint();
				});
				assert.deepStrictEqual(shown[0], shown[1]);
			}
		}
	});

	it("puts an absolutely positioned child without insets where it would be on its own", () => {
		const { document, paint } = screen(5, 3);
		const parent = box({ height: 3, justifyContent: "center", alignItems: "center" }, text("x", { position: "absolute" }));
		document.root.append(parent);
		assert.deepStrictEqual(paint(), ["     ", "  x  ", "     "]);
		parent.style.flexDirection = "row";
		assert.deepStrictEqual(paint(), ["     ", "  x  ", "     "]);
		parent.style.justifyContent = "space-between";
		assert.deepStrictEqual(paint(), ["     ", "x    ", "     "]);
		Object.assign(parent.style, { justifyContent: "flex-end", alignItems: "flex-end" });
		assert.deepStrictEqual(paint(), ["     ", "     ", "    x"]);
	});

	it("keeps all of a ScrollView's children in reach where they do not fit", () => {
		for (const justifyContent of ["center", "space-between", "flex-end"] as const) {
			const { document, paint } = screen(3, 2);
			const view = new ScrollView();
			Object.assign(view.style, { height: 2, justifyContent });
			view.append(text("a"), text("b"), text("c"));
			document.root.append(view);
			const firstColumn = (): string => paint().map((row) => row[0]).join("");
			assert.strictEqual(firstColumn(), "ab", justifyContent);
			view.scrollTop = 9;
			assert.strictEqual(firstColumn(), "bc", justifyContent);
		}
	});

	it("follows a child that changes height, as a layout from scratch does", () => {
		for (const justifyContent of ["center", "space-between"] as const) {
			const contents = ["a", "a\nA", "a\nA\nA", "a"];
			const { document, paint } = screen(1, 6);
			const first = text("");
			document.root.append(box({ height: 6, justifyContent }, first, text("b"), text("c")));
			for (const content of contents) {
				first.textContent = content;
				const fresh = screen(1, 6);
				fresh.document.root.append(box({ height: 6, justifyContent }, text(content), text("b"), text("c")));
				assert.deepStrictEqual(paint(), fresh.paint());
			}
		}
	});
});

describe("alignItems in a column", () => {
	it("makes children as wide as their content and lines them up, and stretches them by default", () => {
		const { document, paint } = screen(5, 2);
		const short = text("a");
		const long = text("bcd");
		const column = box({}, short, long);
		document.root.append(column);
		paint();
		assert.strictEqual(short.getBoundingClientRect().width, 5);
		column.style.alignItems = "center";
		assert.deepStrictEqual(paint(), ["  a  ", " bcd "]);
		assert.deepStrictEqual(short.getBoundingClientRect(), { x: 2, y: 0, width: 1, height: 1 });
		column.style.alignItems = "flex-end";
		assert.deepStrictEqual(paint(), ["    a", "  bcd"]);
		column.style.alignItems = "start";
		assert.deepStrictEqual(paint(), ["a    ", "bcd  "]);
		assert.strictEqual(short.getBoundingClientRect().width, 1);
	});

	it("keeps the width a child sets, and wraps text that is wider than the column", () => {
		const { document, paint } = screen(5, 3);
		document.root.append(box({ alignItems: "center" }, text("a", { width: 3 }), text("bcdefgh")));
		assert.deepStrictEqual(paint(), [" a   ", "bcdef", "gh   "]);
	});
});
