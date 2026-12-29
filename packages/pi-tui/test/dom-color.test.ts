import assert from "node:assert";
import { describe, it } from "node:test";
import { type Color, indexedColor, oklchColor, rgbColor } from "../src/colors.ts";
import { CellAttr, CellBuffer, cellColor } from "../src/dom/cell-buffer.ts";
import { colorMix, type StyleColor, Theme, themeColor, withAlpha } from "../src/dom/color.ts";
import { paintDocument, renderElementToAnsiLines, setTerminalColors, TuiDocument } from "../src/dom/document.ts";
import { Box } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { TestTui } from "./test-tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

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

	it("renders an element on a TuiDomScreen to lines with the screen's colorMode", () => {
		const block = new TextBlock("ab");
		block.style.color = themeColor("accent");
		block.style.bold = true;
		const noneScreen = new TuiDomScreen(new VirtualTerminal(4, 1), { colorMode: "none" });
		noneScreen.document.theme = dark;
		noneScreen.document.root.append(block);
		assert.deepStrictEqual(renderElementToAnsiLines(block, 4), ["\x1b[1mab\x1b[0m"]);

		const basicScreen = new TuiDomScreen(new VirtualTerminal(4, 1), { colorMode: "16color" });
		basicScreen.document.theme = dark;
		basicScreen.document.root.append(block);
		assert.deepStrictEqual(renderElementToAnsiLines(block, 4), ["\x1b[1;36mab\x1b[0m"]);
	});

	it("copies and freezes the colors a theme is made with", () => {
		const colors = { text: rgbColor(1, 2, 3) };
		const theme = new Theme(colors);
		colors.text = rgbColor(9, 9, 9);
		assert.deepStrictEqual(theme.colors.text, rgbColor(1, 2, 3));
		assert.ok(Object.isFrozen(theme.colors));
	});
});

describe("colors out of range", () => {
	it("count each channel as 0 or 255, as Chrome 159 does in rgb(), and a palette index as the first or the last", () => {
		const cases: readonly (readonly [out: Color, counts: Color])[] = [
			[{ kind: "rgb", r: -5, g: 2, b: 3 }, rgbColor(0, 2, 3)],
			[{ kind: "rgb", r: 1e9, g: 300, b: -0.1 }, rgbColor(255, 255, 0)],
			[{ kind: "rgb", r: 1, g: Number.POSITIVE_INFINITY, b: Number.NEGATIVE_INFINITY }, rgbColor(1, 255, 0)],
			[{ kind: "indexed", index: -1 }, indexedColor(0)],
			[{ kind: "indexed", index: 256 }, indexedColor(255)],
			[{ kind: "indexed", index: 1e9 }, indexedColor(255)],
		];
		const uses: readonly ((color: Color, document: TuiDocument) => StyleColor)[] = [
			(color) => color,
			(color) => colorMix(color, rgbColor(0, 0, 0), 0.5),
			(color) => withAlpha(color, 0.5),
			(color, document) => {
				document.theme = new Theme({ named: color });
				return themeColor("named");
			},
		];
		for (const [out, counts] of cases) {
			for (const use of uses) {
				const [painted, expected] = [out, counts].map((color) => {
					const { document, paint } = createDocument(4, 1);
					setTerminalColors(document, { background: { r: 10, g: 20, b: 30 } });
					const block = new TextBlock("ab");
					Object.assign(block.style, { color: use(color, document), backgroundColor: use(color, document) });
					document.root.append(block);
					const buffer = paint();
					return [buffer.rowText(0).trim(), buffer.fg[0], buffer.bg[0]];
				});
				assert.strictEqual(painted![0], "ab");
				assert.deepStrictEqual(painted, expected, `${JSON.stringify(out)} in ${use}`);
			}
		}
	});
});

describe("box opacity", () => {
	/** A box three columns wide with a top border over "abc": "b" sets a background and "c" is faint. */
	function fadedBox(opacity: number) {
		const { document, paint } = createDocument(4, 2);
		const box = new Box();
		Object.assign(box.style, { width: 3, borderTopStyle: "solid", borderColor: rgbColor(0, 200, 100), opacity });
		const text = new TextBlock("a");
		text.style.color = rgbColor(200, 100, 0);
		const set = new Span("b");
		set.style.backgroundColor = rgbColor(100, 0, 0);
		const faint = new Span("c");
		faint.style.dim = true;
		text.append(set, faint);
		box.append(text);
		document.root.append(box);
		return { document, paint, box };
	}

	it("mixes what the box paints with the background under it, once the terminal reported it", () => {
		const { document, paint } = fadedBox(0.6);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 100 }, foreground: { r: 200, g: 200, b: 200 } });
		const buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[0], buffer.fg[3]], [rgb(0, 120, 100), 0, 0]);
		assert.deepStrictEqual(
			[buffer.fg[4], buffer.bg[4], buffer.fg[5], buffer.bg[5], buffer.fg[6], buffer.attrs[6]],
			[rgb(120, 60, 40), 0, rgb(120, 60, 40), rgb(60, 0, 40), rgb(66, 33, 67), 0],
		);
	});

	it("makes what the box paints faint until the terminal reported its background", () => {
		const { paint } = fadedBox(0.6);
		const buffer = paint();
		const dim = (cell: number) => (buffer.attrs[cell]! & CellAttr.Dim) !== 0;
		assert.deepStrictEqual([dim(0), dim(4), dim(5), dim(6), dim(3), dim(7)], [true, true, true, true, false, false]);
		assert.deepStrictEqual([buffer.fg[4], buffer.bg[5]], [rgb(200, 100, 0), rgb(100, 0, 0)]);
	});

	it("leaves the cells under the box that the box does not paint as they were", () => {
		const { document, paint } = createDocument(4, 2);
		const under = new TextBlock("zzzz");
		under.style.color = rgbColor(0, 200, 0);
		const box = new Box();
		Object.assign(box.style, { position: "absolute", top: 0, left: 0, width: 4, height: 2, opacity: 0.5 });
		const text = new TextBlock("a");
		text.style.color = rgbColor(200, 100, 0);
		box.append(text);
		document.root.append(under, box);
		const cells = (buffer: CellBuffer) =>
			[0, 1, 3, 5].map((cell) => [buffer.chars[cell], buffer.fg[cell], buffer.attrs[cell]]);
		const z = ["z", rgb(0, 200, 0), 0];
		const erased = [" ", 0, 0];
		assert.deepStrictEqual(cells(paint()), [["a", rgb(200, 100, 0), CellAttr.Dim], z, z, erased]);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 100 } });
		assert.deepStrictEqual(cells(paint()), [["a", rgb(100, 50, 50), 0], z, z, erased]);
	});

	it("multiplies the opacities of nested boxes, and paints a box at 1 or with none as it is", () => {
		const { document, paint } = createDocument(3, 1);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 100 } });
		const row = new Box();
		row.style.flexDirection = "row";
		const cells = [0.5, 1, undefined].map((opacity) => {
			const outer = new Box();
			Object.assign(outer.style, { width: 1, opacity });
			const inner = new Box();
			inner.style.opacity = 0.5;
			const text = new TextBlock("x");
			text.style.color = rgbColor(200, 100, 0);
			inner.append(text);
			outer.append(inner);
			return outer;
		});
		row.append(...cells);
		document.root.append(row);
		const buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.fg[1], buffer.fg[2]], [rgb(50, 25, 75), rgb(100, 50, 50), rgb(100, 50, 50)]);
	});

	it("fades the absolutely positioned descendants that show outside the box too", () => {
		const { document, paint } = createDocument(4, 2);
		setTerminalColors(document, { background: { r: 0, g: 0, b: 100 } });
		const box = new Box();
		Object.assign(box.style, { width: 2, height: 1, opacity: 0.5 });
		const outside = new TextBlock("a");
		Object.assign(outside.style, { position: "absolute", top: 1, left: 2, color: rgbColor(200, 100, 0) });
		box.append(outside);
		document.root.append(box);
		const buffer = paint();
		assert.deepStrictEqual([buffer.chars[4 + 2], buffer.fg[4 + 2]], ["a", rgb(100, 50, 50)]);
	});
});

describe("colors with an opacity", () => {
	it("keeps the opacity from 0 to 1", () => {
		for (const [alpha, kept] of [
			[-0.1, 0],
			[1.5, 1],
			[Number.NaN, 0],
			[Number.NEGATIVE_INFINITY, 0],
			[Number.POSITIVE_INFINITY, 1],
		] as const) {
			assert.strictEqual(withAlpha(rgbColor(0, 0, 0), alpha).alpha, kept, `${alpha}`);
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

	it("compares StyleColor values structurally so repeated themeColor and withAlpha assignments do not request redundant renders", async () => {
		const tui = new TestTui(32, 6);
		tui.document.theme = new Theme({
			text: rgbColor(220, 220, 220),
			accent: rgbColor(80, 160, 255),
		});
		const outer = new Box();
		const box = new Box();
		const label = new TextBlock("Styled");
		box.append(label);
		outer.append(box);
		outer.style.borderColor = themeColor("text");
		box.style.borderTopColor = indexedColor(42);
		box.style.borderBottomColor = oklchColor(0.6, 0.12, 200);
		label.style.color = withAlpha(themeColor("text"), 0.5);
		label.style.backgroundColor = rgbColor(10, 20, 30);
		tui.document.root.append(outer);

		await tui.start();
		await tui.draw();

		let renderRequests = 0;
		const originalRequestRender = tui.host.requestRender.bind(tui.host);
		tui.host.requestRender = (force?: boolean) => {
			renderRequests += 1;
			originalRequestRender(force);
		};

		outer.style.borderColor = themeColor("text");
		box.style.borderTopColor = indexedColor(42);
		box.style.borderBottomColor = oklchColor(0.6, 0.12, 200);
		label.style.color = withAlpha(themeColor("text"), 0.5);
		label.style.backgroundColor = rgbColor(10, 20, 30);
		assert.strictEqual(renderRequests, 0);

		label.style.color = withAlpha(themeColor("accent"), 0.5);
		assert.strictEqual(renderRequests, 1);
		await tui.draw();
		tui.stop();
	});
});

describe("color mixes", () => {
	it("mixes ratio of the second color into the first, rounding each channel as color-mix() in sRGB does", () => {
		const { document, paint } = createDocument(3, 1);
		const block = new TextBlock();
		const spans = [0, 0.25, 1].map((ratio) => {
			const span = new Span("x");
			span.style.color = colorMix(rgbColor(10, 20, 30), rgbColor(20, 40, 60), ratio);
			return span;
		});
		block.append(...spans);
		document.root.append(block);
		const buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.fg[1], buffer.fg[2]], [rgb(10, 20, 30), rgb(13, 25, 38), rgb(20, 40, 60)]);
	});

	it("rounds a mix before it is mixed again, where CSS keeps the fractions", () => {
		const { document, paint } = createDocument(1, 1);
		const block = new TextBlock("x");
		const half = colorMix(rgbColor(0, 0, 0), rgbColor(1, 1, 1), 0.5);
		block.style.color = colorMix(half, rgbColor(0, 0, 0), 0.5);
		document.root.append(block);
		assert.strictEqual(paint().fg[0], rgb(1, 1, 1));
	});

	it("mixes the colors of the theme the frame paints with, so a new theme changes the mix in the next frame", () => {
		const { document, paint, renders } = createDocument(2, 1);
		const block = new TextBlock("ab");
		Object.assign(block.style, {
			color: colorMix(themeColor("text"), themeColor("accent"), 0.5),
			backgroundColor: colorMix(themeColor("panel"), rgbColor(0, 0, 0), 0.5),
		});
		document.root.append(block);
		assert.throws(paint, /No document theme to paint the color "panel" with/);
		document.theme = dark;
		let buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[0]], [rgb(164, 196, 240), rgb(15, 15, 15)]);
		const before = renders();
		document.theme = light;
		assert.strictEqual(renders(), before + 1);
		buffer = paint();
		assert.deepStrictEqual([buffer.fg[1], buffer.bg[1]], [rgb(13, 58, 113), rgb(125, 125, 125)]);
	});

	it("keeps the ratio from 0 to 1, and freezes the mix", () => {
		for (const [ratio, kept] of [
			[-0.01, 0],
			[1.01, 1],
			[Number.NaN, 0],
			[Number.NEGATIVE_INFINITY, 0],
			[Number.POSITIVE_INFINITY, 1],
		] as const) {
			assert.strictEqual(colorMix(rgbColor(0, 0, 0), rgbColor(1, 1, 1), ratio).ratio, kept, `${ratio}`);
		}
		const mix = colorMix(themeColor("text"), rgbColor(1, 2, 3), 0.4);
		assert.deepStrictEqual(mix, { kind: "mix", a: themeColor("text"), b: rgbColor(1, 2, 3), ratio: 0.4 });
		assert.ok(Object.isFrozen(mix));
	});

	it("compares mixes structurally, so setting an equal mix again does not ask for a frame", () => {
		const { document, renders } = createDocument(2, 1);
		const block = new TextBlock("ab");
		document.root.append(block);
		block.style.color = colorMix(themeColor("text"), colorMix(rgbColor(1, 2, 3), themeColor("accent"), 0.5), 0.2);
		const before = renders();
		block.style.color = colorMix(themeColor("text"), colorMix(rgbColor(1, 2, 3), themeColor("accent"), 0.5), 0.2);
		assert.strictEqual(renders(), before);
		block.style.color = colorMix(themeColor("text"), colorMix(rgbColor(1, 2, 3), themeColor("accent"), 0.6), 0.2);
		assert.strictEqual(renders(), before + 1);
	});

	it("keeps painting a mix that text laid out in an earlier frame refers to after a frame with thousands of others", () => {
		const { document, paint } = createDocument(8, 4);
		const kept = new TextBlock("k");
		kept.style.color = colorMix(rgbColor(0, 0, 0), rgbColor(200, 100, 50), 0.5);
		const filled = new TextBlock();
		filled.style.backgroundColor = colorMix(rgbColor(0, 0, 0), rgbColor(100, 200, 0), 0.5);
		const opaque = new Span("t");
		opaque.style.backgroundColor = rgbColor(0, 0, 200);
		filled.append(opaque);
		const faint = new TextBlock();
		const mixed = new Span();
		mixed.style.backgroundColor = colorMix(rgbColor(0, 0, 0), rgbColor(100, 200, 0), 0.5);
		const translucent = new Span("u");
		translucent.style.backgroundColor = withAlpha(rgbColor(0, 0, 200), 0.5);
		mixed.append(translucent);
		faint.append(mixed);
		const many = new TextBlock();
		many.style.textWrap = "nowrap";
		many.append(
			...Array.from({ length: 5000 }, (_, index) => {
				const span = new Span("m");
				span.style.color = colorMix(rgbColor(0, 0, 0), rgbColor(255, 255, 255), index / 5000);
				return span;
			}),
		);
		document.root.append(kept, filled, faint, many);
		let buffer = paint();
		const painted = [buffer.fg[0], buffer.bg[9], buffer.bg[16]];
		assert.deepStrictEqual(painted, [rgb(100, 50, 25), rgb(50, 100, 0), rgb(25, 50, 100)]);

		many.remove();
		const fresh = new TextBlock("f");
		fresh.style.color = colorMix(rgbColor(0, 0, 0), rgbColor(10, 10, 10), 1);
		document.root.append(fresh);
		buffer = paint();
		assert.deepStrictEqual([buffer.fg[0], buffer.bg[9], buffer.bg[16], buffer.fg[24]], [...painted, rgb(10, 10, 10)]);
	});
});
