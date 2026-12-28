import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { type Color, colorToRgb, indexedColor, oklchColor, rgbColor } from "../src/colors.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellAttr, CellBuffer, ColorMode, packColor } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, ScrollView, type SpanStyle } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { isTextSelectable, replaceTextWhileLayingOut, Span, TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { wrapTextWithAnsi } from "../src/utils.ts";

const WIDTHS = [1, 2, 3, 4, 24, 40, 80, 120];

interface Piece {
	readonly text?: string;
	readonly style?: SpanStyle;
	readonly href?: string;
	readonly children?: readonly Content[];
}

type Content = string | Piece;

function contentOf(node: Content): Span | string {
	if (typeof node === "string") return node;
	const span = new Span(node.text);
	Object.assign(span.style, node.style);
	span.href = node.href;
	span.append(...(node.children ?? []).map(contentOf));
	return span;
}

function blockOf(content: readonly Content[]): TextBlock {
	const block = new TextBlock();
	block.append(...content.map(contentOf));
	return block;
}

function colorParams(color: Color, base: 30 | 40): string {
	if (color.kind === "indexed") {
		if (color.index < 8) return String(base + color.index);
		if (color.index < 16) return String(base + 60 + color.index - 8);
		return `${base + 8};5;${color.index}`;
	}
	const { r, g, b } = colorToRgb(color);
	return `${base + 8};2;${Math.round(r)};${Math.round(g)};${Math.round(b)}`;
}

const SGR_ATTRIBUTES = [
	["bold", 1],
	["dim", 2],
	["italic", 3],
	["underline", 4],
	["inverse", 7],
	["strikethrough", 9],
] as const;

function sgr(style: SpanStyle): string {
	const params: (string | number)[] = [];
	for (const [key, code] of SGR_ATTRIBUTES) if (style[key]) params.push(code);
	if (style.color) params.push(colorParams(style.color, 30));
	if (style.backgroundColor) params.push(colorParams(style.backgroundColor, 40));
	return `\x1b[0m${params.length > 0 ? `\x1b[${params.join(";")}m` : ""}`;
}

function ansiOf(content: readonly Content[]): string {
	let ansi = "";
	let pen = sgr({});
	let link = "";
	const write = (text: string, style: SpanStyle, href: string): void => {
		const next = sgr(style);
		if (next !== pen) ansi += next;
		pen = next;
		if (href !== link) ansi += (link ? "\x1b]8;;\x1b\\" : "") + (href ? `\x1b]8;;${href}\x1b\\` : "");
		link = href;
		ansi += text;
	};
	const visit = (nodes: readonly Content[], style: SpanStyle, href: string): void => {
		for (const node of nodes) {
			if (typeof node === "string") {
				write(node, style, href);
				continue;
			}
			const own = { ...style, ...node.style };
			const ownHref = node.href || href;
			if (node.text) write(node.text, own, ownHref);
			visit(node.children ?? [], own, ownHref);
		}
	};
	visit(content, {}, "");
	return ansi;
}

function createDocument(columns: number, rows: number) {
	const host = {
		renderRequests: 0,
		requestRender: () => {
			host.renderRequests++;
		},
	};
	const document = new TuiDocument(host);
	const paint = (): CellBuffer => {
		layoutDocument(document, columns, rows);
		const buffer = new CellBuffer(columns, rows);
		paintDocument(document, buffer);
		return buffer;
	};
	const render = (): string[] => {
		const buffer = paint();
		return Array.from({ length: rows }, (_, y) => buffer.rowText(y).trimEnd());
	};
	return { document, host, paint, render };
}

function paintBlock(block: TextBlock, width: number, rows: number): CellBuffer {
	const { document, paint } = createDocument(width, rows);
	document.root.append(block);
	return paint();
}

function paintLikeTextComponents(ansi: string, width: number): CellBuffer {
	const lines = wrapTextWithAnsi(ansi.replaceAll("\t", "   "), width);
	const buffer = new CellBuffer(width, lines.length);
	lines.forEach((line, y) => buffer.writeLine(parseAnsiLine(line), 0, y, 0, width));
	return buffer;
}

interface Cell {
	readonly char: string;
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
}

function cellAt(buffer: CellBuffer, x: number, y: number): Cell {
	const index = y * buffer.width + x;
	return {
		char: buffer.chars[index]!,
		fg: buffer.fg[index]!,
		bg: buffer.bg[index]!,
		attrs: buffer.attrs[index]!,
		link: buffer.links[index]!,
	};
}

function rowsOf(buffer: CellBuffer): string[] {
	return Array.from({ length: buffer.height }, (_, y) =>
		JSON.stringify(Array.from({ length: buffer.width }, (_, x) => cellAt(buffer, x, y))),
	);
}

const BLANK = { char: " ", fg: 0, bg: 0, attrs: 0, link: "" };

function isBlankRow(row: string, width: number): boolean {
	return row === JSON.stringify(Array.from({ length: width }, () => BLANK));
}

function compare(content: readonly Content[], width: number): "same" | "extra empty rows" | "different" {
	const expected = rowsOf(paintLikeTextComponents(ansiOf(content), width));
	const { document, paint } = createDocument(width, expected.length + 10);
	const block = blockOf(content);
	document.root.append(block);
	const actual = rowsOf(paint()).slice(0, block.getBoundingClientRect().height);
	if (actual.join("\n") === expected.join("\n")) return "same";
	let next = 0;
	for (const row of expected) {
		if (row === actual[next]) next++;
		else if (!isBlankRow(row, width)) return "different";
	}
	return next === actual.length ? "extra empty rows" : "different";
}

function textRows(buffer: CellBuffer): string[] {
	return Array.from({ length: buffer.height }, (_, y) => buffer.rowText(y));
}

const WORD_CORPUS = [
	"plain words wrap between tokens at the last space that fits",
	"汉字。",
	"你好，世界",
	"中文段落，包含全角标点。还有更多的文字：测试折行！（括号）与“引号”。",
	"これは日本語のテキストです。カタカナとひらがなが混ざっています、そして漢字も。",
	"한국어 텍스트 줄바꿈 테스트입니다. 공백이 있는 문장.",
	"Mixed 中英文 text，with 标点。and spaces 在中间",
	"家庭 👨‍👩‍👧‍👦 开发者 👨‍💻 and 👩🏽‍🚀 astronaut",
	"flags 🇯🇵🇺🇸🇨🇳🇩🇪 in a row, and a lone 🇯 indicator",
	"skin tones 👍🏻 👍🏽 👍🏿 waving 👋🏾 ok",
	"see https://example.com/a/very/long/path/that/keeps/going/and/going?with=query&params=true#anchor for details",
	"https://example.com/中文路径/テスト/emoji👍/path?q=1",
	"col1\tcol2\tcol3\n\tindented\ttabs\ntrailing tab\t",
	"a\t\t\tb\t \tc",
	"first\n\n\nfourth after blank lines\n\n",
	"   leading spaces and trailing spaces   ",
	"      ",
	"windows\r\nline endings\rold mac\n\rmixed",
	"supercalifragilisticexpialidocious antidisestablishmentarianism",
	"x".repeat(150),
	"汉".repeat(70),
	"no\u00a0break\u00a0space stays\u00a0in\u00a0words",
	"全角\u3000空格\u3000分隔\u3000的文字",
	"zero\u200bwidth\u200bspace and e\u0301 combining and cafe\u0301s",
	"ภาษาไทย น้ำ ทำ ลำไย and ລາວ ນ້ຳ",
	"देवनागरी क्षत्रिय हिन्दी",
	"word 。start, x 。, punctuation ，after space",
	"aaaa bbbbbbbbbb",
	"a👍b👍🏽c🇯🇵d",
];

const WORD_STYLES: readonly SpanStyle[] = [
	{ bold: true, color: rgbColor(200, 120, 50) },
	{ backgroundColor: indexedColor(4) },
	{ color: indexedColor(214), italic: true },
	{ color: indexedColor(9), strikethrough: true, backgroundColor: indexedColor(236) },
	{ inverse: true, dim: true, color: oklchColor(0.7, 0.15, 150) },
];

function styledWords(text: string): Content[] {
	let index = 0;
	return text
		.split(/([ \t\r\n]+)/)
		.filter((part) => part !== "")
		.map((part) => {
			if (/^[ \t\r\n]+$/.test(part)) return part;
			index++;
			if (/^https?:\/\//.test(part)) return { text: part, href: part, style: { underline: true } };
			return { text: part, style: WORD_STYLES[index % WORD_STYLES.length] };
		});
}

const SPAN_CORPUS: Record<string, readonly Content[]> = {
	"background across rows": [
		"before ",
		{ text: "a background that runs across several wrapped rows of text", style: { backgroundColor: rgbColor(30, 40, 50) } },
		" after",
	],
	"link across rows": [
		"read ",
		{ text: "the linked words wrap over rows", href: "https://example.com/linked", style: { underline: true } },
		" then plain",
	],
	"long link": ["see ", { text: "https://example.com/a/very/long/path/that/keeps/going", href: "https://example.com/x" }],
	"nested overrides": [
		{
			style: { italic: true, bold: true, color: indexedColor(2) },
			children: [
				"outer text ",
				{ text: "inner text", style: { bold: false, color: indexedColor(13) }, children: [{ text: " deepest", style: { underline: true } }] },
				" outer again",
			],
		},
	],
	"CJK background": [{ text: "背景色跨越多行的一段中文文字，还有标点。", style: { backgroundColor: indexedColor(4) } }, " tail"],
	"styled tabs": ["tab\there ", { text: "styled\ttab", style: { underline: true } }],
	emoji: ["family 👨‍👩‍👧‍👦 ", { text: "flags 🇯🇵🇺🇸 skin 👍🏽", style: { backgroundColor: rgbColor(10, 20, 30) } }],
	"Thai and Lao": ["thai ", { text: "น้ำ ทำ ลำไย", style: { bold: true } }, " ລາວ ນ້ຳ"],
	"line breaks": ["line one\r\n", { text: "line two\n\nline four", style: { dim: true } }],
	"full row before a long word": [{ text: "aaaaaaaaaa bbbbbbbbbbbb", style: { bold: true } }],
};

describe("TextBlock cells", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("paints the cells the text components show for text styled a word at a time, without the empty rows styled wrapping adds", () => {
		const departures: string[] = [];
		for (const text of WORD_CORPUS) {
			for (const width of WIDTHS) {
				const result = compare(styledWords(text), width);
				if (result !== "same") departures.push(`${text} @ ${width}: ${result}`);
			}
		}
		assert.deepStrictEqual(departures, ["全角\u3000空格\u3000分隔\u3000的文字 @ 1: extra empty rows"]);
	});

	it("paints styles and links that span words across rows, without the empty rows styled wrapping adds", () => {
		const departures: string[] = [];
		for (const [name, content] of Object.entries(SPAN_CORPUS)) {
			for (const width of [...WIDTHS, 10]) {
				const result = compare(content, width);
				if (result !== "same") departures.push(`${name} @ ${width}: ${result}`);
			}
		}
		assert.deepStrictEqual(departures, [
			"background across rows @ 1: extra empty rows",
			"background across rows @ 2: extra empty rows",
			"background across rows @ 3: extra empty rows",
			"background across rows @ 4: extra empty rows",
			"link across rows @ 1: extra empty rows",
			"link across rows @ 2: extra empty rows",
			"link across rows @ 3: extra empty rows",
			"nested overrides @ 1: extra empty rows",
			"nested overrides @ 2: extra empty rows",
			"nested overrides @ 4: extra empty rows",
			"styled tabs @ 1: extra empty rows",
			"styled tabs @ 2: extra empty rows",
			"emoji @ 1: extra empty rows",
			"emoji @ 2: extra empty rows",
			"Thai and Lao @ 1: extra empty rows",
			"Thai and Lao @ 2: extra empty rows",
			"line breaks @ 1: extra empty rows",
			"line breaks @ 2: extra empty rows",
			"full row before a long word @ 1: extra empty rows",
			"full row before a long word @ 2: extra empty rows",
			"full row before a long word @ 10: extra empty rows",
		]);
	});

	it("keeps a row for leading spaces, as plain text does, where styles make wrapTextWithAnsi drop it", () => {
		const content = [{ text: "     abc", style: { bold: true } }];
		assert.deepStrictEqual(textRows(paintLikeTextComponents(ansiOf(content), 3)), ["abc"]);
		assert.deepStrictEqual(wrapTextWithAnsi("     abc", 3), ["", "abc"]);
		assert.deepStrictEqual(textRows(paintBlock(blockOf(content), 3, 3)), ["   ", "abc", "   "]);
	});
});

const EMPTY = { x: 0, y: 0, width: 0, height: 0 };
const OPEN_DOCS = "\x1b]8;;https://example.com/docs\x1b\\";

function cellsOfRow(buffer: CellBuffer, y: number): Cell[] {
	return Array.from({ length: buffer.width }, (_, x) => cellAt(buffer, x, y));
}

function selectable(block: TextBlock, shownText: string): string {
	return Array.from({ length: shownText.length }, (_, offset) =>
		isTextSelectable(block, offset) ? shownText[offset] : "_",
	).join("");
}

describe("TextBlock", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("takes a row for each line its text wraps to, and none while it has no text", () => {
		const { document, render } = createDocument(8, 5);
		const empty = new TextBlock();
		const text = new TextBlock("hello wide world");
		const spaces = new TextBlock("   ");
		document.root.append(empty, text, spaces, new TextBlock("end"));
		assert.deepStrictEqual(render(), ["hello", "wide", "world", "", "end"]);
		assert.deepStrictEqual(empty.getBoundingClientRect(), { x: 0, y: 0, width: 8, height: 0 });
		assert.deepStrictEqual(spaces.getBoundingClientRect(), { x: 0, y: 3, width: 8, height: 1 });
	});

	it("keeps each line on one row with textWrap nowrap, and ends a cut row with … with textOverflow ellipsis", () => {
		const { document, render } = createDocument(8, 4);
		const clipped = new TextBlock("hello wide world\nnext");
		clipped.style.textWrap = "nowrap";
		const ended = new TextBlock("hello wide world");
		Object.assign(ended.style, { textWrap: "nowrap", textOverflow: "ellipsis" });
		const wide = new TextBlock("abcdef中文");
		Object.assign(wide.style, { textWrap: "nowrap", textOverflow: "ellipsis" });
		document.root.append(clipped, ended, wide);
		assert.deepStrictEqual(render(), ["hello wi", "next", "hello w…", "abcdef…"]);
		assert.deepStrictEqual(ended.getBoundingClientRect(), { x: 0, y: 2, width: 8, height: 1 });

		ended.textContent = "fits";
		assert.deepStrictEqual(render(), ["hello wi", "next", "fits", "abcdef…"]);
	});

	it("keeps line breaks and shows a tab as three columns, while its text keeps the tab", () => {
		const { document, render } = createDocument(12, 3);
		const block = new TextBlock("a\tb\r\nnext");
		document.root.append(block);
		assert.deepStrictEqual(render(), ["a   b", "next", ""]);
		assert.strictEqual(block.textContent, "a\tb\r\nnext");
	});

	it("reads its text across nested spans, hidden ones included, and lists only spans as children", () => {
		const inner = new Span("c");
		const outer = new Span("b");
		outer.append(inner, "d");
		const block = new TextBlock("a");
		block.append(outer, "e");
		inner.hidden = true;
		assert.strictEqual(block.textContent, "abcde");
		assert.strictEqual(outer.textContent, "bcd");
		assert.deepStrictEqual(block.children, [outer]);
		assert.deepStrictEqual(outer.children, [inner]);
		assert.strictEqual(outer.parentElement, block);
		assert.strictEqual(inner.parentElement, outer);
	});

	it("replaces its children with the text it is given as textContent", () => {
		const { document, render } = createDocument(6, 2);
		const span = new Span("old");
		const block = new TextBlock("x");
		block.append(span);
		document.root.append(block);
		assert.deepStrictEqual(render(), ["xold", ""]);
		block.textContent = "new";
		assert.deepStrictEqual(render(), ["new", ""]);
		assert.deepStrictEqual(block.children, []);
		assert.strictEqual(span.parentElement, null);
		block.textContent = "";
		assert.deepStrictEqual(render(), ["", ""]);
		assert.strictEqual(block.getBoundingClientRect().height, 0);
	});

	it("lays out again when its text changes, moving what comes after it", () => {
		const { document, render } = createDocument(10, 5);
		const block = new TextBlock("one");
		const after = new TextBlock("after");
		document.root.append(block, after);
		assert.deepStrictEqual(render(), ["one", "after", "", "", ""]);

		block.textContent = "one two three four";
		assert.deepStrictEqual(render(), ["one two", "three four", "after", "", ""]);
		assert.deepStrictEqual(after.getBoundingClientRect(), { x: 0, y: 2, width: 10, height: 1 });

		const span = new Span(" five");
		block.append(span);
		assert.deepStrictEqual(render(), ["one two", "three four", "five", "after", ""]);
		span.textContent = " six";
		assert.deepStrictEqual(render(), ["one two", "three four", "six", "after", ""]);
		span.remove();
		assert.deepStrictEqual(render(), ["one two", "three four", "after", "", ""]);
		assert.strictEqual(span.parentElement, null);
	});

	it("streams appended text to the same cells as the whole text laid out at once", () => {
		const text = "streamed 中文段落，包含全角标点。 words with 👍🏽 emoji\nand a second line that keeps going and going";
		for (const width of [5, 13, 40]) {
			const { document, paint } = createDocument(width, 40);
			const written = new TextBlock();
			const appended = new TextBlock("> ");
			const styled = new Span();
			styled.style.color = indexedColor(5);
			appended.append(styled);
			document.root.append(written, appended);
			let last = 0;
			for (let length = 0; length <= text.length; length += 3) {
				written.textContent = text.slice(0, length);
				styled.append(text.slice(last, length));
				last = length;
				const fresh = createDocument(width, 40);
				const freshStyled = new Span(text.slice(0, length));
				freshStyled.style.color = indexedColor(5);
				const freshAppended = new TextBlock("> ");
				freshAppended.append(freshStyled);
				fresh.document.root.append(new TextBlock(text.slice(0, length)), freshAppended);
				assert.deepStrictEqual(rowsOf(paint()), rowsOf(fresh.paint()), `width ${width}, ${length} code units`);
			}
		}
	});

	it("drops the text of a hidden span from its rows, and shows it again", () => {
		const { document, render } = createDocument(10, 2);
		const span = new Span("hidden ");
		const block = new TextBlock("shown ");
		block.append(span, "end");
		document.root.append(block);
		assert.deepStrictEqual(render(), ["shown", "hidden end"]);
		span.hidden = true;
		assert.deepStrictEqual(render(), ["shown end", ""]);
		span.hidden = false;
		assert.deepStrictEqual(render(), ["shown", "hidden end"]);
	});

	it("takes no room while hidden or after it is removed", () => {
		const { document, render } = createDocument(6, 2);
		const block = new TextBlock("block");
		document.root.append(block, new TextBlock("after"));
		block.hidden = true;
		assert.deepStrictEqual(render(), ["after", ""]);
		block.hidden = false;
		assert.deepStrictEqual(render(), ["block", "after"]);
		block.remove();
		assert.deepStrictEqual(render(), ["after", ""]);
		assert.strictEqual(block.isConnected, false);
	});

	it("moves a span out of the block or span it was in", () => {
		const span = new Span("moved");
		const first = new TextBlock("1:");
		const second = new TextBlock("2:");
		first.append(span);
		second.append(span);
		assert.strictEqual(first.textContent, "1:");
		assert.strictEqual(second.textContent, "2:moved");
		const outer = new Span("[");
		second.append(outer, "]");
		outer.append(span);
		assert.strictEqual(second.textContent, "2:[moved]");
		assert.strictEqual(span.parentElement, outer);
		assert.strictEqual(span.isConnected, false);
	});

	it("keeps one children array for a block's or span's life, which changes as its spans do", () => {
		for (const container of [new TextBlock("a"), new Span("a")]) {
			const children = container.children;
			const [x, y, z] = [new Span("x"), new Span("y"), new Span("z")];
			container.append(x, "b", y);
			assert.strictEqual(container.children, children);
			assert.deepStrictEqual(children, [x, y]);
			container.append("c", x);
			assert.deepStrictEqual(children, [y, x]);
			y.remove();
			assert.deepStrictEqual(children, [x]);
			container.replaceChildren(z, "d", y);
			assert.deepStrictEqual(children, [z, y]);
			replaceTextWhileLayingOut(container, ["e", x]);
			assert.deepStrictEqual(children, [x]);
			container.textContent = "f";
			assert.deepStrictEqual(children, []);
			assert.strictEqual(container.children, children);
		}
	});

	it("takes a moved span out of the children of the block or span it leaves, and into those of the one it joins", () => {
		const { document, render } = createDocument(12, 2);
		const span = new Span("moved");
		const outer = new Span("[");
		const first = new TextBlock("1:");
		const second = new TextBlock("2:");
		document.root.append(first, second);
		const [firstChildren, secondChildren, outerChildren] = [first.children, second.children, outer.children];

		first.append(span);
		assert.deepStrictEqual(firstChildren, [span]);
		second.append(span, outer, "]");
		assert.deepStrictEqual(firstChildren, []);
		assert.deepStrictEqual(secondChildren, [span, outer]);
		outer.append(span);
		assert.deepStrictEqual(secondChildren, [outer]);
		assert.deepStrictEqual(outerChildren, [span]);
		assert.deepStrictEqual(render(), ["1:", "2:[moved]"]);
		second.replaceChildren(span);
		assert.deepStrictEqual(secondChildren, [span]);
		assert.deepStrictEqual(outerChildren, []);
		assert.deepStrictEqual(render(), ["1:", "moved"]);
	});

	it("refuses to put a span in a box, or inside itself, and leaves the tree as it was", () => {
		const span = new Span("a");
		const inner = new Span("b");
		span.append(inner);
		const block = new TextBlock();
		block.append(span);
		assert.throws(() => new Box().append(span as never));
		assert.throws(() => inner.append(span));
		assert.throws(() => span.replaceChildren("x", span));
		assert.strictEqual(span.parentElement, block);
		assert.strictEqual(inner.parentElement, span);
		assert.strictEqual(block.textContent, "ab");
	});

	it("passes its colors and attributes to its spans, each span overriding what it sets", () => {
		const deepest = new Span("d");
		deepest.style.underline = true;
		const inner = new Span("c");
		Object.assign(inner.style, { color: rgbColor(0, 0, 255), bold: false });
		inner.append(deepest);
		const outer = new Span("b");
		Object.assign(outer.style, { italic: true, backgroundColor: indexedColor(40) });
		outer.append(inner);
		const block = new TextBlock("a");
		Object.assign(block.style, { color: indexedColor(1), bold: true });
		block.append(outer, "e");

		const red = packColor(ColorMode.Palette16, 1);
		const blue = packColor(ColorMode.Rgb, 0x0000ff);
		const green = packColor(ColorMode.Palette256, 40);
		assert.deepStrictEqual(cellsOfRow(paintBlock(block, 5, 1), 0), [
			{ char: "a", fg: red, bg: 0, attrs: CellAttr.Bold, link: "" },
			{ char: "b", fg: red, bg: green, attrs: CellAttr.Bold | CellAttr.Italic, link: "" },
			{ char: "c", fg: blue, bg: green, attrs: CellAttr.Italic, link: "" },
			{ char: "d", fg: blue, bg: green, attrs: CellAttr.Italic | CellAttr.Underline, link: "" },
			{ char: "e", fg: red, bg: 0, attrs: CellAttr.Bold, link: "" },
		]);
	});

	it("paints indexed colors below 16 from the 16-color palette, the other indexes from the 256-color one, and RGB and OKLCH as RGB", () => {
		const oklch = oklchColor(0.5, 0.1, 200);
		const colors = [indexedColor(0), indexedColor(15), indexedColor(16), indexedColor(255), rgbColor(1, 2, 3), oklch];
		const block = new TextBlock();
		for (const color of colors) {
			const span = new Span("x");
			Object.assign(span.style, { color, backgroundColor: color });
			block.append(span);
		}
		const { r, g, b } = colorToRgb(oklch);
		const expected = [
			packColor(ColorMode.Palette16, 0),
			packColor(ColorMode.Palette16, 15),
			packColor(ColorMode.Palette256, 16),
			packColor(ColorMode.Palette256, 255),
			packColor(ColorMode.Rgb, 0x010203),
			packColor(ColorMode.Rgb, (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)),
		];
		const cells = cellsOfRow(paintBlock(block, 6, 1), 0);
		assert.deepStrictEqual(
			cells.map((cell) => cell.fg),
			expected,
		);
		assert.deepStrictEqual(
			cells.map((cell) => cell.bg),
			expected,
		);
	});

	it("fills its whole box with its background, and puts a span's background only behind the span's text", () => {
		const { document, paint } = createDocument(5, 3);
		const filled = new TextBlock("ab");
		Object.assign(filled.style, { height: 2, backgroundColor: indexedColor(4) });
		const span = new Span("cd");
		span.style.backgroundColor = indexedColor(1);
		const plain = new TextBlock("x");
		plain.append(span);
		document.root.append(filled, plain);
		const buffer = paint();
		const blue = packColor(ColorMode.Palette16, 4);
		const red = packColor(ColorMode.Palette16, 1);
		assert.deepStrictEqual(
			[0, 1].map((y) => cellsOfRow(buffer, y).map((cell) => cell.bg)),
			[
				[blue, blue, blue, blue, blue],
				[blue, blue, blue, blue, blue],
			],
		);
		assert.deepStrictEqual(
			cellsOfRow(buffer, 2).map((cell) => cell.bg),
			[0, red, red, 0, 0],
		);
		assert.deepStrictEqual(textRows(buffer), ["ab   ", "     ", "xcd  "]);
	});

	it("links a span's text where the terminal shows links, unless the URL is too long to repeat on every row", () => {
		const linked = (url: string): Cell[] => {
			const link = new Span("docs");
			link.href = url;
			const block = new TextBlock("see ");
			block.append(link);
			return cellsOfRow(paintBlock(block, 8, 1), 0);
		};
		assert.deepStrictEqual(
			linked("https://example.com/docs").map((cell) => cell.link),
			["", "", "", "", OPEN_DOCS, OPEN_DOCS, OPEN_DOCS, OPEN_DOCS],
		);
		assert.ok(linked(`https://example.com/${"x".repeat(8192)}`).every((cell) => cell.link === ""));
		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		assert.ok(linked("https://example.com/docs").every((cell) => cell.link === ""));
	});

	it("paints changes to styles and links on the next frame", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const { document, host, paint } = createDocument(3, 1);
		const span = new Span("ab");
		const block = new TextBlock();
		block.append(span, "c");
		document.root.append(block);
		paint();

		const before = host.renderRequests;
		span.style.color = indexedColor(3);
		block.style.underline = true;
		span.href = "https://example.com/docs";
		assert.ok(host.renderRequests > before);
		assert.deepStrictEqual(cellsOfRow(paint(), 0), [
			{ char: "a", fg: packColor(ColorMode.Palette16, 3), bg: 0, attrs: CellAttr.Underline, link: OPEN_DOCS },
			{ char: "b", fg: packColor(ColorMode.Palette16, 3), bg: 0, attrs: CellAttr.Underline, link: OPEN_DOCS },
			{ char: "c", fg: 0, bg: 0, attrs: CellAttr.Underline, link: "" },
		]);
	});

	it("asks its document for a frame when content inside it changes, and not before it is in one", () => {
		const { document, host } = createDocument(10, 2);
		const span = new Span("a");
		const block = new TextBlock();
		block.append(span);
		span.style.bold = true;
		span.textContent = "b";
		block.textContent = "c";
		assert.strictEqual(host.renderRequests, 0);

		document.root.append(block);
		const changes: [string, () => void][] = [
			["set the text", () => (block.textContent = "x")],
			["append a span", () => block.append(span)],
			["set a span's text", () => (span.textContent = "y")],
			["append to a span", () => span.append("z")],
			["style a span", () => (span.style.color = indexedColor(1))],
			["style the block", () => (block.style.italic = true)],
			["link a span", () => (span.href = "https://example.com")],
			["hide a span", () => (span.hidden = true)],
			["remove a span", () => span.remove()],
		];
		for (const [name, change] of changes) {
			const before = host.renderRequests;
			change();
			assert.ok(host.renderRequests > before, name);
		}
	});

	it("lets go of a document and its host once nothing else holds them, whether it was painted or only laid out", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const dropped = [true, false].flatMap((painted) => {
			const host = { requestRender: () => {} };
			const document = new TuiDocument(host);
			document.root.append(new TextBlock("dropped"));
			layoutDocument(document, 10, 2);
			if (painted) paintDocument(document, new CellBuffer(10, 2));
			return [new WeakRef(document.root), new WeakRef(host)];
		});
		// A WeakRef keeps its target alive until the current job ends; async GC runs after it.
		await gc({ execution: "async" });
		assert.deepStrictEqual(
			dropped.map((ref) => ref.deref()),
			dropped.map(() => undefined),
		);
	});

	it("lets go of the text layouts of blocks that a frame measures, or that an earlier frame showed, when it does not show them", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const held = async (): Promise<number> => {
			// With other processes loading the machine, one collection sometimes keeps part of the garbage.
			await gc({ execution: "async" });
			await gc({ execution: "async" });
			const { heapUsed, arrayBuffers } = process.memoryUsage();
			return heapUsed + arrayBuffers;
		};
		const { document, paint } = createDocument(10, 2);
		const view = new ScrollView();
		Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
		const blocks = Array.from({ length: 40 }, () => new TextBlock("x ".repeat(16384)));
		view.append(...blocks);
		document.root.append(view);
		const start = await held();
		layoutDocument(document, 10, 2);
		const measured = (await held()) - start;
		paint();
		const shown = (await held()) - start;
		for (const block of blocks) {
			view.scrollTop += block.getBoundingClientRect().height;
			paint();
		}
		const scrolled = (await held()) - start;
		assert.ok(shown < measured / 4, `${shown} of ${measured} bytes held after the first frame`);
		assert.ok(scrolled < measured / 4, `${scrolled} of ${measured} bytes held after showing each block in turn`);
	});

	it("tells which graphemes can be selected from the closest userSelect, inherited from the boxes around it", () => {
		const marker = new Span("> ");
		const free = new Span("free");
		const block = new TextBlock();
		block.append(marker, "body ", free);
		const box = new Box();
		box.append(block);
		assert.strictEqual(selectable(block, "> body free"), "> body free");

		box.style.userSelect = "none";
		free.style.userSelect = "text";
		assert.strictEqual(selectable(block, "> body free"), "_______free");

		block.style.userSelect = "text";
		marker.style.userSelect = "none";
		assert.strictEqual(selectable(block, "> body free"), "__body free");
	});

	it("counts offsets for selection in the text it shows, which leaves out hidden spans", () => {
		const hidden = new Span("XY");
		hidden.hidden = true;
		const fixed = new Span("cd");
		fixed.style.userSelect = "none";
		const block = new TextBlock("ab");
		block.append(hidden, fixed, "ef");
		assert.strictEqual(selectable(block, "abcdef"), "ab__ef");
	});
});

describe("Span bounds", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("covers every cell of its text over the rows it wraps across", () => {
		const { document, render } = createDocument(12, 4);
		Object.assign(document.root.style, { paddingLeft: 2, paddingTop: 1 });
		const span = new Span("bbb ccc ddd");
		const block = new TextBlock("aaa ");
		block.append(span, " eee");
		document.root.append(block);
		assert.deepStrictEqual(render(), ["", "  aaa bbb", "  ccc ddd", "  eee"]);
		assert.deepStrictEqual(span.getBoundingClientRect(), { x: 2, y: 1, width: 7, height: 2 });
		assert.deepStrictEqual(span.getClientRects(), [
			{ x: 6, y: 1, width: 3, height: 1 },
			{ x: 2, y: 2, width: 7, height: 1 },
		]);
		assert.deepStrictEqual(block.getClientRects(), [{ x: 2, y: 1, width: 10, height: 3 }]);
	});

	it("gives a span in the middle of a row one rect, and leaves out a row that it only crosses with a newline", () => {
		const { document, render } = createDocument(12, 4);
		const span = new Span("bc\n\nde");
		const block = new TextBlock("a");
		block.append(span, "f");
		document.root.append(block);
		assert.deepStrictEqual(render(), ["abc", "", "def", ""]);
		assert.deepStrictEqual(span.getClientRects(), [
			{ x: 1, y: 0, width: 2, height: 1 },
			{ x: 0, y: 2, width: 2, height: 1 },
		]);
	});

	it("counts both columns of a wide character, and moves with a scrolled view", () => {
		const { document, render } = createDocument(10, 1);
		const span = new Span("汉字");
		const block = new TextBlock("first\nab");
		block.append(span, "cd");
		const view = new ScrollView();
		Object.assign(view.style, { flexBasis: 0, flexGrow: 1, overflowY: "hidden" });
		view.append(block);
		document.root.append(view);
		render();
		assert.deepStrictEqual(span.getBoundingClientRect(), { x: 2, y: 1, width: 4, height: 1 });
		view.scrollTop = 1;
		assert.deepStrictEqual(render(), ["ab汉字cd"]);
		assert.deepStrictEqual(span.getBoundingClientRect(), { x: 2, y: 0, width: 4, height: 1 });
	});

	it("is empty while it has no text, is hidden, or is not in a laid-out document", () => {
		const { document, render } = createDocument(20, 1);
		const empty = new Span();
		const hidden = new Span("hidden ");
		const insideHidden = new Span("inside");
		hidden.append(insideHidden);
		const block = new TextBlock("text ");
		block.append(empty, hidden);
		const assertEmpty = (span: Span) => {
			assert.deepStrictEqual(span.getBoundingClientRect(), EMPTY);
			assert.deepStrictEqual(span.getClientRects(), []);
		};
		assertEmpty(hidden);
		document.root.append(block);
		render();
		assert.deepStrictEqual(hidden.getBoundingClientRect(), { x: 5, y: 0, width: 13, height: 1 });
		assert.deepStrictEqual(hidden.getClientRects(), [{ x: 5, y: 0, width: 13, height: 1 }]);
		hidden.hidden = true;
		render();
		for (const span of [empty, hidden, insideHidden]) assertEmpty(span);
		hidden.hidden = false;
		block.hidden = true;
		assertEmpty(hidden);
		block.hidden = false;
		block.remove();
		assertEmpty(hidden);
		assertEmpty(new Span("x"));
	});
});

describe("Box borders and sizes", () => {
	it("draws a left border down every row of the box and starts the content after it", () => {
		const { document, paint } = createDocument(8, 4);
		const quote = new Box();
		Object.assign(quote.style, {
			borderLeftStyle: "solid",
			borderLeftColor: indexedColor(2),
			paddingLeft: 1,
			paddingTop: 1,
		});
		quote.append(new TextBlock("quoted words"));
		document.root.append(quote, new TextBlock("after"));
		const buffer = paint();
		assert.deepStrictEqual(
			textRows(buffer).map((row) => row.trimEnd()),
			["│", "│ quoted", "│ words", "after"],
		);
		const border = { char: "│", fg: packColor(ColorMode.Palette16, 2), bg: 0, attrs: 0, link: "" };
		assert.deepStrictEqual([0, 1, 2].map((y) => cellAt(buffer, 0, y)), [border, border, border]);
		assert.deepStrictEqual(quote.getBoundingClientRect(), { x: 0, y: 0, width: 8, height: 3 });

		quote.style.borderLeftStyle = "none";
		assert.deepStrictEqual(
			textRows(paint()).map((row) => row.trimEnd()),
			["", " quoted", " words", "after"],
		);
	});

	it("takes its width and height along the main axis, and keeps them across it instead of stretching", () => {
		const { document, render } = createDocument(10, 7);
		const row = new Box();
		row.style.flexDirection = "row";
		const marker = new TextBlock("❯");
		Object.assign(marker.style, { width: 2, flexShrink: 0 });
		const body = new TextBlock("body text wraps");
		Object.assign(body.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
		const short = new TextBlock("s");
		short.style.height = 1;
		row.append(marker, body, short);
		const spacer = new Box();
		spacer.style.height = 1;
		const narrow = new TextBlock("abc def");
		narrow.style.width = 4;
		document.root.append(row, spacer, narrow);

		assert.deepStrictEqual(render(), ["❯ body   s", "  text", "  wraps", "", "abc", "def", ""]);
		assert.deepStrictEqual(marker.getBoundingClientRect(), { x: 0, y: 0, width: 2, height: 3 });
		assert.deepStrictEqual(short.getBoundingClientRect(), { x: 9, y: 0, width: 1, height: 1 });
		assert.deepStrictEqual(spacer.getBoundingClientRect(), { x: 0, y: 3, width: 10, height: 1 });
		assert.deepStrictEqual(narrow.getBoundingClientRect(), { x: 0, y: 4, width: 4, height: 2 });
	});
});

describe("TextBlock and Span mutations, lifecycle, and geometry", () => {
	it("supports prepend on TextBlock and Span, including moving existing spans and deduplicating arguments", () => {
		const block = new TextBlock("end");
		const a = new Span("A");
		const b = new Span("B");
		block.prepend(a, "-", b, ":");
		assert.strictEqual(block.textContent, "A-B:end");
		assert.deepStrictEqual(block.children, [a, b]);

		block.prepend(b, "!", b);
		assert.strictEqual(block.textContent, "!BA-:end");
		assert.deepStrictEqual(block.children, [b, a]);

		const inner = new Span("inner");
		a.prepend("(", inner, ")");
		assert.strictEqual(a.textContent, "(inner)A");
		assert.strictEqual(inner.parentElement, a);
		assert.throws(() => inner.prepend(a));
	});

	it("supports WHATWG ChildNode before, after, and replaceWith on Span, including self and sibling edge cases", () => {
		const detached = new Span("x");
		detached.before("a");
		detached.after("b");
		detached.replaceWith("c");
		assert.strictEqual(detached.parentElement, null);

		const a = new Span("a");
		const b = new Span("b");
		const c = new Span("c");
		const block = new TextBlock();
		block.append(a, b, c);

		b.before("1");
		assert.strictEqual(block.textContent, "a1bc");
		b.after("2");
		assert.strictEqual(block.textContent, "a1b2c");

		// Passing preceding sibling and self to before/after (viablePreviousSibling of b is "1")
		b.before(a, "0");
		assert.strictEqual(block.textContent, "1a0b2c");
		assert.deepStrictEqual(block.children, [a, b, c]);

		b.before(b, "x");
		assert.strictEqual(block.textContent, "1a0bx2c");
		assert.deepStrictEqual(block.children, [a, b, c]);

		// viableNextSibling of b is "x2", so c and "y" are inserted right before "x2"
		b.after(c, "y");
		assert.strictEqual(block.textContent, "1a0bcyx2");
		assert.deepStrictEqual(block.children, [a, b, c]);

		// When c is immediately adjacent after b, viableNextSibling skips c to end ("yx2")
		const p = new Span("p");
		const q = new Span("q");
		const r = new Span("r");
		const adj = new TextBlock();
		adj.append(p, q, r);
		q.after(r, "!");
		assert.strictEqual(adj.textContent, "pqr!");
		assert.deepStrictEqual(adj.children, [p, q, r]);
		q.before(p, "?");
		assert.strictEqual(adj.textContent, "p?qr!");
		assert.deepStrictEqual(adj.children, [p, q, r]);
		p.replaceWith(q);
		assert.strictEqual(adj.textContent, "q?r!");
		assert.strictEqual(p.parentElement, null);
		assert.deepStrictEqual(adj.children, [q, r]);
		// Adjacent replaceWith(nextSibling)
		q.replaceWith(r);
		assert.strictEqual(adj.textContent, "r?!");
		assert.deepStrictEqual(adj.children, [r]);
		const [x, y, z] = [new Span("x"), new Span("y"), new Span("z")];
		const trio = new TextBlock();
		trio.append(x, y, z);
		x.replaceWith(y);
		assert.strictEqual(trio.textContent, "yz");
		assert.deepStrictEqual(trio.children, [y, z]);

		// replaceWith containing self and adjacent siblings
		b.replaceWith("[", b, "]");
		assert.strictEqual(block.textContent, "1a0[b]cyx2");
		assert.deepStrictEqual(block.children, [a, b, c]);

		b.replaceWith(c, "!");
		assert.strictEqual(block.textContent, "1a0[c!]yx2");
		assert.strictEqual(b.parentElement, null);
		assert.deepStrictEqual(block.children, [a, c]);

		// replaceWith empty removes the span
		c.replaceWith();
		assert.strictEqual(c.parentElement, null);
		assert.deepStrictEqual(block.children, [a]);

		// Cannot insert ancestor into descendant via sibling mutation
		const outer = new Span("o");
		const inner = new Span("i");
		outer.append(inner);
		block.append(outer);
		assert.throws(() => inner.before(outer));
		assert.throws(() => inner.after(outer));
		assert.throws(() => inner.replaceWith(outer));
	});

	it("fires connectedCallback and disconnectedCallback when Spans enter or leave a connected TextBlock", () => {
		const events: string[] = [];
		class TrackedSpan extends Span {
			private readonly label: string;
			constructor(label: string) {
				super(label);
				this.label = label;
			}
			override connectedCallback(): void {
				events.push(`+${this.label}:${this.isConnected}`);
			}
			override disconnectedCallback(): void {
				events.push(`-${this.label}:${this.isConnected}`);
			}
		}

		const { document } = createDocument(20, 4);
		const block = new TextBlock();
		const s1 = new TrackedSpan("s1");
		const s2 = new TrackedSpan("s2");
		const child = new TrackedSpan("child");
		s1.append(child);

		// Mutations while detached fire no lifecycle callbacks
		block.append(s1);
		assert.deepStrictEqual(events, []);

		// Connecting the block connects its nested spans
		document.root.append(block);
		assert.deepStrictEqual(events, ["+s1:true", "+child:true"]);
		events.length = 0;

		// Inserting/replacing/removing spans while connected fires callbacks
		block.prepend(s2);
		assert.deepStrictEqual(events, ["+s2:true"]);
		events.length = 0;

		const s3 = new TrackedSpan("s3");
		s2.replaceWith(s3);
		assert.deepStrictEqual(events, ["-s2:false", "+s3:true"]);
		events.length = 0;

		// Moving a connected span fires disconnect then connect
		block.append(s3);
		assert.deepStrictEqual(events, ["-s3:false", "+s3:true"]);
		events.length = 0;

		// Removing the span fires disconnect on subtree
		s1.remove();
		assert.deepStrictEqual(events, ["-s1:false", "-child:false"]);
		events.length = 0;

		// Replacing children with textContent disconnects remaining spans
		block.textContent = "plain";
		assert.deepStrictEqual(events, ["-s3:false"]);
	});

	it("reports clientWidth, clientHeight, scrollWidth, and scrollHeight with fresh layout", () => {
		const { document, paint } = createDocument(8, 10);
		const unmounted = new TextBlock("hello world");
		assert.deepStrictEqual(
			[unmounted.clientWidth, unmounted.clientHeight, unmounted.scrollWidth, unmounted.scrollHeight],
			[0, 0, 0, 0],
		);

		const wrapped = new TextBlock("hello wide world");
		const nowrap = new TextBlock("hello wide world");
		Object.assign(nowrap.style, { textWrap: "nowrap", textOverflow: "ellipsis" });
		const clamped = new TextBlock("one\ntwo\nthree");
		clamped.style.lineClamp = 2;
		const fixedHeight = new TextBlock("one\ntwo\nthree");
		fixedHeight.style.height = 1;
		const empty = new TextBlock("");
		document.root.append(wrapped, nowrap, clamped, fixedHeight, empty);

		// Not laid out yet -> all zeros
		assert.deepStrictEqual(
			[wrapped.clientWidth, wrapped.clientHeight, wrapped.scrollWidth, wrapped.scrollHeight],
			[0, 0, 0, 0],
		);

		paint();
		assert.deepStrictEqual(
			[wrapped.clientWidth, wrapped.clientHeight, wrapped.scrollWidth, wrapped.scrollHeight],
			[8, 3, 8, 3],
		);
		assert.deepStrictEqual(
			[nowrap.clientWidth, nowrap.clientHeight, nowrap.scrollWidth, nowrap.scrollHeight],
			[8, 1, 16, 1],
		);
		assert.deepStrictEqual(
			[clamped.clientWidth, clamped.clientHeight, clamped.scrollWidth, clamped.scrollHeight],
			[8, 2, 8, 3],
		);
		assert.deepStrictEqual(
			[fixedHeight.clientWidth, fixedHeight.clientHeight, fixedHeight.scrollWidth, fixedHeight.scrollHeight],
			[8, 1, 8, 3],
		);
		assert.deepStrictEqual(
			[empty.clientWidth, empty.clientHeight, empty.scrollWidth, empty.scrollHeight],
			[8, 0, 8, 0],
		);

		// Reading geometry after mutation triggers ensureFreshLayout without calling paint/layoutDocument
		clamped.textContent = "one\ntwo\nthree\nfour";
		assert.strictEqual(clamped.clientHeight, 2);
		assert.strictEqual(clamped.scrollHeight, 4);

		// Hidden block returns all zeros
		wrapped.hidden = true;
		assert.deepStrictEqual(
			[wrapped.clientWidth, wrapped.clientHeight, wrapped.scrollWidth, wrapped.scrollHeight],
			[0, 0, 0, 0],
		);

		// Wide character in a 1-column block reports unclipped scrollWidth
		const narrowDoc = createDocument(1, 3);
		const wide = new TextBlock("汉");
		narrowDoc.document.root.append(wide);
		narrowDoc.paint();
		assert.deepStrictEqual([wide.clientWidth, wide.scrollWidth], [1, 2]);
	});
});
