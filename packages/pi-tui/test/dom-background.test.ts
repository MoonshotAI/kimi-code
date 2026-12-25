import assert from "node:assert";
import { describe, it } from "node:test";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellBuffer, ColorMode, packColor } from "../src/dom/cell-buffer.ts";
import { withAlpha } from "../src/dom/color.ts";
import { paintDocument, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Popover } from "../src/dom/popover.ts";
import { TextBlock } from "../src/dom/text.ts";
import { Input } from "../src/dom/text-control.ts";

const BLUE = packColor(ColorMode.Palette16, 4);
const RED = packColor(ColorMode.Palette16, 1);

function createDocument(columns: number, rows: number) {
	const document = new TuiDocument({ requestRender: () => {} });
	const paint = (): CellBuffer => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return buffer;
	};
	return { document, paint };
}

function backgrounds(buffer: CellBuffer, y: number): number[] {
	return Array.from({ length: buffer.width }, (_, x) => buffer.bg[y * buffer.width + x]!);
}

function rows(buffer: CellBuffer): string[] {
	return Array.from({ length: buffer.height }, (_, y) => buffer.rowText(y));
}

function blueLayer(): TextBlock {
	const layer = new TextBlock();
	Object.assign(layer.style, {
		position: "absolute",
		top: 0,
		right: 0,
		bottom: 0,
		left: 0,
		backgroundColor: indexedColor(4),
	});
	return layer;
}

describe("cells without a background of their own", () => {
	it("keep the background painted under their text, as CSS text on a transparent background does", () => {
		const { document, paint } = createDocument(6, 1);
		const box = new Box();
		box.append(blueLayer(), new TextBlock("ab"));
		document.root.append(box);
		const buffer = paint();
		assert.deepStrictEqual(rows(buffer), ["ab    "]);
		assert.deepStrictEqual(backgrounds(buffer, 0), [BLUE, BLUE, BLUE, BLUE, BLUE, BLUE]);
	});

	it("keep it under the glyphs of a border", () => {
		const { document, paint } = createDocument(4, 3);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "solid", height: 3 });
		box.append(blueLayer());
		const outer = new Box();
		outer.append(blueLayer(), box);
		document.root.append(outer);
		const buffer = paint();
		assert.deepStrictEqual(rows(buffer), ["┌──┐", "│  │", "└──┘"]);
		for (const y of [0, 1, 2]) assert.deepStrictEqual(backgrounds(buffer, y), [BLUE, BLUE, BLUE, BLUE]);
	});

	it("keep it under the text of an Input and under the glyphs of a scroll bar", () => {
		const { document, paint } = createDocument(6, 3);
		const input = new Input();
		input.value = "hi";
		const view = new ScrollView();
		view.style.height = 2;
		view.append(new TextBlock("1"), new TextBlock("2"), new TextBlock("3"));
		const box = new Box();
		box.append(blueLayer(), input, view);
		document.root.append(box);
		const buffer = paint();
		assert.deepStrictEqual(
			rows(buffer).map((row) => row.trimEnd()),
			["hi", "1    ┃", "2    ┃"],
		);
		for (const y of [0, 1, 2]) assert.deepStrictEqual(backgrounds(buffer, y), Array(6).fill(BLUE));
	});

	it("do not show through a popover, which clears the cells under it first", () => {
		const { document, paint } = createDocument(6, 2);
		const box = new Box();
		box.style.height = 2;
		const anchor = new TextBlock("x");
		const popover = new Popover();
		popover.append(new TextBlock("pop"));
		box.append(blueLayer(), anchor, popover);
		document.root.append(box);
		popover.anchor = anchor;
		popover.show();
		const buffer = paint();
		assert.deepStrictEqual(rows(buffer), ["x     ", "pop   "]);
		assert.deepStrictEqual(backgrounds(buffer, 1), [0, 0, 0, BLUE, BLUE, BLUE]);
	});
});

describe("Box backgroundColor", () => {
	it("paints under the border and the children, whose cells without a background of their own keep it", () => {
		const { document, paint } = createDocument(6, 3);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "solid", height: 3, backgroundColor: indexedColor(4) });
		box.append(new TextBlock("ab"));
		document.root.append(box);
		const buffer = paint();
		assert.deepStrictEqual(rows(buffer), ["┌────┐", "│ab  │", "└────┘"]);
		for (const y of [0, 1, 2]) assert.deepStrictEqual(backgrounds(buffer, y), Array(6).fill(BLUE));
	});

	it("is painted over by a child that sets its own background, and paints nothing unless set", () => {
		const { document, paint } = createDocument(4, 2);
		const child = new TextBlock("ab");
		Object.assign(child.style, { width: 2, backgroundColor: indexedColor(1) });
		const box = new Box();
		Object.assign(box.style, { flexDirection: "row", backgroundColor: indexedColor(4) });
		box.append(child, new TextBlock("c"));
		const plain = new Box();
		plain.append(new TextBlock("d"));
		document.root.append(box, plain);
		const buffer = paint();
		assert.deepStrictEqual(rows(buffer), ["abc ", "d   "]);
		assert.deepStrictEqual(backgrounds(buffer, 0), [RED, RED, BLUE, BLUE]);
		assert.deepStrictEqual(backgrounds(buffer, 1), [0, 0, 0, 0]);
	});

	it("hides what was painted under the box with an opaque color, and mixes a color with an opacity with it", () => {
		const { document, paint } = createDocument(6, 2);
		const cover = (top: number, backgroundColor: Box["style"]["backgroundColor"]): Box => {
			const box = new Box();
			Object.assign(box.style, { position: "absolute", top, left: 1, width: 2, height: 1, backgroundColor });
			return box;
		};
		setTerminalColors(document, { background: { r: 0, g: 0, b: 0 } });
		document.root.append(
			new TextBlock("abcdef"),
			new TextBlock("ghijkl"),
			cover(0, indexedColor(4)),
			cover(1, withAlpha(rgbColor(200, 0, 0), 0.5)),
		);
		const buffer = paint();
		const mixed = packColor(ColorMode.Rgb, 0x640000);
		assert.deepStrictEqual(rows(buffer), ["a  def", "ghijkl"]);
		assert.deepStrictEqual(backgrounds(buffer, 0), [0, BLUE, BLUE, 0, 0, 0]);
		assert.deepStrictEqual(backgrounds(buffer, 1), [0, mixed, mixed, 0, 0, 0]);
	});

	it("fades with the rest of what the box paints by its opacity", () => {
		const { document, paint } = createDocument(2, 1);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 0 } });
		const box = new Box();
		Object.assign(box.style, { backgroundColor: rgbColor(200, 0, 0), opacity: 0.5 });
		box.append(new TextBlock("ab"));
		document.root.append(box);
		const buffer = paint();
		assert.deepStrictEqual(backgrounds(buffer, 0), Array(2).fill(packColor(ColorMode.Rgb, 0x640000)));
	});
});
