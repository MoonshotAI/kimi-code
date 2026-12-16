import assert from "node:assert";
import { describe, it } from "node:test";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { FramePresenter } from "../src/dom/frame-presenter.ts";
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

	it("writes only the frame brackets and the cursor for a frame without changes", () => {
		const presenter = new FramePresenter();
		const frame = bufferWithLines(10, ["\x1b[31mred\x1b[0m", "plain"]);
		presenter.present(frame, { fullRedraw: true, cursor: null, showHardwareCursor: false });

		assert.strictEqual(
			presenter.present(frame, { fullRedraw: false, cursor: { row: 1, col: 3 }, showHardwareCursor: true }),
			`${BEGIN}\x1b[2;4H\x1b[?25h${END}`,
		);
		assert.strictEqual(
			presenter.present(frame, { fullRedraw: false, cursor: null, showHardwareCursor: true }),
			`${BEGIN}\x1b[?25l${END}`,
		);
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

	it("erases and rewrites each changed row from its first column and skips unchanged rows", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		presenter.present(bufferWithLines(10, ["one", "\x1b[1mtwo\x1b[0m", "three"]), { ...options, fullRedraw: true });

		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "\x1b[1mtwX\x1b[0m", ""]), options),
			`${BEGIN}\x1b[2;1H\x1b[2K\x1b[1mtwX\x1b[0m\x1b[3;1H\x1b[2K\x1b[?25l${END}`,
		);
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
		assert.strictEqual(output, `${BEGIN}\x1b[2J\x1b[1;1H\x1b[2K${row}\x1b[?25l${END}`);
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
			`${BEGIN}\x1b[2J\x1b[1;1H\x1b[2Ka\x1b[2;1H\x1b[2Kb\x1b[?25l${END}`,
		);
		assert.strictEqual(presenter.present(bufferWithLines(12, ["a", "b"]), options), `${BEGIN}\x1b[?25l${END}`);
	});

	it("writes sequences before the rows, every row on request, and raw lines with their rows or after every row", () => {
		const presenter = new FramePresenter();
		const options = { fullRedraw: false, cursor: null, showHardwareCursor: false };
		const deletion = "\x1b_Ga=d,d=a,q=2\x1b\\";
		const image = "\x1b_Ga=p,i=1,q=2\x1b\\";
		const rawLines = new Map([[1, image]]);
		presenter.present(bufferWithLines(10, ["one", "", "three"]), { ...options, fullRedraw: true });

		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "three"]), {
				...options,
				fullRedraw: true,
				rewriteRows: true,
				before: deletion,
				rawLines,
			}),
			`${BEGIN}${deletion}\x1b[1;1H\x1b[2Kone\x1b[2;1H\x1b[2K\x1b[2;1H${image}\x1b[3;1H\x1b[2Kthree\x1b[?25l${END}`,
		);
		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "three"]), {
				...options,
				rewriteRows: true,
				rawLines,
				rawLinesLast: true,
			}),
			`${BEGIN}\x1b[1;1H\x1b[2Kone\x1b[2;1H\x1b[2K\x1b[3;1H\x1b[2Kthree\x1b[2;1H${image}\x1b[?25l${END}`,
		);
		assert.strictEqual(
			presenter.present(bufferWithLines(10, ["one", "", "3"]), { ...options, rawLines }),
			`${BEGIN}\x1b[3;1H\x1b[2K3\x1b[?25l${END}`,
		);
	});

	it("writes the rows after a raw line, in its frame and the next, without the style it leaves on", async () => {
		const options = { cursor: null, showHardwareCursor: false };
		const rawLines = new Map([[1, "\x1b[1;31;44m\x1b]8;;https://x.example\x07raw"]]);
		const before = bufferWithLines(10, ["one", "", "two"]);
		const after = bufferWithLines(10, ["three", "", "two"]);
		const presenter = new FramePresenter();
		const terminal = createTerminal(10, 3);
		terminal.write(presenter.present(before, { ...options, fullRedraw: true, rawLines }));
		const rawLinesLast = { ...options, fullRedraw: false, rewriteRows: true, rawLines, rawLinesLast: true };
		terminal.write(presenter.present(before, rawLinesLast));
		terminal.write(presenter.present(after, { ...options, fullRedraw: false }));
		const reference = createTerminal(10, 3);
		reference.write(new FramePresenter().present(after, { ...options, fullRedraw: true }));
		await Promise.all([terminal.flush(), reference.flush()]);

		const rowsBesideRaw = (side: VirtualTerminal) => screenCells(side, 10, 3).filter((_, y) => y !== 1);
		assert.deepStrictEqual(rowsBesideRaw(terminal), rowsBesideRaw(reference));
	});
});
