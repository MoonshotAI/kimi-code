import assert from "node:assert";
import { describe, it } from "node:test";
import { CellAttr, CellBuffer } from "../src/dom/cell-buffer.ts";
import { endDocumentFrame, paintDocument, paintTree, TuiDocument } from "../src/dom/document.ts";
import { Box, type Element } from "../src/dom/element.ts";
import { type HighlightRange, paintHighlights, setHighlights } from "../src/dom/highlight.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const paint = (): string[] => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, paint };
}

function clamped(text: string, lineClamp: number): TextBlock {
	const block = new TextBlock(text);
	block.style.lineClamp = lineClamp;
	return block;
}

describe("TextBlock lineClamp", () => {
	it("shows at most that many rows, ends the last with an ellipsis when more text follows, and takes no room for the rest", () => {
		const { document, paint } = createDocument(10, 4);
		const block = clamped("one\ntwo\nthree", 2);
		document.root.append(block, new TextBlock("after"));
		assert.deepStrictEqual(paint(), ["one", "two…", "after", ""]);
		assert.strictEqual(block.textContent, "one\ntwo\nthree");
		assert.strictEqual(block.clientHeight, 2);
		assert.strictEqual(block.scrollHeight, 3);

		block.style.lineClamp = 3;
		assert.deepStrictEqual(paint(), ["one", "two", "three", "after"]);
		block.style.lineClamp = undefined;
		assert.deepStrictEqual(paint(), ["one", "two", "three", "after"]);
	});

	it("counts the rows the text wraps to, and cuts a row too wide to leave room for the ellipsis", () => {
		const { document, paint } = createDocument(6, 4);
		const wrapped = clamped("alpha beta gamma", 2);
		const first = clamped("npm test\nnext", 1);
		const cut = clamped("abcdef\nnext", 1);
		document.root.append(wrapped, first, cut);
		assert.deepStrictEqual(paint(), ["alpha", "beta…", "npm…", "abcde…"]);
	});

	it("is as wide as the rows it shows and their ellipsis where its content sets its width", () => {
		const { document, paint } = createDocument(30, 2);
		const row = new Box();
		row.style.flexDirection = "row";
		const command = clamped("npm test\nnpm run lint", 1);
		command.style.flexShrink = 1;
		row.append(new TextBlock("Bash "), command, new TextBlock(" · 2s"));
		document.root.append(row);
		assert.deepStrictEqual(paint(), ["Bash npm test… · 2s", ""]);
		command.textContent = "npm test";
		assert.deepStrictEqual(paint(), ["Bash npm test · 2s", ""]);
	});

	it("gives no rects for the text it hides, and no highlight", () => {
		const document = new TuiDocument({ requestRender: () => {} });
		const hidden = new Span("needle");
		const block = new TextBlock();
		block.style.lineClamp = 1;
		block.append("one needle\n", hidden);
		document.root.append(block);
		setHighlights(
			document,
			new Map<Element, HighlightRange[]>([
				[
					block,
					[
						{ line: -1, start: 4, end: 10, attrs: CellAttr.Underline },
						{ line: -1, start: 11, end: 17, attrs: CellAttr.Underline },
					],
				],
			]),
		);
		layoutDocument(document, 20, 3);
		const buffer = new CellBuffer(20, 3);
		paintTree(document, buffer, []);
		paintHighlights(document, buffer);
		endDocumentFrame(document);
		assert.deepStrictEqual(
			[0, 1].map((y) => buffer.rowText(y).trimEnd()),
			["one needle…", ""],
		);
		const underlined = Array.from({ length: 20 * 3 }, (_, cell) => buffer.attrs[cell]! & CellAttr.Underline).flatMap(
			(attr, cell) => (attr === 0 ? [] : [cell]),
		);
		assert.deepStrictEqual(underlined, [4, 5, 6, 7, 8, 9]);
		assert.deepStrictEqual(hidden.getClientRects(), []);
	});
});
