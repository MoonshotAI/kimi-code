import assert from "node:assert";
import { describe, it } from "node:test";
import { indexedColor } from "../src/colors.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type Rect, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { DocumentPointer, type PointerInput } from "../src/dom/pointer.ts";
import { type Placement, Popover } from "../src/dom/popover.ts";
import { Span, TextBlock } from "../src/dom/text.ts";

function createDocument(columns: number, rows: number) {
	let renders = 0;
	const document = new TuiDocument({ requestRender: () => renders++ });
	let buffer = new CellBuffer(columns, rows);
	const render = (): string[] => {
		layoutDocument(document, columns, rows);
		buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, render, renders: () => renders, buffer: () => buffer };
}

function at(rect: Rect): Rect {
	return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function sized(width: number, height: number): Popover {
	const popover = new Popover();
	Object.assign(popover.style, { width, height });
	return popover;
}

function input(type: PointerInput["type"], x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput {
	return { type, x, y, button: type === "move" ? "none" : "left", shift: false, alt: false, ctrl: false, ...extra };
}

describe("Popover", () => {
	it("takes no room in its parent, and covers only its own box once shown", () => {
		const { document, render } = createDocument(6, 3);
		const first = new TextBlock("aaaaaa");
		const popover = new Popover();
		popover.append(new TextBlock("pop"));
		document.root.append(first, popover, new TextBlock("bbbbbb"), new TextBlock("cccccc"));
		assert.deepStrictEqual(render(), ["aaaaaa", "bbbbbb", "cccccc"]);

		popover.anchor = first;
		popover.show();
		assert.strictEqual(popover.open, true);
		assert.deepStrictEqual(render(), ["aaaaaa", "popbbb", "cccccc"]);
	});

	it("goes on the placement side of its anchor and lines up with it", () => {
		const { document, render } = createDocument(20, 9);
		const popover = sized(6, 2);
		popover.anchor = { getBoundingClientRect: () => ({ x: 8, y: 4, width: 4, height: 1 }) };
		document.root.append(popover);
		popover.show();
		const expected: Record<Placement, Rect> = {
			"bottom-start": { x: 8, y: 5, width: 6, height: 2 },
			"bottom-end": { x: 6, y: 5, width: 6, height: 2 },
			bottom: { x: 7, y: 5, width: 6, height: 2 },
			"top-start": { x: 8, y: 2, width: 6, height: 2 },
			"top-end": { x: 6, y: 2, width: 6, height: 2 },
			top: { x: 7, y: 2, width: 6, height: 2 },
			"right-start": { x: 12, y: 4, width: 6, height: 2 },
			"right-end": { x: 12, y: 3, width: 6, height: 2 },
			right: { x: 12, y: 3, width: 6, height: 2 },
			"left-start": { x: 2, y: 4, width: 6, height: 2 },
			"left-end": { x: 2, y: 3, width: 6, height: 2 },
			left: { x: 2, y: 3, width: 6, height: 2 },
		};
		for (const [placement, rect] of Object.entries(expected)) {
			popover.placement = placement as Placement;
			render();
			assert.deepStrictEqual(at(popover.getBoundingClientRect()), rect, placement);
		}
	});

	it("flips to the other alignment, then to the opposite side, where it does not fit, as Floating UI's flip() does", () => {
		const { document, render } = createDocument(20, 9);
		const popover = sized(6, 3);
		let anchor: Rect = { x: 17, y: 2, width: 2, height: 1 };
		popover.anchor = { getBoundingClientRect: () => anchor };
		document.root.append(popover);
		popover.show();
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 13, y: 3, width: 6, height: 3 });

		anchor = { x: 0, y: 7, width: 2, height: 1 };
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 0, y: 4, width: 6, height: 3 });

		anchor = { x: 17, y: 7, width: 2, height: 1 };
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 13, y: 4, width: 6, height: 3 });
	});

	it("shifts along its anchor where no alignment fits, and shrinks where it runs least off screen when no side fits", () => {
		const { document, render } = createDocument(20, 9);
		const popover = sized(14, 3);
		let anchor: Rect = { x: 10, y: 2, width: 2, height: 1 };
		popover.anchor = { getBoundingClientRect: () => anchor };
		document.root.append(popover);
		popover.show();
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 0, y: 3, width: 14, height: 3 });

		Object.assign(popover.style, { width: 6, height: 6 });
		anchor = { x: 0, y: 5, width: 2, height: 1 };
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 0, y: 0, width: 6, height: 5 });
	});

	it("does not show where its border and one row, or its minimum height, fit on neither side", () => {
		const { document, render } = createDocument(8, 4);
		const popover = new Popover();
		popover.style.borderStyle = "rounded";
		popover.append(new TextBlock("one\ntwo"));
		let anchor: Rect = { x: 0, y: 3, width: 8, height: 1 };
		popover.anchor = { getBoundingClientRect: () => anchor };
		popover.placement = "top-start";
		document.root.append(popover);
		popover.show();
		assert.deepStrictEqual(render(), ["╭───╮", "│one│", "╰───╯", ""]);

		anchor = { x: 0, y: 2, width: 8, height: 1 };
		assert.deepStrictEqual(render(), ["", "", "", ""]);

		popover.style.borderStyle = "none";
		assert.deepStrictEqual(render(), ["one", "two", "", ""]);
		popover.style.minHeight = 3;
		assert.deepStrictEqual(render(), ["", "", "", ""]);
		assert.strictEqual(popover.open, true);
	});

	it("is as wide as its anchor when asked to, unless its width is set", () => {
		const { document, render } = createDocument(20, 9);
		const popover = new Popover();
		popover.append(new TextBlock("x"));
		popover.anchor = { getBoundingClientRect: () => ({ x: 3, y: 1, width: 9, height: 1 }) };
		popover.matchAnchorWidth = true;
		document.root.append(popover);
		popover.show();
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 3, y: 2, width: 9, height: 1 });

		popover.style.width = 4;
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 3, y: 2, width: 4, height: 1 });
	});

	it("goes where its insets put it without an anchor, centered on an axis with neither side set", () => {
		const { document, render } = createDocument(20, 9);
		const popover = new Popover();
		popover.append(new TextBlock("abcdef\nghijkl"));
		document.root.append(popover);
		popover.show();
		const cases: [Partial<Record<"top" | "right" | "bottom" | "left" | "width" | "height", number>>, Rect][] = [
			[{ top: 1, left: 2 }, { x: 2, y: 1, width: 6, height: 2 }],
			[{ bottom: 0, right: 0 }, { x: 14, y: 7, width: 6, height: 2 }],
			[{}, { x: 7, y: 3, width: 6, height: 2 }],
			[{ left: 1, right: 1, top: 0 }, { x: 1, y: 0, width: 18, height: 2 }],
			[{ top: 1, bottom: 1, left: 0 }, { x: 0, y: 1, width: 6, height: 7 }],
			[{ left: 1, right: 1, width: 8, top: 0 }, { x: 1, y: 0, width: 8, height: 2 }],
			[{ top: 1, bottom: 1, height: 3, left: 0 }, { x: 0, y: 1, width: 6, height: 3 }],
		];
		for (const [insets, rect] of cases) {
			for (const key of ["top", "right", "bottom", "left", "width", "height"] as const) delete popover.style[key];
			Object.assign(popover.style, insets);
			render();
			assert.deepStrictEqual(at(popover.getBoundingClientRect()), rect, JSON.stringify(insets));
		}
	});

	it("measures its insets from the area beside its anchor, as Chrome does with position-area", () => {
		const { document, render } = createDocument(40, 12);
		const popover = sized(6, 2);
		popover.anchor = { getBoundingClientRect: () => ({ x: 10, y: 6, width: 8, height: 1 }) };
		document.root.append(popover);
		popover.show();
		const cases: [Placement, Partial<Record<"top" | "right" | "bottom" | "left", number>>, Rect][] = [
			["top-start", {}, { x: 10, y: 4, width: 6, height: 2 }],
			["top-start", { bottom: 1 }, { x: 10, y: 3, width: 6, height: 2 }],
			["top-start", { top: 1 }, { x: 10, y: 1, width: 6, height: 2 }],
			["top-start", { top: 1, bottom: 1 }, { x: 10, y: 3, width: 6, height: 2 }],
			["top-start", { left: 2 }, { x: 12, y: 4, width: 6, height: 2 }],
			["top-start", { right: 2 }, { x: 32, y: 4, width: 6, height: 2 }],
			["top-start", { left: 2, right: 2 }, { x: 12, y: 4, width: 6, height: 2 }],
			["top", {}, { x: 11, y: 4, width: 6, height: 2 }],
			["top", { left: 2 }, { x: 2, y: 4, width: 6, height: 2 }],
			["top", { right: 2 }, { x: 32, y: 4, width: 6, height: 2 }],
			["top", { left: 2, right: 2 }, { x: 11, y: 4, width: 6, height: 2 }],
			["right-start", { left: 1 }, { x: 19, y: 6, width: 6, height: 2 }],
		];
		for (const [placement, insets, rect] of cases) {
			for (const side of ["top", "right", "bottom", "left"] as const) delete popover.style[side];
			Object.assign(popover.style, insets);
			popover.placement = placement;
			render();
			assert.deepStrictEqual(at(popover.getBoundingClientRect()), rect, `${placement} ${JSON.stringify(insets)}`);
		}
	});

	it("flips its insets with its placement, and shrinks to the room between them", () => {
		const { document, render } = createDocument(40, 12);
		const popover = sized(6, 2);
		let anchor: Rect = { x: 10, y: 1, width: 8, height: 1 };
		popover.anchor = { getBoundingClientRect: () => anchor };
		popover.placement = "top-start";
		popover.style.bottom = 1;
		document.root.append(popover);
		popover.show();
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 10, y: 3, width: 6, height: 2 });

		delete popover.style.bottom;
		popover.style.left = 2;
		anchor = { x: 34, y: 6, width: 4, height: 1 };
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 30, y: 4, width: 6, height: 2 });

		delete popover.style.left;
		Object.assign(popover.style, { height: 10, top: 1, bottom: 1 });
		anchor = { x: 10, y: 10, width: 8, height: 1 };
		render();
		assert.deepStrictEqual(at(popover.getBoundingClientRect()), { x: 10, y: 1, width: 6, height: 8 });
	});

	it("can only be shown in a document", () => {
		const popover = new Popover();
		assert.throws(() => popover.show(), /has to be in a document/);
		assert.strictEqual(popover.open, false);
	});

	it("shows the popover shown last on top, and showing an open one again does not raise it", () => {
		const { document, render } = createDocument(5, 1);
		const below = new Popover();
		below.append(new TextBlock("AAA"));
		const above = new Popover();
		above.append(new TextBlock("BB"));
		for (const popover of [below, above]) Object.assign(popover.style, { top: 0, left: 0 });
		document.root.append(below, above);
		below.show();
		above.show();
		assert.deepStrictEqual(render(), ["BBA"]);

		below.show();
		assert.deepStrictEqual(render(), ["BBA"]);

		above.close();
		assert.deepStrictEqual(render(), ["AAA"]);
		above.show();
		assert.deepStrictEqual(render(), ["BBA"]);
	});

	it("follows its anchor, and is not drawn while the anchor does not show but stays open", () => {
		const { document, render } = createDocument(6, 4);
		const first = new TextBlock("a");
		const anchor = new TextBlock("anchor");
		const popover = new Popover();
		popover.append(new TextBlock("pop"));
		popover.anchor = anchor;
		document.root.append(first, anchor, popover);
		popover.show();
		assert.deepStrictEqual(render(), ["a", "anchor", "pop", ""]);

		first.textContent = "a\na";
		assert.deepStrictEqual(render(), ["a", "a", "anchor", "pop"]);

		anchor.hidden = true;
		assert.deepStrictEqual(render(), ["a", "a", "", ""]);
		assert.strictEqual(popover.open, true);

		anchor.hidden = false;
		assert.deepStrictEqual(render(), ["a", "a", "anchor", "pop"]);
	});

	it("goes next to a Span in a line of text", () => {
		const { document, render } = createDocument(14, 2);
		const word = new Span("here");
		const line = new TextBlock("click ");
		line.append(word, " now");
		const popover = new Popover();
		popover.append(new TextBlock("tip"));
		popover.anchor = word;
		document.root.append(line, popover);
		popover.show();
		assert.deepStrictEqual(render(), ["click here now", "      tip"]);
	});

	it("sends close once when it closes, and closes without events when it leaves its document", () => {
		const { document, render } = createDocument(6, 2);
		const container = new Box();
		const popover = new Popover();
		popover.append(new TextBlock("pop"));
		container.append(popover);
		document.root.append(container);
		const closes: string[] = [];
		popover.addEventListener("close", (event) => closes.push(`${event.type} ${event.target === popover}`));

		popover.show();
		popover.close();
		popover.close();
		assert.deepStrictEqual(closes, ["close true"]);
		assert.strictEqual(popover.open, false);

		popover.show();
		render();
		container.remove();
		assert.strictEqual(popover.open, false);
		assert.deepStrictEqual(closes, ["close true"]);

		document.root.append(container);
		assert.deepStrictEqual(render(), ["", ""]);
	});

	it("draws a border on all four sides in its color, each side in its own color when set, corners as top or bottom", () => {
		const { document, render, buffer } = createDocument(8, 4);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "rounded", borderColor: indexedColor(4), width: 6, paddingLeft: 1 });
		box.append(new TextBlock("hi"));
		document.root.append(box);
		assert.deepStrictEqual(render(), ["╭────╮", "│ hi │", "╰────╯", ""]);
		assert.strictEqual(buffer().fg[5], cellColor(indexedColor(4)));
		assert.strictEqual(buffer().fg[8], cellColor(indexedColor(4)));

		Object.assign(box.style, {
			borderStyle: "solid",
			borderTopColor: indexedColor(1),
			borderRightColor: indexedColor(2),
			borderBottomColor: indexedColor(3),
			borderLeftColor: indexedColor(5),
		});
		assert.deepStrictEqual(render(), ["┌────┐", "│ hi │", "└────┘", ""]);
		const fg = buffer().fg;
		const at = (x: number, y: number) => fg[y * 8 + x];
		assert.deepStrictEqual(
			[at(0, 0), at(3, 0), at(5, 0), at(5, 1), at(0, 2), at(3, 2), at(5, 2), at(0, 1)],
			[1, 1, 1, 2, 3, 3, 3, 5].map((index) => cellColor(indexedColor(index))),
		);

		box.style.borderLeftStyle = "none";
		assert.deepStrictEqual(render(), ["─────┐", " hi  │", "─────┘", ""]);
		assert.strictEqual(buffer().fg[0], cellColor(indexedColor(1)));
	});

	it("draws only the sides that are set, with a corner only where both of its sides are, around the content", () => {
		const { document, render } = createDocument(8, 4);
		const box = new Box();
		Object.assign(box.style, { width: 6, height: 3, borderTopStyle: "solid", borderBottomStyle: "solid" });
		box.append(new TextBlock("hi"));
		document.root.append(box);
		assert.deepStrictEqual(render(), ["──────", "hi", "──────", ""]);

		Object.assign(box.style, { borderStyle: "rounded", borderTopStyle: "none" });
		assert.deepStrictEqual(render(), ["│hi  │", "│    │", "╰────╯", ""]);

		box.style.borderStyle = "none";
		box.style.borderRightStyle = "solid";
		assert.deepStrictEqual(render(), ["hi   │", "     │", "     │", ""]);

		Object.assign(box.style, { borderRightStyle: "none", borderTopStyle: "solid", borderLeftStyle: "solid" });
		assert.deepStrictEqual(render(), ["┌─────", "│hi", "│", ""]);
	});

	it("draws a lone top or bottom side on a box one row tall, and only the top side when both are set", () => {
		const { document, render } = createDocument(6, 2);
		const box = new Box();
		box.style.borderBottomStyle = "solid";
		document.root.append(box);
		assert.deepStrictEqual(render(), ["──────", ""]);

		Object.assign(box.style, { borderTopStyle: "solid", borderBottomStyle: "none" });
		assert.deepStrictEqual(render(), ["──────", ""]);

		Object.assign(box.style, { height: 1, borderBottomStyle: "solid", borderLeftStyle: "solid" });
		assert.deepStrictEqual(render(), ["┌─────", ""]);
	});

	it("clears the sides' styles when borderStyle is set and their colors when borderColor is, as CSS shorthands do", () => {
		const { document, render, buffer } = createDocument(4, 3);
		const box = new Box();
		Object.assign(box.style, { width: 4, height: 3, borderStyle: "solid", borderLeftStyle: "none" });
		document.root.append(box);
		assert.deepStrictEqual(render(), ["───┐", "   │", "───┘"]);
		box.style.borderStyle = "solid";
		assert.deepStrictEqual(render(), ["┌──┐", "│  │", "└──┘"]);

		Object.assign(box.style, { borderColor: indexedColor(4), borderTopColor: indexedColor(2), borderStyle: "rounded" });
		assert.deepStrictEqual(render(), ["╭──╮", "│  │", "╰──╯"]);
		assert.deepStrictEqual([buffer().fg[0], buffer().fg[4]], [cellColor(indexedColor(2)), cellColor(indexedColor(4))]);
		box.style.borderColor = indexedColor(4);
		render();
		assert.strictEqual(buffer().fg[0], cellColor(indexedColor(4)));

		box.style.borderTopStyle = "solid";
		delete box.style.borderStyle;
		assert.deepStrictEqual(render(), ["", "", ""]);
	});
});

describe("ScrollView scroll bar", () => {
	function scrolling(rows: number) {
		const { document, render, buffer } = createDocument(6, 3);
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0 });
		const blocks = Array.from({ length: rows }, (_, index) => new TextBlock(`row ${index}`));
		view.append(...blocks);
		document.root.append(view);
		return { view, blocks, render, buffer };
	}

	it("keeps its last column for the bar, and draws the bar there while the content is taller than the view", () => {
		const short = scrolling(2);
		assert.deepStrictEqual(short.render(), ["row 0", "row 1", ""]);

		const long = scrolling(9);
		assert.deepStrictEqual(long.render(), ["row 0┃", "row 1┃", "row 2│"]);
		long.view.scrollTop = 6;
		assert.deepStrictEqual(long.render(), ["row 6│", "row 7┃", "row 8┃"]);
		assert.strictEqual(long.buffer().fg[5], cellColor(indexedColor(8)));
	});

	it("keeps no column and draws no bar with scrollbarWidth none", () => {
		const { view, render } = scrolling(9);
		view.style.scrollbarWidth = "none";
		view.style.flexDirection = "row";
		view.replaceChildren(new TextBlock("abcdef"));
		assert.deepStrictEqual(render(), ["abcdef", "", ""]);
	});

	it("draws a thin bar's thumb on the right border in its color, bold, and keeps no column for it", () => {
		const { document, render, buffer } = createDocument(8, 5);
		const view = new ScrollView();
		Object.assign(view.style, {
			height: 5,
			borderStyle: "rounded",
			borderColor: indexedColor(4),
			scrollbarWidth: "thin",
		});
		view.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`row ${index}+`)));
		document.root.append(view);
		assert.deepStrictEqual(render(), ["╭──────╮", "│row 0+┃", "│row 1+┃", "│row 2+│", "╰──────╯"]);
		const thumb = 8 + 7;
		assert.deepStrictEqual([buffer().fg[thumb], buffer().attrs[thumb]], [cellColor(indexedColor(4)), CellAttr.Bold]);
		assert.strictEqual(buffer().attrs[3 * 8 + 7], 0);
		view.style.borderRightColor = indexedColor(2);
		render();
		assert.strictEqual(buffer().fg[thumb], cellColor(indexedColor(2)));

		view.scrollTop = 6;
		assert.deepStrictEqual(render().slice(1, 4), ["│row 6+│", "│row 7+┃", "│row 8+┃"]);
	});

	it("draws a thin bar's thumb on the view's last column when it has no right border, over the content", () => {
		const { document, render, buffer } = createDocument(8, 4);
		const view = new ScrollView();
		Object.assign(view.style, { height: 4, borderColor: indexedColor(4), scrollbarWidth: "thin" });
		const rows = Array.from({ length: 8 }, (_, index) => new TextBlock(`row ${index}abc`));
		for (const row of rows) row.style.textWrap = "nowrap";
		view.append(...rows);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["row 0ab┃", "row 1ab┃", "row 2abc", "row 3abc"]);
		assert.deepStrictEqual([buffer().fg[7], buffer().attrs[7]], [cellColor(indexedColor(4)), CellAttr.Bold]);

		view.scrollTop = 4;
		assert.deepStrictEqual(render(), ["row 4abc", "row 5abc", "row 6ab┃", "row 7ab┃"]);
		view.style.paddingRight = 1;
		assert.deepStrictEqual(render(), ["row 4ab", "row 5ab", "row 6ab┃", "row 7ab┃"]);
	});

	it("scrolls to show an element, now or after the layout it waits for", () => {
		const { view, blocks, render } = scrolling(9);
		blocks[5]!.scrollIntoView();
		render();
		assert.strictEqual(view.scrollTop, 3);

		blocks[4]!.scrollIntoView();
		assert.strictEqual(view.scrollTop, 3);
		blocks[1]!.scrollIntoView({ block: "nearest" });
		assert.strictEqual(view.scrollTop, 1);
		blocks[4]!.scrollIntoView({ block: "center" });
		assert.strictEqual(view.scrollTop, 3);
		blocks[8]!.scrollIntoView({ block: "start" });
		render();
		assert.strictEqual(view.scrollTop, 6);
	});

	it("scrolls no further than the end of the content when asked before the first layout", () => {
		const { view, blocks, render } = scrolling(9);
		blocks[8]!.scrollIntoView({ block: "start" });
		assert.deepStrictEqual(render(), ["row 6│", "row 7┃", "row 8┃"]);
		assert.strictEqual(view.scrollTop, 6);
	});

	it("shows the element inside the view's border and padding", () => {
		const { document, render } = createDocument(9, 5);
		const view = new ScrollView();
		Object.assign(view.style, { height: 5, borderStyle: "rounded" });
		const blocks = Array.from({ length: 8 }, (_, index) => new TextBlock(`row ${index}`));
		view.append(...blocks);
		document.root.append(view);
		render();
		blocks[3]!.scrollIntoView({ block: "nearest" });
		assert.deepStrictEqual(render().slice(1, 4), ["│row 1 ┃│", "│row 2 ┃│", "│row 3 ││"]);

		assert.deepStrictEqual([view.scrollHeight, view.clientHeight], [8, 3]);
		view.style.paddingTop = 1;
		render();
		assert.deepStrictEqual([view.scrollHeight, view.clientHeight], [9, 3]);
		blocks[0]!.scrollIntoView({ block: "nearest" });
		assert.deepStrictEqual(render().slice(1, 4), ["│      ┃│", "│row 0 ┃│", "│row 1 ││"]);
		blocks[7]!.scrollIntoView({ block: "center" });
		assert.deepStrictEqual(render().slice(1, 4), ["│      ││", "│row 6 ┃│", "│row 7 ┃│"]);
	});
});

describe("DocumentPointer", () => {
	function menu(columns = 10, rows = 4) {
		const created = createDocument(columns, rows);
		created.document.root.append(new TextBlock("base"));
		const popover = new Popover();
		Object.assign(popover.style, { top: 1, left: 2 });
		const first = new TextBlock("one");
		const second = new TextBlock("two");
		popover.append(first, second);
		created.document.root.append(popover);
		popover.show();
		created.render();
		return { ...created, popover, first, second, pointer: new DocumentPointer(created.document) };
	}

	it("sends the pointer events over the top layer to the element under the pointer, and leaves the rest to the host", () => {
		const { popover, second, pointer } = menu();
		const events: string[] = [];
		for (const type of ["pointerdown", "pointerup", "click"] as const) {
			popover.addEventListener(type, (event) => {
				events.push(`${event.type} ${event.target === second ? "two" : "other"} ${event.x},${event.y} ${event.detail}`);
			});
		}
		assert.strictEqual(pointer.handle(input("press", 3, 2), false), "document");
		assert.strictEqual(pointer.handle(input("release", 3, 2), false), "document");
		assert.strictEqual(pointer.handle(input("press", 3, 2), false), "document");
		assert.strictEqual(pointer.handle(input("release", 3, 2), false), "document");
		assert.deepStrictEqual(events, [
			"pointerdown two 3,2 0",
			"pointerup two 3,2 0",
			"click two 3,2 1",
			"pointerdown two 3,2 0",
			"pointerup two 3,2 0",
			"click two 3,2 2",
		]);

		assert.strictEqual(pointer.handle(input("press", 0, 0), false), "host");
		assert.strictEqual(pointer.handle(input("press", 3, 2), true), "host");
		assert.strictEqual(events.length, 6);
	});

	it("sends the click to the closest element around both the press and the release", () => {
		const { popover, first, pointer } = menu();
		const clicks: string[] = [];
		popover.addEventListener("click", (event) => clicks.push(event.target === popover ? "popover" : "row"));
		first.addEventListener("click", () => clicks.push("first"));
		pointer.handle(input("press", 2, 1), false);
		pointer.handle(input("drag", 2, 2), false);
		pointer.handle(input("release", 2, 2), false);
		assert.deepStrictEqual(clicks, ["popover"]);
	});

	it("clicks only with the main button, and only when the release is over the popover the press was in", () => {
		const { popover, pointer } = menu();
		const clicks: string[] = [];
		popover.addEventListener("click", (event) => clicks.push(`${event.button} ${event.x},${event.y}`));
		pointer.handle(input("press", 3, 2, { button: "right" }), false);
		pointer.handle(input("release", 3, 2, { button: "right" }), false);
		pointer.handle(input("press", 3, 2), false);
		pointer.handle(input("drag", 9, 3), false);
		pointer.handle(input("release", 9, 3), false);
		assert.deepStrictEqual(clicks, []);

		pointer.handle(input("press", 3, 2), false);
		pointer.handle(input("release", 3, 2), false);
		assert.deepStrictEqual(clicks, ["left 3,2"]);
	});

	it("ends a press in a popover that closes before the release without a click", () => {
		const { popover, render, pointer } = menu();
		const events: string[] = [];
		for (const type of ["pointerup", "click"] as const) popover.addEventListener(type, () => events.push(type));
		pointer.handle(input("press", 3, 2), false);
		popover.close();
		render();
		assert.strictEqual(pointer.handle(input("release", 3, 2), false), "document");
		assert.deepStrictEqual(events, []);
		assert.strictEqual(pointer.handle(input("press", 0, 0), false), "host");
	});

	it("counts quick clicks as one double click only on the same row", () => {
		const { popover, first, render, pointer } = menu();
		first.textContent = "one\ntwo";
		render();
		const details: number[] = [];
		popover.addEventListener("click", (event) => details.push(event.detail));
		for (const [x, y] of [[3, 1], [3, 2], [4, 2]] as const) {
			pointer.handle(input("press", x, y), false);
			pointer.handle(input("release", x, y), false);
		}
		assert.deepStrictEqual(details, [1, 1, 2]);
	});

	it("runs capture listeners from the root down, then the target's, then bubbles, and stops where asked", () => {
		const { document, popover, second, pointer } = menu();
		const order: string[] = [];
		const listen = (name: string, element: Box | TextBlock, capture: boolean, stop?: "stop" | "now") => {
			element.addEventListener(
				"pointerdown",
				(event) => {
					order.push(`${name}${capture ? " capture" : ""}`);
					if (stop === "stop") event.stopPropagation();
					if (stop === "now") event.stopImmediatePropagation();
				},
				{ capture },
			);
		};
		listen("root", document.root, true);
		listen("popover", popover, true);
		listen("two", second, false);
		listen("two", second, true);
		listen("popover", popover, false);
		listen("root", document.root, false);
		pointer.handle(input("press", 3, 2), false);
		pointer.handle(input("release", 3, 2), false);
		assert.deepStrictEqual(order, ["root capture", "popover capture", "two capture", "two", "popover", "root"]);

		order.length = 0;
		listen("popover", popover, false, "stop");
		pointer.handle(input("press", 3, 2), false);
		pointer.handle(input("release", 3, 2), false);
		assert.deepStrictEqual(order, ["root capture", "popover capture", "two capture", "two", "popover", "popover"]);
	});

	it("closes popovers that close on a click outside them and their anchor, unless cancel is cancelled", () => {
		const { document, render, popover, pointer } = menu();
		const base = document.root.children[0]!;
		popover.closeOnOutsideClick = true;
		popover.anchor = base;
		popover.style.top = undefined;
		popover.style.left = undefined;
		render();
		const events: string[] = [];
		popover.addEventListener("cancel", (event) => events.push(`cancel ${event.reason}`));
		popover.addEventListener("close", () => events.push("close"));

		assert.strictEqual(pointer.handle(input("press", 1, 0), false), "host");
		assert.strictEqual(popover.open, true);
		assert.strictEqual(pointer.handle(input("press", 1, 1), false), "document");
		pointer.handle(input("release", 1, 1), false);
		assert.strictEqual(popover.open, true);

		const keep = (event: { preventDefault(): void }) => event.preventDefault();
		popover.addEventListener("cancel", keep);
		assert.strictEqual(pointer.handle(input("press", 8, 3), false), "host");
		assert.strictEqual(popover.open, true);

		popover.removeEventListener("cancel", keep);
		pointer.handle(input("press", 8, 3), false);
		assert.strictEqual(popover.open, false);
		assert.deepStrictEqual(events, ["cancel outside", "cancel outside", "close"]);
	});

	it("leaves the popovers below the one a click is in open", () => {
		const { document, render, popover, pointer } = menu();
		popover.closeOnOutsideClick = true;
		const above = new Popover();
		Object.assign(above.style, { top: 3, left: 6 });
		above.append(new TextBlock("top"));
		document.root.append(above);
		above.show();
		render();
		pointer.handle(input("press", 7, 3), false);
		assert.strictEqual(popover.open, true);
		pointer.handle(input("release", 7, 3), false);
		pointer.handle(input("press", 0, 3), false);
		assert.deepStrictEqual([popover.open, above.open], [false, true]);
	});

	it("sends pointerleave and pointerenter as the pointer moves, and as frames move what is under it", () => {
		const { render, popover, first, second, pointer } = menu();
		const log: string[] = [];
		for (const [name, element] of [
			["popover", popover],
			["one", first],
			["two", second],
		] as const) {
			element.addEventListener("pointerenter", () => log.push(`enter ${name}`));
			element.addEventListener("pointerleave", () => log.push(`leave ${name}`));
		}
		pointer.handle(input("move", 2, 1), false);
		assert.deepStrictEqual(log.splice(0), ["enter popover", "enter one"]);
		pointer.handle(input("move", 3, 2), false);
		assert.deepStrictEqual(log.splice(0), ["leave one", "enter two"]);

		popover.close();
		render();
		pointer.afterFrame();
		assert.deepStrictEqual(log.splice(0), ["leave two", "leave popover"]);

		popover.show();
		render();
		pointer.afterFrame();
		assert.deepStrictEqual(log.splice(0), ["enter popover", "enter two"]);
		pointer.leave();
		assert.deepStrictEqual(log.splice(0), ["leave two", "leave popover"]);
	});

	function scrollingMenu() {
		const created = createDocument(10, 4);
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, height: 3 });
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, flexBasis: 0 });
		view.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`item${index}`)));
		popover.append(view);
		created.document.root.append(popover);
		popover.show();
		created.render();
		return { ...created, view, pointer: new DocumentPointer(created.document) };
	}

	it("scrolls the scroll view under the wheel no further than its ends, unless the wheel event is cancelled", () => {
		const { render, view, pointer } = scrollingMenu();
		assert.strictEqual(pointer.handle(input("wheel", 1, 1, { button: "none", wheelDelta: 2 }), false), "document");
		assert.strictEqual(view.scrollTop, 2);
		render();
		pointer.handle(input("wheel", 1, 1, { button: "none", wheelDelta: 20 }), false);
		assert.strictEqual(view.scrollTop, 6);
		render();

		view.addEventListener("wheel", (event) => event.preventDefault());
		pointer.handle(input("wheel", 1, 1, { button: "none", wheelDelta: -3 }), false);
		assert.strictEqual(view.scrollTop, 6);
	});

	it("scrolls the document's scrolling element when nothing in the popover scrolls that way, as Chrome does", () => {
		const { document, render, view, pointer } = scrollingMenu();
		const page = new ScrollView();
		Object.assign(page.style, { flexGrow: 1, flexBasis: 0 });
		page.append(...Array.from({ length: 20 }, (_, index) => new TextBlock(`row${index}`)));
		document.root.append(page);
		document.scrollingElement = page;
		render();
		const wheel = (delta: number): void => {
			pointer.handle(input("wheel", 1, 1, { button: "none", wheelDelta: delta }), false);
			render();
		};

		wheel(-2);
		assert.deepStrictEqual([view.scrollTop, page.scrollTop], [0, 0]);
		wheel(9);
		wheel(3);
		assert.deepStrictEqual([view.scrollTop, page.scrollTop], [6, 3]);

		view.addEventListener("wheel", (event) => event.preventDefault(), { once: true });
		wheel(3);
		assert.strictEqual(page.scrollTop, 3);

		view.style.overscrollBehavior = "contain";
		wheel(3);
		assert.deepStrictEqual([view.scrollTop, page.scrollTop], [6, 3]);
		view.replaceChildren(new TextBlock("item"));
		render();
		wheel(3);
		assert.deepStrictEqual([view.scrollTop, page.scrollTop], [0, 3]);
	});

	it("drags the scroll bar, and draws the thumb solid while it is dragged", () => {
		const { render, view, pointer } = scrollingMenu();
		assert.deepStrictEqual(render(), ["item0┃", "item1┃", "item2│", ""]);
		pointer.handle(input("press", 5, 0), false);
		assert.deepStrictEqual(render(), ["item0█", "item1█", "item2│", ""]);
		pointer.handle(input("drag", 5, 2), false);
		assert.strictEqual(view.scrollTop, 6);
		assert.deepStrictEqual(render(), ["item6│", "item7█", "item8█", ""]);
		pointer.handle(input("release", 5, 2), false);
		assert.deepStrictEqual(render(), ["item6│", "item7┃", "item8┃", ""]);

		pointer.handle(input("press", 5, 0), false);
		assert.strictEqual(view.scrollTop, 0);
	});

	it("drags a thin scroll bar's thumb on the border, drawn in the default color while it is dragged", () => {
		const { document, render, buffer } = createDocument(8, 6);
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, height: 6 });
		const view = new ScrollView();
		Object.assign(view.style, {
			flexGrow: 1,
			borderStyle: "rounded",
			borderColor: indexedColor(4),
			scrollbarWidth: "thin",
		});
		view.append(...Array.from({ length: 9 }, (_, index) => new TextBlock(`item${index}`)));
		popover.append(view);
		document.root.append(popover);
		popover.show();
		const pointer = new DocumentPointer(document);
		assert.deepStrictEqual(render(), ["╭─────╮", "│item0┃", "│item1┃", "│item2│", "│item3│", "╰─────╯"]);
		const thumb = 8 + 6;
		assert.strictEqual(buffer().fg[thumb], cellColor(indexedColor(4)));
		pointer.handle(input("press", 6, 1), false);
		assert.deepStrictEqual([render()[1], buffer().fg[thumb]], ["│item0┃", 0]);
		pointer.handle(input("drag", 6, 3), false);
		assert.strictEqual(view.scrollTop, 5);
		pointer.handle(input("release", 6, 3), false);
		assert.deepStrictEqual(render().slice(1, 5), ["│item5│", "│item6│", "│item7┃", "│item8┃"]);
		assert.strictEqual(buffer().fg[4 * 8 + 6], cellColor(indexedColor(4)));
	});

	it("drags a thin scroll bar's thumb drawn over the content, and leaves the rest of its column to the content", () => {
		const { document, render } = createDocument(8, 4);
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, height: 4 });
		const view = new ScrollView();
		Object.assign(view.style, { flexGrow: 1, scrollbarWidth: "thin" });
		const rows = Array.from({ length: 8 }, (_, index) => new TextBlock(`row ${index}abc`));
		for (const row of rows) row.style.textWrap = "nowrap";
		view.append(...rows);
		popover.append(view);
		document.root.append(popover);
		popover.show();
		const pointer = new DocumentPointer(document);
		const pressed: unknown[] = [];
		view.addEventListener("pointerdown", (event) => pressed.push(event.target));
		assert.deepStrictEqual(render(), ["row 0ab┃", "row 1ab┃", "row 2abc", "row 3abc"]);
		pointer.handle(input("press", 7, 1), false);
		pointer.handle(input("drag", 7, 3), false);
		assert.strictEqual(view.scrollTop, 4);
		pointer.handle(input("release", 7, 3), false);
		assert.deepStrictEqual(render(), ["row 4abc", "row 5abc", "row 6ab┃", "row 7ab┃"]);
		assert.deepStrictEqual(pressed, [view]);

		pointer.handle(input("press", 7, 0), false);
		pointer.handle(input("release", 7, 0), false);
		assert.strictEqual(view.scrollTop, 4);
		assert.deepStrictEqual(pressed, [view, rows[4]]);

		view.style.paddingRight = 1;
		render();
		pointer.handle(input("press", 7, 0), false);
		pointer.handle(input("release", 7, 0), false);
		assert.deepStrictEqual([view.scrollTop, pressed], [4, [view, rows[4], view]]);
	});

	it("draws and drags a thin bar's thumb over the content, in borderColor, when borderRightStyle is none", () => {
		const { document, render, buffer } = createDocument(8, 5);
		const popover = new Popover();
		Object.assign(popover.style, { top: 0, left: 0, width: 8, height: 5 });
		const view = new ScrollView();
		Object.assign(view.style, {
			flexGrow: 1,
			borderStyle: "rounded",
			borderRightStyle: "none",
			borderColor: indexedColor(4),
			borderRightColor: indexedColor(2),
			scrollbarWidth: "thin",
		});
		const rows = Array.from({ length: 9 }, (_, index) => new TextBlock(`row ${index}abc`));
		for (const row of rows) row.style.textWrap = "nowrap";
		view.append(...rows);
		popover.append(view);
		document.root.append(popover);
		popover.show();
		const pointer = new DocumentPointer(document);
		const pressed: unknown[] = [];
		view.addEventListener("pointerdown", (event) => pressed.push(event.target));
		assert.deepStrictEqual(render(), ["╭───────", "│row 0a┃", "│row 1a┃", "│row 2ab", "╰───────"]);
		assert.deepStrictEqual([buffer().fg[8 + 7], buffer().attrs[8 + 7]], [cellColor(indexedColor(4)), CellAttr.Bold]);

		pointer.handle(input("press", 7, 1), false);
		pointer.handle(input("drag", 7, 3), false);
		pointer.handle(input("release", 7, 3), false);
		assert.strictEqual(view.scrollTop, 6);
		assert.deepStrictEqual(render().slice(1, 4), ["│row 6ab", "│row 7a┃", "│row 8a┃"]);

		pointer.handle(input("press", 7, 1), false);
		pointer.handle(input("release", 7, 1), false);
		assert.deepStrictEqual([view.scrollTop, pressed], [6, [view, rows[6]]]);
	});

	it("scrolls with the wheel while a button is held, as Chrome does, and clicks where the press and release meet", () => {
		const { render, view, pointer } = scrollingMenu();
		const clicks: unknown[] = [];
		view.addEventListener("click", (event) => clicks.push(event.target));
		pointer.handle(input("press", 1, 0), false);
		pointer.handle(input("wheel", 1, 0, { button: "none", wheelDelta: 2 }), false);
		assert.strictEqual(view.scrollTop, 2);
		render();
		pointer.handle(input("release", 1, 0), false);
		assert.deepStrictEqual(clicks, [view]);
	});

	it("ends a scroll bar drag when the wheel scrolls during it, as Chrome does", () => {
		const { render, view, pointer } = scrollingMenu();
		pointer.handle(input("press", 5, 0), false);
		assert.deepStrictEqual(render(), ["item0█", "item1█", "item2│", ""]);
		pointer.handle(input("wheel", 5, 0, { button: "none", wheelDelta: 2 }), false);
		assert.strictEqual(view.scrollTop, 2);
		assert.deepStrictEqual(render(), ["item2┃", "item3┃", "item4│", ""]);
		pointer.handle(input("drag", 5, 2), false);
		assert.strictEqual(view.scrollTop, 2);
		pointer.handle(input("release", 5, 2), false);
	});
});
