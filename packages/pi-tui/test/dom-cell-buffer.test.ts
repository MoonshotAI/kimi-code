import assert from "node:assert";
import { describe, it } from "node:test";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { FramePresenter } from "../src/dom/frame-presenter.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const WIDTH = 10;
const BLUE_BG = "\x1b[44m";
const GREEN_BG = "\x1b[42m";

function createBuffer() {
	const buffer = new CellBuffer(WIDTH, 1);
	const write = (line: string, x: number, clipStart = 0, clipEnd = WIDTH) =>
		buffer.writeLine(parseAnsiLine(line), x, 0, clipStart, clipEnd);
	return { buffer, write };
}

async function shownBackgrounds(buffer: CellBuffer): Promise<string> {
	const terminal = new VirtualTerminal(WIDTH, 1, { matchVisibleWidth: true });
	terminal.write(new FramePresenter().present(buffer, { fullRedraw: true, cursor: null, showHardwareCursor: false }));
	await terminal.flush();
	const names: Record<string, string> = { "1:4": "B", "1:2": "G" };
	return Array.from({ length: WIDTH }, (_, x) => {
		const cell = terminal.getCell(x, 0);
		return cell.width === 0 ? "" : (names[`${cell.bgMode}:${cell.bg}`] ?? "-");
	}).join("");
}

describe("CellBuffer", () => {
	it("blanks the uncovered half of a wide grapheme overwritten at its second cell, keeping its style", async () => {
		const { buffer, write } = createBuffer();
		write(`${BLUE_BG}中文`, 0);
		write("X", 1);

		assert.strictEqual(buffer.rowText(0), " X文      ");
		assert.strictEqual(await shownBackgrounds(buffer), "B-B------");
	});

	it("blanks the uncovered half of a wide grapheme overwritten at its first cell, keeping its style", async () => {
		const { buffer, write } = createBuffer();
		write(`${BLUE_BG}中${GREEN_BG}文`, 0);
		write("Y", 2);

		assert.strictEqual(buffer.rowText(0), "中Y       ");
		assert.strictEqual(await shownBackgrounds(buffer), "B-G------");
	});

	it("blanks both neighbours when a wide grapheme lands across two others", async () => {
		const { buffer, write } = createBuffer();
		write(`${BLUE_BG}中${GREEN_BG}文`, 0);
		write("字", 1);

		assert.strictEqual(buffer.rowText(0), " 字       ");
		assert.strictEqual(await shownBackgrounds(buffer), "B-G------");
	});

	it("writes only the clip range and leaves spaces in the style of graphemes cut by its edges", async () => {
		const { buffer, write } = createBuffer();
		write("0123456789", 0);
		write(`a${BLUE_BG}中\x1b[49mb${GREEN_BG}文\x1b[0mc`, 0, 2, 5);

		assert.strictEqual(buffer.rowText(0), "01 b 56789");
		assert.strictEqual(await shownBackgrounds(buffer), "--B-G-----");
	});

	it("clips a line drawn at an offset against the clip end", async () => {
		const { buffer, write } = createBuffer();
		write("0123456789", 0);
		write(`ab${BLUE_BG}中\x1b[0mcd`, 4, 0, 7);

		assert.strictEqual(buffer.rowText(0), "0123ab 789");
		assert.strictEqual(await shownBackgrounds(buffer), "------B---");
	});

	it("clips lines that start left of the buffer or run past its right edge", () => {
		const { buffer, write } = createBuffer();
		write("中abc", -1);
		write("xy中", 7);

		assert.strictEqual(buffer.rowText(0), " abc   xy ");
	});

	it("returns multi-code-point graphemes whole in rowText", () => {
		const { buffer, write } = createBuffer();
		write("é👨‍👩‍👧🇯🇵ก้", 0);

		assert.strictEqual(buffer.rowText(0), "é👨‍👩‍👧🇯🇵ก้    ");
	});

	it("restores blank cells on clear", () => {
		const { buffer, write } = createBuffer();
		write(`${BLUE_BG}中文 text`, 0);
		buffer.clear();

		assert.strictEqual(buffer.rowText(0), " ".repeat(WIDTH));
	});

	it("clears OSC 8 hyperlinks on cells where wide graphemes are blanked by clip edges", () => {
		const { buffer, write } = createBuffer();
		const linked = "\x1b]8;;https://example.com\x07世界\x1b]8;;\x07";
		// Clip cuts left half of "世" (col 0..1) at clipStart=1 and right half of "界" (col 2..3) at clipEnd=3.
		write(linked, 0, 1, 3);
		assert.strictEqual(buffer.rowText(0), " ".repeat(WIDTH));
		assert.deepStrictEqual(buffer.links, new Array(WIDTH).fill(""));
	});
});
