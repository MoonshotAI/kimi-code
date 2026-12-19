import assert from "node:assert";
import { describe, it } from "node:test";
import { indexedColor, rgbColor } from "../src/colors.ts";
import { CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { Theme, themeColor, withAlpha } from "../src/dom/color.ts";
import { paintDocument, renderElementToAnsiLines, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import { Box } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";

const dark = new Theme({ text: rgbColor(224, 224, 224), accent: rgbColor(104, 168, 255), panel: rgbColor(30, 30, 30) });
const light = new Theme({ text: rgbColor(26, 26, 26), accent: rgbColor(0, 90, 200), panel: rgbColor(250, 250, 250) });

function createDocument(columns: number, rows: number) {
	let renders = 0;
	const document = new TuiDocument({ requestRender: () => renders++ });
	let buffer = new CellBuffer(columns, rows);
	const paint = (): CellBuffer => {
		layoutDocument(document, columns, rows);
		buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return buffer;
	};
	return { document, paint, renders: () => renders };
}

function rgb(r: number, g: number, b: number): number {
	return cellColor(rgbColor(r, g, b));
}

describe("theme colors", () => {
	it("paints the color the document theme gives the name, and the next theme's after it is assigned", () => {
		const { document, paint, renders } = createDocument(4, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, { color: themeColor("accent"), backgroundColor: themeColor("panel") });
		document.root.append(block);
		document.theme = dark;
		let buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[0]], [rgb(104, 168, 255), rgb(30, 30, 30)]);

		const before = renders();
		document.theme = dark;
		assert.strictEqual(renders(), before);
		document.theme = light;
		assert.strictEqual(renders(), before + 1);
		buffer = paint();
		assert.deepStrictEqual([buffer.fg[1], buffer.bg[1]], [rgb(0, 90, 200), rgb(250, 250, 250)]);
	});

	it("names theme colors on borders and spans as well", () => {
		const { document, paint } = createDocument(5, 3);
		const box = new Box();
		Object.assign(box.style, { borderStyle: "rounded", borderColor: themeColor("accent") });
		const span = new Span("x");
		Object.assign(span.style, { color: themeColor("text") });
		const block = new TextBlock();
		block.append(span);
		box.append(block);
		document.root.append(box);
		document.theme = dark;
		const buffer = paint();
		assert.strictEqual(buffer.fg[0], rgb(104, 168, 255));
		assert.strictEqual(buffer.fg[5 + 1], rgb(224, 224, 224));
	});

	it("throws with the name when the theme has no such color, or the document has no theme", () => {
		const { document, paint } = createDocument(4, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, { color: themeColor("missing") });
		document.root.append(block);
		assert.throws(paint, /No document theme to paint the color "missing" with/);
		document.theme = dark;
		assert.throws(paint, /The document theme has no color "missing"/);
	});

	it("renders an element of a document to lines with the document's theme and the terminal's colors", () => {
		const { document } = createDocument(4, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, { color: themeColor("accent"), backgroundColor: withAlpha(themeColor("text"), 0.5) });
		document.root.append(block);
		document.theme = dark;
		setTerminalColors(document, { background: { r: 0, g: 0, b: 0 } });
		assert.deepStrictEqual(renderElementToAnsiLines(block, 4), [
			"\x1b[38;2;104;168;255;48;2;112;112;112mab\x1b[39m  \x1b[0m",
		]);

		block.remove();
		assert.throws(() => renderElementToAnsiLines(block, 4), /No document theme to paint the color "accent" with/);
	});

	it("copies and freezes the colors a theme is made with", () => {
		const colors = { text: rgbColor(1, 2, 3) };
		const theme = new Theme(colors);
		colors.text = rgbColor(9, 9, 9);
		assert.deepStrictEqual(theme.colors.text, rgbColor(1, 2, 3));
		assert.ok(Object.isFrozen(theme.colors));
	});
});

describe("colors with an opacity", () => {
	it("rejects an opacity outside 0 to 1", () => {
		for (const alpha of [-0.1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			assert.throws(() => withAlpha(rgbColor(0, 0, 0), alpha), /alpha must be between 0 and 1/);
		}
		assert.deepStrictEqual(withAlpha(themeColor("text"), 0.08), { kind: "alpha", color: themeColor("text"), alpha: 0.08 });
	});

	it("mixes a background with the terminal background where the cell has the default one", () => {
		const { document, paint } = createDocument(2, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, { backgroundColor: withAlpha(rgbColor(200, 0, 0), 0.25) });
		document.root.append(block);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 40 } });
		assert.strictEqual(paint().bg[0], rgb(50, 0, 30));
	});

	it("mixes a span's background with the background of the text around it, theme colors included", () => {
		const { document, paint } = createDocument(3, 1);
		const span = new Span("b");
		Object.assign(span.style, { backgroundColor: withAlpha(themeColor("text"), 0.5) });
		const block = new TextBlock("a");
		block.append(span, "c");
		Object.assign(block.style, { backgroundColor: rgbColor(0, 0, 200) });
		document.root.append(block);
		document.theme = dark;
		const buffer = paint();
		assert.deepStrictEqual([buffer.bg[0], buffer.bg[1]], [rgb(0, 0, 200), rgb(112, 112, 212)]);
		document.theme = light;
		assert.strictEqual(paint().bg[1], rgb(13, 13, 113));
	});

	it("mixes text with the background of its cell", () => {
		const { document, paint } = createDocument(1, 1);
		const block = new TextBlock("a");
		Object.assign(block.style, { color: withAlpha(rgbColor(255, 255, 255), 0.5), backgroundColor: rgbColor(0, 0, 100) });
		document.root.append(block);
		assert.strictEqual(paint().fg[0], rgb(128, 128, 178));
	});

	it("leaves the cell's background when the terminal did not report the default one, and paints text opaque", () => {
		const { document, paint } = createDocument(2, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, { color: withAlpha(rgbColor(200, 0, 0), 0.5), backgroundColor: withAlpha(indexedColor(4), 0.5) });
		document.root.append(block);
		let buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[0]], [rgb(200, 0, 0), 0]);

		setTerminalColors(document, { background: { r: 0, g: 0, b: 0 } });
		buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[0]], [rgb(100, 0, 32), rgb(0, 0, 64)]);
	});
});
