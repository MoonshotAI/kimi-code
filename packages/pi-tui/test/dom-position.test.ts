import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { hitTest } from "../src/dom/pointer.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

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

function text(content: string, style: Partial<TextBlock["style"]>): TextBlock {
	const block = new TextBlock(content);
	Object.assign(block.style, style);
	return block;
}

function label(content: string, style: Partial<TextBlock["style"]>): TextBlock {
	return text(content, { position: "absolute", ...style });
}

function closeButton(): TextBlock {
	return label("[x]", { top: -1, right: -2 });
}

describe("position relative", () => {
	it("moves an element in flow by its insets where it paints and takes the pointer, and keeps its place in the flow", () => {
		const { document, render } = createDocument(10, 4);
		const moved = text("moved", { top: 2, left: 2 });
		document.root.append(new TextBlock("first"), moved, new TextBlock("last"));
		assert.deepStrictEqual(render(), ["first", "", "last", "  moved"]);
		assert.deepStrictEqual(moved.getBoundingClientRect(), { x: 2, y: 3, width: 10, height: 1 });
		assert.strictEqual(hitTest(document, 3, 3)?.element, moved);
		assert.strictEqual(hitTest(document, 3, 1)?.element, document.root);
	});

	it("moves by top and left when both insets of an axis are set, and by bottom and right otherwise", () => {
		const { document, render } = createDocument(10, 3);
		const both = text("both", { top: 1, bottom: 5, left: 3, right: 7 });
		const back = text("back", { bottom: 1, right: -4 });
		document.root.append(new TextBlock("a"), both, back);
		assert.deepStrictEqual(render(), ["a", "    back", "   both"]);
		assert.deepStrictEqual(both.getBoundingClientRect(), { x: 3, y: 2, width: 10, height: 1 });
		assert.deepStrictEqual(back.getBoundingClientRect(), { x: 4, y: 1, width: 10, height: 1 });
	});

	it("stays in its place with insets of 0, and goes back there once its insets are removed", () => {
		const { document, render } = createDocument(8, 2);
		const moved = text("ab", { left: 3 });
		document.root.append(moved);
		assert.deepStrictEqual(render(), ["   ab", ""]);
		moved.style.left = 0;
		assert.deepStrictEqual(render(), ["ab", ""]);
		moved.style.left = 3;
		assert.deepStrictEqual(render(), ["   ab", ""]);
		delete moved.style.left;
		assert.deepStrictEqual(render(), ["ab", ""]);
	});
});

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

	it("goes at the start of the parent's content box, inside its padding, on an axis without insets", () => {
		const { document, render } = createDocument(10, 5);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "solid", paddingTop: 1, paddingLeft: 2, height: 5 });
		const badge = label("A", {});
		const pinned = label("B", { right: 0 });
		box.append(badge, pinned);
		document.root.append(box);
		render();
		assert.deepStrictEqual(badge.getBoundingClientRect(), { x: 3, y: 2, width: 1, height: 1 });
		assert.deepStrictEqual(pinned.getBoundingClientRect(), { x: 8, y: 2, width: 1, height: 1 });
	});

	it("lines up across its parent by alignItems on an axis without insets, and does not stretch", () => {
		const { document, render } = createDocument(10, 6);
		const column = new Box();
		Object.assign(column.style, { paddingLeft: 1, paddingRight: 1, height: 2 });
		const badge = label("ab", {});
		column.append(badge);
		const row = new Box();
		Object.assign(row.style, { flexDirection: "row", paddingTop: 1, height: 4 });
		const chip = label("cd", {});
		row.append(chip);
		document.root.append(column, row);
		const placed = (alignItems: "stretch" | "start" | "center" | "end") => {
			column.style.alignItems = alignItems;
			row.style.alignItems = alignItems;
			render();
			return [badge.getBoundingClientRect(), chip.getBoundingClientRect()];
		};
		assert.deepStrictEqual(placed("center"), [
			{ x: 4, y: 0, width: 2, height: 1 },
			{ x: 0, y: 4, width: 2, height: 1 },
		]);
		assert.deepStrictEqual(placed("end"), [
			{ x: 7, y: 0, width: 2, height: 1 },
			{ x: 0, y: 5, width: 2, height: 1 },
		]);
		const start = [
			{ x: 1, y: 0, width: 2, height: 1 },
			{ x: 0, y: 3, width: 2, height: 1 },
		];
		assert.deepStrictEqual(placed("start"), start);
		assert.deepStrictEqual(placed("stretch"), start);
	});

	it("paints over its parent's border and outside the parent, which clips only its children in flow", () => {
		const { document, render } = createDocument(12, 5);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "rounded", width: 8, height: 3 });
		const close = closeButton();
		const tail = label("tail", { top: 3, left: -1 });
		box.append(new TextBlock("abcdefghij"), close, tail);
		document.root.append(box);
		assert.deepStrictEqual(render(), ["╭─────[x]", "│abcdef│", "╰──────╯", "", "tail"]);
		assert.strictEqual(hitTest(document, 8, 0)?.element, close);
		assert.strictEqual(hitTest(document, 2, 4)?.element, tail);
	});

	it("shows outside a parent with no room for content, and outside a parent of no size", () => {
		const { document, render } = createDocument(8, 3);
		const narrow = new Box();
		Object.assign(narrow.style, { borderStyle: "solid", width: 2, height: 2 });
		narrow.append(new TextBlock("hidden"), label("over", { top: -1, left: 1 }));
		const empty = new Box();
		empty.style.height = 0;
		empty.append(label("empty", { top: 0, left: 0 }));
		document.root.append(narrow, empty);
		assert.deepStrictEqual(render(), ["┌┐over", "└┘", "empty"]);
	});

	it("is clipped to the padding box of a ScrollView", () => {
		const { document, render } = createDocument(12, 3);
		const view = new ScrollView();
		Object.assign(view.style, { borderStyle: "rounded", height: 3 });
		withoutScrollbars(view);
		view.append(new TextBlock("view"), closeButton(), label("in", { top: 0, right: 0 }));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["╭──────────╮", "│view    in│", "╰──────────╯"]);
	});

	it("is clipped to the padding box of a Dialog and of a Popover", () => {
		const { document, render } = createDocument(12, 5);
		const dialog = new Dialog();
		dialog.style.borderStyle = "rounded";
		dialog.append(new TextBlock("dialog"), closeButton());
		document.root.append(dialog);
		dialog.showModal();
		assert.deepStrictEqual(render(), ["", "  ╭──────╮", "  │dialog│", "  ╰──────╯", ""]);
		dialog.close();
		const popover = new Popover();
		popover.style.borderStyle = "rounded";
		popover.append(new TextBlock("pop"), closeButton());
		document.root.append(popover);
		popover.show();
		assert.deepStrictEqual(render(), ["", "   ╭───╮", "   │pop│", "   ╰───╯", ""]);
	});

	it("goes back into the flow when its position changes, and stops painting once removed or hidden", () => {
		const { document, render } = createDocument(8, 3);
		const outer = new Box();
		const badge = label("B", { top: 0, right: 0 });
		outer.append(new TextBlock("first"), badge, new TextBlock("last"));
		document.root.append(outer);
		assert.deepStrictEqual(render(), ["first  B", "last", ""]);
		badge.style.position = "relative";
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

describe("paint and pointer order", () => {
	it("paints a later child over an earlier absolutely positioned one, and gives the later one the pointer first", () => {
		const { document, render } = createDocument(10, 2);
		const box = new Box();
		const badge = label("ABS", { top: 0, left: 0 });
		const flow = new TextBlock("flow");
		box.append(badge, flow);
		document.root.append(box);
		assert.deepStrictEqual(render(), ["flow", ""]);
		assert.strictEqual(hitTest(document, 1, 0)?.element, flow);
		box.insertBefore(flow, badge);
		assert.deepStrictEqual(render(), ["ABSw", ""]);
		assert.strictEqual(hitTest(document, 1, 0)?.element, badge);
	});

	it("paints an absolutely positioned child under the later siblings of its parent, which take the pointer first", () => {
		const { document, render } = createDocument(10, 3);
		const box = new Box();
		box.style.height = 1;
		const below = label("AAAA", { top: 1, left: 0 });
		box.append(new TextBlock("box"), below);
		const after = new TextBlock("qq");
		document.root.append(box, after);
		assert.deepStrictEqual(render(), ["box", "qqAA", ""]);
		assert.strictEqual(hitTest(document, 3, 1)?.element, after);
		after.remove();
		render();
		assert.strictEqual(hitTest(document, 3, 1)?.element, below);
	});
});
