import assert from "node:assert";
import { describe, it } from "node:test";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer, CellPools } from "../src/dom/cell-buffer.ts";
import { FramePresenter } from "../src/dom/frame-presenter.ts";
import { CURSOR_MARKER, SEGMENT_RESET } from "../src/tui.ts";
import { normalizeTerminalOutput, sliceByColumn, visibleWidth } from "../src/utils.ts";
import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

const WIDTH = 60;
const ENTER_FULLSCREEN = "\x1b[?1049h\x1b[?7l";

const LINES = [
	"plain ASCII text",
	"\x1b[1mbold\x1b[22m \x1b[2mdim\x1b[22m \x1b[3mitalic\x1b[23m \x1b[4munderline\x1b[24m \x1b[5mblink\x1b[25m",
	"\x1b[7minverse\x1b[27m \x1b[8mhidden\x1b[28m \x1b[9mstrike\x1b[29m \x1b[1;2;3mbdi\x1b[22mi\x1b[0m done",
	"\x1b[1;4;7;9mall on\x1b[0m off \x1b[4;9mboth\x1b[24m strike only\x1b[29m \x1b[2;1mdim bold\x1b[22m",
	"\x1b[31mred\x1b[39m \x1b[32;44mgreen on blue\x1b[49m green\x1b[0m \x1b[37;40mgrey\x1b[0m \x1b[30;47minv\x1b[0m",
	"\x1b[91mbright red\x1b[39m \x1b[97;100mwhite on grey\x1b[0m \x1b[103mbright bg\x1b[49m \x1b[90;107mx\x1b[0m",
	"\x1b[38;5;196m196\x1b[0m \x1b[38;5;1midx1\x1b[0m \x1b[31msgr31\x1b[0m \x1b[48;5;21;38;5;226mbg21 fg226\x1b[0m",
	"\x1b[38;2;255;128;0morange\x1b[39m \x1b[48;2;0;0;128m\x1b[38;2;1;2;3mnavy\x1b[0m \x1b[1;38;2;10;20;30mbold rgb\x1b[0m",
	"中文字符 mixed 漢字 かな ｶﾅ",
	"family 👨‍👩‍👧 flag 🇯🇵 tone 👍🏽 check ✅ dev 👨‍💻",
	"ภาษาไทย น้ำ ทำ ລາວ ນ້ຳ",
	"a\tb\t\x1b[31mc\x1b[0m\ttab end",
	"see \x1b]8;id=a;https://example.com/a\x07bel link\x1b]8;;\x07 and \x1b]8;id=b;https://example.com/b\x1b\\st link\x1b]8;;\x1b\\",
	`${"wide line ".repeat(5)}${"-".repeat(9)}中 runs past the right edge`,
	`prompt> type${CURSOR_MARKER}d text`,
	`\x1b[44m selected row padded with spaces${" ".repeat(24)}\x1b[0m`,
	"\x1b[4;34m\x1b]8;;https://example.com/c\x07styled link\x1b]8;;\x07\x1b[24;39m after",
];

function createTerminal(height: number): VirtualTerminal {
	const terminal = new VirtualTerminal(WIDTH, height, { matchVisibleWidth: true });
	terminal.write(ENTER_FULLSCREEN);
	return terminal;
}

function renderLikeTuiAltScreen(lines: readonly string[]): string {
	let output = "\x1b[2J";
	let cursor: { row: number; col: number } | null = null;
	for (const [row, line] of lines.entries()) {
		const markerIndex = line.indexOf(CURSOR_MARKER);
		if (markerIndex !== -1) cursor = { row, col: visibleWidth(line.slice(0, markerIndex)) };
		let rendered = normalizeTerminalOutput(line.replaceAll(CURSOR_MARKER, "")) + SEGMENT_RESET;
		if (visibleWidth(rendered) > WIDTH) rendered = sliceByColumn(rendered, 0, WIDTH, true);
		output += `\x1b[${row + 1};1H\x1b[2K${rendered}`;
	}
	if (!cursor) return `${output}\x1b[?25l`;
	return `${output}\x1b[${cursor.row + 1};${Math.min(WIDTH, cursor.col) + 1}H\x1b[?25h`;
}

function renderWithCellBuffer(lines: readonly string[]): string {
	const pools = new CellPools();
	const buffer = new CellBuffer(WIDTH, lines.length, pools);
	let cursor: { row: number; col: number } | null = null;
	for (const [row, line] of lines.entries()) {
		const parsed = parseAnsiLine(line, pools);
		buffer.writeLine(parsed, 0, row, 0, WIDTH);
		if (parsed.cursorColumn !== null) cursor = { row, col: parsed.cursorColumn };
	}
	return new FramePresenter().present(buffer, { fullRedraw: true, cursor, showHardwareCursor: true });
}

function rowCells(terminal: VirtualTerminal, y: number): VirtualTerminalCell[] {
	return Array.from({ length: WIDTH }, (_, x) => terminal.getCell(x, y));
}

describe("parseAnsiLine through CellBuffer and FramePresenter", () => {
	it("shows every cell exactly as TuiAltScreen shows the same lines", async () => {
		const expected = createTerminal(LINES.length);
		const actual = createTerminal(LINES.length);
		expected.write(renderLikeTuiAltScreen(LINES));
		actual.write(renderWithCellBuffer(LINES));
		await Promise.all([expected.flush(), actual.flush()]);

		LINES.forEach((line, y) => {
			assert.deepStrictEqual(rowCells(actual, y), rowCells(expected, y), `row ${y}: ${JSON.stringify(line)}`);
		});
		assert.deepStrictEqual(actual.getCursorPosition(), expected.getCursorPosition());
	});

	it("turns bold off for SGR 21 as AnsiCodeTracker does, where xterm would start a double underline", async () => {
		const terminal = createTerminal(1);
		terminal.write(renderWithCellBuffer(["\x1b[1;4mA\x1b[21mB"]));
		await terminal.flush();

		const shown = [terminal.getCell(0, 0), terminal.getCell(1, 0)];
		assert.deepStrictEqual(
			shown.map(({ chars, bold, underline }) => ({ chars, bold, underline })),
			[
				{ chars: "A", bold: true, underline: true },
				{ chars: "B", bold: false, underline: true },
			],
		);
	});

	it("measures every line as visibleWidth does", () => {
		const unusual = ["a\x07b", "x\x1b(By", "zero\u200bwidth\u00ad", "e\x1b[31m\u0301x", "\x1b]133;A\x07prompt\x1b[2K"];
		for (const line of [...LINES, ...unusual]) {
			assert.strictEqual(parseAnsiLine(line, new CellPools()).width, visibleWidth(line), JSON.stringify(line));
		}
	});

	it("records the column of the first cursor marker without giving it a cell", () => {
		const parsed = parseAnsiLine(`\x1b[1m中${CURSOR_MARKER}x\x1b[0m${CURSOR_MARKER}y`, new CellPools());

		assert.strictEqual(parsed.width, 4);
		assert.strictEqual(parsed.cursorColumn, 2);
		assert.strictEqual(parseAnsiLine("no marker", new CellPools()).cursorColumn, null);
	});
});
