import assert from "node:assert";
import { describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { TextBlock } from "../src/dom/text.ts";
import { TextLayout } from "../src/dom/text-layout.ts";
import { stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from "../src/utils.ts";

const WIDTHS = [1, 2, 3, 4, 24, 40, 80, 120];

const CORPUS = [
	"",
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

const SPLIT_WORDS = /([ \t\r\n]+)/;

/** Styles a text the way components do: per word SGR, links on URLs, a background on alternate words. */
function styleWords(text: string): string {
	let index = 0;
	return text
		.split(SPLIT_WORDS)
		.map((part) => {
			if (part === "" || /^[ \t\r\n]+$/.test(part)) return part;
			index++;
			if (/^https?:\/\//.test(part)) return `\x1b]8;;${part}\x07\x1b[4m${part}\x1b[24m\x1b]8;;\x07`;
			if (index % 3 === 0) return `\x1b[1;38;2;200;120;50m${part}\x1b[22;39m`;
			if (index % 3 === 1) return `\x1b[44m${part}\x1b[49m`;
			return `\x1b[38;5;214m${part}\x1b[39m`;
		})
		.join("");
}

function rows(layout: TextLayout): string[] {
	return layout.lines.map((line) => layout.text.slice(line.start, line.end).replaceAll("\t", "   "));
}

/** The text components replace tabs with three spaces before wrapping. */
function wrapLikeTextComponents(text: string, width: number): string[] {
	return wrapTextWithAnsi(text.replaceAll("\t", "   "), width);
}

function snapshot(layout: TextLayout): object {
	const graphemes: number[] = [];
	for (let index = 0; index < layout.graphemeCount; index++) {
		graphemes.push(layout.graphemeStart(index), layout.graphemeWidth(index));
	}
	return {
		text: layout.text,
		lines: layout.lines.map((line) => ({ ...line })),
		graphemes,
		maxHardLineWidth: layout.maxHardLineWidth,
	};
}

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

const PIECES = [
	"a",
	"b",
	"x",
	"word",
	"longerword",
	" ",
	" ",
	"  ",
	"\t",
	"\n",
	"\r",
	"\r\n",
	"汉",
	"字",
	"。",
	"，",
	"、",
	"ー",
	"カ",
	"한",
	"\u3000",
	"\u00a0",
	"e\u0301",
	"\u0301",
	"\u200b",
	"\u200d",
	"👍",
	"👍🏽",
	"\u{1f3fd}",
	"👨‍👩‍👧",
	"🇯",
	"🇵",
	"🇯🇵",
	"\u3099",
	"a\u3099",
	"क्",
	"ष",
	"ภ",
	"น้ำ",
	"\u0e33",
	"\u0903",
	"\v",
	"-",
	"/",
	".",
	"https://e.com/p",
];

// Streaming "\u0600👍" can stop between the halves of the emoji, where Intl.Segmenter joins the prepend character and
// the dangling high surrogate into one grapheme. "\ud83d" and "\ude00" stay lone surrogates unless they meet.
const STREAMED_PIECES = [...PIECES, "\u0600", "\u0600👍", "\ud83d", "\ude00"];

// A mark right after a tab joins the last of the three spaces the text components put there.
const MARK_AFTER_TAB = /\t[\p{M}\u200c\u200d\u0e33\u{1f3fb}-\u{1f3ff}]/u;

function randomText(next: () => number, maxPieces: number, pieces: readonly string[] = PIECES): string {
	let text = "";
	const count = 1 + Math.floor(next() * maxPieces);
	for (let index = 0; index < count; index++) text += pieces[Math.floor(next() * pieces.length)];
	return text;
}

describe("TextLayout wrapping", () => {
	it("breaks rows where wrapTextWithAnsi breaks them", () => {
		for (const text of CORPUS) {
			for (const width of WIDTHS) {
				assert.deepStrictEqual(
					rows(new TextLayout(text, width)),
					wrapLikeTextComponents(text, width),
					`${JSON.stringify(text)} at width ${width}`,
				);
			}
		}
	});

	it("breaks plain text where wrapTextWithAnsi breaks the same text with styles and links", () => {
		const departures: string[] = [];
		for (const text of CORPUS) {
			const styled = styleWords(text.replaceAll("\t", "   "));
			for (const width of WIDTHS) {
				const expected = wrapTextWithAnsi(styled, width).map(stripTerminalSequences);
				if (!isDeepStrictEqual(rows(new TextLayout(text, width)), expected)) departures.push(`${text} @ ${width}`);
			}
		}
		// A background active across the ideographic space adds an empty row before each over-wide character.
		assert.deepStrictEqual(departures, ["全角\u3000空格\u3000分隔\u3000的文字 @ 1"]);
	});

	it("keeps CJK closing punctuation off row starts and opening punctuation off row ends", () => {
		assert.deepStrictEqual(rows(new TextLayout("汉字。", 4)), ["汉", "字。"]);
		assert.deepStrictEqual(rows(new TextLayout("你好，世界", 4)), ["你", "好，", "世界"]);
		assert.deepStrictEqual(rows(new TextLayout("他说「先看」", 6)), ["他说", "「先", "看」"]);
	});

	it("enforces UAX #14 CJK kinsoku rules consistently across wrapTextWithAnsi, TextLayout, and TextBlock", () => {
		const samples = [
			"设计系统需要统一的语言，否则每个人各写各的。",
			"他说「先看一眼」再动手，不要急着改。",
			"把结果写进文件（包括标题）。",
		];
		const forbiddenStart = /^[，。、；：？！）」』】》]/;
		const forbiddenEnd = /[（「『【《]$/;

		const paintBlockRows = (text: string, width: number): string[] => {
			const doc = new TuiDocument({ requestRender() {} });
			const block = new TextBlock(text);
			doc.root.append(block);
			layoutDocument(doc, width, 20);
			const height = block.getBoundingClientRect().height;
			const buffer = new CellBuffer(width, Math.max(1, height));
			paintDocument(doc, buffer);
			return Array.from({ length: height }, (_, y) => buffer.rowText(y).trimEnd());
		};

		for (const text of samples) {
			for (let width = 14; width <= 22; width++) {
				const wrapped = wrapTextWithAnsi(text, width);
				const layoutRows = rows(new TextLayout(text, width));
				const blockRows = paintBlockRows(text, width);
				assert.deepStrictEqual(layoutRows, wrapped, `${text} @ ${width}`);
				assert.deepStrictEqual(blockRows, wrapped, `TextBlock ${text} @ ${width}`);
				for (const line of layoutRows) {
					assert.strictEqual(forbiddenStart.test(line), false, `bad start ${text} @ ${width}: ${JSON.stringify(layoutRows)}`);
					assert.strictEqual(forbiddenEnd.test(line), false, `bad end ${text} @ ${width}: ${JSON.stringify(layoutRows)}`);
				}
			}
		}
	});

	it("matches wrapTextWithAnsi on random text containing CJK opening and closing punctuation", () => {
		const next = random(20261228);
		const kinsokuPieces = [
			"a",
			"word",
			" ",
			"汉",
			"字",
			"，",
			"。",
			"、",
			"？",
			"！",
			"「",
			"」",
			"（",
			"）",
			"【",
			"】",
			"《",
			"》",
			"ー",
			"っ",
			"…",
			"—",
			"\n",
		];
		for (let iteration = 0; iteration < 1000; iteration++) {
			const text = randomText(next, 35, kinsokuPieces);
			const width = Math.floor(next() * 22);
			assert.deepStrictEqual(
				rows(new TextLayout(text, width)),
				wrapLikeTextComponents(text, width),
				`${JSON.stringify(text)} at width ${width}`,
			);
		}
	});

	it("keeps a logical line that fits whole, trailing spaces included, and trims wrapped rows", () => {
		const fits = new TextLayout("ab  \ncd", 4);
		assert.deepStrictEqual(fits.lines, [
			{ start: 0, end: 4, width: 4, hardBreak: true },
			{ start: 5, end: 7, width: 2, hardBreak: true },
		]);
		const wrapped = new TextLayout("aaaa bb  ", 4);
		assert.deepStrictEqual(wrapped.lines, [
			{ start: 0, end: 4, width: 4, hardBreak: false },
			{ start: 5, end: 7, width: 2, hardBreak: true },
		]);
		assert.strictEqual(wrapped.text.slice(wrapped.lines[0]!.start, wrapped.lines[1]!.end), "aaaa bb");
	});

	it("lays a tab out as three columns and keeps it in the text", () => {
		const layout = new TextLayout("a\tb", 80);
		assert.deepStrictEqual(layout.lines, [{ start: 0, end: 3, width: 5, hardBreak: true }]);
		assert.strictEqual(layout.graphemeWidth(1), 3);
		assert.deepStrictEqual(rows(new TextLayout("aaaa\tbbbb", 6)), ["aaaa", "bbbb"]);
	});

	it("ends a row at a CRLF and keeps the pair in the text", () => {
		const layout = new TextLayout("a\r\nb", 10);
		assert.deepStrictEqual(layout.lines, [
			{ start: 0, end: 1, width: 1, hardBreak: true },
			{ start: 3, end: 4, width: 1, hardBreak: true },
		]);
	});

	it("splits text into the same graphemes as Intl.Segmenter", () => {
		const next = random(5);
		const alphabet = [
			..."ab \t\n\r.-/x",
			"\r\n",
			"\u00a0",
			"\u0301",
			"\u0e01",
			"\u0e49",
			"\u0e33",
			"\u0903",
			"\u094d",
			"\u200b",
			"\u200c",
			"\u200d",
			"\ufe0f",
			"\u3000",
			"\u3001",
			"\u3002",
			"\u300c",
			"\u3010",
			"\u3099",
			"\u309b",
			"\u30fb",
			"\u30fc",
			"\uff01",
			"\uff0c",
			"\u1100",
			"\u1161",
			"\u11a8",
			"\uac00",
			"\u4e00",
			"\u3400",
			"\u2764",
			"\u26a1",
			"\u2028",
			"\ud83d",
			"\ude00",
			"👍",
			"\u{1f3fd}",
			"👨",
			"🇯",
			"🇵",
		];
		for (let iteration = 0; iteration < 2000; iteration++) {
			let text = "";
			const pieces = 1 + Math.floor(next() * 24);
			for (let index = 0; index < pieces; index++) text += alphabet[Math.floor(next() * alphabet.length)];
			const layout = new TextLayout(text, 80);
			const starts: number[] = [];
			for (let index = 0; index < layout.graphemeCount; index++) starts.push(layout.graphemeStart(index));
			assert.deepStrictEqual(
				starts,
				[...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((part) => part.index),
				JSON.stringify(text),
			);
		}
	});

	it("splits text into graphemes with their columns", () => {
		const layout = new TextLayout("e\u0301👨‍👩‍👧🇯🇵\t汉", 80);
		const graphemes: number[][] = [];
		for (let index = 0; index < layout.graphemeCount; index++) {
			graphemes.push([layout.graphemeStart(index), layout.graphemeEnd(index), layout.graphemeWidth(index)]);
		}
		assert.deepStrictEqual(graphemes, [
			[0, 2, 1],
			[2, 10, 2],
			[10, 14, 2],
			[14, 15, 3],
			[15, 16, 2],
		]);
	});

	it("matches wrapTextWithAnsi on random text", () => {
		const next = random(20261213);
		for (let iteration = 0; iteration < 3000; iteration++) {
			const text = randomText(next, 40);
			if (MARK_AFTER_TAB.test(text)) continue;
			const width = Math.floor(next() * 14);
			assert.deepStrictEqual(
				rows(new TextLayout(text, width)),
				wrapLikeTextComponents(text, width),
				`${JSON.stringify(text)} at width ${width}`,
			);
		}
	});

	it("follows plain wrapTextWithAnsi where styles change its whitespace handling", () => {
		const cases = [
			{ plain: "aaaa bbbbbbbbbb", styled: "\x1b[1maaaa bbbbbbbbbb\x1b[22m", width: 4 },
			{ plain: "aaaa bb  ", styled: "aaaa \x1b[4mbb  \x1b[24m", width: 4 },
			{ plain: "     abc", styled: "\x1b[1m     abc\x1b[22m", width: 3 },
		];
		for (const { plain, styled, width } of cases) {
			const expected = wrapTextWithAnsi(plain, width);
			assert.notDeepStrictEqual(wrapTextWithAnsi(styled, width).map(stripTerminalSequences), expected);
			assert.deepStrictEqual(rows(new TextLayout(plain, width)), expected);
		}
	});

	it("keeps a mark after a tab as its own grapheme instead of joining a replacement space", () => {
		assert.deepStrictEqual(rows(new TextLayout("a\t\u0301b", 2)), ["a", "\u0301b"]);
		assert.deepStrictEqual(wrapLikeTextComponents("a\t\u0301b", 2), ["a", " \u0301b"]);
	});
});

describe("TextLayout updates", () => {
	it("lays out appended text the same as the whole text", () => {
		const next = random(7);
		for (let iteration = 0; iteration < 2000; iteration++) {
			const text = randomText(next, 50);
			const width = Math.floor(next() * 14);
			const cuts = Array.from({ length: 1 + Math.floor(next() * 6) }, () => Math.floor(next() * (text.length + 1)));
			cuts.sort((a, b) => a - b);
			const layout = new TextLayout(text.slice(0, cuts[0]), width);
			for (const cut of cuts) layout.update(text.slice(0, cut), width);
			layout.update(text, width);
			assert.deepStrictEqual(snapshot(layout), snapshot(new TextLayout(text, width)), `${JSON.stringify(text)} at ${width}, cut at ${cuts}`);
		}
	});

	it("lays out text streamed a few code units at a time, at widths that change on the way, the same as the whole text", () => {
		const next = random(99);
		for (let iteration = 0; iteration < 300; iteration++) {
			const text = randomText(next, 60, STREAMED_PIECES);
			let width = 1 + Math.floor(next() * 30);
			const layout = new TextLayout("", width);
			const steps: string[] = [];
			const streamTo = (streamed: string): void => {
				steps.push(`${streamed.length}@${width}`);
				layout.update(streamed, width);
				assert.deepStrictEqual(
					snapshot(layout),
					snapshot(new TextLayout(streamed, width)),
					`${JSON.stringify(text)} streamed to ${steps.join(" ")}`,
				);
			};
			for (let length = 0; length < text.length; length += 1 + Math.floor(next() * 3)) {
				if (next() < 0.1) {
					width = 1 + Math.floor(next() * 30);
					if (next() < 0.5) streamTo(layout.text);
				}
				streamTo(text.slice(0, length));
			}
			streamTo(text);
		}
	});

	it("rewraps a row when appended text changes how its last token breaks", () => {
		const cases = [
			{ before: "yyy xa", after: "yyy xa\u3099", width: 5 },
			{ before: "a👍", after: "a👍b", width: 1 },
			{ before: "xx aaaa", after: "xx aaaaaa", width: 5 },
			{ before: "aaaa b ", after: "aaaa b \u0301", width: 5 },
			{ before: "aaa  ", after: "aaa  b", width: 5 },
			{ before: "x\r", after: "x\r\ny", width: 5 },
			{ before: "ab 👨\u200d", after: "ab 👨\u200d👩\u200d👧", width: 3 },
			{ before: "ab 🇯\ud83c", after: "ab 🇯🇵", width: 3 },
			{ before: "ab \v\u0903", after: "ab \v\u0903\u0301\v", width: 3 },
		];
		for (const { before, after, width } of cases) {
			const layout = new TextLayout(before, width);
			layout.update(after, width);
			assert.deepStrictEqual(snapshot(layout), snapshot(new TextLayout(after, width)), JSON.stringify(after));
		}
	});

	it("lays out text streamed through a prepend mark and a split surrogate pair the same as the whole text", () => {
		const text = "123456\u0600\ud83d\ude00";
		const layout = new TextLayout(text.slice(0, -2), 5);
		layout.update(text.slice(0, -1), 5);
		layout.update(text, 5);
		const whole = new TextLayout(text, 5);
		assert.deepStrictEqual(snapshot(layout), snapshot(whole));
		assert.strictEqual(layout.maxHardLineWidth, whole.maxHardLineWidth);
	});

	it("reports the widest logical line, after appends as after laying out the whole text", () => {
		const next = random(17);
		for (let iteration = 0; iteration < 1000; iteration++) {
			const text = randomText(next, 50);
			const width = Math.floor(next() * 14);
			const layout = new TextLayout("", width);
			for (let length = 0; length < text.length; length += 1 + Math.floor(next() * 4)) {
				layout.update(text.slice(0, length), width);
			}
			layout.update(text, width);
			const whole = new TextLayout(text, width);
			assert.strictEqual(layout.maxHardLineWidth, whole.maxHardLineWidth, `${JSON.stringify(text)} at ${width}`);
			if (MARK_AFTER_TAB.test(text)) continue;
			const widest = Math.max(...text.split(/\r\n|\r|\n/).map((line) => visibleWidth(line)));
			assert.strictEqual(whole.maxHardLineWidth, widest, `${JSON.stringify(text)} at ${width}`);
		}
	});

	it("lays out the same text again at a new width, and new text at the old width", () => {
		const layout = new TextLayout("aaaa bbbb cccc", 4);
		layout.update("aaaa bbbb cccc", 9);
		assert.deepStrictEqual(rows(layout), ["aaaa bbbb", "cccc"]);
		layout.update("dd ee", 9);
		assert.deepStrictEqual(rows(layout), ["dd ee"]);
		layout.update("dd eeee ff", 4);
		assert.deepStrictEqual(rows(layout), ["dd", "eeee", "ff"]);
	});
});

describe("TextLayout offsets", () => {
	it("maps offsets to rows and columns across soft and hard breaks", () => {
		const layout = new TextLayout("hello world\nnext", 5);
		assert.deepStrictEqual(rows(layout), ["hello", "world", "next"]);
		assert.deepStrictEqual(layout.positionAt(0), { line: 0, column: 0 });
		assert.deepStrictEqual(layout.positionAt(3), { line: 0, column: 3 });
		assert.deepStrictEqual(layout.positionAt(5), { line: 0, column: 5 });
		assert.deepStrictEqual(layout.positionAt(6), { line: 1, column: 0 });
		assert.deepStrictEqual(layout.positionAt(11), { line: 1, column: 5 });
		assert.deepStrictEqual(layout.positionAt(12), { line: 2, column: 0 });
		assert.deepStrictEqual(layout.positionAt(16), { line: 2, column: 4 });
		assert.deepStrictEqual(
			layout.lines.map((line) => line.hardBreak),
			[false, true, true],
		);
	});

	it("maps cells to offsets, taking a wide character's right half as its end", () => {
		const layout = new TextLayout("汉字ab", 80);
		const offsets = [0, 1, 2, 3, 4, 5, 6, 9].map((column) => layout.offsetAt(0, column));
		assert.deepStrictEqual(offsets, [0, 1, 1, 2, 2, 3, 4, 4]);
		assert.deepStrictEqual(layout.positionAt(1), { line: 0, column: 2 });
		assert.deepStrictEqual(layout.positionAt(2), { line: 0, column: 4 });
	});

	it("maps cells inside emoji and tabs to grapheme boundaries", () => {
		const emoji = new TextLayout("👍🏽x", 80);
		assert.deepStrictEqual([0, 1, 2, 3].map((column) => emoji.offsetAt(0, column)), [0, 4, 4, 5]);
		assert.deepStrictEqual(emoji.positionAt(2), { line: 0, column: 0 });
		assert.deepStrictEqual(emoji.positionAt(4), { line: 0, column: 2 });
		const tab = new TextLayout("a\tb", 80);
		assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map((column) => tab.offsetAt(0, column)), [0, 1, 1, 2, 2, 3]);
	});

	it("maps cells past a soft-wrapped row to its end, before the dropped space", () => {
		const layout = new TextLayout("aaa bbb", 4);
		assert.deepStrictEqual(rows(layout), ["aaa", "bbb"]);
		assert.strictEqual(layout.offsetAt(0, 3), 3);
		assert.strictEqual(layout.offsetAt(0, 10), 3);
		assert.strictEqual(layout.offsetAt(1, 0), 4);
		assert.strictEqual(layout.text.slice(layout.offsetAt(0, 1), layout.offsetAt(1, 2)), "aa bb");
	});

	it("shows an offset on the row that draws it when an over-wide character leaves an empty row", () => {
		const layout = new TextLayout("汉字", 1);
		assert.deepStrictEqual(rows(layout), ["", "汉", "", "字"]);
		assert.deepStrictEqual(layout.positionAt(0), { line: 1, column: 0 });
		assert.deepStrictEqual(layout.positionAt(1), { line: 3, column: 0 });
		assert.strictEqual(layout.offsetAt(1, 1), 1);
		assert.strictEqual(layout.offsetAt(2, 0), 1);
	});

	it("round-trips every grapheme start through its cell", () => {
		const next = random(31);
		for (let iteration = 0; iteration < 500; iteration++) {
			const text = randomText(next, 30).replace(/[\u0301\u200b\u200d\u3099\u0e33\u0903\v\u{1f3fd}]/gu, "");
			const layout = new TextLayout(text, 1 + Math.floor(next() * 20));
			for (let line = 0; line < layout.lines.length; line++) {
				const row = layout.lines[line]!;
				for (let index = layout.graphemeIndexAt(row.start); layout.graphemeStart(index) < row.end; index++) {
					const offset = layout.graphemeStart(index);
					const position = layout.positionAt(offset);
					assert.deepStrictEqual(position.line, line, `${JSON.stringify(text)} offset ${offset}`);
					assert.strictEqual(layout.offsetAt(line, position.column), offset, `${JSON.stringify(text)} offset ${offset}`);
				}
			}
		}
	});
});
