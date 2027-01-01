import assert from "node:assert";
import { describe, it } from "node:test";
import { Chalk } from "chalk";
import type { TerminalColorMode } from "../src/colors.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { FramePresenter } from "../src/dom/frame-presenter.ts";
import { cellsBlankWithinOutput, mostRowsBlankAtOnce } from "./blanked-cells.ts";
import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

const BEGIN = "\x1b[?2026h";
const END = "\x1b[?2026l";

const GRAPHEMES = ["a", "b", "z", " ", "-", "中", "文", "é", "🇯🇵", "👍🏽", "👨‍👩‍👧", "✅"];
const CODES = [
	"\x1b[0m",
	"\x1b[1m",
	"\x1b[2m",
	"\x1b[22m",
	"\x1b[3m",
	"\x1b[4m",
	"\x1b[24m",
	"\x1b[5m",
	"\x1b[7m",
	"\x1b[27m",
	"\x1b[8m",
	"\x1b[9m",
	"\x1b[31m",
	"\x1b[92m",
	"\x1b[39m",
	"\x1b[44m",
	"\x1b[103m",
	"\x1b[49m",
	"\x1b[38;5;208m",
	"\x1b[48;5;24m",
	"\x1b[38;2;10;200;30m",
	"\x1b[48;2;90;0;90m",
	"\x1b]8;id=x;https://x.example\x07",
	"\x1b]8;;https://y.example\x1b\\",
	"\x1b]8;;\x07",
	"\x1b]8;;\x1b\\",
];

function createRandom(seed: number): (limit: number) => number {
	let state = seed;
	return (limit) => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * limit);
	};
}

function createTerminal(width: number, height: number): VirtualTerminal {
	const terminal = new VirtualTerminal(width, height, { matchVisibleWidth: true });
	terminal.write("\x1b[?1049h\x1b[?7l");
	return terminal;
}

function screenCells(terminal: VirtualTerminal, width: number, height: number): VirtualTerminalCell[][] {
	return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => terminal.getCell(x, y)));
}

function bufferWithLines(width: number, lines: readonly string[]): CellBuffer {
	const buffer = new CellBuffer(width, lines.length);
	lines.forEach((line, y) => buffer.writeLine(parseAnsiLine(line), 0, y, 0, width));
	return buffer;
}

describe("FramePresenter", () => {
	it("leaves the screen as a full redraw would after any sequence of incremental frames", async () => {
		const width = 20;
		const height = 5;
		const random = createRandom(0x5eed);
		const frame = new CellBuffer(width, height);
		const incremental = new FramePresenter();
		const reference = new FramePresenter();
		const incrementalTerminal = createTerminal(width, height);
		const referenceTerminal = createTerminal(width, height);

		for (let frameIndex = 0; frameIndex < 120; frameIndex++) {
			if (random(20) === 0) frame.clear();
			if (random(4) === 0) {
				const top = random(height - 1);
				const bottom = top + 1 + random(height - top - 1);
				frame.scrollRows(top, bottom, random(2) === 0 ? 1 + random(2) : -1 - random(2));
			}
			for (let write = random(4); write >= 0; write--) {
				let line = "";
				for (let token = random(10); token >= 0; token--) {
					line += random(5) < 3 ? GRAPHEMES[random(GRAPHEMES.length)] : CODES[random(CODES.length)];
				}
				const clipStart = random(2) === 0 ? 0 : random(width);
				const clipEnd = random(2) === 0 ? width : clipStart + random(width - clipStart + 1);
				frame.writeLine(parseAnsiLine(line), random(width + 4) - 4, random(height), clipStart, clipEnd);
			}
			const cursor = random(3) === 0 ? null : { row: random(height), col: random(width + 1) };
			const showHardwareCursor = random(2) === 0;
			let next = frame;
			if (frameIndex % 3 === 2) {
				next = new CellBuffer(width, height);
				next.copyFrom(frame);
			}

			const fullRedraw = frameIndex % 40 === 0;
			incrementalTerminal.write(incremental.present(next, { fullRedraw, cursor, showHardwareCursor }));
			referenceTerminal.write(reference.present(next, { fullRedraw: true, cursor, showHardwareCursor }));
			await Promise.all([incrementalTerminal.flush(), referenceTerminal.flush()]);

			const referenceCells = screenCells(referenceTerminal, width, height);
			assert.deepStrictEqual(screenCells(incrementalTerminal, width, height), referenceCells, `frame ${frameIndex}`);
			assert.deepStrictEqual(
				referenceCells.map((row) => row.map((cell) => cell.chars).join("")),
				Array.from({ length: height }, (_, y) => frame.rowText(y)),
				`frame ${frameIndex}`,
			);
		}
	});

	it("writes nothing for a frame the terminal shows already, and the cursor alone when only that changes", () => {
		const presenter = new FramePresenter();
		const frame = bufferWithLines(10, ["\x1b[31mred\x1b[0m", "plain"]);
		const hidden = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const shown = { fullRedraw: false, cursor: { row: 1, col: 3 }, showHardwareCursor: true };
		presenter.present(frame, { ...hidden, fullRedraw: true });

		assert.strictEqual(presenter.present(frame, hidden), "");
		assert.strictEqual(presenter.present(frame, shown), `${BEGIN}\x1b[2;4H\x1b[?25h${END}`);
		assert.strictEqual(presenter.present(frame, shown), "");
		assert.strictEqual(presenter.present(frame, { ...shown, cursor: null }), `${BEGIN}\x1b[?25l${END}`);
	});

	it("keeps a changed row intact on a terminal that measures a grapheme differently from visibleWidth", async () => {
		// Without the visibleWidth provider, xterm measures this emoji as one column; visibleWidth measures two.
		const terminal = new VirtualTerminal(20, 1);
		const reference = new VirtualTerminal(20, 1);
		const presenter = new FramePresenter();
		const options = { cursor: null, showHardwareCursor: false };
		terminal.write(presenter.present(bufferWithLines(20, ["👍 abc"]), { ...options, fullRedraw: true }));
		terminal.write(presenter.present(bufferWithLines(20, ["👍 abX"]), { ...options, fullRedraw: false }));
		reference.write(new FramePresenter().present(bufferWithLines(20, ["👍 abX"]), { ...options, fullRedraw: true }));
		await Promise.all([terminal.flush(), reference.flush()]);

		assert.deepStrictEqual(terminal.getViewport(), reference.getViewport());
	});

	it("compares only the rows it is told can differ", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		presenter.present(bufferWithLines(10, ["one", "two", "three"]), { ...options, fullRedraw: true });
		const next = bufferWithLines(10, ["one", "twO", "threE"]);

		assert.strictEqual(presenter.present(next, { ...options, dirtyRows: [1] }), `${BEGIN}\x1b[2;3HO\x1b[?25l${END}`);
		assert.strictEqual(presenter.present(next, { ...options, dirtyRows: [] }), "");
	});

	it("writes the cells that changed, and erases what a shorter row leaves once the rest is written", async () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const first = presenter.present(
			bufferWithLines(30, ["one", "\x1b[1mtwo and more\x1b[0m", "three 日本語 four", "\x1b[44mfive\x1b[0m", "six"]),
			{ ...options, fullRedraw: true },
		);
		const output = presenter.present(
			bufferWithLines(30, ["one", "\x1b[1mtwo and morE\x1b[0m", "thrEe 日本话", "\x1b[45mfive\x1b[0m", ""]),
			options,
		);

		for (const unchanged of ["one", "two and", "thr", "日本"]) assert.ok(!output.includes(unchanged), unchanged);
		assert.deepStrictEqual(await cellsBlankWithinOutput(30, 5, first, output), []);
		const terminal = createTerminal(30, 5);
		terminal.write(first + output);
		assert.deepStrictEqual(
			(await terminal.flushAndGetViewport()).map((row) => row.trimEnd()),
			["one", "two and morE", "thrEe 日本话", "five", ""],
		);
		assert.deepStrictEqual([terminal.getCell(0, 3).bg, terminal.getCell(11, 1).bold], [5, true]);
	});

	it("writes a row that reaches the last column whole, and keeps its last cell", async () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const terminal = createTerminal(8, 2);
		terminal.write(presenter.present(bufferWithLines(8, ["👍 abcde", "12345678"]), { ...options, fullRedraw: true }));
		const output = presenter.present(bufferWithLines(8, ["👍 abcdX", "1234567Y"]), options);
		terminal.write(output);

		assert.ok(output.includes("👍 abcdX") && !output.includes("\x1b[K"));
		assert.deepStrictEqual(await terminal.flushAndGetViewport(), ["👍 abcdX", "1234567Y"]);
	});

	it("scrolls the rows that moved a row at a time, and writes each row that uncovers before the next", async () => {
		const width = 40;
		const words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "mu"];
		const lines = Array.from({ length: 60 }, (_, index) =>
			[index, ...Array.from({ length: 1 + (index % 4) }, (_, word) => words[(index * 3 + word * 5) % 11])].join(" "),
		);
		const page = (top: number, thumb: number) => [
			"\x1b[7m header \x1b[0m",
			...lines.slice(top, top + 10).map((line, row) => `${line.padEnd(width - 1)}${row === thumb ? "┃" : "│"}`),
			"> prompt",
		];
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const first = presenter.present(bufferWithLines(width, page(20, 3)), { ...options, fullRedraw: true });
		let before = first;
		for (const [top, thumb] of [
			[21, 3],
			[24, 4],
			[22, 4],
			[21, 3],
		] as const) {
			const output = presenter.present(bufferWithLines(width, page(top, thumb)), options);
			const whole = createTerminal(width, 12);
			whole.write(before + output);
			assert.deepStrictEqual(
				(await whole.flushAndGetViewport()).map((row) => row.trimEnd()),
				page(top, thumb).map((line) => line.replace(/\x1b\[\d*m/g, "").trimEnd()),
			);
			assert.match(output, /\x1b\[2;11r/, "the rows between the header and the prompt are scrolled");
			assert.doesNotMatch(output, /\x1b\[\d*[ST]/, "not every terminal scrolls by a count");
			assert.ok(output.length < first.length / 2, `${output.length} of ${first.length} characters for line ${top} on top`);
			const blankRows = (await cellsBlankWithinOutput(width, 12, before, output)).map(({ row }) => row);
			assert.ok(!blankRows.includes(0) && !blankRows.includes(11), "the header and the prompt keep their text");
			assert.strictEqual(await mostRowsBlankAtOnce(width, 12, before, output), 1);
			before += output;
		}
	});

	it("scrolls the rows that moved when a column changes in each of them, as when a scrollbar shows up", async () => {
		const width = 60;
		const words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "mu"];
		const lines = Array.from({ length: 40 }, (_, index) =>
			index % 2 === 1 ? "" : `${index}: ${Array.from({ length: 5 }, (_, word) => words[(index + word * 3) % 11]).join(" ")}`,
		);
		const page = (top: number, scrollbar: string) => [
			...lines.slice(top, top + 12).map((line) => `${line.padEnd(width - 1)}${scrollbar}`),
			"> prompt",
		];
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const first = presenter.present(bufferWithLines(width, page(20, " ")), { ...options, fullRedraw: true });
		const output = presenter.present(bufferWithLines(width, page(17, "│")), options);

		assert.match(output, /\x1b\[1;12r(\x1b\[1;1H\x1bM[^M]*){3}\x1b\[r/, "a reverse index in the first row, three times");
		assert.ok(output.includes(lines[18]!), "the row that comes into view is written");
		for (const moved of [20, 22, 24, 26, 28]) assert.ok(!output.includes(lines[moved]!), `line ${moved} is moved`);
		const terminal = createTerminal(width, 13);
		terminal.write(first + output);
		assert.deepStrictEqual(
			(await terminal.flushAndGetViewport()).map((row) => row.trimEnd()),
			page(17, "│").map((line) => line.trimEnd()),
		);
	});

	it("scrolls only where that saves writing, and never while the frame shows an image", () => {
		const scrolled = /\x1b\[\d+;\d+r/;
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const page = (row: (line: number) => string, top: number) =>
			bufferWithLines(
				20,
				Array.from({ length: 8 }, (_, line) => row(top + line)),
			);
		const numbered = (line: number) => `line ${line} of the page`;
		const distinct = (line: number) => String(line % 10).repeat(18);
		const image = { row: 7, column: 0, sequence: "\x1b_Ga=p,i=1,q=2\x1b\\" };
		const presenter = new FramePresenter();
		presenter.present(page(numbered, 0), { ...options, fullRedraw: true });

		assert.doesNotMatch(presenter.present(page(numbered, 1), options), scrolled, "one cell a row differs in place");
		presenter.present(page(distinct, 0), options);
		assert.doesNotMatch(presenter.present(page(distinct, 1), { ...options, images: [image] }), scrolled);
		assert.match(presenter.present(page(distinct, 2), options), /\x1b\[1;8r\x1b\[8;1H\n/, "a line feed in the last row");
	});

	it("looks for no scroll in fewer than three changed rows", () => {
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const page = (...middle: string[]) => bufferWithLines(40, ["header", ...middle.map((char) => char.repeat(38)), "> prompt"]);
		const presenter = new FramePresenter();
		presenter.present(page("a", "b"), { ...options, fullRedraw: true });

		assert.doesNotMatch(presenter.present(page("b", "c"), options), /\x1b\[\d+;\d+r/);
	});

	it("writes rows that moved in place for a terminal that does not scroll rows", async () => {
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const lines = (top: number) => Array.from({ length: 8 }, (_, line) => String((top + line) % 10).repeat(18));
		const presenter = new FramePresenter("truecolor", false);
		const first = presenter.present(bufferWithLines(20, lines(0)), { ...options, fullRedraw: true });
		const output = presenter.present(bufferWithLines(20, lines(2)), options);

		assert.doesNotMatch(output, /\x1b\[[\d;]*r|\n|\x1bM/);
		assert.deepStrictEqual(await cellsBlankWithinOutput(20, 8, first, output), []);
		const terminal = createTerminal(20, 8);
		terminal.write(first + output);
		assert.deepStrictEqual(await terminal.flushAndGetViewport(), lines(2));
	});

	it("wraps link text in its own open sequence and a close with the same terminator", () => {
		const bel = "\x1b]8;id=a;https://a.example\x07";
		const st = "\x1b]8;id=b;https://b.example\x1b\\";
		const plain = "\x1b]8;;https://c.example\x07";
		const output = new FramePresenter().present(
			bufferWithLines(40, [`see ${bel}docs\x1b]8;;\x07 or ${st}spec\x1b]8;;\x1b\\ ${plain}c${st}b\x1b]8;;\x07`]),
			{ fullRedraw: true, cursor: null, showHardwareCursor: false },
		);

		const row = `see ${bel}docs\x1b]8;;\x07 or ${st}spec\x1b]8;;\x1b\\ ${plain}c\x1b]8;;\x07${st}b\x1b]8;;\x1b\\`;
		assert.strictEqual(output, `${BEGIN}\x1b[2J\x1b[1;1H${row}\x1b[K\x1b[?25l${END}`);
	});

	it("writes each color as the terminal's color depth shows it, as chalk would, and no color without any", async () => {
		const line = (level: 1 | 2 | 3) => {
			const c = new Chalk({ level });
			return `${c.rgb(104, 168, 255).bgRgb(30, 30, 30)("a")}${c.bold.rgb(200, 30, 30)("b")}${c.bgRgb(230, 230, 230)("c")}`;
		};
		const present = (mode: TerminalColorMode, text: string) =>
			new FramePresenter(mode).present(bufferWithLines(3, [text]), {
				fullRedraw: true,
				cursor: null,
				showHardwareCursor: false,
			});
		const cells = async (output: string) => {
			const terminal = new VirtualTerminal(3, 1);
			terminal.write(output);
			await terminal.flush();
			return [0, 1, 2].map((x) => terminal.getCell(x, 0));
		};
		for (const [mode, level] of [["truecolor", 3], ["256color", 2], ["16color", 1]] as const) {
			assert.deepStrictEqual(await cells(present(mode, line(3))), await cells(line(level)), mode);
		}
		assert.ok(present("16color", "\x1b[38;5;196mx").includes("\x1b[91mx"));
		assert.strictEqual(present("none", line(3)), `${BEGIN}\x1b[2J\x1b[1;1Ha\x1b[1mb\x1b[0mc\x1b[?25l${END}`);
	});

	it("requires a full redraw for the first frame and after a size change", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };

		assert.throws(() => presenter.present(bufferWithLines(10, ["a"]), options), /fullRedraw/);
		presenter.present(bufferWithLines(10, ["a"]), { ...options, fullRedraw: true });
		assert.throws(() => presenter.present(bufferWithLines(12, ["a"]), options), /fullRedraw/);
		assert.throws(() => presenter.present(bufferWithLines(10, ["a", "b"]), options), /fullRedraw/);

		assert.strictEqual(
			presenter.present(bufferWithLines(12, ["a", "b"]), { ...options, fullRedraw: true }),
			`${BEGIN}\x1b[2J\x1b[1;1Ha\x1b[K\x1b[2;1Hb\x1b[K\x1b[?25l${END}`,
		);
		assert.strictEqual(presenter.present(bufferWithLines(12, ["a", "b"]), options), "");
	});

	it("clears the screen for a frame of a new size only, and erases its rows instead where a clear frees images", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: true, cursor: null, showHardwareCursor: false };
		presenter.present(bufferWithLines(6, ["one", "two"]), options);

		assert.strictEqual(
			presenter.present(bufferWithLines(6, ["one", "sixsix"]), options),
			`${BEGIN}\x1b[1;1Hone\x1b[K\x1b[2;1Hsixsix\x1b[?25l${END}`,
		);
		assert.strictEqual(
			presenter.present(bufferWithLines(8, ["one", "two"]), { ...options, screenClearFreesImages: true }),
			`${BEGIN}\x1b[1;1H\x1b[2Kone\x1b[K\x1b[2;1H\x1b[2Ktwo\x1b[K\x1b[?25l${END}`,
		);
	});

	it("writes sequences before the rows, every row whole on request, and images at their cells with their rows or last", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const deletion = "\x1b_Ga=d,d=a,q=2\x1b\\";
		const image = "\x1b_Ga=p,i=1,q=2\x1b\\";
		const images = [{ row: 1, column: 4, sequence: image }];
		presenter.present(bufferWithLines(10, ["one", "", "three"]), { ...options, fullRedraw: true });

		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "three"]), {
				...options,
				fullRedraw: true,
				rewriteRows: true,
				before: deletion,
				images,
			}),
			`${BEGIN}${deletion}\x1b[1;1Hone\x1b[K\x1b[2;1H\x1b[K\x1b[2;5H${image}\x1b[3;1Hthree\x1b[K\x1b[?25l${END}`,
		);
		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "three"]), {
				...options,
				rewriteRows: true,
				images,
				imagesLast: true,
			}),
			`${BEGIN}\x1b[1;1Hone\x1b[K\x1b[2;1H\x1b[K\x1b[3;1Hthree\x1b[K\x1b[2;5H${image}\x1b[?25l${END}`,
		);
		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "3"]), { ...options, images }),
			`${BEGIN}\x1b[3;1H3\x1b[K\x1b[?25l${END}`,
		);
	});
});
