import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { type Component, CURSOR_MARKER, type TUI } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../src/tui-dom-screen.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { cellsBlankWithinOutput } from "./blanked-cells.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class OutputTerminal extends VirtualTerminal {
	readonly output: string[] = [];

	override write(data: string): void {
		this.output.push(data);
		super.write(data);
	}

	override hideCursor(): void {
		this.write("\x1b[?25l");
	}

	override showCursor(): void {
		this.write("\x1b[?25h");
	}

	bytes(): number {
		return Buffer.byteLength(this.output.join(""));
	}

	showsCursor(): boolean {
		const all = this.output.join("");
		return all.lastIndexOf("\x1b[?25h") > all.lastIndexOf("\x1b[?25l");
	}
}

class TerminalThatScrollsNoRows extends OutputTerminal {
	readonly scrollsRows = false;
}

const SCREENS: readonly (readonly [string, new (terminal: OutputTerminal) => TUI])[] = [
	["TuiAltScreen", TuiAltScreen],
	["TuiDomScreen", TuiDomScreen],
	["TuiMainScreen", TuiMainScreen],
];
const FULLSCREEN = SCREENS.filter(([, Screen]) => Screen !== TuiMainScreen);
const WITH_COMPONENT_OVERLAYS = SCREENS.filter(([, Screen]) => Screen !== TuiDomScreen);

class Lines implements Component {
	lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

async function started(Screen: new (terminal: OutputTerminal) => TUI, columns: number, rows: number, root: Component) {
	const terminal = new OutputTerminal(columns, rows, { matchVisibleWidth: true });
	const tui = new Screen(terminal);
	tui.addChild(root);
	tui.start();
	await terminal.waitForRender();
	return { terminal, tui };
}

const TRANSCRIPT = Array.from({ length: 200 }, (_, row) =>
	`line ${row} ${"The quick brown fox jumps over the lazy dog. ".repeat(3)}`.slice(0, 60 + ((row * 7) % 38)).trimEnd(),
);

/** A transcript that scrolls over a prompt, 100 columns by 30 rows. */
async function startedTranscript(Screen: new (terminal: OutputTerminal) => TUI, terminal: OutputTerminal) {
	const view = new ScrollView(new Text(TRANSCRIPT.join("\n"), 0, 0), { primary: true });
	const root = new VStack();
	root.addChild(view, { basis: 0, grow: 1, shrink: 1, minSize: 1 });
	root.addChild(new Text("> prompt", 0, 0), { basis: "auto", grow: 0, shrink: 1, minSize: 1 });
	const tui = new Screen(terminal) as TuiAltScreen;
	tui.setLayoutRoot(root);
	tui.start();
	await terminal.waitForRender();
	return tui;
}

async function shownTranscript(terminal: OutputTerminal): Promise<string[]> {
	return (await terminal.flushAndGetViewport()).map((row) => row.replace(/[│┃█]$/, "").trimEnd());
}

async function frame(terminal: OutputTerminal, tui: TUI, change: () => void): Promise<string> {
	terminal.output.length = 0;
	change();
	tui.requestRender();
	await terminal.waitForRender();
	return terminal.output.join("");
}

describe("the output of a frame", () => {
	for (const [name, Screen] of SCREENS) {
		it(`${name} leaves no cell blank within a frame that shows text before and after it`, async () => {
			const page = (tick: number) =>
				Array.from({ length: 6 }, (_, row) => {
					const wide = tick === 0 ? "ab" : tick % 2 === 0 ? "語" : "话";
					const text = `row ${row} abc${tick}e 日本${wide} ${String(tick * 7 + row).padStart(4)}`;
					const tail = "xyz".slice(0, (tick + row) % 4);
					return row % 2 === 0 ? `\x1b[4${tick % 7}m${text}\x1b[0m \x1b[3${row % 7}m${tail}\x1b[0m` : `${text} ${tail}`;
				});
			const content = new Lines(page(0));
			const { terminal, tui } = await started(Screen, 50, 8, content);
			let before = terminal.output.join("");
			for (let tick = 1; tick <= 4; tick++) {
				const output = await frame(terminal, tui, () => {
					content.lines = page(tick);
				});
				assert.deepStrictEqual(await cellsBlankWithinOutput(50, 8, before, output), [], `frame ${tick}`);
				before += output;
			}
			assert.deepStrictEqual(
				(await terminal.flushAndGetViewport()).slice(0, 6).map((row) => row.trimEnd()),
				page(4).map((row) => row.replace(/\x1b\[\d*m/g, "").trimEnd()),
			);
			tui.stop();
		});

		it(`${name} writes about one cell for a row that changes in one cell`, async () => {
			const rows = Array.from({ length: 12 }, (_, row) => `row ${row} `.padEnd(78, "abcdefg "));
			const content = new Lines(rows);
			const { terminal, tui } = await started(Screen, 80, 14, content);
			await frame(terminal, tui, () => {
				content.lines = rows.with(5, `row 5 X${rows[5]!.slice(7)}`);
			});
			assert.ok(terminal.bytes() < 40, `${terminal.bytes()} bytes`);
			assert.strictEqual((await terminal.flushAndGetViewport())[5]?.trimEnd(), `row 5 X${rows[5]!.slice(7)}`.trimEnd());
			tui.stop();
		});

		it(`${name} writes a changed row with an emoji whole, for terminals that measure the emoji differently`, async () => {
			const content = new Lines(["👍 one two three", "plain"]);
			const { terminal, tui } = await started(Screen, 40, 4, content);
			const before = terminal.output.join("");
			const output = await frame(terminal, tui, () => {
				content.lines = ["👍 one two threE", "plain"];
			});
			assert.ok(output.includes("👍 one two threE"), JSON.stringify(output));
			assert.deepStrictEqual(await cellsBlankWithinOutput(40, 4, before, output), []);
			tui.stop();
		});

		it(`${name} writes nothing for a frame that changes nothing`, async () => {
			for (const line of ["hello", `he${CURSOR_MARKER}llo`]) {
				const content = new Lines([line]);
				const { terminal, tui } = await started(Screen, 40, 6, content);
				tui.setFocus(content);
				tui.setShowHardwareCursor(true);
				await terminal.waitForRender();
				terminal.output.length = 0;
				for (let index = 0; index < 5; index++) {
					tui.requestRender();
					await terminal.waitForRender();
				}
				assert.deepStrictEqual(terminal.output, [], JSON.stringify(line));
				tui.stop();
			}
		});
	}

	for (const [name, Screen] of WITH_COMPONENT_OVERLAYS) {
		it(`${name} keeps the cursor shown when an overlay that shows nothing opens over it`, async () => {
			const content = new Lines([`he${CURSOR_MARKER}llo`]);
			const { terminal, tui } = await started(Screen, 40, 6, content);
			tui.setFocus(content);
			tui.setShowHardwareCursor(true);
			await terminal.waitForRender();
			assert.strictEqual(terminal.showsCursor(), true);

			tui.showOverlay(new Lines(["notice"]), { nonCapturing: true, visible: () => false });
			await terminal.waitForRender();
			assert.strictEqual(terminal.showsCursor(), true);
			tui.stop();
		});
	}

	for (const [name, Screen] of FULLSCREEN) {
		it(`${name} leaves no cell blank when it draws the whole screen again`, async () => {
			const content = new Lines(Array.from({ length: 6 }, (_, row) => `row ${row} ${"abcde ".repeat(5)}`));
			const { terminal, tui } = await started(Screen, 50, 8, content);
			const before = terminal.output.join("");
			terminal.output.length = 0;
			tui.requestRender(true);
			await terminal.waitForRender();
			const output = terminal.output.join("");

			assert.ok(output.includes("row 5 abcde"), "every row is written again");
			assert.deepStrictEqual(await cellsBlankWithinOutput(50, 8, before, output), []);
			tui.stop();
		});

		it(`${name} writes about the uncovered rows when a view scrolls`, async () => {
			const terminal = new OutputTerminal(100, 30, { matchVisibleWidth: true });
			const tui = await startedTranscript(Screen, terminal);
			const page = terminal.bytes();

			for (const [by, top] of [[1, 1], [3, 4], [-2, 2], [40, 42]] as const) {
				terminal.output.length = 0;
				tui.scrollBy(by);
				await terminal.waitForRender();
				const uncovered = TRANSCRIPT.slice(by > 0 ? top + 29 - by : top, by > 0 ? top + 29 : top - by);
				const most = by > 29 ? page : uncovered.join("").length + 80;
				assert.ok(terminal.bytes() <= most, `scrolling by ${by} wrote ${terminal.bytes()} bytes, a page ${page}`);
				assert.deepStrictEqual(await shownTranscript(terminal), [...TRANSCRIPT.slice(top, top + 29), "> prompt"]);
			}
			tui.stop();
		});

		it(`${name} writes over the rows of a view that scrolls on a terminal that scrolls no rows`, async () => {
			const terminal = new TerminalThatScrollsNoRows(100, 30, { matchVisibleWidth: true });
			const tui = await startedTranscript(Screen, terminal);
			const before = terminal.output.join("");
			terminal.output.length = 0;
			tui.scrollBy(2);
			await terminal.waitForRender();
			const output = terminal.output.join("");

			assert.doesNotMatch(output, /\x1b\[[\d;]*r/);
			assert.deepStrictEqual(await cellsBlankWithinOutput(100, 30, before, output), []);
			assert.deepStrictEqual(await shownTranscript(terminal), [...TRANSCRIPT.slice(2, 31), "> prompt"]);
			tui.stop();
		});
	}
});
