import assert from "node:assert";
import { after, describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { Chalk } from "chalk";
import { Markdown, type MarkdownTheme } from "../src/components/markdown.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { DOM_ELEMENT, type DomComponent } from "../src/dom/ansi-component-element.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellAttr, CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { Box, CellCanvas, type Element, layoutSymbol } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { isTextSelectable, TextBlock } from "../src/dom/text.ts";
import { renderLatex } from "../src/latex.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";
import { TestTui } from "./test-tui.ts";

const HEADING_HASH_PREFIX = /^((?:\x1b\[[0-9;]*m)*)#{1,6}[ \t]+/;

const CODE_TOKEN_REGEX = /("[^"]*"|'[^']*'|\/\/[^\n]*|\b(?:const|let|function|return|import|from|if|else)\b|\b\d+\b)/g;

/**
 * A theme built like the app's: every style is a chalk function over the app's palette, headings drop the hashes,
 * list bullets become dots, and code blocks come back highlighted line by line.
 */
function appTheme(level: 1 | 2 | 3): MarkdownTheme {
	const chalk = new Chalk({ level });
	const highlight = (code: string): string[] =>
		code
			.split("\n")
			.map((line) =>
				line.replace(CODE_TOKEN_REGEX, (token) =>
					/^\d+$/.test(token) ? chalk.hex("#E8A838")(token) : chalk.hex("#5BC0BE")(token),
				),
			);
	return {
		heading: (text) => chalk.bold.hex("#E0E0E0")(text.replace(HEADING_HASH_PREFIX, "$1")),
		link: (text) => chalk.hex("#4FA8FF")(text),
		linkUrl: (text) => chalk.hex("#6B6B6B")(text),
		code: (text) => chalk.hex("#4FA8FF")(text),
		codeBlock: (text) => text,
		codeBlockBorder: (text) => chalk.hex("#6B6B6B")(text),
		quote: (text) => chalk.hex("#888888")(text),
		quoteBorder: (text) => chalk.hex("#888888")(text),
		hr: (text) => chalk.hex("#5A5A5A")(text),
		listBullet: (text) => chalk.hex("#E0E0E0")(text.replace(/^-/, "•")),
		bold: (text) => chalk.bold(text),
		italic: (text) => chalk.italic(text),
		strikethrough: (text) => chalk.strikethrough(text),
		underline: (text) => chalk.underline(text),
		highlightCode: highlight,
	};
}

const CORPUS: ReadonlyMap<string, string> = new Map([
	["heading levels", "# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\ntail"],
	[
		"paragraphs",
		"A paragraph with **bold**, *italic*, ~~struck~~, `code` and an inline <!-- hidden --> comment.\n\nAnother one that runs long enough to wrap at every width under test, with 中文字符 and emoji 👨‍👩‍👧‍👦 mixed in.",
	],
	["cjk paragraph", "这是一段中文文字，包含全角标点。还有更多的文字：测试折行！（括号）与“引号”。"],
	[
		"links",
		"See [the docs](https://example.com/a/long/path?query=1) and <https://example.com/bare> and [mail](mailto:a@example.com).\n\nAlso [a link whose text is long enough to wrap across rows at narrow widths](https://example.com/wrap).",
	],
	["tight list", "- one\n- two 中文\n- three"],
	["loose list", "- one\n\n- two\n\n- three"],
	["ordered list", "1. one\n2. two\n10. ten with text long enough to wrap at the narrow widths under test"],
	["task list", "- [x] done\n- [ ] open with a longer label that wraps at narrow widths\n- [x] 中文任务"],
	["nested list", "- one\n  - two\n    - three deep enough to reach the third level\n- back\n  1. ordered\n  2. second"],
	["list with blocks", "- a paragraph\n\n  and another one\n\n  ```js\n  const x = 1;\n  ```\n- second"],
	["quote", "> quoted **text** with `code` and a line long enough to wrap at every width under test"],
	["nested quote", "> outer\n>\n> > inner quote with text that wraps\n>\n> after"],
	["quote with blocks", "> # heading\n>\n> - item\n> - item\n>\n> ```js\n> const x = 1;\n> ```"],
	[
		"code block",
		'```js\nimport { readFile } from "node:fs/promises";\n\nfunction main() {\n  const text = 42;\n  return text; // done\n}\n```',
	],
	["long code line", "```js\nconst value = `${aVeryLongIdentifier} ${anotherLongIdentifier} ${aThirdLongIdentifier} end`;\n```"],
	["code without language", "```\nplain text\n  indented\n```"],
	["table", "| name | value |\n|---|---|\n| alpha | 1 |\n| beta with a longer cell | 2 |"],
	[
		"wide table",
		"| column one | column two | column three | column four |\n|---|---|---|---|\n| a value that is fairly long | another long value here | 中文内容 | 4 |",
	],
	["table with styles", "| a | b |\n|---|---|\n| **bold** | `code` |\n| [link](https://example.com) | 中文 |"],
	["rule", "before\n\n---\n\nafter"],
	["latex", "$$\n\\frac{a}{b}\n$$\n\ntail"],
	["inline latex", "The value $x^2 + y^2$ is inline.\n\ntail"],
	["html comment", "before\n\n<!-- a comment block -->\n\nafter"],
	["only a comment", "<!-- nothing else -->"],
	["partial fence", "text\n\n```js\nconst x = 1;\n``"],
	["partial link", "text with [an unfinished"],
	["partial formula", "text with $x^2 +"],
	["hard breaks", "first line  \nsecond line  \nthird line"],
	["quote in a list", "- item\n  > quoted\n- next"],
	["table in a quote", "> | a | b |\n> |---|---|\n> | 1 | 2 |"],
	["code in a quote", "> ```js\n> const x = 1;\n> ```"],
	["rule in a quote", "> above\n>\n> ---\n>\n> below"],
	["list in a quote", "> - one\n> - two\n>   - three"],
	["deep quote", "> > > deep text that wraps at the narrow widths under test"],
	["deep list", "- - - - - > quoted"],
	["cjk table", "| 中文列标题 | 第二列 |\n|---|---|\n| 内容内容内容 | 值 |"],
	["empty cells", "| a | b |\n|---|---|\n|  |  |"],
	["header only table", "| a | b |\n|---|---|"],
	["narrow columns", "| aaaa | bbbb | cccc | dddd | eeee | ffff | gggg |\n|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |"],
	["long cell", "| a | b |\n|---|---|\n| a cell with a value long enough to wrap at most widths under test | 2 |"],
	["empty item", "- \n- two"],
	["html block", "<div>raw html</div>\n\ntail"],
	["blank lines", "a\n\n\n\nb"],
	["long word", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bb"],
	[
		"mixed document",
		"# Report\n\nSummary with **bold** text.\n\n- first finding\n- second finding\n  - detail\n\n> note\n\n```js\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\nTail paragraph.",
	],
]);

const WIDTHS = [80, 40, 24, 120];
const LEVELS = [3, 2, 1] as const;

interface Cell {
	readonly char: string;
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
}

/** Attributes that show on a cell with no text of its own. */
const VISIBLE_ON_BLANK = CellAttr.Underline | CellAttr.Strikethrough | CellAttr.Inverse;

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

/**
 * How the cells differ. A blank cell hides its color and the attributes that need text, so a difference in those
 * is no difference on screen. The quote border of a nested quote is text the rendered lines italicize, since they
 * style every line of the quote they wrap, while the element tree draws it as a border and italicizes nothing.
 */
function cellDifference(expected: Cell, actual: Cell): "none" | "italic nested border" | "different" {
	if (expected.char === actual.char && expected.fg === actual.fg && expected.bg === actual.bg) {
		if (expected.attrs === actual.attrs && expected.link === actual.link) return "none";
		if (expected.link === actual.link && expected.attrs === (actual.attrs | CellAttr.Italic)) {
			return expected.char === "│" ? "italic nested border" : "different";
		}
	}
	if (expected.char !== " " || actual.char !== " ") return "different";
	if (expected.bg !== actual.bg || expected.link !== "" || actual.link !== "") return "different";
	return ((expected.attrs | actual.attrs) & VISIBLE_ON_BLANK) === 0 ? "none" : "different";
}

function rowsOf(buffer: CellBuffer): Cell[][] {
	return Array.from({ length: buffer.height }, (_, y) =>
		Array.from({ length: buffer.width }, (_, x) => cellAt(buffer, x, y)),
	);
}

const BLANK: Cell = { char: " ", fg: 0, bg: 0, attrs: 0, link: "" };

function isBlankRow(row: readonly Cell[]): boolean {
	return row.every((cell) => cellDifference(BLANK, cell) === "none");
}

/** The cells the rendered lines paint, as the hosts that write lines of text paint them. */
function paintLines(lines: readonly string[], width: number): CellBuffer {
	const buffer = new CellBuffer(width, Math.max(1, lines.length));
	lines.forEach((line, y) => buffer.writeLine(parseAnsiLine(line), 0, y, 0, width));
	return buffer;
}

/** The cells the element tree paints, laid out at the width with room to spare below. */
function paintElements(markdown: Markdown, width: number, rows: number): CellBuffer {
	const document = new TuiDocument({ requestRender: () => {} });
	document.root.append(markdown[DOM_ELEMENT]());
	layoutDocument(document, width, rows);
	const buffer = new CellBuffer(width, rows);
	paintDocument(document, buffer);
	return buffer;
}

/** How a row differs: "" when it looks the same, or the differences found in its cells. */
function rowDifferences(expected: readonly Cell[], actual: readonly Cell[] | undefined): Set<string> {
	if (!actual) return new Set(["missing row"]);
	const differences = new Set<string>();
	for (const [x, cell] of expected.entries()) {
		const difference = cellDifference(cell, actual[x]!);
		if (difference !== "none") differences.add(difference);
	}
	return differences;
}

/** Everything that differs between the rendered lines and the painted element tree, or nothing when they match. */
function compare(markdown: Markdown, width: number): string[] {
	const expected = rowsOf(paintLines(markdown.render(width), width));
	const actual = rowsOf(paintElements(markdown, width, expected.length + 10));
	const differences = new Set<string>();
	let next = 0;
	for (const row of expected) {
		const found = rowDifferences(row, actual[next]);
		if (found.has("different") || found.has("missing row")) {
			// The rendered lines have a row the element tree has not, which only a blank row may be.
			if (!isBlankRow(row)) return ["different"];
			differences.add("extra empty rows");
			continue;
		}
		for (const difference of found) differences.add(difference);
		next++;
	}
	for (let index = next; index < actual.length; index++) {
		if (!isBlankRow(actual[index]!)) return ["different"];
	}
	return [...differences];
}

function compareCorpus(hyperlinks: boolean): string[] {
	const departures: string[] = [];
	for (const [name, text] of CORPUS) {
		for (const level of LEVELS) {
			const theme = appTheme(level);
			for (const width of WIDTHS) {
				setCapabilities({ images: null, trueColor: level === 3, hyperlinks });
				for (const difference of compare(new Markdown(text, 0, 0, theme), width)) {
					departures.push(`${name} @ ${width} level ${level}: ${difference}`);
				}

			}
		}
	}
	return departures.sort();
}

/**
 * The rendered lines style every line of a quote, the border of a quote inside it included, while the element tree
 * draws that border as a border, which carries a color but no attributes.
 */
const KNOWN_DEPARTURES = ["deep quote", "nested quote"]
	.flatMap((name) => LEVELS.flatMap((level) => WIDTHS.map((width) => `${name} @ ${width} level ${level}: italic nested border`)))
	.sort();

const STREAMED =
	"# Report\n\nA paragraph with **bold** and `code`.\n\n- one\n- two\n  - nested\n\n```js\nconst x = 1;\nconst y = 2;\n```\n\n> quoted text\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\nTail paragraph.";

/**
 * A document whose blocks change shape as it streams in: items become tasks with wider markers, code gains blank
 * lines, the table gains rows that widen its columns and loses the one that turns out to open the code under it, and
 * the formula grows wider than the narrow width.
 */
const STREAMED_STRUCTURES = [
	"Intro paragraph.",
	"",
	...Array.from({ length: 11 }, (_, index) => `${index + 1}. item ${index + 1}`),
	"   - nested under the eleventh",
	"",
	"     ```js",
	"     const nested = 1;",
	"     ```",
	"",
	"- [ ] task one",
	"- [x] task two",
	"",
	"```",
	"first code line",
	"",
	"third code line",
	"```",
	"",
	"| name | value |",
	"|------|-------|",
	"| a | 1 |",
	"| a much longer name | 22 |",
	"| ccc | 333 |",
	"```",
	"code right under the table",
	"```",
	"",
	"> quoted line one",
	"> - quoted item",
	">",
	"> | q | r |",
	"> |---|---|",
	"> | 1 | 2 |",
	">",
	"> quoted line two",
	"",
	"$$",
	String.raw`\sum_{i=0}^{n} \alpha_i + \frac{a}{b}`,
	"$$",
	"",
	"---",
	"",
	"Tail paragraph.",
].join("\n");

function paintedText(buffer: CellBuffer): string {
	return Array.from({ length: buffer.height }, (_, y) => buffer.rowText(y).trimEnd()).join("\n");
}

/** A theme that counts the code blocks it highlights. */
function countingTheme(highlighted: string[]): MarkdownTheme {
	return {
		...defaultMarkdownTheme,
		highlightCode: (code) => {
			highlighted.push(code);
			return code.split("\n");
		},
	};
}

/** The text of each block, a "-" before the stretches of it that cannot be selected, and the other canvases. */
function selectableText(element: Element, into: string[] = []): string[] {
	if (element.hidden) return into;
	if (element instanceof TextBlock) {
		const text = element.textContent;
		let start = 0;
		for (let offset = 1; offset <= text.length; offset++) {
			const ends = offset === text.length || isTextSelectable(element, offset) !== isTextSelectable(element, start);
			if (!ends) continue;
			into.push(`${isTextSelectable(element, start) ? "" : "-"}${text.slice(start, offset)}`);
			start = offset;
		}
	} else if (element instanceof CellCanvas) {
		into.push(element.style.userSelect === "none" ? "-[canvas]" : "[canvas]");
	}
	for (const child of element.children) selectableText(child, into);
	return into;
}

describe("Markdown elements", () => {
	after(() => {
		resetCapabilitiesCache();
	});

	it("paints the cells the rendered lines paint, with hyperlinks", () => {
		assert.deepStrictEqual(compareCorpus(true), KNOWN_DEPARTURES);
	});

	it("paints the cells the rendered lines paint, without hyperlinks", () => {
		assert.deepStrictEqual(compareCorpus(false), KNOWN_DEPARTURES);
	});

	it("paints a streamed document as one built from the same text at once", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const width = 40;
		const rows = 60;
		const streamed = new Markdown("", 0, 0, defaultMarkdownTheme);
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(streamed[DOM_ELEMENT]());
		const mismatches: number[] = [];
		for (let length = 1; length <= STREAMED.length; length++) {
			const text = STREAMED.slice(0, length);
			streamed.setText(text);
			streamed[DOM_ELEMENT]();
			layoutDocument(document, width, rows);
			const buffer = new CellBuffer(width, rows);
			paintDocument(document, buffer);
			const whole = paintElements(new Markdown(text, 0, 0, defaultMarkdownTheme), width, rows);
			if (paintedText(buffer) !== paintedText(whole)) mismatches.push(length);
		}
		assert.deepStrictEqual(mismatches, []);
	});

	it("paints a document whose lists, table and quote stream in as one built at once, styles included", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const theme = appTheme(3);
		const rows = 60;
		const streamed = new Markdown("", 0, 0, theme, undefined, { renderLatex });
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(streamed[DOM_ELEMENT]());
		const mismatches: number[] = [];
		for (let length = 1; length <= STREAMED_STRUCTURES.length; length++) {
			// Now and then a width too narrow for the table or the formula shows its source instead.
			const width = length % 7 === 0 ? 12 : 40;
			const text = STREAMED_STRUCTURES.slice(0, length);
			streamed.setText(text);
			streamed[DOM_ELEMENT]();
			layoutDocument(document, width, rows);
			const buffer = new CellBuffer(width, rows);
			paintDocument(document, buffer);
			const whole = paintElements(new Markdown(text, 0, 0, theme, undefined, { renderLatex }), width, rows);
			if (!isDeepStrictEqual(rowsOf(buffer), rowsOf(whole))) mismatches.push(length);
		}
		assert.deepStrictEqual(mismatches, []);
	});

	it("shows a document in a new theme as one built in that theme", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const width = 40;
		const rows = 60;
		const markdown = new Markdown(STREAMED_STRUCTURES, 0, 0, appTheme(1), undefined, { renderLatex });
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(markdown[DOM_ELEMENT]());
		layoutDocument(document, width, rows);
		paintDocument(document, new CellBuffer(width, rows));
		markdown.setTheme(appTheme(3));
		markdown[DOM_ELEMENT]();
		layoutDocument(document, width, rows);
		const buffer = new CellBuffer(width, rows);
		paintDocument(document, buffer);
		const rebuilt = new Markdown(STREAMED_STRUCTURES, 0, 0, appTheme(3), undefined, { renderLatex });
		assert.deepStrictEqual(rowsOf(buffer), rowsOf(paintElements(rebuilt, width, rows)));
		assert.deepStrictEqual(markdown.render(width), rebuilt.render(width));
	});

	it("keeps the elements of the blocks a streamed document has written, and lays out only the last one", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const width = 40;
		const rows = 60;
		const highlighted: string[] = [];
		const markdown = new Markdown("", 0, 0, countingTheme(highlighted));
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(markdown[DOM_ELEMENT]());
		let blocks: Element[] = [];
		let rects: unknown[] = [];
		const replaced: string[] = [];
		const relaidOut: string[] = [];
		const afterTheCode = STREAMED.indexOf("> quoted");
		let highlightsByThen = 0;
		for (let length = 1; length <= STREAMED.length; length++) {
			markdown.setText(STREAMED.slice(0, length));
			markdown[DOM_ELEMENT]();
			layoutDocument(document, width, rows);
			paintDocument(document, new CellBuffer(width, rows));
			if (length === afterTheCode) highlightsByThen = highlighted.length;
			const current = [...markdown[DOM_ELEMENT]().children];
			// Everything the text had written before the last block of the frame before stays as it was.
			const written = Math.max(0, Math.min(current.length, blocks.length) - 1);
			for (let index = 0; index < written; index++) {
				if (current[index] !== blocks[index]) replaced.push(`block ${index} at ${length}`);
				else if (current[index]![layoutSymbol].rect !== rects[index]) relaidOut.push(`block ${index} at ${length}`);
			}
			blocks = current;
			rects = current.map((block) => block[layoutSymbol].rect);
		}
		assert.deepStrictEqual(replaced, []);
		assert.deepStrictEqual(relaidOut, []);
		// The code of a block that is written stays highlighted as it was while the blocks after it stream in.
		assert.ok(highlightsByThen > 0);
		assert.strictEqual(highlighted.length, highlightsByThen);
		assert.strictEqual(highlighted.at(-1), "const x = 1;\nconst y = 2;");
	});

	it("shows the text it is given without another change to the screen, also when it shows rendered lines", async () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const chalk = new Chalk({ level: 3 });
		for (const style of [undefined, { bgColor: (text: string) => chalk.bgHex("#1A1A1A")(text) }]) {
			const markdown = new Markdown("first", 0, 0, defaultMarkdownTheme, style);
			const tui = new TestTui(20, 2);
			await tui.start();
			tui.host.setLayoutRoot(new ScrollView(markdown, { scrollbar: "hidden" }));
			assert.deepStrictEqual(await tui.draw(), ["first", ""]);
			for (const text of ["second", "second **line**", ""]) {
				markdown.setText(text);
				await tui.flush();
				assert.deepStrictEqual(tui.screen(), [text.replaceAll("**", ""), ""]);
			}
			tui.stop();
		}
	});

	it("asks for no frame when it is given its text while the frame is being laid out", async (t) => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const markdown = new Markdown("", 0, 0, defaultMarkdownTheme);
		let length = 0;
		const streamed: DomComponent = {
			[DOM_ELEMENT]: () => {
				markdown.setText(STREAMED.slice(0, length));
				return markdown[DOM_ELEMENT]();
			},
			render: (width) => markdown.render(width),
			invalidate: () => {},
		};
		const tui = new TestTui(40, 60);
		try {
			await tui.start();
			tui.host.setLayoutRoot(new ScrollView(streamed, { scrollbar: "hidden" }));
			await tui.draw();
			const requested = t.mock.method(tui.host, "requestRender");
			for (length = 1; length < STREAMED.length; length++) tui.host.renderNow();
			assert.strictEqual(requested.mock.callCount(), 0);
			assert.strictEqual((await tui.draw()).filter((row) => row !== "").at(-1), STREAMED.split("\n").at(-1));
		} finally {
			tui.stop();
		}
	});

	it("renders a block only once for both emitters, and highlights its code only once", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const highlighted: string[] = [];
		const markdown = new Markdown("```js\nconst x = 1;\n```", 0, 0, countingTheme(highlighted));
		paintElements(markdown, 40, 10);
		markdown.render(40);
		markdown.render(24);
		paintElements(markdown, 24, 10);
		assert.deepStrictEqual(highlighted, ["const x = 1;"]);
	});

	it("leaves out of a selection the parts of a document that are not its text", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const text = "- one\n- two\n\n```js\nconst x = 1;\nconst y = 2;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\ntail";
		const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
		paintElements(markdown, 40, 30);
		assert.deepStrictEqual(selectableText(markdown[DOM_ELEMENT]()), [
			"-- ",
			"one",
			"-- ",
			"two",
			"-```js",
			"-  ",
			"const x = 1;\n",
			"-  ",
			"const y = 2;",
			"-```",
			"-[canvas]",
			"-[canvas]",
			"a",
			"-[canvas]",
			"b",
			"-[canvas]",
			"-[canvas]",
			"-[canvas]",
			"1",
			"-[canvas]",
			"2",
			"-[canvas]",
			"-[canvas]",
			"-[canvas]",
			"tail",
		]);
	});

	it("shows the rendered lines of a document whose width changes what it says", async () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const chalk = new Chalk({ level: 3 });
		const style = { color: (text: string) => chalk.hex("#E0E0E0")(text), bgColor: (text: string) => chalk.bgHex("#1A1A1A")(text) };
		const transform = (markdown: string, width: number) => `${markdown} at ${width}`;
		const markdown = new Markdown("a paragraph", 0, 0, defaultMarkdownTheme, style, { transform });
		const tui = new TestTui(20, 4);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(markdown, { scrollbar: "hidden" }));
		assert.deepStrictEqual(await tui.draw(), ["a paragraph at 20", "", "", ""]);
		assert.deepStrictEqual(tui.cell(0, 0), { ...tui.cell(0, 0), chars: "a", bgMode: 3, bg: 0x1a1a1a });
		await tui.resize(14, 4);
		assert.deepStrictEqual(tui.screen(), ["a paragraph at", "14", "", ""]);
		tui.stop();
	});

	it("pads a document that shows its rendered lines once, with its background in the padding", async () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const chalk = new Chalk({ level: 3 });
		const style = { bgColor: (text: string) => chalk.bgHex("#1A1A1A")(text) };
		const markdown = new Markdown("one two three four five", 2, 0, defaultMarkdownTheme, style);
		const tui = new TestTui(20, 4);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(markdown, { scrollbar: "hidden" }));
		assert.deepStrictEqual(await tui.draw(), ["  one two three", "  four five", "", ""]);
		for (const x of [0, 1, 18, 19]) {
			assert.deepStrictEqual(tui.cell(x, 0), { ...tui.cell(x, 0), chars: " ", bgMode: 3, bg: 0x1a1a1a });
		}
		tui.stop();
	});

	it("measures a table as wide as it is drawn at that width, leaving room for what follows it in a row", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const document = new TuiDocument({ requestRender: () => {} });
		const row = new Box();
		row.style.flexDirection = "row";
		const after = new TextBlock();
		after.append("x");
		const markdown = new Markdown("| aaaa bbbb cccc | dddd |\n|---|---|\n| 1 | 2 |", 0, 0, defaultMarkdownTheme);
		row.append(markdown[DOM_ELEMENT](), after);
		document.root.append(row);
		layoutDocument(document, 20, 7);
		const buffer = new CellBuffer(20, 7);
		paintDocument(document, buffer);
		assert.deepStrictEqual(paintedText(buffer).split("\n"), [
			"┌──────────┬──────┐x",
			"│ aaaa     │ dddd │",
			"│ bbbb     │      │",
			"│ cccc     │      │",
			"├──────────┼──────┤",
			"│ 1        │ 2    │",
			"└──────────┴──────┘",
		]);
	});

	it("keeps the row of an empty code block whose lines have no margin", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const themes: MarkdownTheme[] = [
			{ ...appTheme(3), codeBlockIndent: "" },
			{ ...appTheme(3), codeBlock: (text) => `\x1b[32m${text}\x1b[39m`, codeBlockIndent: "" },
		];
		for (const theme of themes) {
			for (const text of ["```\n```", "> ```\n> ```", "- item\n\n  ```\n  ```"]) {
				assert.deepStrictEqual(compare(new Markdown(text, 0, 0, theme), 40), [], JSON.stringify(text));
			}
		}
	});

	it("leaves out the border of a quote that leaves its text no room, as the rendered lines do", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		for (const [text, width] of [
			["- - - - - - > quoted", 24],
			[`${">".repeat(60)}x`, 80],
		] as const) {
			const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
			const rendered = markdown.render(width).map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
			const painted = paintElements(markdown, width, rendered.length);
			const rows = Array.from({ length: rendered.length }, (_, y) => painted.rowText(y).trimEnd());
			assert.deepStrictEqual(rows, rendered, text);
		}
		const narrow = paintElements(new Markdown("- - - - - - > quoted", 0, 0, defaultMarkdownTheme), 24, 2);
		assert.deepStrictEqual(
			[narrow.rowText(0).trimEnd(), narrow.rowText(1).trimEnd()],
			["                    - qu", "                      ot"],
		);
	});

	it("moves a quote's text when a new width brings back its border or leaves it out", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const rowsOf = (buffer: CellBuffer) => Array.from({ length: buffer.height }, (_, y) => buffer.rowText(y));
		for (const [text, widths] of [
			["> hello", [4, 2, 4, 3, 1, 3]],
			["- - - - - - > quoted", [26, 24, 26]],
		] as const) {
			const markdown = new Markdown(text, 0, 0, defaultMarkdownTheme);
			const document = new TuiDocument({ requestRender: () => {} });
			document.root.append(markdown[DOM_ELEMENT]());
			for (const width of widths) {
				layoutDocument(document, width, 6);
				const resized = new CellBuffer(width, 6);
				paintDocument(document, resized);
				const fresh = paintElements(new Markdown(text, 0, 0, defaultMarkdownTheme), width, 6);
				assert.deepStrictEqual(rowsOf(resized), rowsOf(fresh), `${text} at ${width}`);
			}
		}
	});

	it("draws the images of a mounted document where the rendered lines put them", async () => {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
		const image = "\x1b_Ga=T,f=100,q=2,c=20,r=3,C=1;AAAA\x1b\\";
		const markdown = new Markdown(`before\n\n\`${image}\`  \n\` \`  \n\` \`\n\n- one`, 0, 0, defaultMarkdownTheme);
		const tui = new TestTui(40, 8);
		await tui.start();
		tui.host.setLayoutRoot(new ScrollView(markdown, { scrollbar: "hidden" }));
		const screen = await tui.draw();
		assert.deepStrictEqual(screen, ["before", "", "", "", "", "", "- one", ""]);
		assert.ok(tui.terminal.writes.some((write) => write.includes(image)));
		tui.stop();
	});

	it("updates the element tree synchronously in setText() and keeps unchanged prefix spans in place", () => {
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		const theme = appTheme(3);
		const markdown = new Markdown("See [docs](https://example.com) and **wor", 0, 0, theme);
		const root = markdown[DOM_ELEMENT]();
		const document = new TuiDocument({ requestRender: () => {} });
		document.root.append(root);
		layoutDocument(document, 60, 10);

		const block = root.children[0] as TextBlock;
		const linkSpan = block.children[0]!;
		assert.strictEqual(block.textContent, "See docs and **wor");
		assert.strictEqual(linkSpan.href, "https://example.com");

		markdown.setText("See [docs](https://example.com) and **world**");
		assert.strictEqual(root.children[0], block);
		assert.strictEqual(block.textContent, "See docs and world");
		assert.strictEqual(block.children[0], linkSpan);

		markdown.setText("Line one\n\nLine two\n\nLine three");
		assert.strictEqual(root.children.length, 5);
		assert.strictEqual((root.children[4] as TextBlock).textContent, "Line three");
		assert.strictEqual((root.children[4] as TextBlock).scrollHeight, 1);

		const codeMd = new Markdown("```js\nconst a = 1;\n```", 0, 0, theme);
		const codeRoot = codeMd[DOM_ELEMENT]();
		const codeBlock = codeRoot.children[0]!;
		const codeText = codeBlock.children[1] as TextBlock;
		const firstLineSpans = [...codeText.children];
		assert.ok(firstLineSpans.length > 0);
		codeMd.setText("```js\nconst a = 1;\nconst b = 2;\n```");
		assert.strictEqual(codeRoot.children[0], codeBlock);
		assert.strictEqual(codeText.children[0], firstLineSpans[0]);
		assert.ok(codeText.textContent.includes("const b = 2;"));
	});
});
