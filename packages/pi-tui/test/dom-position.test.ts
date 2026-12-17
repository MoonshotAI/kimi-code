import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { hitTest } from "../src/dom/pointer.ts";
import { TextBlock } from "../src/dom/text.ts";

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const render = (): string[] => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render };
}

function framed(): Box {
	const box = new Box();
	Object.assign(box.style, { borderStyle: "rounded", height: 4 });
	box.append(new TextBlock("body"));
	return box;
}

function label(text: string, style: Partial<TextBlock["style"]>): TextBlock {
	const block = new TextBlock(text);
	Object.assign(block.style, { position: "absolute", ...style });
	return block;
}

describe("position absolute", () => {
	it("places a child by its insets from the padding box, over the others and without taking room among them", () => {
		const { document, render } = createDocument(12, 5);
		const outer = new Box();
		const title = label(" T ", { top: 0, left: 1 });
		const hint = label("esc", { bottom: 0, right: 1 });
		outer.append(framed(), title, hint);
		document.root.append(outer, new TextBlock("after"));
		assert.deepStrictEqual(render(), ["╭ T ───────╮", "│body      │", "│          │", "╰───────esc╯", "after"]);
		assert.deepStrictEqual(title.getBoundingClientRect(), { x: 1, y: 0, width: 3, height: 1 });
		assert.deepStrictEqual(hint.getBoundingClientRect(), { x: 8, y: 3, width: 3, height: 1 });
	});

	it("stretches between two insets of an axis and keeps inside the border of a bordered parent", () => {
		const { document, render } = createDocument(10, 4);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "solid", height: 4 });
		const bar = label("==========", { left: 1, right: 1, bottom: 0, textWrap: "nowrap" });
		box.append(bar);
		document.root.append(box);
		assert.deepStrictEqual(render(), ["┌────────┐", "│        │", "│ ====== │", "└────────┘"]);
		assert.deepStrictEqual(bar.getBoundingClientRect(), { x: 2, y: 2, width: 6, height: 1 });
	});

	it("gets the pointer over the children under it", () => {
		const { document, render } = createDocument(12, 5);
		const outer = new Box();
		const frame = framed();
		const title = label(" T ", { top: 0, left: 1 });
		outer.append(frame, title);
		document.root.append(outer);
		render();
		assert.strictEqual(hitTest(document, 2, 0)?.element, title);
		assert.strictEqual(hitTest(document, 6, 0)?.element, frame);
	});

	it("goes back into the flow when its position changes, and stops painting once removed or hidden", () => {
		const { document, render } = createDocument(8, 3);
		const outer = new Box();
		const badge = label("B", { top: 0, right: 0 });
		outer.append(new TextBlock("first"), badge, new TextBlock("last"));
		document.root.append(outer);
		assert.deepStrictEqual(render(), ["first  B", "last", ""]);
		badge.style.position = "static";
		assert.deepStrictEqual(render(), ["first", "B", "last"]);
		badge.style.position = "absolute";
		badge.hidden = true;
		assert.deepStrictEqual(render(), ["first", "last", ""]);
		badge.hidden = false;
		assert.deepStrictEqual(render(), ["first  B", "last", ""]);
		badge.remove();
		assert.deepStrictEqual(render(), ["first", "last", ""]);
		outer.append(badge);
		outer.replaceChildren(new TextBlock("only"));
		assert.deepStrictEqual(render(), ["only", "", ""]);
	});
});
