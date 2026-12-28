import assert from "node:assert";
import { describe, it } from "node:test";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { Dialog } from "../src/dom/dialog.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, type BoxStyle, type Element, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { hitTest } from "../src/dom/pointer.ts";
import { TextBlock } from "../src/dom/text.ts";
import { withoutScrollbars } from "./dom-scroll-bars.ts";

// Every expected rect was measured in Chrome 153, with a cell drawn as a 10px square and each element at position: relative
// and min-width: 0, which the engine's elements start from.

type Rects = readonly (readonly [x: number, y: number, width: number, height: number])[];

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

/** Text of one long word, which breaks anywhere and does not shrink, unless its style says so. */
function item(width: number, style: Partial<TextBlock["style"]> = {}): TextBlock {
	const block = new TextBlock("x".repeat(width));
	Object.assign(block.style, { flexShrink: 0 }, style);
	return block;
}

function items(...widths: number[]): TextBlock[] {
	return widths.map((width) => item(width));
}

function row(style: BoxStyle, ...children: Element[]): Box {
	const box = new Box();
	Object.assign(box.style, { flexDirection: "row" }, style);
	box.append(...children);
	return box;
}

function wrapping(style: BoxStyle, ...children: Element[]): Box {
	return row({ flexWrap: "wrap", ...style }, ...children);
}

function rectsOf(elements: readonly Element[]): Rects {
	return elements.map((element) => {
		const { x, y, width, height } = element.getBoundingClientRect();
		return [x, y, width, height] as const;
	});
}

/** Lays the box out on top of a column, and returns its rect and those of its children. */
function layOut(box: Box, columns: number, rows = 12): { own: Rects[number]; children: Rects } {
	const { document, render } = createDocument(columns, rows);
	document.root.append(box);
	render();
	return { own: rectsOf([box])[0]!, children: rectsOf(box.children) };
}

describe("flexWrap", () => {
	const cases: readonly {
		readonly name: string;
		readonly box: () => Box;
		readonly columns: number;
		readonly height: number;
		readonly children: Rects;
	}[] = [
		{
			name: "moves a child that does not fit to the next line whole",
			box: () => wrapping({ columnGap: 1 }, ...items(5, 5, 5, 6, 7, 5)),
			columns: 23,
			height: 2,
			children: [
				[0, 0, 5, 1],
				[6, 0, 5, 1],
				[12, 0, 5, 1],
				[0, 1, 6, 1],
				[7, 1, 7, 1],
				[15, 1, 5, 1],
			],
		},
		{
			name: "keeps a child that fits to the last column on its line",
			box: () => wrapping({ columnGap: 1 }, ...items(5, 5, 5, 6, 7, 5)),
			columns: 24,
			height: 2,
			children: [
				[0, 0, 5, 1],
				[6, 0, 5, 1],
				[12, 0, 5, 1],
				[18, 0, 6, 1],
				[0, 1, 7, 1],
				[8, 1, 5, 1],
			],
		},
		{
			name: "keeps children on one line unless it is set",
			box: () => row({ columnGap: 1 }, ...items(5, 5, 5, 6, 7, 5)),
			columns: 24,
			height: 1,
			children: [
				[0, 0, 5, 1],
				[6, 0, 5, 1],
				[12, 0, 5, 1],
				[18, 0, 6, 1],
				[25, 0, 7, 1],
				[33, 0, 5, 1],
			],
		},
		{
			name: "gives a child wider than the box a line of its own, shrunk to the box",
			box: () => wrapping({}, item(4), item(14, { flexShrink: 1 }), item(4)),
			columns: 10,
			height: 4,
			children: [
				[0, 0, 4, 1],
				[0, 1, 10, 2],
				[0, 3, 4, 1],
			],
		},
		{
			name: "lets a child wider than the box stick out when it does not shrink",
			box: () => wrapping({}, ...items(4, 14, 4)),
			columns: 10,
			height: 3,
			children: [
				[0, 0, 4, 1],
				[0, 1, 14, 1],
				[0, 2, 4, 1],
			],
		},
		{
			name: "grows children into the free columns of their own line",
			box: () =>
				wrapping(
					{ columnGap: 1 },
					item(4, { flexGrow: 1 }),
					item(3),
					item(5, { flexGrow: 1 }),
					item(4, { flexGrow: 1 }),
					item(9),
				),
			columns: 12,
			height: 3,
			children: [
				[0, 0, 8, 1],
				[9, 0, 3, 1],
				[0, 1, 6, 1],
				[7, 1, 5, 1],
				[0, 2, 9, 1],
			],
		},
		{
			name: "breaks lines by flexBasis, minWidth and maxWidth",
			box: () =>
				wrapping(
					{},
					item(2, { flexBasis: 6 }),
					item(2, { minWidth: 5 }),
					item(9, { maxWidth: 4 }),
					item(9, { flexBasis: 0, minWidth: 3, flexGrow: 1 }),
				),
			columns: 10,
			height: 5,
			children: [
				[0, 0, 6, 1],
				[0, 1, 5, 3],
				[5, 1, 4, 3],
				[0, 4, 10, 1],
			],
		},
		{
			name: "stretches children to the tallest one on their line",
			box: () => wrapping({}, item(4), item(8, { width: 4 }), item(4), item(20, { width: 4 })),
			columns: 10,
			height: 7,
			children: [
				[0, 0, 4, 2],
				[4, 0, 4, 2],
				[0, 2, 4, 5],
				[4, 2, 4, 5],
			],
		},
		...(["start", "center", "end"] as const).map((alignItems, index) => ({
			name: `lines children up within their own line with alignItems ${alignItems}`,
			box: () => wrapping({ alignItems }, item(4), item(4, { height: 3 }), item(4), item(6, { height: 5 })),
			columns: 10,
			height: 8,
			children: [
				[0, index, 4, 1],
				[4, 0, 4, 3],
				[0, 3 + 2 * index, 4, 1],
				[4, 3, 6, 5],
			] as Rects,
		})),
		{
			name: "shares the rows of a taller box equally between the lines",
			box: () => wrapping({ height: 8, rowGap: 2 }, ...items(6, 6)),
			columns: 10,
			height: 8,
			children: [
				[0, 0, 6, 3],
				[0, 5, 6, 3],
			],
		},
		{
			name: "gives its only line all the rows of a taller box",
			box: () => wrapping({ height: 5, alignItems: "center" }, item(4)),
			columns: 10,
			height: 5,
			children: [[0, 2, 4, 1]],
		},
		{
			name: "keeps the height of the lines in a shorter box",
			box: () => wrapping({ height: 2 }, ...items(6, 6, 6)),
			columns: 10,
			height: 2,
			children: [
				[0, 0, 6, 1],
				[0, 1, 6, 1],
				[0, 2, 6, 1],
			],
		},
	];
	for (const { name, box, columns, height, children } of cases) {
		it(name, () => {
			assert.deepStrictEqual(layOut(box(), columns), { own: [0, 0, columns, height], children });
		});
	}

	it("leaves hidden children out of the lines", () => {
		const hidden = item(9);
		hidden.hidden = true;
		const [first, second, third] = items(4, 5, 4);
		layOut(wrapping({ gap: 1 }, first!, hidden, second!, third!), 10);
		assert.deepStrictEqual(rectsOf([first!, second!, third!]), [
			[0, 0, 4, 1],
			[5, 0, 5, 1],
			[0, 2, 4, 1],
		]);
	});

	it("takes the rows its lines need from the elements around it, and gives back those of a line it no longer has", () => {
		const { document, render } = createDocument(24, 6);
		const pills = items(5, 5, 5, 6, 7, 5);
		const list = wrapping({ columnGap: 1, flexShrink: 1 }, ...pills);
		const labelled = row({ paddingLeft: 1, paddingRight: 1 }, item(6), list);
		const below = item(3);
		document.root.append(labelled, below);
		render();
		assert.deepStrictEqual(rectsOf([labelled, list, below]), [
			[0, 0, 24, 3],
			[7, 0, 16, 3],
			[0, 3, 24, 1],
		]);
		assert.deepStrictEqual(rectsOf(pills), [
			[7, 0, 5, 1],
			[13, 0, 5, 1],
			[7, 1, 5, 1],
			[13, 1, 6, 1],
			[7, 2, 7, 1],
			[15, 2, 5, 1],
		]);

		document.root.style.paddingRight = 1;
		pills[2]!.remove();
		render();
		assert.deepStrictEqual(rectsOf([labelled, below]), [
			[0, 0, 23, 3],
			[0, 3, 23, 1],
		]);
		pills[3]!.remove();
		render();
		assert.deepStrictEqual(rectsOf([labelled, below, pills[5]!]), [
			[0, 0, 23, 2],
			[0, 2, 23, 1],
			[15, 1, 5, 1],
		]);
	});

	it("sizes a box as wide as its content by one line, and by the lines it takes in less room", () => {
		const { document, render } = createDocument(40, 20);
		const wide = wrapping({ position: "absolute", left: 0, top: 0, columnGap: 1 }, ...items(5, 5, 5, 6, 7, 5));
		const narrow = wrapping({ position: "absolute", left: 0, right: 14, top: 0, columnGap: 1 }, ...items(5, 5, 5, 6, 7, 5));
		document.root.append(wide, narrow);
		render();
		assert.deepStrictEqual(rectsOf([wide, narrow]), [
			[0, 0, 38, 1],
			[0, 0, 26, 2],
		]);
	});

	it("makes a dialog as tall as the lines it holds", () => {
		const { document, render } = createDocument(30, 9);
		const dialog = new Dialog();
		Object.assign(dialog.style, { borderStyle: "solid", maxWidth: 14 });
		dialog.append(wrapping({ columnGap: 1 }, new TextBlock("alpha"), new TextBlock("beta"), new TextBlock("gamma")));
		document.root.append(dialog);
		dialog.showModal();
		assert.deepStrictEqual(render().slice(2, 6), [
			`${" ".repeat(8)}┌────────────┐`,
			`${" ".repeat(8)}│alpha beta  │`,
			`${" ".repeat(8)}│gamma       │`,
			`${" ".repeat(8)}└────────────┘`,
		]);
	});

	it("scrolls to lines below a scroll view, and gives the pointer to the child it shows", () => {
		const { document, render } = createDocument(12, 2);
		const view = new ScrollView();
		Object.assign(view.style, { flexDirection: "row", flexWrap: "wrap", rowGap: 1, height: 2 });
		withoutScrollbars(view);
		const [first, second, third] = ["first", "second", "third"].map((text) => new TextBlock(text));
		for (const child of [first!, second!, third!]) Object.assign(child.style, { flexShrink: 0, width: 8 });
		view.append(first!, second!, third!);
		document.root.append(view);
		assert.deepStrictEqual(render(), ["first", ""]);
		assert.strictEqual(view.scrollHeight, 5);

		third!.scrollIntoView();
		assert.deepStrictEqual(render(), ["", "third"]);
		assert.strictEqual(hitTest(document, 2, 1)?.element, third);
	});
});

describe("rowGap and columnGap", () => {
	const threeInTwelve = (style: BoxStyle): Rects => layOut(wrapping(style, ...items(5, 5, 5)), 12).children;

	it("space lines and the children on them, each in place of gap", () => {
		assert.deepStrictEqual(threeInTwelve({ gap: 1 }), [
			[0, 0, 5, 1],
			[6, 0, 5, 1],
			[0, 2, 5, 1],
		]);
		assert.deepStrictEqual(threeInTwelve({ gap: 1, rowGap: 0 }), [
			[0, 0, 5, 1],
			[6, 0, 5, 1],
			[0, 1, 5, 1],
		]);
		assert.deepStrictEqual(threeInTwelve({ gap: 1, columnGap: 3 }), [
			[0, 0, 5, 1],
			[0, 2, 5, 1],
			[0, 4, 5, 1],
		]);
	});

	it("space the children of a row by columnGap and those of a column by rowGap", () => {
		const across = row({ gap: 1, columnGap: 2, rowGap: 5 }, ...items(3, 3));
		assert.deepStrictEqual(layOut(across, 12), {
			own: [0, 0, 12, 1],
			children: [
				[0, 0, 3, 1],
				[5, 0, 3, 1],
			],
		});
		const down = row({ flexDirection: "column", gap: 1, rowGap: 2, columnGap: 5 }, ...items(3, 3));
		assert.deepStrictEqual(layOut(down, 12), {
			own: [0, 0, 12, 4],
			children: [
				[0, 0, 12, 1],
				[0, 3, 12, 1],
			],
		});
	});

	it("give way to a gap set after them, as with the CSS shorthand", () => {
		const { document, render } = createDocument(12, 6);
		const box = wrapping({ rowGap: 0, columnGap: 3 }, ...items(5, 5, 5));
		document.root.append(box);
		box.style.gap = 1;
		render();
		assert.deepStrictEqual(rectsOf(box.children), [
			[0, 0, 5, 1],
			[6, 0, 5, 1],
			[0, 2, 5, 1],
		]);
	});
});
