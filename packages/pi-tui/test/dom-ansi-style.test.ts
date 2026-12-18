import assert from "node:assert";
import { after, before, describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Chalk, type ChalkInstance } from "chalk";
import { foregroundAnsi, indexedColor, parseColor, rgbColor } from "../src/colors.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { charStyleFromAnsi, spansFromAnsi } from "../src/dom/ansi-style.ts";
import { CellBuffer, ColorMode, colorMode, colorValue } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { FramePresenter } from "../src/dom/frame-presenter.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { Span, TextBlock } from "../src/dom/text.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { visibleWidth } from "../src/utils.ts";

const DARK_PALETTE = [
	"#4FA8FF",
	"#5BC0BE",
	"#E0E0E0",
	"#F5F5F5",
	"#888888",
	"#6B6B6B",
	"#5A5A5A",
	"#E8A838",
	"#4EC87E",
	"#E8A838",
	"#E85454",
	"#4EC87E",
	"#E85454",
	"#7AD99B",
	"#F08585",
	"#6B6B6B",
	"#888888",
	"#FFCB6B",
	"#BD93F9",
];

const LIGHT_PALETTE = [
	"#1565C0",
	"#00838F",
	"#1A1A1A",
	"#1A1A1A",
	"#454545",
	"#5F5F5F",
	"#737373",
	"#92660A",
	"#0E7A38",
	"#92660A",
	"#B91C1C",
	"#0E7A38",
	"#B91C1C",
	"#0E7A38",
	"#B91C1C",
	"#737373",
	"#5F5F5F",
	"#9A4A00",
	"#7C3AED",
];

const PALETTE = [...DARK_PALETTE, ...LIGHT_PALETTE];

const LEVELS = [1, 2, 3] as const;

interface Cell {
	readonly char: string;
	readonly fg: number;
	readonly bg: number;
	readonly attrs: number;
	readonly link: string;
}

function cellsOf(buffer: CellBuffer, y = 0): Cell[] {
	return Array.from({ length: buffer.width }, (_, x) => {
		const index = y * buffer.width + x;
		return {
			char: buffer.chars[index]!,
			fg: buffer.fg[index]!,
			bg: buffer.bg[index]!,
			attrs: buffer.attrs[index]!,
			link: buffer.links[index]!,
		};
	});
}

function parsedCells(ansi: string): Cell[] {
	const width = Math.max(1, visibleWidth(ansi));
	const buffer = new CellBuffer(width, 1);
	buffer.writeLine(parseAnsiLine(ansi), 0, 0, 0, width);
	return cellsOf(buffer);
}

function paintedCells(block: TextBlock, width: number): Cell[] {
	return cellsOf(paintedBuffer(block, width));
}

function paintedBuffer(block: TextBlock, width: number): CellBuffer {
	const document = new TuiDocument({ requestRender() {} });
	document.root.append(block);
	layoutDocument(document, width, 1);
	const buffer = new CellBuffer(width, 1);
	paintDocument(document, buffer);
	return buffer;
}

function blockWith(style: ReturnType<typeof charStyleFromAnsi>, text: string): TextBlock {
	const block = new TextBlock(text);
	Object.assign(block.style, style);
	return block;
}

function present(buffer: CellBuffer): string {
	return new FramePresenter().present(buffer, { fullRedraw: true, cursor: null, showHardwareCursor: false });
}

function openingParams(ansi: string): string {
	return /^\x1b\[([\d;]+)m/.exec(ansi)?.[1] ?? "";
}

describe("charStyleFromAnsi", () => {
	it("reads 24-bit colors as RGB, 256-color indexes and the 16 basic colors as indexes", () => {
		const style = (chalk: ChalkInstance) => charStyleFromAnsi(chalk.hex("#4FA8FF").bgHex("#1A1A1A"));
		assert.deepStrictEqual(style(new Chalk({ level: 3 })), {
			color: rgbColor(0x4f, 0xa8, 0xff),
			backgroundColor: rgbColor(0x1a, 0x1a, 0x1a),
		});
		assert.deepStrictEqual(style(new Chalk({ level: 2 })), {
			color: indexedColor(111),
			backgroundColor: indexedColor(234),
		});
		assert.deepStrictEqual(style(new Chalk({ level: 1 })), {
			color: indexedColor(14),
			backgroundColor: indexedColor(0),
		});
	});

	it("paints the cells the function's own output parses to, for every palette color at every color level", () => {
		const departures: string[] = [];
		for (const level of LEVELS) {
			const chalk = new Chalk({ level });
			for (const hex of PALETTE) {
				for (const fn of [chalk.hex(hex), chalk.bgHex(hex), chalk.bold.italic.hex(hex)]) {
					const style = charStyleFromAnsi(fn);
					const painted = paintedCells(blockWith(style, "text"), 4);
					if (JSON.stringify(painted) !== JSON.stringify(parsedCells(fn("text")))) departures.push(`${hex} @ ${level}`);
				}
			}
		}
		assert.deepStrictEqual(departures, []);
	});

	it("writes a palette color back with the code the function used", () => {
		for (const level of LEVELS) {
			const chalk = new Chalk({ level });
			for (const hex of PALETTE) {
				const fn = chalk.hex(hex);
				const buffer = paintedBuffer(blockWith(charStyleFromAnsi(fn), "x"), 1);
				assert.ok(present(buffer).includes(`\x1b[${openingParams(fn("x"))}mx`), `${hex} @ ${level}`);
			}
		}
	});

	it("keeps chalk's 256-color index, which the engine's own quantization of the RGB value often does not pick", () => {
		const chalk = new Chalk({ level: 2 });
		let requantized = 0;
		for (const hex of PALETTE) {
			const own = openingParams(chalk.hex(hex)("x"));
			assert.deepStrictEqual(charStyleFromAnsi(chalk.hex(hex)).color, indexedColor(Number(own.split(";")[2])));
			if (foregroundAnsi(parseColor(hex), "256color") !== `\x1b[${own}m`) requantized++;
		}
		assert.deepStrictEqual([PALETTE.length, requantized], [38, 27]);
	});

	it("turns a 256-color index below 16 into the basic color with that number, written as 30-37 or 90-97", () => {
		const fn = new Chalk({ level: 2 }).ansi256(9);
		assert.strictEqual(fn("x"), "\x1b[38;5;9mx\x1b[39m");
		const style = charStyleFromAnsi(fn);
		assert.deepStrictEqual(style, { color: indexedColor(9) });
		const painted = paintedCells(blockWith(style, "x"), 1)[0]!;
		const parsed = parsedCells(fn("x"))[0]!;
		assert.deepStrictEqual([colorMode(parsed.fg), colorValue(parsed.fg)], [ColorMode.Palette256, 9]);
		assert.deepStrictEqual([colorMode(painted.fg), colorValue(painted.fg)], [ColorMode.Palette16, 9]);
		assert.ok(present(paintedBuffer(blockWith(style, "x"), 1)).includes("\x1b[91mx"));
		for (const code of [31, 97]) {
			const basic = (text: string) => `\x1b[${code}m${text}\x1b[39m`;
			assert.deepStrictEqual(paintedCells(blockWith(charStyleFromAnsi(basic), "x"), 1), parsedCells(basic("x")));
		}
	});

	it("reads every attribute a TextBlock can show, and leaves out blink and hidden", () => {
		const chalk = new Chalk({ level: 3 });
		assert.deepStrictEqual(charStyleFromAnsi(chalk.bold.dim.italic.underline.inverse.strikethrough), {
			bold: true,
			dim: true,
			italic: true,
			underline: true,
			inverse: true,
			strikethrough: true,
		});
		assert.deepStrictEqual(charStyleFromAnsi((text) => `\x1b[5;8m${text}\x1b[0m`), {});
	});

	it("reads the style of a function that changes its text or styles nothing", () => {
		const chalk = new Chalk({ level: 3 });
		assert.deepStrictEqual(charStyleFromAnsi((text) => chalk.hex("#E0E0E0")(text.replace(/^-/, "•"))), {
			color: rgbColor(0xe0, 0xe0, 0xe0),
		});
		assert.deepStrictEqual(charStyleFromAnsi((text) => `> ${chalk.bold(text)}`), { bold: true });
		assert.deepStrictEqual(charStyleFromAnsi((text) => text), {});
		assert.deepStrictEqual(charStyleFromAnsi(() => ""), {});
	});
});

const LINK = "\x1b]8;;https://example.com/docs\x1b\\";
const CLOSE = "\x1b]8;;\x1b\\";

const ANSI_CORPUS = [
	"plain text without codes",
	"\x1b[1mbold\x1b[22m \x1b[2mdim\x1b[22m \x1b[3mitalic\x1b[23m \x1b[4munderline\x1b[24m",
	"\x1b[7minverse\x1b[27m \x1b[9mstrike\x1b[29m \x1b[1;2;3mbdi\x1b[22mi\x1b[0m done",
	"\x1b[31mred\x1b[39m \x1b[32;44mgreen on blue\x1b[49m green\x1b[0m \x1b[91mbright\x1b[39m \x1b[97;100mx\x1b[0m",
	"\x1b[38;5;196m196\x1b[0m \x1b[48;5;21;38;5;226mbg21 fg226\x1b[0m",
	"\x1b[38;2;255;128;0morange\x1b[39m \x1b[48;2;0;0;128m\x1b[38;2;1;2;3mnavy\x1b[0m",
	"中文字符 \x1b[1m混合\x1b[22m 漢字 かな",
	"family 👨‍👩‍👧 \x1b[44mflag 🇯🇵 tone 👍🏽\x1b[49m",
	"ภาษาไทย \x1b[1mน้ำ ทำ\x1b[22m ລາວ ນ້ຳ",
	"a\tb\t\x1b[31mc\x1b[0m\ttab end",
	`see ${LINK}\x1b[4;34mlinked\x1b[24;39m${CLOSE} after`,
	`${LINK}link ${"\x1b[1m"}bold inside${"\x1b[22m"} link${CLOSE}`,
	"e\x1b[1ḿ\x1b[22mx accent split by a code",
	"\x1b[1ma\x1b[22m\x1b[1mb\x1b[0m\x1b[0m\x1b[1mc\x1b[22m",
];

describe("spansFromAnsi", () => {
	before(() => setCapabilities({ images: null, trueColor: true, hyperlinks: true }));
	after(() => resetCapabilitiesCache());

	it("paints the cells the ANSI text parses to", () => {
		for (const ansi of ANSI_CORPUS) {
			const block = new TextBlock();
			block.append(...spansFromAnsi(ansi));
			const expected = parsedCells(ansi);
			assert.deepStrictEqual(paintedCells(block, expected.length), expected, JSON.stringify(ansi));
		}
	});

	it("joins neighbouring text written the same way into one span, and leaves unstyled text a string", () => {
		const nodes = spansFromAnsi("\x1b[1ma\x1b[22m\x1b[1mb\x1b[0m\x1b[0m\x1b[1mc\x1b[22m plain");
		assert.strictEqual(nodes.length, 2);
		const [span, text] = nodes as [Span, string];
		assert.ok(span instanceof Span);
		assert.strictEqual(span.textContent, "abc");
		assert.deepStrictEqual({ ...span.style }, { bold: true });
		assert.strictEqual(text, " plain");
	});

	it("makes OSC 8 links spans with an href", () => {
		const nodes = spansFromAnsi(`see ${LINK}docs${CLOSE}`);
		assert.strictEqual(nodes[0], "see ");
		const link = nodes[1] as Span;
		assert.strictEqual(link.href, "https://example.com/docs");
		assert.strictEqual(link.textContent, "docs");
		assert.deepStrictEqual({ ...link.style }, {});
	});

	it("drops escape codes that do not style text", () => {
		assert.deepStrictEqual(spansFromAnsi("a\x1b[2Kb\x1b_Gq=2;AAAA\x1b\\c"), ["abc"]);
	});

	it("lets go of a color once nothing holds it, after converting text in many other colors", async () => {
		setFlagsFromString("--expose-gc");
		const gc = runInNewContext("gc") as (options: { execution: "async" }) => Promise<void>;
		const first = ((): WeakRef<object> => {
			const [span] = spansFromAnsi("\x1b[38;2;1;2;3mx") as [Span];
			return new WeakRef(span.style.color!);
		})();
		for (let index = 0; index < 1 << 14; index++) spansFromAnsi(`\x1b[38;2;${index >> 8};${index & 0xff};7mx`);
		// A WeakRef keeps its target alive until the current job ends; async GC runs after it.
		await gc({ execution: "async" });
		assert.strictEqual(first.deref(), undefined);
	});
});
